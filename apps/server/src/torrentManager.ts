import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type { FastifyReply, FastifyRequest } from 'fastify';
import WebTorrent, { type Instance as WebTorrentClient, type Torrent as WebTorrentTorrent } from 'webtorrent';
import type { MediaItem, SubtitleTrack, TorrentFileInfo, TorrentInfo } from '@wlauncher/shared';
import { assToVtt, srtToVtt } from './mediaManager.js';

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

  constructor(downloadDir: string, ffmpegPath: string | null) {
    this.downloadDir = downloadDir;
    this.ffmpegPath = ffmpegPath;
    fs.mkdirSync(downloadDir, { recursive: true });
    this.client = new WebTorrent({ utp: false });
    this.client.on('error', (err) => {
      console.error('[TorrentManager] client error:', err);
    });
  }

  setDownloadDir(dir: string): void {
    this.downloadDir = dir;
    fs.mkdirSync(dir, { recursive: true });
  }

  private mapTorrent(torrent: WebTorrentTorrent): TorrentInfo {
    const files: TorrentFileInfo[] = torrent.files.map((f, index) => ({
      index,
      name: f.name,
      path: f.path,
      length: f.length,
      downloaded: f.downloaded,
      progress: Number.isFinite(f.progress) ? Number(f.progress.toFixed(4)) : 0,
      isVideo: isVideoName(f.name),
      isSubtitle: isSubtitleName(f.name),
    }));

    return {
      infoHash: torrent.infoHash,
      name: torrent.name || `Fetching metadata (${torrent.infoHash.slice(0, 8)})...`,
      magnetURI: torrent.magnetURI,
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

      // Resolve remote http(s) .torrent URLs or Jackett/Prowlarr 302 -> magnet: redirects cleanly
      if (/^https?:\/\//i.test(clean)) {
        const res = await fetch(clean, {
          redirect: 'manual',
          headers: { 'User-Agent': 'WLauncher/0.2' },
          signal: AbortSignal.timeout(15000),
        });
        const location = res.headers.get('location');
        if (location && location.startsWith('magnet:')) {
          source = location;
        } else if (location && /^https?:\/\//i.test(location)) {
          const followed = await fetch(location, {
            headers: { 'User-Agent': 'WLauncher/0.2' },
            signal: AbortSignal.timeout(15000),
          });
          if (!followed.ok) throw new Error(`Failed to download .torrent (HTTP ${followed.status})`);
          source = Buffer.from(await followed.arrayBuffer());
        } else if (res.ok) {
          source = Buffer.from(await res.arrayBuffer());
        } else {
          throw new Error(`Failed to fetch torrent URL (HTTP ${res.status})`);
        }
      } else {
        source = clean;
      }

      if (typeof source === 'string') {
        const btihMatch = source.match(/btih:([a-fA-F0-9]{40}|[a-zA-Z2-7]{32})/i);
        if (btihMatch) {
          const existing = await this.client.get(btihMatch[1].toLowerCase());
          if (existing) return this.mapTorrent(existing);
        }
      }
    }

    return new Promise<TorrentInfo>((resolve, reject) => {
      let settled = false;
      const timeout = setTimeout(() => {
        if (!settled) {
          settled = true;
          // Return torrent even if metadata is still fetching so UI can poll progress
          const latest = this.client.torrents[this.client.torrents.length - 1];
          if (latest) resolve(this.mapTorrent(latest));
          else reject(new Error('Timed out waiting for torrent peers/metadata.'));
        }
      }, 10000);

      const torrent = this.client.add(source, { path: this.downloadDir });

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

  async removeTorrent(infoHash: string, deleteFiles = false): Promise<boolean> {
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

    // Prioritize this selected episode for immediate streaming
    file.select();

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

    const isLikelyDualAudio = /dual[\s._-]*audio|multi[\s._-]*audio|eng[\s+&._-]*jpn|jpn[\s+&._-]*eng|sub[\s+&._-]*dub/i.test(
      `${torrent.name} ${file.name}`
    );
    const audioTracks =
      this.ffmpegPath && (isLikelyDualAudio || ext === '.mkv')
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
      subtitles,
      audioTracks,
      addedBy,
      addedAt: Date.now(),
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

    file.select();

    const query = req.query as { mode?: string; audio?: string };
    const audioIdx = query.audio !== undefined && /^\d+$/.test(query.audio) ? Number(query.audio) : null;
    const mode = query.mode || (audioIdx !== null ? 'remux' : undefined);
    const ext = path.extname(file.name).toLowerCase();
    const mimeType = MIME_MAP[ext] ?? 'application/octet-stream';

    if ((mode === 'remux' || mode === 'transcode') && this.ffmpegPath) {
      const mapArgs =
        audioIdx !== null && audioIdx >= 0 && audioIdx <= 16
          ? ['-map', '0:v:0', '-map', `0:a:${audioIdx}?`]
          : [];
      const args =
        mode === 'remux'
          ? [
              '-i',
              'pipe:0',
              ...mapArgs,
              '-c:v',
              'copy',
              '-c:a',
              'aac',
              '-b:a',
              '192k',
              '-ac',
              '2',
              '-movflags',
              'frag_keyframe+empty_moov+default_base_moof',
              '-f',
              'mp4',
              'pipe:1',
            ]
          : [
              '-i',
              'pipe:0',
              ...mapArgs,
              '-vf',
              'scale=-2:min(720\\,ih)',
              '-c:v',
              'libx264',
              '-preset',
              'veryfast',
              '-crf',
              '23',
              '-pix_fmt',
              'yuv420p',
              '-c:a',
              'aac',
              '-b:a',
              '128k',
              '-ac',
              '2',
              '-movflags',
              'frag_keyframe+empty_moov+default_base_moof',
              '-f',
              'mp4',
              'pipe:1',
            ];

      const ff = spawn(this.ffmpegPath, args, { windowsHide: true });
      const readStream = file.createReadStream();

      reply.hijack();
      reply.raw.writeHead(200, {
        'Content-Type': 'video/mp4',
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': '*',
      });

      readStream.pipe(ff.stdin);
      ff.stdout.pipe(reply.raw);
      ff.stderr.resume();
      ff.stdin.on('error', () => {});
      readStream.on('error', () => {});

      const cleanup = () => {
        readStream.destroy();
        if (!ff.killed) ff.kill('SIGKILL');
      };
      req.raw.on('close', cleanup);
      reply.raw.on('close', cleanup);
      return;
    }

    // Standard HTTP 206 Byte-Range sequential torrent streaming
    const fileSize = file.length;
    const range = req.headers.range;
    reply.hijack();

    if (range) {
      const match = range.match(/bytes=(\d*)-(\d*)/);
      const start = match && match[1] ? parseInt(match[1], 10) : 0;
      const end =
        match && match[2]
          ? Math.min(parseInt(match[2], 10), fileSize - 1)
          : Math.min(start + 8 * 1024 * 1024 - 1, fileSize - 1);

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

      const stream = file.createReadStream({ start, end });
      stream.pipe(reply.raw);
      stream.on('error', () => {
        if (!reply.raw.writableEnded) reply.raw.end();
      });
      req.raw.on('close', () => stream.destroy());
    } else {
      reply.raw.writeHead(200, {
        'Content-Length': fileSize,
        'Accept-Ranges': 'bytes',
        'Content-Type': mimeType,
        'Access-Control-Allow-Origin': '*',
      });
      const stream = file.createReadStream();
      stream.pipe(reply.raw);
      stream.on('error', () => {
        if (!reply.raw.writableEnded) reply.raw.end();
      });
      req.raw.on('close', () => stream.destroy());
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

    const chunks: Buffer[] = [];
    const stream = file.createReadStream();
    for await (const chunk of stream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const raw = Buffer.concat(chunks).toString('utf-8');
    const ext = path.extname(file.name).toLowerCase();
    const query = req.query as { format?: string };

    if (query.format === 'vtt') {
      let vtt = raw;
      if (ext === '.srt') vtt = srtToVtt(raw);
      else if (ext === '.ass' || ext === '.ssa') vtt = assToVtt(raw);
      reply.header('Content-Type', 'text/vtt; charset=utf-8').send(vtt);
      return;
    }

    reply.header('Content-Type', 'text/plain; charset=utf-8').send(raw);
  }

  destroy(): void {
    try {
      this.client.destroy();
    } catch {
      // ignore
    }
  }
}
