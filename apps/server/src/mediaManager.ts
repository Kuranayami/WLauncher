import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { AudioTrack, MediaItem, SubtitleTrack } from '@wlauncher/shared';
import type { HlsQuality } from './hlsManager.js';

export interface RegisteredFile {
  id: string;
  filePath: string;
  title: string;
  mimeType: string;
  sizeBytes: number;
  ext: string;
  durationSec?: number;
  needsVideoTranscode?: boolean;
  bitrateBps?: number;
}

export interface RegisteredSubtitle {
  id: string;
  filePath: string;
  label: string;
  format: 'vtt' | 'srt' | 'ass';
}

export interface DirectoryEntry {
  name: string;
  path: string;
  isDirectory: boolean;
  sizeBytes?: number;
  kind?: 'video' | 'subtitle' | 'other';
}

const VIDEO_EXTS = new Set(['.mp4', '.mkv', '.webm', '.mov', '.m4v', '.avi', '.ts', '.ogv']);
const SUB_EXTS = new Set(['.vtt', '.srt', '.ass', '.ssa']);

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

export const SAMPLE_MEDIA: MediaItem[] = [
  {
    id: 'sample-sintel',
    title: 'Sintel (Open Movie Sample)',
    subtitle: 'Blender Foundation · 1080p MP4 — Instant Sync Test',
    sourceType: 'sample',
    streamUrl: 'https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/Sintel.mp4',
    mimeType: 'video/mp4',
    subtitles: [],
    addedBy: 'WLauncher',
    addedAt: Date.now(),
  },
  {
    id: 'sample-elephants',
    title: 'Tears of Steel (Sci-Fi Short)',
    subtitle: 'Blender Foundation · MP4 — Instant Sync Test',
    sourceType: 'sample',
    streamUrl: 'https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/TearsOfSteel.mp4',
    mimeType: 'video/mp4',
    subtitles: [],
    addedBy: 'WLauncher',
    addedAt: Date.now(),
  },
];

export function detectFfmpeg(): string | null {
  const check = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore', windowsHide: true });
  if (check.status === 0) return 'ffmpeg';
  return null;
}

export function detectFfprobe(): string | null {
  const check = spawnSync('ffprobe', ['-version'], { stdio: 'ignore', windowsHide: true });
  if (check.status === 0) return 'ffprobe';
  return null;
}

const TEXT_SUB_CODECS = new Set(['ass', 'ssa', 'subrip', 'srt', 'webvtt', 'mov_text']);

export function srtToVtt(srtText: string): string {
  const normalized = srtText.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const converted = normalized.replace(
    /(\d{2}:\d{2}:\d{2}),(\d{3})\s*-->\s*(\d{2}:\d{2}:\d{2}),(\d{3})/g,
    '$1.$2 --> $3.$4'
  );
  return `WEBVTT\n\n${converted}\n`;
}

function assTimeToVtt(assTime: string): string {
  // h:mm:ss.cc -> hh:mm:ss.ccc
  const m = assTime.trim().match(/^(\d+):(\d{2}):(\d{2})\.(\d{2})$/);
  if (!m) return '00:00:00.000';
  const hh = m[1].padStart(2, '0');
  const mm = m[2];
  const ss = m[3];
  const ms = String(Number(m[4]) * 10).padStart(3, '0');
  return `${hh}:${mm}:${ss}.${ms}`;
}

export function assToVtt(assText: string): string {
  const lines = assText.replace(/^\uFEFF/, '').split(/\r?\n/);
  const cues: string[] = ['WEBVTT', ''];

  for (const line of lines) {
    if (!line.startsWith('Dialogue:')) continue;
    // Standard ASS Dialogue has 9 commas before Text:
    // Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
    const body = line.slice('Dialogue:'.length);
    const parts = body.split(',');
    if (parts.length < 10) continue;
    const start = assTimeToVtt(parts[1]);
    const end = assTimeToVtt(parts[2]);
    const rawText = parts.slice(9).join(',');
    const cleanText = rawText
      .replace(/\{[^}]*\}/g, '') // strip override tags like {\pos(x,y)}
      .replace(/\\N/g, '\n')
      .replace(/\\n/g, '\n')
      .replace(/\\h/g, ' ')
      .trim();
    if (!cleanText) continue;
    cues.push(`${start} --> ${end}`);
    cues.push(cleanText);
    cues.push('');
  }

  return cues.join('\n');
}

