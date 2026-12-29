import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import type { FastifyReply, FastifyRequest } from 'fastify';
import WebTorrent, { type Instance as WebTorrentClient, type Torrent as WebTorrentTorrent, type TorrentFile } from 'webtorrent';
import type { AudioTrack, MediaItem, SubtitleTrack, TorrentFileInfo, TorrentInfo } from '@wlauncher/shared';
import {
  assToVtt,
  classifyAudioStream,
  isBrowserIncompatibleVideo,
  isRemoteTunnelRequest,
  isTailscaleRequest,
  shiftVttTimestamps,
  srtToVtt,
} from './mediaManager.js';
import type { HlsQuality } from './hlsManager.js';

const execFileAsync = promisify(execFile);

const VIDEO_EXTS = new Set(['.mp4', '.mkv', '.webm', '.mov', '.m4v', '.avi', '.ts', '.ogv']);
const SUB_EXTS = new Set(['.vtt', '.srt', '.ass', '.ssa']);
const TEXT_SUB_CODECS = new Set(['ass', 'ssa', 'subrip', 'srt', 'webvtt', 'mov_text']);

const BOOST_TRACKERS = [
  'udp://tracker.opentrackr.org:1337/announce',
  'udp://open.stealth.si:80/announce',
  'udp://tracker.torrent.eu.org:451/announce',
  'udp://exodus.desync.com:6969/announce',
  'udp://tracker.moeking.me:6969/announce',
  'udp://explodie.org:6969/announce',
];

function boostMagnetTrackers(magnet: string): string {
  if (!magnet.toLowerCase().startsWith('magnet:?')) return magnet;
  let out = magnet;
  for (const tr of BOOST_TRACKERS) {
    const encoded = encodeURIComponent(tr);
    if (!out.includes(encoded) && !out.includes(tr)) {
      out += `&tr=${encoded}`;
    }
  }
  return out;
}

const MIME_MAP: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.mov': 'video/quicktime',
  '.avi': 'video/x-msvideo',
  '.ts': 'video/mp2t',
  '.ogv': 'video/ogg',
};

function isVideoName(name: string): boolean {
  return VIDEO_EXTS.has(path.extname(name).toLowerCase());
}

function isSubtitleName(name: string): boolean {
  return SUB_EXTS.has(path.extname(name).toLowerCase());
}

export class TorrentManager {
  private client: WebTorrentClient;
  private downloadDir: string;
  private readonly ffmpegPath: string | null;
  private readonly ffprobePath: string | null;
  private readonly port: number;
  private metaCache = new Map<
    string,
    {
      durationSec?: number;
      bitrateBps?: number;
      needsVideoTranscode?: boolean;
      audioTracks?: AudioTrack[];
      subtitles?: SubtitleTrack[];
    }
  >();
  private embeddedSubCache = new Map<string, string>();
  private activeFfmpegByHash = new Map<string, Set<ReturnType<typeof spawn>>>();

  constructor(downloadDir: string, ffmpegPath: string | null, ffprobePath: string | null = null, port = 4000) {
    this.downloadDir = downloadDir;
    this.ffmpegPath = ffmpegPath;
    this.ffprobePath = ffprobePath;
    this.port = port;
    fs.mkdirSync(downloadDir, { recursive: true });
    this.client = new WebTorrent({ utp: false, maxConns: 80 });
    this.client.on('error', (err) => {
      console.error('[TorrentManager] client error:', err);
    });
  }

  private pauseCompletedTorrentSeeding(torrent: WebTorrentTorrent): void {
    // Once a torrent is 100% downloaded on disk, pause swarm seeding so 100% of host upload bandwidth
    // and CPU go strictly to streaming to friends in WLauncher instead of random BitTorrent peers!
    try {
      const t = torrent as WebTorrentTorrent & { pause?: () => void };
      if (torrent.progress >= 0.999 && !torrent.paused && typeof t.pause === 'function') {
        t.pause();
      }
    } catch {
      // ignore
    }
  }

  private prioritizeWindow(
    torrent: WebTorrentTorrent,
    file: TorrentFile,
    byteOffset: number,
    windowBytes = 48 * 1024 * 1024
  ): void {
    // Already 100% downloaded on disk — never push duplicate WebTorrent selection ranges or burn Node CPU!
    if (file.progress >= 0.999) {
      this.pauseCompletedTorrentSeeding(torrent);
      return;
    }
    const pieceLen = torrent.pieceLength;
    const fileOffset = file.offset ?? 0;
    if (!pieceLen || pieceLen <= 0 || typeof torrent.critical !== 'function') return;
    try {
      const clampedStart = Math.max(0, Math.min(file.length - 1, byteOffset));
      const clampedEnd = Math.max(clampedStart, Math.min(file.length - 1, clampedStart + windowBytes));
      const startPiece = Math.floor((fileOffset + clampedStart) / pieceLen);
      const endPiece = Math.floor((fileOffset + clampedEnd) / pieceLen);
      torrent.critical(startPiece, endPiece);
    } catch {
      // ignore piece range errors
    }
  }

