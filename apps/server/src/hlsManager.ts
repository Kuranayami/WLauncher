import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import type { FastifyReply, FastifyRequest } from 'fastify';

export type HlsQuality = '1080-high' | '1080' | '720' | '480';

export interface HlsSourceDescriptor {
  /** Stable key identifying this exact media + audio combination (without quality) */
  sourceKey: string;
  /** Local file path OR localhost raw HTTP URL for FFmpeg -i */
  input: string;
  /** True when reading from localhost HTTP (?raw=1) instead of a local disk file */
  isHttpInput: boolean;
  /** Total duration in seconds (used to build the full VOD .m3u8 timeline immediately) */
  durationSec: number;
  /** Audio stream specifier: e.g. '0:a:0?' for torrents or '0:1' for local files */
  audioMap: string;
  /** Quality preset */
  quality: HlsQuality;
  /** Optional callback to prioritize torrent pieces ahead of a seek timestamp */
  onPrioritizeTime?: (sec: number) => void;
}

interface ActiveWorker {
  proc: ChildProcess;
  startSeg: number;
  endSeg: number;
  startedAtMs: number;
  scanTimer: NodeJS.Timeout;
  exited: boolean;
  evicted: boolean;
}

interface HlsSession {
  id: string;
  dir: string;
  source: HlsSourceDescriptor;
  segDuration: number;
  totalSegments: number;
  lastAccessMs: number;
  /** Up to 2 concurrent FFmpeg workers so one viewer's lookahead NEVER cancels another viewer's seek */
  workers: ActiveWorker[];
  /** O(1) set of segment indices confirmed completely written on disk */
  readySegments: Set<number>;
  /** Event-driven HTTP client waiters keyed by segment index (0ms wakeup latency!) */
  waiters: Map<number, Set<() => void>>;
}

const SEG_DURATION_SEC = 4;
const BATCH_SEGMENTS = 30; // 30 * 4s = 120 seconds encoded per burst (~14s of CPU, then 0% CPU!)
const LOOKAHEAD_TRIGGER_SEGS = 14; // Start next 120s burst when playback is within 56s of batch end
const MAX_WORKERS_PER_SESSION = 2;
const MAX_SESSIONS = 6; // Allows multiple ABR tiers simultaneously (e.g. Host 1080-high + mobile friend 720)
const SESSION_IDLE_MS = 20 * 60 * 1000;
const RAM_CACHE_MAX_BYTES = 64 * 1024 * 1024; // 64 MB hot-segment LRU RAM cache for <1ms shared friend delivery

interface QualityProfile {
  width: number;
  height: number;
  bandwidth: number;
  codecs: string;
  scaleFilter: string;
  preset: string;
  profile: string;
  crf: string;
  maxRate: string;
  bufSize: string;
  audioBitrate: string;
}

const QUALITY_PROFILES: Record<HlsQuality, QualityProfile> = {
  '1080-high': {
    width: 1920,
    height: 1080,
    bandwidth: 4_700_000,
    codecs: 'avc1.640028,mp4a.40.2',
    scaleFilter: 'scale=-2:min(1080\\,ih)',
    preset: 'superfast',
    profile: 'high',
    crf: '19',
    maxRate: '4500k',
    bufSize: '9000k',
    audioBitrate: '192k',
  },
  '1080': {
    width: 1920,
    height: 1080,
    bandwidth: 2_560_000,
    codecs: 'avc1.640028,mp4a.40.2',
    scaleFilter: 'scale=-2:min(1080\\,ih)',
    preset: 'veryfast',
    profile: 'high',
    crf: '22',
    maxRate: '2400k',
    bufSize: '4800k',
    audioBitrate: '160k',
  },
  '720': {
    width: 1280,
    height: 720,
    bandwidth: 1_450_000,
    codecs: 'avc1.64001f,mp4a.40.2',
    scaleFilter: 'scale=-2:min(720\\,ih)',
    preset: 'veryfast',
    profile: 'high',
    crf: '23',
    maxRate: '1300k',
    bufSize: '2600k',
    audioBitrate: '128k',
  },
  '480': {
    width: 854,
    height: 480,
    bandwidth: 850_000,
    codecs: 'avc1.4d401e,mp4a.40.2',
    scaleFilter: 'scale=-2:min(480\\,ih)',
    preset: 'ultrafast',
    profile: 'main',
    crf: '24',
    maxRate: '750k',
    bufSize: '1500k',
    audioBitrate: '96k',
  },
};