function parseVttTimestamp(ts: string): number {
  const parts = ts.trim().split(':');
  if (parts.length === 3) {
    return Number(parts[0]) * 3600 + Number(parts[1]) * 60 + Number(parts[2]);
  }
  if (parts.length === 2) {
    return Number(parts[0]) * 60 + Number(parts[1]);
  }
  return 0;
}

function formatVttTimestamp(sec: number): string {
  const totalMs = Math.max(0, Math.round(sec * 1000));
  const ms = totalMs % 1000;
  const totalSec = Math.floor(totalMs / 1000);
  const ss = totalSec % 60;
  const mm = Math.floor(totalSec / 60) % 60;
  const hh = Math.floor(totalSec / 3600);
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
}

export function shiftVttTimestamps(vttText: string, offsetSec: number): string {
  if (!Number.isFinite(offsetSec) || offsetSec <= 0) return vttText;
  const blocks = vttText.replace(/\r\n/g, '\n').split(/\n\n+/);
  const out: string[] = ['WEBVTT'];
  const cueRe = /^((?:\d{2}:)?\d{2}:\d{2}\.\d{3})\s*-->\s*((?:\d{2}:)?\d{2}:\d{2}\.\d{3})(.*)$/;

  for (const block of blocks) {
    const trimmed = block.trim();
    if (!trimmed || trimmed.startsWith('WEBVTT')) continue;
    const lines = trimmed.split('\n');
    const timeIdx = lines.findIndex((l) => cueRe.test(l.trim()));
    if (timeIdx === -1) continue;
    const m = lines[timeIdx].trim().match(cueRe);
    if (!m) continue;
    const start = parseVttTimestamp(m[1]) - offsetSec;
    const end = parseVttTimestamp(m[2]) - offsetSec;
    if (end <= 0) continue;
    const shiftedLine = `${formatVttTimestamp(Math.max(0, start))} --> ${formatVttTimestamp(end)}${m[3] || ''}`;
    out.push([shiftedLine, ...lines.slice(timeIdx + 1)].join('\n'));
  }

  return `${out.join('\n\n')}\n`;
}

const REMOTE_TUNNEL_HEADERS = [
  'cf-connecting-ip',
  'cf-ray',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-real-ip',
  'forwarded',
  'via',
  'true-client-ip',
];

function isTailscaleHost(hostOnly: string): boolean {
  if (!hostOnly) return false;
  if (hostOnly.endsWith('.ts.net')) return true;
  // Tailscale CGNAT IPv4 range: 100.64.0.0/10 (100.64.x.x - 100.127.x.x)
  const m = hostOnly.match(/^100\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/);
  if (m) {
    const second = Number(m[1]);
    return second >= 64 && second <= 127;
  }
  return false;
}

export function isTailscaleRequest(req: FastifyRequest): boolean {
  const headers = req.headers;
  for (const h of REMOTE_TUNNEL_HEADERS) {
    if (headers[h]) return false;
  }
  const hostRaw = String(headers['host'] || '').toLowerCase();
  const hostOnly = hostRaw.startsWith('[')
    ? hostRaw.slice(0, hostRaw.indexOf(']') + 1)
    : hostRaw.split(':')[0];
  return isTailscaleHost(hostOnly);
}

/**
 * Returns true when a video track cannot be reliably hardware-decoded in Chromium/WebView2
 * via stream-copy remux (e.g. 10-bit H.264 Hi10P `yuv420p10le`, HEVC/H.265, 10-bit 4:4:4, AV1/MPEG4).
 */
export function isBrowserIncompatibleVideo(codecName?: string, pixFmt?: string): boolean {
  const codec = (codecName || '').toLowerCase();
  const fmt = (pixFmt || '').toLowerCase();
  if (codec && codec !== 'h264') return true;
  if (fmt && fmt !== 'yuv420p' && fmt !== 'yuvj420p') return true;
  return false;
}