  private prioritizeFileForStreaming(torrent: WebTorrentTorrent, file: TorrentFile): void {
    // Already 100% downloaded on disk — pause seeding and keep WebTorrent completely idle!
    if (file.progress >= 0.999) {
      this.pauseCompletedTorrentSeeding(torrent);
      return;
    }
    if (torrent.paused) {
      try {
        const t = torrent as WebTorrentTorrent & { resume?: () => void };
        if (typeof t.resume === 'function') t.resume();
      } catch {
        // ignore
      }
    }
    file.select();
    const pieceLen = torrent.pieceLength;
    const offset = file.offset ?? 0;
    if (!pieceLen || pieceLen <= 0 || typeof torrent.critical !== 'function') return;
    try {
      const firstPiece = Math.floor(offset / pieceLen);
      const headerPieces = Math.min(Math.ceil((48 * 1024 * 1024) / pieceLen), Math.floor(file.length / pieceLen));
      torrent.critical(firstPiece, firstPiece + Math.max(0, headerPieces));

      // Also prioritize last ~2 MB (MKV Cues seek table / MP4 moov atom) so seeking works immediately!
      const lastPiece = Math.floor((offset + Math.max(0, file.length - 1)) / pieceLen);
      const tailStartPiece = Math.max(firstPiece, Math.floor((offset + Math.max(0, file.length - 2 * 1024 * 1024)) / pieceLen));
      if (lastPiece >= tailStartPiece) {
        torrent.critical(tailStartPiece, lastPiece);
      }
    } catch {
      // ignore piece range errors
    }
  }

  async probeFileMeta(
    infoHash: string,
    fileIndex: number,
    timeoutMs = 5000
  ): Promise<{
    durationSec?: number;
    bitrateBps?: number;
    needsVideoTranscode?: boolean;
    audioTracks?: AudioTrack[];
    subtitles?: SubtitleTrack[];
  }> {
    const cacheKey = `${infoHash.toLowerCase()}:${fileIndex}`;
    const cached = this.metaCache.get(cacheKey);
    if (cached && cached.durationSec) return cached;
    if (!this.ffprobePath) return {};

    const torrent = await this.client.get(infoHash);
    if (!torrent) return {};
    if (!Number.isInteger(fileIndex) || fileIndex < 0 || fileIndex >= torrent.files.length) return {};
    const file = torrent.files[fileIndex];
    if (!file) return {};
    this.prioritizeFileForStreaming(torrent, file);

    // Prefer direct SSD path when 100% downloaded for instant (<80ms) ffprobe!
    const diskCandidate = path.join(this.downloadDir, file.path);
    let probeTarget = `http://127.0.0.1:${this.port}/api/torrents/${encodeURIComponent(torrent.infoHash)}/files/${fileIndex}/stream?raw=1`;
    try {
      if (file.progress >= 0.999 && fs.existsSync(diskCandidate)) {
        const st = fs.statSync(diskCandidate);
        if (st.isFile() && st.size === file.length && st.size > 0) {
          probeTarget = diskCandidate;
        }
      }
    } catch {
      // fallback to rawUrl
    }

    try {
      const { stdout } = await execFileAsync(
        this.ffprobePath,
        [
          '-v',
          'error',
          '-probesize',
          '2M',
          '-analyzeduration',
          '1500000',
          '-show_entries',
          'format=duration,bit_rate:stream=index,codec_type,codec_name,pix_fmt:stream_tags=language,title:stream_disposition=default',
          '-of',
          'json',
          probeTarget,
        ],
        { encoding: 'utf-8', windowsHide: true, timeout: timeoutMs }
      );
      if (!stdout) return {};
      const parsed = JSON.parse(stdout) as {
        format?: { duration?: string; bit_rate?: string };
        streams?: Array<{
          index: number;
          codec_type?: string;
          codec_name?: string;
          pix_fmt?: string;
          tags?: { language?: string; title?: string };
          disposition?: { default?: number };
        }>;
      };
      const rawDur = Number(parsed.format?.duration);
      const durationSec = Number.isFinite(rawDur) && rawDur > 0 ? Math.round(rawDur) : undefined;
      const rawBr = Number(parsed.format?.bit_rate);
      const bitrateBps = Number.isFinite(rawBr) && rawBr > 0 ? Math.round(rawBr) : undefined;
      let needsVideoTranscode = false;
      const audioTracks: AudioTrack[] = [];
      const subtitles: SubtitleTrack[] = [];
      let audioPos = 0;
      for (const stream of parsed.streams ?? []) {
        if (stream.codec_type === 'video' && !needsVideoTranscode) {
          needsVideoTranscode = isBrowserIncompatibleVideo(stream.codec_name, stream.pix_fmt);
          continue;
        }
        if (stream.codec_type === 'audio') {
          audioTracks.push(
            classifyAudioStream(
              audioPos,
              stream.tags?.language,
              stream.tags?.title,
              stream.disposition?.default === 1
            )
          );
          audioPos += 1;
        } else if (stream.codec_type === 'subtitle' && this.ffmpegPath) {
          const codec = (stream.codec_name || '').toLowerCase();
          if (!TEXT_SUB_CODECS.has(codec)) continue;
          const lang = stream.tags?.language?.toUpperCase();
          const title = stream.tags?.title;
          const label = [title || 'Embedded Sub', lang ? `(${lang})` : '', codec === 'ass' ? '[ASS]' : '']
            .filter(Boolean)
            .join(' ');
          subtitles.push({
            id: `tor-emb-${torrent.infoHash.slice(0, 8)}-${fileIndex}-${stream.index}`,
            label,
            language: stream.tags?.language,
            format: codec === 'ass' || codec === 'ssa' ? 'ass' : codec === 'webvtt' ? 'vtt' : 'srt',
            url: `/api/torrents/${torrent.infoHash}/files/${fileIndex}/embedded-sub/${stream.index}`,
          });
        }
      }
      const meta = {
        durationSec,
        bitrateBps,
        needsVideoTranscode,
        audioTracks: audioTracks.length > 0 ? audioTracks : undefined,
        subtitles: subtitles.length > 0 ? subtitles : undefined,
      };
      if (meta.durationSec || meta.needsVideoTranscode) {
        this.metaCache.set(cacheKey, meta);
      }
      return meta;
    } catch {
      return {};
    }
  }