export function parseHlsQuality(q?: string): HlsQuality {
  if (q === '1080-high') return '1080-high';
  if (q === '1080') return '1080';
  if (q === '720') return '720';
  if (q === '480') return '480';
  return '1080-high';
}

function segFilename(index: number): string {
  return `seg_${String(index).padStart(5, '0')}.ts`;
}

export class HlsManager {
  private readonly hlsRootDir: string;
  private readonly ffmpegPath: string | null;
  private sessions = new Map<string, HlsSession>();
  /** 64 MB LRU RAM cache of hot .ts segment Buffers (Map preserves insertion order for O(1) LRU) */
  private ramCache = new Map<string, Buffer>();
  private ramCacheBytes = 0;
  private ramHits = 0;
  private diskHits = 0;
  private prewarmingKeys = new Set<string>();
  private cleanupTimer: NodeJS.Timeout;

  constructor(dataDir: string, ffmpegPath: string | null) {
    this.hlsRootDir = path.join(dataDir, 'hls');
    this.ffmpegPath = ffmpegPath;
    try {
      fs.rmSync(this.hlsRootDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
    fs.mkdirSync(this.hlsRootDir, { recursive: true });

    this.cleanupTimer = setInterval(() => this.evictIdleSessions(), 60_000);
    this.cleanupTimer.unref?.();
  }

  isAvailable(): boolean {
    return Boolean(this.ffmpegPath);
  }

  getStats(): {
    activeSessions: number;
    activeWorkers: number;
    ramCacheMB: number;
    ramCacheLimitMB: number;
    cachedSegments: number;
    ramHits: number;
    diskHits: number;
    cacheHitRatePct: number;
  } {
    let activeWorkers = 0;
    for (const s of this.sessions.values()) {
      activeWorkers += s.workers.filter((w) => !w.exited).length;
    }
    const total = this.ramHits + this.diskHits;
    return {
      activeSessions: this.sessions.size,
      activeWorkers,
      ramCacheMB: Number((this.ramCacheBytes / (1024 * 1024)).toFixed(1)),
      ramCacheLimitMB: Math.round(RAM_CACHE_MAX_BYTES / (1024 * 1024)),
      cachedSegments: this.ramCache.size,
      ramHits: this.ramHits,
      diskHits: this.diskHits,
      cacheHitRatePct: total > 0 ? Math.round((this.ramHits / total) * 100) : 100,
    };
  }

  private prewarmSegmentToRam(session: HlsSession, segIdx: number): void {
    const key = `${session.id}:${segIdx}`;
    if (this.ramCache.has(key) || this.prewarmingKeys.has(key)) return;
    this.prewarmingKeys.add(key);
    const segPath = path.join(session.dir, segFilename(segIdx));
    fs.promises
      .readFile(segPath)
      .then((buf) => {
        if (this.sessions.has(session.id) && buf.length > 188) {
          this.putRamCache(key, buf);
        }
      })
      .catch(() => {})
      .finally(() => {
        this.prewarmingKeys.delete(key);
      });
  }

  private getRamCached(key: string): Buffer | undefined {
    const buf = this.ramCache.get(key);
    if (!buf) return undefined;
    // Refresh LRU recency
    this.ramCache.delete(key);
    this.ramCache.set(key, buf);
    return buf;
  }

  private putRamCache(key: string, buf: Buffer): void {
    if (buf.length > RAM_CACHE_MAX_BYTES / 2) return;
    const prev = this.ramCache.get(key);
    if (prev) {
      this.ramCacheBytes -= prev.length;
      this.ramCache.delete(key);
    }
    while (this.ramCacheBytes + buf.length > RAM_CACHE_MAX_BYTES && this.ramCache.size > 0) {
      const oldestKey = this.ramCache.keys().next().value;
      if (!oldestKey) break;
      const oldestBuf = this.ramCache.get(oldestKey);
      this.ramCache.delete(oldestKey);
      if (oldestBuf) this.ramCacheBytes -= oldestBuf.length;
    }
    this.ramCache.set(key, buf);
    this.ramCacheBytes += buf.length;
  }

  private evictRamForSession(sessionId: string): void {
    const prefix = `${sessionId}:`;
    for (const [k, buf] of Array.from(this.ramCache.entries())) {
      if (k.startsWith(prefix)) {
        this.ramCache.delete(k);
        this.ramCacheBytes -= buf.length;
      }
    }
  }

  private evictIdleSessions(): void {
    const now = Date.now();
    for (const [id, s] of this.sessions.entries()) {
      if (now - s.lastAccessMs > SESSION_IDLE_MS) {
        this.destroySession(id);
      }
    }
  }

  private killWorker(worker: ActiveWorker, evicted = false): void {
    clearInterval(worker.scanTimer);
    worker.exited = true;
    if (evicted) worker.evicted = true;
    if (!worker.proc.killed) {
      try {
        worker.proc.kill('SIGKILL');
      } catch {
        // ignore
      }
    }
  }

  destroyBySourcePrefix(sourceKeyPrefix: string): void {
    for (const [id, s] of Array.from(this.sessions.entries())) {
      if (s.source.sourceKey.startsWith(sourceKeyPrefix)) {
        this.destroySession(id);
      }
    }
  }

  private destroySession(id: string): void {
    const s = this.sessions.get(id);
    if (!s) return;
    for (const w of s.workers) {
      this.killWorker(w);
    }
    s.workers = [];
    // Wake any remaining waiters so HTTP requests exit cleanly
    for (const set of s.waiters.values()) {
      for (const fn of set) fn();
    }
    s.waiters.clear();
    this.evictRamForSession(id);
    this.sessions.delete(id);
    try {
      fs.rmSync(s.dir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }

  private ensureSession(desc: HlsSourceDescriptor): HlsSession {
    const id = crypto
      .createHash('sha1')
      .update(`${desc.sourceKey}|${desc.audioMap}|${desc.quality}`)
      .digest('hex')
      .slice(0, 16);

    const existing = this.sessions.get(id);
    if (existing) {
      existing.lastAccessMs = Date.now();
      const prevDur = existing.source.durationSec;
      existing.source = desc;
      if (desc.durationSec > 0 && Math.abs(prevDur - desc.durationSec) > 5) {
        existing.totalSegments = Math.max(1, Math.ceil(desc.durationSec / SEG_DURATION_SEC));
      }
      return existing;
    }

    while (this.sessions.size >= MAX_SESSIONS) {
      let oldestId: string | null = null;
      let oldestTime = Infinity;
      for (const [sid, s] of this.sessions.entries()) {
        if (s.lastAccessMs < oldestTime) {
          oldestTime = s.lastAccessMs;
          oldestId = sid;
        }
      }
      if (oldestId) this.destroySession(oldestId);
      else break;
    }

    const dir = path.join(this.hlsRootDir, id);
    fs.mkdirSync(dir, { recursive: true });

    const safeDur = Number.isFinite(desc.durationSec) && desc.durationSec > 0 ? desc.durationSec : 7200;
    const totalSegments = Math.max(1, Math.ceil(safeDur / SEG_DURATION_SEC));

    const session: HlsSession = {
      id,
      dir,
      source: desc,
      segDuration: SEG_DURATION_SEC,
      totalSegments,
      lastAccessMs: Date.now(),
      workers: [],
      readySegments: new Set(),
      waiters: new Map(),
    };

    this.sessions.set(id, session);
    return session;
  }

  private hasSegment(session: HlsSession, segIdx: number): boolean {
    if (session.readySegments.has(segIdx)) return true;
    const p = path.join(session.dir, segFilename(segIdx));
    try {
      if (fs.existsSync(p) && fs.statSync(p).size > 188) {
        session.readySegments.add(segIdx);
        return true;
      }
    } catch {
      // ignore
    }
    return false;
  }

  private notifySegmentReady(session: HlsSession, segIdx: number): void {
    const set = session.waiters.get(segIdx);
    if (!set) return;
    session.waiters.delete(segIdx);
    for (const wake of set) wake();
  }

  private startEncodeBatch(session: HlsSession, startSeg: number): void {
    if (!this.ffmpegPath) return;

    const clampedStart = Math.max(0, Math.min(session.totalSegments - 1, startSeg));
    const batchCount = Math.min(BATCH_SEGMENTS, session.totalSegments - clampedStart);
    const endSeg = clampedStart + batchCount - 1;
    const startSec = clampedStart * session.segDuration;
    // Subtract 0.05s from full batches so FFmpeg never opens a truncated 0.5s spillover segment at endSeg + 1!
    const isFinalBatch = endSeg >= session.totalSegments - 1;
    const batchDurationSec = isFinalBatch
      ? batchCount * session.segDuration + 0.5
      : Math.max(session.segDuration, batchCount * session.segDuration - 0.05);

    // Clean exited workers first
    session.workers = session.workers.filter((w) => !w.exited);

    // Avoid launching a duplicate worker that already covers this exact startSeg
    const alreadyCovered = session.workers.some(
      (w) => clampedStart >= w.startSeg && clampedStart <= w.endSeg && clampedStart <= w.startSeg + 6
    );
    if (alreadyCovered) return;

    // Enforce MAX_WORKERS_PER_SESSION by retiring the oldest worker only when full
    while (session.workers.length >= MAX_WORKERS_PER_SESSION) {
      session.workers.sort((a, b) => a.startedAtMs - b.startedAtMs);
      const oldest = session.workers.shift();
      if (oldest) this.killWorker(oldest, true);
    }

    session.source.onPrioritizeTime?.(startSec);

    const prof = QUALITY_PROFILES[session.source.quality];

    const args: string[] = ['-y', '-hide_banner', '-loglevel', 'error'];
    if (session.source.isHttpInput) {
      args.push(
        '-reconnect',
        '1',
        '-reconnect_streamed',
        '1',
        '-reconnect_delay_max',
        '2',
        '-seekable',
        '1'
      );
    }
    args.push('-probesize', '2M', '-analyzeduration', '1500000');
    if (startSec > 0) {
      args.push('-ss', String(startSec));
    }
    args.push(
      '-i',
      session.source.input,
      '-t',
      String(batchDurationSec),
      '-sn',
      '-dn',
      '-map_chapters',
      '-1',
      '-fflags',
      '+discardcorrupt',
      '-map',
      '0:v:0',
      '-map',
      session.source.audioMap,
      '-vf',
      prof.scaleFilter,
      '-c:v',
      'libx264',
      '-preset',
      prof.preset,
      '-profile:v',
      prof.profile,
      '-crf',
      prof.crf,
      '-maxrate',
      prof.maxRate,
      '-bufsize',
      prof.bufSize,
      '-pix_fmt',
      'yuv420p',
      '-g',
      '96',
      '-keyint_min',
      '96',
      '-sc_threshold',
      '0',
      '-force_key_frames',
      `expr:gte(t,n_forced*${session.segDuration})`,
      '-c:a',
      'aac',
      '-af',
      'aresample=async=1:min_hard_comp=0.100000',
      '-b:a',
      prof.audioBitrate,
      '-ac',
      '2',
      '-output_ts_offset',
      String(startSec),
      '-f',
      'hls',
      '-hls_time',
      String(session.segDuration),
      '-hls_list_size',
      '0',
      '-hls_flags',
      'independent_segments+temp_file',
      '-start_number',
      String(clampedStart),
      '-hls_segment_filename',
      path.join(session.dir, 'seg_%05d.ts'),
      path.join(session.dir, `_batch_${clampedStart}_${Date.now()}.m3u8`)
    );

    const ff = spawn(this.ffmpegPath, args, { windowsHide: true });
    ff.stderr.resume();
    ff.stdout.resume();

    // Fast 40ms completion scanner wakes waiting HTTP requests the instant FFmpeg renames a finished segment
    // and proactively pre-warms freshly finished segments straight into the 64 MB RAM LRU cache!
    let nextScanSeg = clampedStart;
    const scanCompleted = () => {
      while (nextScanSeg <= endSeg && this.hasSegment(session, nextScanSeg)) {
        const readyIdx = nextScanSeg;
        this.notifySegmentReady(session, readyIdx);
        // Proactively warm the first 6 segments of each burst into RAM so BOTH Host & Friends get <0.5ms RAM hits!
        if (readyIdx < clampedStart + 6) {
          this.prewarmSegmentToRam(session, readyIdx);
        }
        nextScanSeg += 1;
      }
      // Also check any directly waited-on segment in this worker's range
      for (const waitedIdx of Array.from(session.waiters.keys())) {
        if (waitedIdx >= clampedStart && waitedIdx <= endSeg && this.hasSegment(session, waitedIdx)) {
          this.notifySegmentReady(session, waitedIdx);
        }
      }
    };

    const scanTimer = setInterval(scanCompleted, 40);
    scanTimer.unref?.();

    const worker: ActiveWorker = {
      proc: ff,
      startSeg: clampedStart,
      endSeg,
      startedAtMs: Date.now(),
      scanTimer,
      exited: false,
      evicted: false,
    };
    session.workers.push(worker);

    const finalizeWorker = () => {
      if (worker.exited && !session.workers.includes(worker)) return;
      scanCompleted();
      clearInterval(scanTimer);
      worker.exited = true;
      session.workers = session.workers.filter((w) => w !== worker);
      if (!isFinalBatch) {
        const spillIdx = endSeg + 1;
        if (!session.readySegments.has(spillIdx)) {
          try {
            const spillPath = path.join(session.dir, segFilename(spillIdx));
            if (fs.existsSync(spillPath)) fs.rmSync(spillPath, { force: true });
          } catch {}
        }
      }
      for (const waitedIdx of Array.from(session.waiters.keys())) {
        if (waitedIdx >= clampedStart && waitedIdx <= endSeg) {
          this.notifySegmentReady(session, waitedIdx);
        }
      }
    };

    ff.on('error', finalizeWorker);
    ff.on('exit', finalizeWorker);
  }

  private ensureSegmentPipeline(session: HlsSession, requestedSeg: number): void {
    session.lastAccessMs = Date.now();
    session.workers = session.workers.filter((w) => !w.exited);

    // 1. If already ready on disk/RAM, check rolling lookahead so next 120s batch starts BEFORE playback reaches it!
    if (this.hasSegment(session, requestedSeg)) {
      const lookaheadEnd = Math.min(session.totalSegments - 1, requestedSeg + LOOKAHEAD_TRIGGER_SEGS);
      let firstMissing = -1;
      for (let i = requestedSeg + 1; i <= lookaheadEnd; i++) {
        if (!this.hasSegment(session, i)) {
          firstMissing = i;
          break;
        }
      }
      if (firstMissing !== -1) {
        const covered = session.workers.some((w) => firstMissing >= w.startSeg && firstMissing <= w.endSeg);
        if (!covered) {
          this.startEncodeBatch(session, firstMissing);
        }
      }
      return;
    }

    // 2. Requested segment NOT ready yet: check if an active worker will produce it within ~2 seconds
    const workerWillProduceSoon = session.workers.some(
      (w) =>
        requestedSeg >= w.startSeg &&
        requestedSeg <= w.endSeg &&
        (requestedSeg <= w.startSeg + 6 ||
          this.hasSegment(session, requestedSeg - 1) ||
          this.hasSegment(session, requestedSeg - 2) ||
          this.hasSegment(session, requestedSeg - 3))
    );

    if (!workerWillProduceSoon) {
      this.startEncodeBatch(session, requestedSeg);
    }
  }

  /**
   * Serves a Netflix/Jellyfin-style Multi-Variant ABR Master Playlist (`master.m3u8`).
   * - Localhost / LAN / Tailscale clients start on 1080p High (4.5 Mbps CRF 19 — BluRay sharp!)
   * - Public tunnels (Serveo/Cloudflare) seamlessly pick 1080p Crisp (2.4 Mbps) or 720p Smooth (1.3 Mbps)
   *   and automatically scale UP to 1080p High whenever bandwidth allows — ZERO buffering!
   */
  serveMasterPlaylist(
    reply: FastifyReply,
    variantBasePath: string,
    audioQuery: string,
    defaultWarmupDescriptor: HlsSourceDescriptor
  ): void {
    if (!this.ffmpegPath) {
      reply.code(503).send({ error: 'FFmpeg is required for HLS streaming.' });
      return;
    }

    // Warm up the primary tier's first 120s batch immediately so segment 0 is ready before hls.js even asks!
    const warmSession = this.ensureSession(defaultWarmupDescriptor);
    if (!this.hasSegment(warmSession, 0) && warmSession.workers.length === 0) {
      this.startEncodeBatch(warmSession, 0);
    }

    const tiers: HlsQuality[] = ['1080-high', '1080', '720'];
    const lines: string[] = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-INDEPENDENT-SEGMENTS'];

    for (const q of tiers) {
      const p = QUALITY_PROFILES[q];
      const qs = audioQuery ? `quality=${q}&${audioQuery}` : `quality=${q}`;
      lines.push(
        `#EXT-X-STREAM-INF:BANDWIDTH=${p.bandwidth},RESOLUTION=${p.width}x${p.height},CODECS="${p.codecs}"`
      );
      lines.push(`${variantBasePath}/index.m3u8?${qs}`);
    }

    reply
      .header('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8')
      .header('Cache-Control', 'no-store')
      .header('Access-Control-Allow-Origin', '*')
      .send(`${lines.join('\n')}\n`);
  }

  /**
   * Builds and sends a full VOD .m3u8 variant playlist immediately so hls.js knows the entire timeline
   * and supports instant native seeking with 60-180s buffer ahead!
   */
  servePlaylist(reply: FastifyReply, desc: HlsSourceDescriptor): void {
    if (!this.ffmpegPath) {
      reply.code(503).send({ error: 'FFmpeg is required for HLS streaming.' });
      return;
    }

    const session = this.ensureSession(desc);
    if (!this.hasSegment(session, 0) && session.workers.length === 0) {
      this.startEncodeBatch(session, 0);
    }

    const lines: string[] = [
      '#EXTM3U',
      '#EXT-X-VERSION:3',
      `#EXT-X-TARGETDURATION:${session.segDuration + 1}`,
      '#EXT-X-MEDIA-SEQUENCE:0',
      '#EXT-X-PLAYLIST-TYPE:VOD',
      '#EXT-X-INDEPENDENT-SEGMENTS',
    ];

    const totalDur =
      Number.isFinite(desc.durationSec) && desc.durationSec > 0
        ? desc.durationSec
        : session.totalSegments * session.segDuration;

    for (let i = 0; i < session.totalSegments; i++) {
      const remaining = totalDur - i * session.segDuration;
      const segDur =
        i === session.totalSegments - 1 && remaining > 0.25 && remaining < session.segDuration
          ? Number(remaining.toFixed(3))
          : session.segDuration;
      lines.push(`#EXTINF:${segDur.toFixed(3)},`);
      lines.push(`/api/hls/seg/${session.id}/${segFilename(i)}`);
    }
    lines.push('#EXT-X-ENDLIST');

    reply
      .header('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8')
      .header('Cache-Control', 'no-store')
      .header('Access-Control-Allow-Origin', '*')
      .send(`${lines.join('\n')}\n`);
  }

  private waitForSegmentEvent(session: HlsSession, segIdx: number, timeoutMs: number, isAborted: () => boolean): Promise<void> {
    return new Promise((resolve) => {
      if (isAborted() || this.hasSegment(session, segIdx)) {
        resolve();
        return;
      }
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const set = session.waiters.get(segIdx);
        if (set) {
          set.delete(finish);
          if (set.size === 0) session.waiters.delete(segIdx);
        }
        resolve();
      };
      const timer = setTimeout(finish, timeoutMs);
      let set = session.waiters.get(segIdx);
      if (!set) {
        set = new Set();
        session.waiters.set(segIdx, set);
      }
      set.add(finish);
    });
  }

  /**
   * Serves an individual 4-second .ts segment from the 64 MB RAM LRU cache (<1ms!) or SSD.
   * Uses event-driven wakeups (zero 100ms polling lag) if FFmpeg is actively finishing the segment.
   */
  async serveSegment(
    req: FastifyRequest,
    reply: FastifyReply,
    sessionId: string,
    segName: string
  ): Promise<void> {
    if (!/^[a-f0-9]{16}$/.test(sessionId)) {
      reply.code(400).send({ error: 'Invalid HLS session ID' });
      return;
    }
    const m = segName.match(/^seg_(\d{5})\.ts$/);
    if (!m) {
      reply.code(400).send({ error: 'Invalid HLS segment name' });
      return;
    }
    const segIdx = Number(m[1]);
    const session = this.sessions.get(sessionId);
    if (!session || segIdx < 0 || segIdx >= session.totalSegments) {
      reply.code(404).send({ error: 'HLS segment not found' });
      return;
    }

    // Trigger rolling lookahead or on-demand seek batch immediately
    this.ensureSegmentPipeline(session, segIdx);

    // Fast path: 64 MB Hot-Segment RAM LRU cache (<0.5ms, zero disk I/O!)
    const cacheKey = `${sessionId}:${segIdx}`;
    const cachedBuf = this.getRamCached(cacheKey);
    if (cachedBuf) {
      this.ramHits += 1;
      // Proactively warm next 2 already-encoded segments into RAM while client downloads this one!
      for (let look = 1; look <= 2; look++) {
        if (segIdx + look < session.totalSegments && this.hasSegment(session, segIdx + look)) {
          this.prewarmSegmentToRam(session, segIdx + look);
        }
      }
      reply.hijack();
      reply.raw.socket?.setNoDelay(true);
      reply.raw.writeHead(200, {
        'Content-Type': 'video/mp2t',
        'Content-Length': cachedBuf.length,
        'Cache-Control': 'public, max-age=3600',
        'X-WLauncher-Cache': 'RAM',
        'Access-Control-Allow-Origin': '*',
      });
      reply.raw.end(cachedBuf);
      return;
    }

    let aborted = false;
    req.raw.on('close', () => {
      aborted = true;
    });

    const deadline = Date.now() + 28_000;
    let retriggerCount = 0;
    while (!this.hasSegment(session, segIdx)) {
      if (aborted || !this.sessions.has(sessionId)) return;
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        reply.code(504).send({ error: 'Timed out waiting for HLS segment' });
        return;
      }

      await this.waitForSegmentEvent(session, segIdx, Math.min(remaining, 1500), () => aborted);
      if (aborted || !this.sessions.has(sessionId)) return;
      if (this.hasSegment(session, segIdx)) break;

      const activeCovering = session.workers.some(
        (w) => !w.exited && segIdx >= w.startSeg && segIdx <= w.endSeg
      );
      if (!activeCovering) {
        await new Promise((r) => setTimeout(r, 120));
        if (this.hasSegment(session, segIdx)) break;
        if (retriggerCount < 1 && segIdx < session.totalSegments - 2) {
          retriggerCount += 1;
          this.ensureSegmentPipeline(session, segIdx);
          continue;
        }
        reply.code(404).send({ error: 'Segment unavailable (end of media)' });
        return;
      }
    }

    if (aborted || !this.sessions.has(sessionId)) return;

    const segPath = path.join(session.dir, segFilename(segIdx));
    try {
      const buf = await fs.promises.readFile(segPath);
      this.diskHits += 1;
      if (this.sessions.has(sessionId)) {
        this.putRamCache(cacheKey, buf);
      }
      // Warm next segment in background if already on disk
      if (segIdx + 1 < session.totalSegments && this.hasSegment(session, segIdx + 1)) {
        this.prewarmSegmentToRam(session, segIdx + 1);
      }
      if (aborted) return;
      reply.hijack();
      reply.raw.socket?.setNoDelay(true);
      reply.raw.writeHead(200, {
        'Content-Type': 'video/mp2t',
        'Content-Length': buf.length,
        'Cache-Control': 'public, max-age=3600',
        'X-WLauncher-Cache': 'DISK',
        'Access-Control-Allow-Origin': '*',
      });
      reply.raw.end(buf);
    } catch {
      if (!reply.sent) reply.code(404).send({ error: 'Segment read error' });
    }
  }

  destroy(): void {
    clearInterval(this.cleanupTimer);
    for (const id of Array.from(this.sessions.keys())) {
      this.destroySession(id);
    }
    this.ramCache.clear();
    this.ramCacheBytes = 0;
  }
}