export function isRemoteTunnelRequest(req: FastifyRequest): boolean {
  const headers = req.headers;
  for (const h of REMOTE_TUNNEL_HEADERS) {
    if (headers[h]) return true;
  }
  const hostRaw = String(headers['host'] || '').toLowerCase();
  const hostOnly = hostRaw.startsWith('[')
    ? hostRaw.slice(0, hostRaw.indexOf(']') + 1)
    : hostRaw.split(':')[0];
  if (!hostOnly) return false;
  if (
    hostOnly === 'localhost' ||
    hostOnly === '127.0.0.1' ||
    hostOnly === '[::1]' ||
    /^10\./.test(hostOnly) ||
    /^192\.168\./.test(hostOnly) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(hostOnly) ||
    isTailscaleHost(hostOnly)
  ) {
    return false;
  }
  return true;
}

export function classifyAudioStream(
  index: number,
  language?: string,
  title?: string,
  isDefault?: boolean
): AudioTrack {
  const langRaw = (language || '').toLowerCase();
  const titleRaw = (title || '').trim();
  const combined = `${langRaw} ${titleRaw.toLowerCase()}`;

  let kind: AudioTrack['kind'] = 'other';
  let niceLang = langRaw ? langRaw.toUpperCase() : 'Audio';

  if (/(tgl|fil|tagalog|filipino|\btl\b)/.test(combined)) {
    kind = 'tagalog';
    niceLang = 'Tagalog (Dub)';
  } else if (/(jpn|jap|ja|japanese)/.test(combined)) {
    kind = 'sub';
    niceLang = 'Japanese (Sub)';
  } else if (/(eng|en|english|dub)/.test(combined)) {
    kind = 'dub';
    niceLang = 'English (Dub)';
  } else if (/(kor|ko|korean)/.test(combined)) {
    niceLang = 'Korean';
  } else if (/(chi|zho|zh|chinese)/.test(combined)) {
    niceLang = 'Chinese';
  } else if (/(spa|es|spanish)/.test(combined)) {
    niceLang = 'Spanish';
  }

  const label =
    titleRaw && !titleRaw.toLowerCase().includes(niceLang.toLowerCase())
      ? `${niceLang} · ${titleRaw}`
      : niceLang;

  return {
    index,
    label,
    language,
    kind,
    isDefault: Boolean(isDefault),
  };
}

export class MediaManager {
  private files = new Map<string, RegisteredFile>();
  private subtitles = new Map<string, RegisteredSubtitle>();
  private embeddedSubCache = new Map<string, string>();
  public readonly uploadDir: string;
  public readonly ffmpegPath: string | null;
  public readonly ffprobePath: string | null;

  constructor(dataDir: string) {
    this.uploadDir = path.join(dataDir, 'uploads');
    fs.mkdirSync(this.uploadDir, { recursive: true });
    this.ffmpegPath = detectFfmpeg();
    this.ffprobePath = detectFfprobe();
  }

  private probeFileMetadata(
    mediaId: string,
    filePath: string
  ): {
    durationSec?: number;
    bitrateBps?: number;
    needsVideoTranscode?: boolean;
    audioTracks: AudioTrack[];
    subtitles: SubtitleTrack[];
  } {
    if (!this.ffprobePath || !this.ffmpegPath) {
      return { audioTracks: [], subtitles: [] };
    }
    const res = spawnSync(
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
        filePath,
      ],
      { encoding: 'utf-8', windowsHide: true, timeout: 6000 }
    );
    if (res.status !== 0 || !res.stdout) return { audioTracks: [], subtitles: [] };