  setDownloadDir(dir: string): void {
    this.downloadDir = dir;
    fs.mkdirSync(dir, { recursive: true });
  }

  private mapTorrent(torrent: WebTorrentTorrent): TorrentInfo {
    const files: TorrentFileInfo[] = (torrent.files || []).map((f, index) => ({
      index,
      name: f.name,
      path: f.path,
      length: f.length,
      downloaded: f.downloaded,
      progress: Number.isFinite(f.progress) ? Number(f.progress.toFixed(4)) : 0,
      isVideo: isVideoName(f.name),
      isSubtitle: isSubtitleName(f.name),
    }));

    const hash = torrent.infoHash || '';
    return {
      infoHash: hash,
      name: torrent.name || `Fetching metadata (${hash.slice(0, 8) || 'pending'})...`,
      magnetURI: torrent.magnetURI || '',
      progress: Number.isFinite(torrent.progress) ? Number(torrent.progress.toFixed(4)) : 0,
      downloadSpeed: torrent.downloadSpeed || 0,
      uploadSpeed: torrent.uploadSpeed || 0,
      numPeers: torrent.numPeers || 0,
      downloaded: torrent.downloaded || 0,
      length: torrent.length || 0,
      timeRemaining: Number.isFinite(torrent.timeRemaining) ? torrent.timeRemaining : 0,
      ready: Boolean(torrent.ready),
      paused: Boolean(torrent.paused),
      files,
    };
  }

  listTorrents(): TorrentInfo[] {
    return this.client.torrents.map((t) => this.mapTorrent(t));
  }

  async addTorrent(source: string | Buffer): Promise<TorrentInfo> {
    if (typeof source === 'string') {
      const clean = source.trim();
      if (!clean) throw new Error('Magnet link or torrent URL is required.');

      // Resolve remote http(s) .torrent URLs or multi-hop Jackett/Prowlarr 302 -> magnet: redirects cleanly
      if (/^https?:\/\//i.test(clean)) {
        let currentUrl = clean;
        let resolved: string | Buffer | null = null;
        for (let hop = 0; hop < 5; hop++) {
          const res = await fetch(currentUrl, {
            redirect: 'manual',
            headers: { 'User-Agent': 'WLauncher/0.2' },
            signal: AbortSignal.timeout(15000),
          });
          const location = res.headers.get('location');
          if (location && res.status >= 300 && res.status < 400) {
            if (location.startsWith('magnet:')) {
              resolved = location;
              break;
            }
            currentUrl = new URL(location, currentUrl).toString();
            continue;
          }
          if (!res.ok) {
            throw new Error(`Failed to fetch torrent URL (HTTP ${res.status})`);
          }
          resolved = Buffer.from(await res.arrayBuffer());
          break;
        }
        if (!resolved) throw new Error('Too many redirects while fetching torrent URL.');
        source = resolved;
      } else {
        source = clean;
      }

      if (typeof source === 'string') {
        source = boostMagnetTrackers(source);
      }
    }

    // Deduplicate BOTH magnet strings AND .torrent Buffers via WebTorrent's native client.get()!
    try {
      const existing = await this.client.get(source as unknown as string);
      if (existing) {
        this.pauseCompletedTorrentSeeding(existing);
        return this.mapTorrent(existing);
      }
    } catch {
      // ignore parse errors here; client.add will surface cleanly
    }

    return new Promise<TorrentInfo>((resolve, reject) => {
      let settled = false;
      const torrent = this.client.add(source, { path: this.downloadDir });
      (torrent as unknown as { once?: (ev: string, fn: () => void) => void }).once?.('done', () => {
        this.pauseCompletedTorrentSeeding(torrent);
      });

      const timeout = setTimeout(() => {
        if (!settled) {
          settled = true;
          resolve(this.mapTorrent(torrent));
        }
      }, 10000);

      const onError = (err: string | Error) => {
        if (!settled) {
          settled = true;
          clearTimeout(timeout);
          reject(typeof err === 'string' ? new Error(err) : err);
        }
      };

      torrent.once('error', onError);

      torrent.once('metadata', () => {
        // Deselect all initially, then select the first video file so sequential playback starts fast
        torrent.files.forEach((f) => f.deselect());
        const firstVideo = torrent.files.find((f) => isVideoName(f.name));
        if (firstVideo) {
          firstVideo.select();
        }
        if (!settled) {
          settled = true;
          clearTimeout(timeout);
          resolve(this.mapTorrent(torrent));
        }
      });

      if (torrent.ready && !settled) {
        settled = true;
        clearTimeout(timeout);
        resolve(this.mapTorrent(torrent));
      }
    });
  }