    try {
      const parsed = JSON.parse(res.stdout) as {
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

      for (const stream of parsed.streams ?? []) {
        if (stream.codec_type === 'video' && !needsVideoTranscode) {
          needsVideoTranscode = isBrowserIncompatibleVideo(stream.codec_name, stream.pix_fmt);
        } else if (stream.codec_type === 'audio') {
          audioTracks.push(
            classifyAudioStream(
              stream.index,
              stream.tags?.language,
              stream.tags?.title,
              stream.disposition?.default === 1
            )
          );
        } else if (stream.codec_type === 'subtitle') {
          const codec = (stream.codec_name || '').toLowerCase();
          if (!TEXT_SUB_CODECS.has(codec)) continue;
          const lang = stream.tags?.language?.toUpperCase();
          const title = stream.tags?.title;
          const label = [title || 'Embedded Sub', lang ? `(${lang})` : '', codec === 'ass' ? '[ASS]' : '']
            .filter(Boolean)
            .join(' ');
          subtitles.push({
            id: `emb-${mediaId}-${stream.index}`,
            label,
            language: stream.tags?.language,
            format: codec === 'ass' || codec === 'ssa' ? 'ass' : codec === 'webvtt' ? 'vtt' : 'srt',
            url: `/api/media/${mediaId}/embedded-sub/${stream.index}`,
          });
        }
      }
      return { durationSec, bitrateBps, needsVideoTranscode, audioTracks, subtitles };
    } catch {
      return { audioTracks: [], subtitles: [] };
    }
  }