  private killFfmpegForHash(infoHash: string): void {
    const key = infoHash.toLowerCase();
    const set = this.activeFfmpegByHash.get(key);
    if (!set) return;
    for (const ff of set) {
      try { ff.kill('SIGKILL'); } catch {}
    }
    this.activeFfmpegByHash.delete(key);
  }

  async removeTorrent(infoHash: string, deleteFiles = false): Promise<boolean> {
    const hashLower = infoHash.toLowerCase();
    this.killFfmpegForHash(hashLower);
    const prefix = `${hashLower}:`;
    for (const k of Array.from(this.metaCache.keys())) {
      if (k.startsWith(prefix)) this.metaCache.delete(k);
    }
    for (const k of Array.from(this.embeddedSubCache.keys())) {
      if (k.startsWith(prefix)) this.embeddedSubCache.delete(k);
    }
    const torrent = await this.client.get(infoHash);
    if (!torrent) return false;
    return new Promise((resolve) => {
      torrent.destroy({ destroyStore: deleteFiles }, () => resolve(true));
    });
  }

  async buildMediaItem(infoHash: string, fileIndex: number, addedBy = 'Host'): Promise<MediaItem> {
    const torrent = await this.client.get(infoHash);
    if (!torrent) throw new Error('Torrent not found.');
    const file = torrent.files[fileIndex];
    if (!file) throw new Error('File index not found in torrent.');

    // In batch/season packs, deselect non-playing video episodes while streaming this episode
    // so 100% of peer download speed focuses on the next 48 MB of the active episode!
    if (file.progress < 0.999) {
      torrent.files.forEach((f, idx) => {
        if (idx !== fileIndex && isVideoName(f.name) && f.progress < 0.999) {
          try {
            f.deselect();
          } catch {
            // ignore
          }
        }
      });
    }

    // Prioritize header + MKV Cues seek table for immediate streaming & fast-forward
    this.prioritizeFileForStreaming(torrent, file);

    const ext = path.extname(file.name).toLowerCase();
    const title = path.basename(file.name, ext);
    const mimeType = MIME_MAP[ext] ?? 'application/octet-stream';
    const needsRemux = ext === '.mkv' || ext === '.avi' || ext === '.ts';

    // Collect any subtitle files inside the same torrent
    const subtitles: SubtitleTrack[] = [];
    torrent.files.forEach((f, idx) => {
      if (!isSubtitleName(f.name)) return;
      const subExt = path.extname(f.name).toLowerCase();
      const format: 'vtt' | 'srt' | 'ass' = subExt === '.vtt' ? 'vtt' : subExt === '.srt' ? 'srt' : 'ass';
      f.select();
      subtitles.push({
        id: `tor-${infoHash.slice(0, 8)}-${idx}`,
        label: f.name,
        format,
        url: `/api/torrents/${infoHash}/files/${idx}/subtitle?format=vtt`,
      });
    });

    const streamUrl =
      needsRemux && this.ffmpegPath
        ? `/api/torrents/${infoHash}/files/${fileIndex}/stream?mode=remux`
        : `/api/torrents/${infoHash}/files/${fileIndex}/stream`;

    // Quick ffprobe to grab exact duration, embedded MKV subtitles, and real Sub/Dub track labels
    const probed = await this.probeFileMeta(infoHash, fileIndex, 4000);
    if (probed.subtitles?.length) {
      subtitles.push(...probed.subtitles);
    }

    const isLikelyDualAudio = /dual[\s._-]*audio|multi[\s._-]*audio|eng[\s+&._-]*jpn|jpn[\s+&._-]*eng|sub[\s+&._-]*dub/i.test(
      `${torrent.name} ${file.name}`
    );
    const audioTracks =
      probed.audioTracks && probed.audioTracks.length > 0
        ? probed.audioTracks
        : this.ffmpegPath && (isLikelyDualAudio || ext === '.mkv')
          ? [
              { index: 0, label: 'Audio 1 (Sub / Default)', kind: 'sub' as const, isDefault: true },
              { index: 1, label: 'Audio 2 (Dub / Alt)', kind: 'dub' as const },
            ]
          : undefined;

    return {
      id: `torrent-${infoHash.slice(0, 10)}-${fileIndex}`,
      title,
      subtitle: `Torrent Stream · ${ext.replace('.', '').toUpperCase()} · ${(file.length / (1024 * 1024)).toFixed(1)} MB`,
      sourceType: 'torrent',
      streamUrl,
      mimeType: needsRemux && this.ffmpegPath ? 'video/mp4' : mimeType,
      durationSec: probed.durationSec,
      subtitles,
      audioTracks,
      addedBy,
      addedAt: Date.now(),
    };
  }