  async serveEmbeddedSubtitle(
    req: FastifyRequest,
    reply: FastifyReply,
    mediaId: string,
    streamIndex: number
  ): Promise<void> {
    if (!Number.isInteger(streamIndex) || streamIndex < 0 || streamIndex > 64) {
      reply.code(400).send({ error: 'Invalid subtitle stream index' });
      return;
    }
    const entry = this.files.get(mediaId);
    if (!entry || !fs.existsSync(entry.filePath) || !this.ffmpegPath) {
      reply.code(404).send({ error: 'Embedded subtitle unavailable' });
      return;
    }

    const query = req.query as { offset?: string };
    const parsedOffset = Number(query.offset ?? 0);
    const offsetSec = Number.isFinite(parsedOffset) && parsedOffset > 0 ? Math.min(86400, parsedOffset) : 0;
    const cacheKey = `${mediaId}:${streamIndex}`;
    const cached = this.embeddedSubCache.get(cacheKey);
    if (cached) {
      reply.header('Content-Type', 'text/vtt; charset=utf-8').send(shiftVttTimestamps(cached, offsetSec));
      return;
    }

    try {
      const { stdout } = await execFileAsync(
        this.ffmpegPath,
        ['-v', 'error', '-i', entry.filePath, '-map', `0:${streamIndex}`, '-f', 'webvtt', 'pipe:1'],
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

  listDirectory(requestedDir?: string): { currentDir: string; parentDir: string | null; entries: DirectoryEntry[] } {
    let targetDir = requestedDir?.trim();
    if (!targetDir) {
      const videosDir = path.join(os.homedir(), 'Videos');
      targetDir = fs.existsSync(videosDir) ? videosDir : os.homedir();
    }

    const resolved = path.resolve(targetDir);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      throw new Error(`Directory does not exist: ${resolved}`);
    }

    const rawEntries = fs.readdirSync(resolved, { withFileTypes: true });
    const entries: DirectoryEntry[] = [];

    for (const dirent of rawEntries) {
      if (dirent.name.startsWith('.')) continue;
      const fullPath = path.join(resolved, dirent.name);
      if (dirent.isDirectory()) {
        entries.push({ name: dirent.name, path: fullPath, isDirectory: true });
        continue;
      }
      const ext = path.extname(dirent.name).toLowerCase();
      if (!VIDEO_EXTS.has(ext) && !SUB_EXTS.has(ext)) continue;
      let sizeBytes: number | undefined;
      try {
        sizeBytes = fs.statSync(fullPath).size;
      } catch {
        continue;
      }
      entries.push({
        name: dirent.name,
        path: fullPath,
        isDirectory: false,
        sizeBytes,
        kind: VIDEO_EXTS.has(ext) ? 'video' : 'subtitle',
      });
    }

    entries.sort((a, b) => {
      if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
      return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
    });

    const parent = path.dirname(resolved);
    return {
      currentDir: resolved,
      parentDir: parent !== resolved ? parent : null,
      entries,
    };
  }

  registerLocalVideo(filePath: string, addedBy: string = 'Host'): MediaItem {
    const resolved = path.resolve(filePath);
    if (!fs.existsSync(resolved)) {
      throw new Error(`File not found: ${resolved}`);
    }
    const stat = fs.statSync(resolved);
    if (!stat.isFile()) {
      throw new Error('Selected path is not a file.');
    }

    const ext = path.extname(resolved).toLowerCase();
    const id = crypto.createHash('sha1').update(resolved).digest('hex').slice(0, 12);
    const title = path.basename(resolved, ext);
    const mimeType = MIME_MAP[ext] ?? 'application/octet-stream';

    this.files.set(id, {
      id,
      filePath: resolved,
      title,
      mimeType,
      sizeBytes: stat.size,
      ext,
    });

    // Auto-discover sidecar subtitles matching the video basename in the same folder
    const subtitles: SubtitleTrack[] = [];
    const dir = path.dirname(resolved);
    try {
      const siblings = fs.readdirSync(dir);
      for (const sibling of siblings) {
        const sibExt = path.extname(sibling).toLowerCase();
        if (!SUB_EXTS.has(sibExt)) continue;
        const sibStem = path.basename(sibling, sibExt).toLowerCase();
        const titleLower = title.toLowerCase();
        if (
          sibStem === titleLower ||
          (sibStem.startsWith(titleLower) && /^[._\-\s\[(]/.test(sibStem.slice(titleLower.length)))
        ) {
          try {
            const track = this.registerLocalSubtitle(path.join(dir, sibling));
            subtitles.push(track);
          } catch {
            // ignore non-file sidecar matches
          }
        }
      }
    } catch {
      // Ignore folder read failures
    }

    // Probe duration, codec/10-bit compatibility, embedded subtitles, and audio streams in ONE fast ffprobe call
    const probed = this.probeFileMetadata(id, resolved);
    const reg = this.files.get(id);
    if (reg) {
      reg.durationSec = probed.durationSec;
      reg.needsVideoTranscode = probed.needsVideoTranscode;
      reg.bitrateBps = probed.bitrateBps;
    }
    subtitles.push(...probed.subtitles);
    const audioTracks = probed.audioTracks;

    const needsRemux = ext === '.mkv' || ext === '.avi' || ext === '.ts';
    const streamUrl =
      needsRemux && this.ffmpegPath
        ? `/api/media/${id}/stream?mode=remux`
        : `/api/media/${id}/stream`;

    return {
      id,
      title,
      subtitle: `${ext.replace('.', '').toUpperCase()} · ${(stat.size / (1024 * 1024)).toFixed(1)} MB`,
      sourceType: 'local',
      streamUrl,
      filePath: resolved,
      mimeType: needsRemux && this.ffmpegPath ? 'video/mp4' : mimeType,
      durationSec: probed.durationSec,
      subtitles,
      audioTracks,
      addedBy,
      addedAt: Date.now(),
    };
  }

  registerLocalSubtitle(filePath: string, customLabel?: string): SubtitleTrack {
    const resolved = path.resolve(filePath);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
      throw new Error(`Subtitle file not found: ${resolved}`);
    }
    const ext = path.extname(resolved).toLowerCase();
    if (!SUB_EXTS.has(ext)) {
      throw new Error(`Unsupported subtitle format: ${ext}`);
    }
    const format: 'vtt' | 'srt' | 'ass' = ext === '.vtt' ? 'vtt' : ext === '.srt' ? 'srt' : 'ass';
    const id = crypto.createHash('sha1').update(`sub:${resolved}`).digest('hex').slice(0, 12);
    const label = customLabel || path.basename(resolved);

    // Cap subtitle registry to prevent unbounded memory growth
    if (this.subtitles.size >= 120) {
      const oldestKey = this.subtitles.keys().next().value;
      if (oldestKey) this.subtitles.delete(oldestKey);
    }
    this.subtitles.set(id, { id, filePath: resolved, label, format });

    return {
      id,
      label,
      format,
      url: `/api/subtitles/${id}?format=vtt`,
    };
  }

  getRegisteredFile(id: string): RegisteredFile | undefined {
    return this.files.get(id);
  }

  getRegisteredSubtitle(id: string): RegisteredSubtitle | undefined {
    return this.subtitles.get(id);
  }

  listRegisteredMedia(): RegisteredFile[] {
    return Array.from(this.files.values());
  }

  getHlsSourceDescriptor(
    id: string,
    audioIdx: number | null,
    quality: HlsQuality
  ): {
    sourceKey: string;
    input: string;
    isHttpInput: boolean;
    durationSec: number;
    audioMap: string;
    quality: HlsQuality;
  } | null {
    const entry = this.files.get(id);
    if (!entry || !fs.existsSync(entry.filePath)) return null;
    if (!entry.durationSec) {
      const probed = this.probeFileMetadata(id, entry.filePath);
      entry.durationSec = probed.durationSec;
    }
    const audioMap =
      audioIdx !== null && Number.isInteger(audioIdx) && audioIdx >= 0 && audioIdx <= 64
        ? `0:${audioIdx}`
        : '0:a:0?';
    return {
      sourceKey: `local:${id}`,
      input: entry.filePath,
      isHttpInput: false,
      durationSec: entry.durationSec || 7200,
      audioMap,
      quality,
    };
  }

  streamMedia(req: FastifyRequest, reply: FastifyReply, id: string): void {
    const entry = this.files.get(id);
    if (!entry || !fs.existsSync(entry.filePath)) {
      reply.code(404).send({ error: 'Media not found' });
      return;
    }

    const query = req.query as { mode?: string; start?: string; audio?: string; force?: string; quality?: string };
    const audioIdx = query.audio !== undefined && /^\d+$/.test(query.audio) ? Number(query.audio) : null;
    const rawMode = query.mode || (audioIdx !== null ? 'remux' : undefined);
    const isAndroidUa = /Android/i.test(String(req.headers['user-agent'] || ''));
    const isRemote = isRemoteTunnelRequest(req);
    const isTailscale = isTailscaleRequest(req);
    const isLargeFile = entry.sizeBytes > 400 * 1024 * 1024;
    const isHighBitrate = (entry.bitrateBps ?? 0) > 5_000_000 || entry.sizeBytes > 2_000 * 1024 * 1024;
    // Transcode automatically when:
    // 1. Source is 10-bit H.264 (Hi10P) or HEVC/non-H.264 (browser cannot hardware-decode in remux!)
    // 2. Client is Android or on a public internet tunnel (Serveo/Cloudflare)
    // 3. Client is over Tailscale P2P AND file is a high-bitrate BluRay (>5 Mbps / >2 GB)
    // Standard <=5 Mbps 8-bit H.264 over Tailscale/LAN/localhost stays zero-CPU instant remux!
    const isIncompatibleCodec =
      Boolean(entry.needsVideoTranscode) || /\b(hevc|x265|h\.?265|hi10p?|10[\s._-]?bit)\b/i.test(entry.filePath);
    const shouldAutoTranscode =
      query.force !== '1' &&
      Boolean(this.ffmpegPath) &&
      (isIncompatibleCodec ||
        (rawMode === 'remux' && (isAndroidUa || isRemote || (isTailscale && isHighBitrate))) ||
        (!rawMode && isRemote && isLargeFile));
    const mode = shouldAutoTranscode ? 'transcode' : rawMode;
    const is480p = query.quality === '480';
    const is720p = query.quality === '720';
    // Adaptive bitrate: fit safely under Serveo/Cloudflare's ~2.5 Mbps pipe while keeping full 3.2 Mbps on LAN/Tailscale!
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

    if ((mode === 'remux' || mode === 'transcode') && this.ffmpegPath) {
      const parsedStart = Number(query.start ?? 0);
      const startSec = Number.isFinite(parsedStart) && parsedStart > 0 ? Math.min(86400, parsedStart) : 0;
      const args: string[] = [
        '-hide_banner',
        '-loglevel',
        'error',
        '-probesize',
        '1M',
        '-analyzeduration',
        '1000000',
      ];
      if (startSec > 0) {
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
        entry.filePath,
        '-sn',
        '-dn',
        '-map_chapters',
        '-1',
        '-fflags',
        '+discardcorrupt',
        '-avoid_negative_ts',
        'make_zero',
        '-max_interleave_delta',
        '0'
      );
      if (audioIdx !== null && audioIdx >= 0 && audioIdx <= 64) {
        args.push('-map', '0:v:0', '-map', `0:${audioIdx}`);
      } else {
        args.push('-map', '0:v:0', '-map', '0:a:0?');
      }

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
      reply.hijack();
      reply.raw.socket?.setNoDelay(true);
      reply.raw.writeHead(200, {
        'Content-Type': 'video/mp4',
        'Cache-Control': 'no-store',
        'X-Accel-Buffering': 'no',
        'Access-Control-Allow-Origin': '*',
      });
      reply.raw.flushHeaders();

      ff.stdout.pipe(reply.raw);
      ff.stderr.resume();

      const cleanup = () => {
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
      return;
    }

    // Standard HTTP Range byte streaming (works natively with seeking)
    const stat = fs.statSync(entry.filePath);
    const fileSize = stat.size;
    const range = req.headers.range;

    reply.hijack();

    if (req.method === 'HEAD') {
      reply.raw.writeHead(200, {
        'Content-Length': fileSize,
        'Accept-Ranges': 'bytes',
        'Content-Type': entry.mimeType,
        'Access-Control-Allow-Origin': '*',
      });
      reply.raw.end();
      return;
    }

    if (range) {
      const match = range.match(/bytes=(\d*)-(\d*)/);
      let start = 0;
      let end = Math.min(8 * 1024 * 1024 - 1, fileSize - 1);
      if (match) {
        if (!match[1] && match[2]) {
          // RFC 9110 suffix-byte-range-spec (e.g. bytes=-500 -> last 500 bytes)
          const suffix = parseInt(match[2], 10);
          start = Math.max(0, fileSize - suffix);
          end = fileSize - 1;
        } else {
          start = match[1] ? parseInt(match[1], 10) : 0;
          end = match[2]
            ? Math.min(parseInt(match[2], 10), fileSize - 1)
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
        'Content-Type': entry.mimeType,
        'Access-Control-Allow-Origin': '*',
      });

      const stream = fs.createReadStream(entry.filePath, { start, end });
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
        'Content-Type': entry.mimeType,
        'Access-Control-Allow-Origin': '*',
      });
      const stream = fs.createReadStream(entry.filePath);
      stream.on('error', () => {
        if (!reply.raw.writableEnded) reply.raw.end();
      });
      reply.raw.on('error', () => stream.destroy());
      stream.pipe(reply.raw);
      req.raw.on('close', () => stream.destroy());
    }
  }

  serveSubtitle(req: FastifyRequest, reply: FastifyReply, id: string): void {
    const sub = this.subtitles.get(id);
    if (!sub || !fs.existsSync(sub.filePath)) {
      reply.code(404).send({ error: 'Subtitle not found' });
      return;
    }

    const query = req.query as { format?: string; offset?: string };
    const parsedOffset = Number(query.offset ?? 0);
    const offsetSec = Number.isFinite(parsedOffset) && parsedOffset > 0 ? Math.min(86400, parsedOffset) : 0;
    let raw: string;
    try {
      raw = fs.readFileSync(sub.filePath, 'utf-8');
    } catch {
      reply.code(404).send({ error: 'Could not read subtitle file' });
      return;
    }

    if (query.format === 'vtt') {
      let vtt = raw;
      if (sub.format === 'srt') vtt = srtToVtt(raw);
      else if (sub.format === 'ass') vtt = assToVtt(raw);
      reply.header('Content-Type', 'text/vtt; charset=utf-8').send(shiftVttTimestamps(vtt, offsetSec));
      return;
    }

    const contentType = sub.format === 'vtt' ? 'text/vtt; charset=utf-8' : 'text/plain; charset=utf-8';
    reply.header('Content-Type', contentType).send(raw);
  }
}