  async getHlsSourceDescriptor(
    infoHash: string,
    fileIndex: number,
    audioIdx: number | null,
    quality: HlsQuality
  ): Promise<{
    sourceKey: string;
    input: string;
    isHttpInput: boolean;
    durationSec: number;
    audioMap: string;
    quality: HlsQuality;
    onPrioritizeTime?: (sec: number) => void;
  } | null> {
    const torrent = await this.client.get(infoHash);
    if (!torrent) return null;
    if (!Number.isInteger(fileIndex) || fileIndex < 0 || fileIndex >= torrent.files.length) return null;
    const file = torrent.files[fileIndex];
    if (!file) return null;

    this.prioritizeFileForStreaming(torrent, file);

    const cacheKey = `${torrent.infoHash.toLowerCase()}:${fileIndex}`;
    let meta = this.metaCache.get(cacheKey);
    if (!meta?.durationSec) {
      meta = await this.probeFileMeta(torrent.infoHash, fileIndex, 6000);
    }

    const diskCandidate = path.join(this.downloadDir, file.path);
    let useDiskPath = false;
    try {
      if (file.progress >= 0.999 && fs.existsSync(diskCandidate)) {
        const st = fs.statSync(diskCandidate);
        if (st.isFile() && st.size === file.length && st.size > 0) {
          useDiskPath = true;
        }
      }
    } catch {
      useDiskPath = false;
    }

    const safeHash = encodeURIComponent(torrent.infoHash);
    const rawUrl = `http://127.0.0.1:${this.port}/api/torrents/${safeHash}/files/${fileIndex}/stream?raw=1`;
    const targetAudio = audioIdx !== null && Number.isInteger(audioIdx) && audioIdx >= 0 && audioIdx <= 16 ? audioIdx : 0;
    const durationSec = meta?.durationSec || 7200;

    return {
      sourceKey: `torrent:${torrent.infoHash.toLowerCase()}:${fileIndex}`,
      input: useDiskPath ? diskCandidate : rawUrl,
      isHttpInput: !useDiskPath,
      durationSec,
      audioMap: `0:a:${targetAudio}?`,
      quality,
      onPrioritizeTime: useDiskPath
        ? undefined
        : (sec: number) => {
            if (durationSec > 0 && file.progress < 0.999) {
              const estByte = Math.floor((Math.max(0, sec) / durationSec) * file.length);
              this.prioritizeWindow(torrent, file, estByte, 48 * 1024 * 1024);
            }
          },
    };
  }

  async streamFile(
    req: FastifyRequest,
    reply: FastifyReply,
    infoHash: string,
    fileIndex: number
  ): Promise<void> {
    const torrent = await this.client.get(infoHash);
    if (!torrent) {
      reply.code(404).send({ error: 'Torrent not found' });
      return;
    }
    const file = torrent.files[fileIndex];
    if (!file) {
      reply.code(404).send({ error: 'File not found in torrent' });
      return;
    }

    this.prioritizeFileForStreaming(torrent, file);

    const query = req.query as {
      mode?: string;
      audio?: string;
      start?: string;
      raw?: string;
      force?: string;
      quality?: string;
    };
    const isRaw = query.raw === '1';
    const audioIdx = query.audio !== undefined && /^\d+$/.test(query.audio) ? Number(query.audio) : null;
    const rawMode = isRaw ? undefined : query.mode || (audioIdx !== null ? 'remux' : undefined);
    const isAndroidUa = /Android/i.test(String(req.headers['user-agent'] || ''));
    const isRemote = !isRaw && isRemoteTunnelRequest(req);
    const isTailscale = !isRaw && isTailscaleRequest(req);
    const isLargeFile = file.length > 400 * 1024 * 1024;
    const cachedMeta = this.metaCache.get(`${torrent.infoHash.toLowerCase()}:${fileIndex}`);
    const nameHintsIncompatible = /\b(hevc|x265|h\.?265|hi10p?|10[\s._-]?bit)\b/i.test(file.name);
    const isIncompatibleCodec = Boolean(cachedMeta?.needsVideoTranscode) || nameHintsIncompatible;
    const isHighBitrate = (cachedMeta?.bitrateBps ?? 0) > 5_000_000 || file.length > 2_000 * 1024 * 1024;
    // Transcode automatically when:
    // 1. Source is 10-bit H.264 (Hi10P) or HEVC/non-H.264 (browser cannot hardware-decode in remux!)
    // 2. Client is Android or on a public internet tunnel (Serveo/Cloudflare)
    // 3. Client is over Tailscale P2P AND file is a high-bitrate BluRay (>5 Mbps / >2 GB)
    // Standard <=5 Mbps 8-bit H.264 over Tailscale/LAN/localhost stays zero-CPU instant remux!
    const shouldAutoTranscode =
      !isRaw &&
      query.force !== '1' &&
      Boolean(this.ffmpegPath) &&
      (isIncompatibleCodec ||
        (rawMode === 'remux' && (isAndroidUa || isRemote || (isTailscale && isHighBitrate))) ||
        (!rawMode && isRemote && isLargeFile));
    const mode = shouldAutoTranscode ? 'transcode' : rawMode;
    const is480p = query.quality === '480';
    const is720p = query.quality === '720';
    // Adaptive bitrate:
    // - Public internet tunnels (Serveo/Cloudflare ~2.2-2.5 Mbps real pipe): crisp 1080p at 1.85 Mbps veryfast CRF 24
    //   so the client's buffer GROWS steadily instead of starving!
    // - Localhost / LAN / Tailscale P2P: crisp full 1080p at 3.2 Mbps superfast CRF 21!
    const scaleFilter = is480p
      ? 'scale=-2:min(480\\,ih)'
      : is720p
        ? 'scale=-2:min(720\\,ih)'
        : 'scale=-2:min(1080\\,ih)';
    const preset = is480p ? 'ultrafast' : isRemote ? 'veryfast' : 'superfast';
    const maxRate = is480p
      ? isRemote ? '700k' : '900k'
      : is720p
        ? isRemote ? '1200k' : '1800k'
        : isRemote ? '1850k' : '3200k';
    const bufSize = is480p
      ? isRemote ? '1400k' : '1800k'
      : is720p
        ? isRemote ? '2400k' : '3600k'
        : isRemote ? '3700k' : '6400k';
    const crf = is480p ? '26' : is720p ? (isRemote ? '24' : '23') : isRemote ? '24' : '21';
    const audioBitrate = is480p ? '96k' : is720p || isRemote ? '128k' : '160k';
    const ext = path.extname(file.name).toLowerCase();
    const mimeType = MIME_MAP[ext] ?? 'application/octet-stream';

    if ((mode === 'remux' || mode === 'transcode') && this.ffmpegPath) {
      const parsedStart = Number(query.start ?? 0);
      const startSec = Number.isFinite(parsedStart) && parsedStart > 0 ? Math.min(86400, parsedStart) : 0;
      const safeHash = encodeURIComponent(torrent.infoHash);
      const rawUrl = `http://127.0.0.1:${this.port}/api/torrents/${safeHash}/files/${fileIndex}/stream?raw=1`;
      const targetAudio = audioIdx !== null && audioIdx >= 0 && audioIdx <= 16 ? audioIdx : 0;

      // If the torrent file is already 100% downloaded on SSD, read directly from disk (10x faster than WebTorrent HTTP loop!)
      const diskCandidate = path.join(this.downloadDir, file.path);
      let useDiskPath = false;
      try {
        if (file.progress >= 0.999 && fs.existsSync(diskCandidate)) {
          const st = fs.statSync(diskCandidate);
          if (st.isFile() && st.size === file.length && st.size > 0) {
            useDiskPath = true;
          }
        }
      } catch {
        useDiskPath = false;
      }

      const args: string[] = [
        '-hide_banner',
        '-loglevel',
        'error',
      ];
      if (!useDiskPath) {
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
      args.push(
        '-probesize',
        '1M',
        '-analyzeduration',
        '1000000'
      );
      if (startSec > 0) {
        // Pre-prioritize the estimated byte region in WebTorrent right away so seek pieces download immediately!
        if (!useDiskPath && cachedMeta?.durationSec && cachedMeta.durationSec > 0) {
          const estByte = Math.floor((startSec / cachedMeta.durationSec) * file.length);
          this.prioritizeWindow(torrent, file, estByte, 32 * 1024 * 1024);
        }
        // IMPORTANT: Use -noaccurate_seek ONLY for remux (-c:v copy)!
        // On transcode (-c:v libx264 + -fps_mode cfr), -noaccurate_seek emits negative PTS and drops ~200 frames!
        if (mode === 'remux') {
          args.push('-noaccurate_seek', '-ss', String(startSec));
        } else {
          args.push('-ss', String(startSec));
        }
      }
      args.push(
        '-i',
        useDiskPath ? diskCandidate : rawUrl,
        '-sn',
        '-dn',
        '-map_chapters',
        '-1',
        '-fflags',
        '+discardcorrupt',
        '-avoid_negative_ts',
        'make_zero',
        '-max_interleave_delta',
        '0',
        '-map',
        '0:v:0',
        '-map',
        `0:a:${targetAudio}?`
      );

      if (mode === 'remux') {
        args.push(
          '-c:v',
          'copy',
          '-c:a',
          'aac',
          '-af',
          'aresample=async=1:min_hard_comp=0.100000',
          '-b:a',
          '192k',
          '-ac',
          '2',
          '-muxdelay',
          '0',
          '-muxpreload',
          '0',
          '-movflags',
          'frag_keyframe+empty_moov+default_base_moof+negative_cts_offsets',
          '-frag_duration',
          '1000000',
          '-f',
          'mp4',
          'pipe:1'
        );
      } else {
        // Zero-latency, zero-B-frame CFR stream: locked A/V lip-sync on Android & smooth zero-buffering on public tunnels!
        args.push(
          '-vf',
          scaleFilter,
          '-c:v',
          'libx264',
          '-preset',
          preset,
          '-tune',
          'zerolatency',
          '-profile:v',
          'main',
          '-bf',
          '0',
          '-g',
          '48',
          '-sc_threshold',
          '0',
          '-crf',
          crf,
          '-maxrate',
          maxRate,
          '-bufsize',
          bufSize,
          '-pix_fmt',
          'yuv420p',
          '-fps_mode',
          'cfr',
          '-c:a',
          'aac',
          '-af',
          'aresample=async=1:min_hard_comp=0.100000:first_pts=0',
          '-b:a',
          audioBitrate,
          '-ac',
          '2',
          '-muxdelay',
          '0',
          '-muxpreload',
          '0',
          '-movflags',
          'frag_keyframe+empty_moov+default_base_moof',
          '-frag_duration',
          '1000000',
          '-f',
          'mp4',
          'pipe:1'
        );
      }

      const ff = spawn(this.ffmpegPath, args, { windowsHide: true });
      const hashKey = torrent.infoHash.toLowerCase();
      let set = this.activeFfmpegByHash.get(hashKey);
      if (!set) {
        set = new Set();
        this.activeFfmpegByHash.set(hashKey, set);
      }
      set.add(ff);

      reply.hijack();
      reply.raw.socket?.setNoDelay(true);
      reply.raw.writeHead(200, {
        'Content-Type': 'video/mp4',
        'Cache-Control': 'no-store',
        'X-Accel-Buffering': 'no',
        'Access-Control-Allow-Origin': '*',
      });
      // Immediately flush HTTP 200 headers so public tunnels (Serveo/Cloudflare) NEVER time out with HTTP 502 while FFmpeg seeks!
      reply.raw.flushHeaders();

      ff.stdout.pipe(reply.raw);
      ff.stderr.resume();

      const cleanup = () => {
        set?.delete(ff);
        if (!ff.killed) {
          try { ff.kill('SIGKILL'); } catch {}
        }
        try { ff.stdout.unpipe(reply.raw); } catch {}
        try { ff.stdout.destroy(); } catch {}
      };
      req.raw.on('close', cleanup);
      req.raw.on('aborted', cleanup);
      reply.raw.on('close', cleanup);
      reply.raw.on('error', cleanup);
      ff.on('error', cleanup);
      ff.stdout.on('error', cleanup);
      ff.on('exit', () => {
        set?.delete(ff);
      });
      return;
    }

    // Standard HTTP 206 Byte-Range sequential torrent streaming
    const fileSize = file.length;
    const range = req.headers.range;
    reply.hijack();

    if (req.method === 'HEAD') {
      reply.raw.writeHead(200, {
        'Content-Length': fileSize,
        'Accept-Ranges': 'bytes',
        'Content-Type': mimeType,
        'Access-Control-Allow-Origin': '*',
      });
      reply.raw.end();
      return;
    }

    if (range) {
      const match = range.match(/bytes=(\d*)-(\d*)/);
      let start = 0;
      let end = isRaw ? fileSize - 1 : Math.min(8 * 1024 * 1024 - 1, fileSize - 1);
      if (match) {
        if (!match[1] && match[2]) {
          const suffix = parseInt(match[2], 10);
          start = Math.max(0, fileSize - suffix);
          end = fileSize - 1;
        } else {
          start = match[1] ? parseInt(match[1], 10) : 0;
          end = match[2]
            ? Math.min(parseInt(match[2], 10), fileSize - 1)
            : isRaw
              ? fileSize - 1
              : Math.min(start + 8 * 1024 * 1024 - 1, fileSize - 1);
        }
      }

      if (start >= fileSize || end < start) {
        reply.raw.writeHead(416, { 'Content-Range': `bytes */${fileSize}` });
        reply.raw.end();
        return;
      }

      const chunkSize = end - start + 1;
      reply.raw.writeHead(206, {
        'Content-Range': `bytes ${start}-${end}/${fileSize}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': chunkSize,
        'Content-Type': mimeType,
        'Access-Control-Allow-Origin': '*',
      });

      this.prioritizeWindow(torrent, file, start, 48 * 1024 * 1024);
      let cursorByte = start;
      let lastPrioritizedByte = start;
      let stream: ReturnType<TorrentFile['createReadStream']>;
      try {
        stream = file.createReadStream({ start, end });
      } catch {
        if (!reply.raw.writableEnded) reply.raw.end();
        return;
      }
      stream.on('data', (chunk: Buffer) => {
        cursorByte += chunk.length;
        if (cursorByte - lastPrioritizedByte >= 4 * 1024 * 1024) {
          lastPrioritizedByte = cursorByte;
          this.prioritizeWindow(torrent, file, cursorByte, 48 * 1024 * 1024);
        }
      });
      stream.on('error', () => {
        if (!reply.raw.writableEnded) reply.raw.end();
      });
      reply.raw.on('error', () => stream.destroy());
      stream.pipe(reply.raw);
      req.raw.on('close', () => stream.destroy());
    } else {
      reply.raw.writeHead(200, {
        'Content-Length': fileSize,
        'Accept-Ranges': 'bytes',
        'Content-Type': mimeType,
        'Access-Control-Allow-Origin': '*',
      });
      this.prioritizeWindow(torrent, file, 0, 48 * 1024 * 1024);
      let cursorByte = 0;
      let lastPrioritizedByte = 0;
      let stream: ReturnType<TorrentFile['createReadStream']>;
      try {
        stream = file.createReadStream();
      } catch {
        if (!reply.raw.writableEnded) reply.raw.end();
        return;
      }
      stream.on('data', (chunk: Buffer) => {
        cursorByte += chunk.length;
        if (cursorByte - lastPrioritizedByte >= 4 * 1024 * 1024) {
          lastPrioritizedByte = cursorByte;
          this.prioritizeWindow(torrent, file, cursorByte, 48 * 1024 * 1024);
        }
      });
      stream.on('error', () => {
        if (!reply.raw.writableEnded) reply.raw.end();
      });
      reply.raw.on('error', () => stream.destroy());
      stream.pipe(reply.raw);
      req.raw.on('close', () => stream.destroy());
    }
  }

  async serveEmbeddedSubtitle(
    req: FastifyRequest,
    reply: FastifyReply,
    infoHash: string,
    fileIndex: number,
    streamIndex: number
  ): Promise<void> {
    if (!Number.isInteger(streamIndex) || streamIndex < 0 || streamIndex > 64 || !this.ffmpegPath) {
      reply.code(400).send({ error: 'Invalid embedded subtitle request' });
      return;
    }
    const torrent = await this.client.get(infoHash);
    if (!torrent) {
      reply.code(404).send({ error: 'Torrent not found' });
      return;
    }
    const file = torrent.files[fileIndex];
    if (!file) {
      reply.code(404).send({ error: 'File not found' });
      return;
    }

    const query = req.query as { offset?: string };
    const parsedOffset = Number(query.offset ?? 0);
    const offsetSec = Number.isFinite(parsedOffset) && parsedOffset > 0 ? Math.min(86400, parsedOffset) : 0;
    const cacheKey = `${torrent.infoHash.toLowerCase()}:${fileIndex}:${streamIndex}`;
    const cached = this.embeddedSubCache.get(cacheKey);
    if (cached) {
      reply.header('Content-Type', 'text/vtt; charset=utf-8').send(shiftVttTimestamps(cached, offsetSec));
      return;
    }

    const diskCandidate = path.join(this.downloadDir, file.path);
    const hasDisk = file.progress >= 0.999 && fs.existsSync(diskCandidate);
    if (!hasDisk) {
      reply.code(404).send({ error: 'Embedded torrent subtitles unlock once file finishes downloading' });
      return;
    }

    try {
      const { stdout } = await execFileAsync(
        this.ffmpegPath,
        ['-v', 'error', '-i', diskCandidate, '-map', `0:${streamIndex}`, '-f', 'webvtt', 'pipe:1'],
        { encoding: 'utf-8', windowsHide: true, maxBuffer: 16 * 1024 * 1024, timeout: 15000 }
      );
      if (!stdout) {
        reply.code(500).send({ error: 'Failed to extract embedded subtitle track' });
        return;
      }
      if (this.embeddedSubCache.size >= 40) {
        const oldestKey = this.embeddedSubCache.keys().next().value;
        if (oldestKey) this.embeddedSubCache.delete(oldestKey);
      }
      this.embeddedSubCache.set(cacheKey, stdout);
      reply.header('Content-Type', 'text/vtt; charset=utf-8').send(shiftVttTimestamps(stdout, offsetSec));
    } catch {
      reply.code(500).send({ error: 'Failed to extract embedded subtitle track' });
    }
  }

  async serveSubtitleFile(
    req: FastifyRequest,
    reply: FastifyReply,
    infoHash: string,
    fileIndex: number
  ): Promise<void> {
    const torrent = await this.client.get(infoHash);
    if (!torrent) {
      reply.code(404).send({ error: 'Torrent not found' });
      return;
    }
    const file = torrent.files[fileIndex];
    if (!file) {
      reply.code(404).send({ error: 'Subtitle file not found' });
      return;
    }
    // Security & OOM guard: ONLY allow real subtitle files <= 5 MB!
    if (!isSubtitleName(file.name)) {
      reply.code(400).send({ error: 'Requested torrent file is not a subtitle file.' });
      return;
    }
    const MAX_SUB_BYTES = 5 * 1024 * 1024;
    if (file.length > MAX_SUB_BYTES) {
      reply.code(413).send({ error: 'Subtitle file exceeds 5 MB limit.' });
      return;
    }

    file.select();
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    const stream = file.createReadStream();
    const onClose = () => stream.destroy();
    req.raw.on('close', onClose);
    const readTimeout = setTimeout(() => stream.destroy(new Error('Subtitle read timed out')), 15_000);

    try {
      for await (const chunk of stream) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        totalBytes += buf.length;
        if (totalBytes > MAX_SUB_BYTES) {
          stream.destroy();
          reply.code(413).send({ error: 'Subtitle file exceeds 5 MB limit.' });
          return;
        }
        chunks.push(buf);
      }
    } catch {
      if (!reply.sent) reply.code(504).send({ error: 'Timed out loading subtitle from torrent peers.' });
      return;
    } finally {
      clearTimeout(readTimeout);
      req.raw.off('close', onClose);
    }

    const raw = Buffer.concat(chunks).toString('utf-8');
    const ext = path.extname(file.name).toLowerCase();
    const query = req.query as { format?: string; offset?: string };
    const parsedOffset = Number(query.offset ?? 0);
    const offsetSec = Number.isFinite(parsedOffset) && parsedOffset > 0 ? Math.min(86400, parsedOffset) : 0;

    if (query.format === 'vtt') {
      let vtt = raw;
      if (ext === '.srt') vtt = srtToVtt(raw);
      else if (ext === '.ass' || ext === '.ssa') vtt = assToVtt(raw);
      reply.header('Content-Type', 'text/vtt; charset=utf-8').send(shiftVttTimestamps(vtt, offsetSec));
      return;
    }

    reply.header('Content-Type', 'text/plain; charset=utf-8').send(raw);
  }

  destroy(): void {
    for (const key of Array.from(this.activeFfmpegByHash.keys())) {
      this.killFfmpegForHash(key);
    }
    try {
      this.client.destroy();
    } catch {
      // ignore
    }
  }
}
