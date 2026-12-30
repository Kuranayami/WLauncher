import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pipeline } from 'node:stream/promises';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import { Server as SocketIOServer } from 'socket.io';
import type {
  ClientToServerEvents,
  ServerInfo,
  ServerToClientEvents,
} from '@wlauncher/shared';
import { RoomManager } from './roomManager.js';
import { MediaManager, SAMPLE_MEDIA, isRemoteTunnelRequest } from './mediaManager.js';
import { TunnelManager } from './tunnelManager.js';
import { CatalogManager } from './catalogManager.js';
import { TorrentManager } from './torrentManager.js';
import { ProviderManager } from './providerManager.js';
import { HlsManager, parseHlsQuality } from './hlsManager.js';
import { TailscaleManager } from './tailscaleManager.js';
import { ProwlarrManager } from './prowlarrManager.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 4000);
const DATA_DIR = process.env.WLAUNCHER_DATA_DIR
  ? path.resolve(process.env.WLAUNCHER_DATA_DIR)
  : path.resolve(__dirname, '../../../.wlauncher-data');
const WEB_DIST_DIR = process.env.WLAUNCHER_WEB_DIR
  ? path.resolve(process.env.WLAUNCHER_WEB_DIR)
  : path.resolve(__dirname, '../../web/dist');

function isLoopbackAddress(addr?: string | null): boolean {
  if (!addr) return false;
  return (
    addr === '127.0.0.1' ||
    addr === '::1' ||
    addr === '::ffff:127.0.0.1' ||
    addr.toLowerCase() === 'localhost'
  );
}

function isLoopbackHostHeader(hostHeader?: string | string[]): boolean {
  if (!hostHeader) return true; // non-HTTP / direct socket without host
  const raw = (Array.isArray(hostHeader) ? hostHeader[0] : hostHeader).trim().toLowerCase();
  const hostname = raw.startsWith('[')
    ? raw.slice(0, raw.indexOf(']') + 1)
    : raw.split(':')[0];
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
}

function isAllowedLocalOrigin(originHeader?: string | string[]): boolean {
  if (!originHeader) return true; // same-origin / non-browser client
  const raw = (Array.isArray(originHeader) ? originHeader[0] : originHeader).trim().toLowerCase();
  if (raw === 'tauri://localhost' || raw === 'http://tauri.localhost' || raw === 'https://tauri.localhost') {
    return true;
  }
  try {
    const u = new URL(raw);
    return u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]';
  } catch {
    return false;
  }
}

const PROXY_HEADERS = [
  'cf-connecting-ip',
  'cf-ray',
  'cf-visitor',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-real-ip',
  'forwarded',
  'via',
  'true-client-ip',
];

function isLocalHostRequest(ip: string, headers: Record<string, string | string[] | undefined>): boolean {
  if (!isLoopbackAddress(ip)) return false;
  for (const h of PROXY_HEADERS) {
    if (headers[h]) return false;
  }
  if (!isLoopbackHostHeader(headers['host'])) return false;
  if (!isAllowedLocalOrigin(headers['origin'])) return false;
  const fetchSite = headers['sec-fetch-site'];
  if (fetchSite === 'cross-site') return false;
  return true;
}

const ALLOWED_VIDEO_UPLOAD_EXTS = new Set(['.mp4', '.mkv', '.webm', '.mov', '.m4v', '.avi', '.ts', '.ogv']);
const ALLOWED_SUB_UPLOAD_EXTS = new Set(['.vtt', '.srt', '.ass', '.ssa']);
const MAX_SUBTITLE_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MB

function isSafeStreamOrSubUrl(url?: string): boolean {
  if (!url || typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!trimmed || trimmed.length > 2048) return false;
  if (trimmed.startsWith('/api/')) return true;
  return /^https?:\/\//i.test(trimmed);
}

async function main() {
  // Prevent transient socket/stream errors from ever killing the host server silently
  process.on('unhandledRejection', (reason) => {
    console.error('[WLauncher] Unhandled promise rejection:', reason);
  });
  process.on('uncaughtException', (err) => {
    console.error('[WLauncher] Uncaught exception:', err);
  });

  const app = Fastify({ logger: false });
  await app.register(cors, { origin: true, credentials: true });
  await app.register(multipart, {
    limits: {
      fileSize: 4 * 1024 * 1024 * 1024, // 4GB max local host upload
      files: 1,
    },
  });

  // Security headers on all HTTP responses
  app.addHook('onSend', async (_req, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'SAMEORIGIN');
    reply.header('Referrer-Policy', 'no-referrer');
    return payload;
  });

  const roomManager = new RoomManager();
  const mediaManager = new MediaManager(DATA_DIR);
  const tunnelManager = new TunnelManager(PORT);
  const catalogManager = new CatalogManager(DATA_DIR);
  let safeDownloadDir = catalogManager.getConfigSummary().downloadDir;
  try {
    fs.mkdirSync(safeDownloadDir, { recursive: true });
  } catch {
    safeDownloadDir = path.join(DATA_DIR, 'torrents');
    fs.mkdirSync(safeDownloadDir, { recursive: true });
  }
  const torrentManager = new TorrentManager(
    safeDownloadDir,
    mediaManager.ffmpegPath,
    mediaManager.ffprobePath,
    PORT
  );
  const providerManager = new ProviderManager(DATA_DIR);
  const hlsManager = new HlsManager(DATA_DIR, mediaManager.ffmpegPath);
  const tailscaleManager = new TailscaleManager(PORT);
  const prowlarrManager = new ProwlarrManager(DATA_DIR);

  // Automatically download, start & sync Prowlarr in the background on Windows 11 hosts
  if (process.env.WLAUNCHER_NO_AUTO_PROWLARR !== '1') {
    void prowlarrManager.ensureReadyInBackground((apiKey) => {
      void providerManager.syncFromProwlarr(prowlarrManager.getUrl(), apiKey).catch(() => {});
    });
  }

  // --- REST API ---

  app.get('/api/info', async (req) => {
    const info: ServerInfo = {
      appName: 'WLauncher',
      version: '1.0.0',
      port: PORT,
      ffmpegAvailable: Boolean(mediaManager.ffmpegPath),
      cloudflaredAvailable: tunnelManager.isCloudflaredAvailable(),
      hostIsLocalRequest: isLocalHostRequest(req.ip, req.headers),
    };
    return info;
  });

  // Live Engine Performance Telemetry (consumed by the optional "Stats for Nerds" HUD in the player)
  app.get('/api/engine/stats', async () => {
    const mem = process.memoryUsage();
    const torrents = torrentManager.listTorrents();
    const rooms = roomManager.listSummaries();
    return {
      uptimeSec: Math.round(process.uptime()),
      memoryMB: Math.round(mem.rss / (1024 * 1024)),
      heapMB: Math.round(mem.heapUsed / (1024 * 1024)),
      hls: hlsManager.getStats(),
      torrents: {
        count: torrents.length,
        activeDownloadKBps: Math.round(
          torrents.reduce((sum, t) => sum + (t.downloadSpeed || 0), 0) / 1024
        ),
      },
      totalMembers: rooms.reduce((sum, r) => sum + r.memberCount, 0),
    };
  });

  // --- 1-Click Localhost Windows 11 In-Place App Updater (strict URL validation, live % progress, silent install & relaunch) ---
  function isValidTrustedUpdateUrl(raw: string): boolean {
    try {
      const u = new URL(raw);
      if (u.origin !== 'https://github.com') return false;
      if (u.search || u.hash || raw.includes('\\') || raw.includes('..') || /%2e/i.test(raw)) return false;
      return /^\/Kuranayami\/WLauncher\/releases\/download\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+\.exe$/i.test(u.pathname);
    } catch {
      return false;
    }
  }
  let appUpdateState: {
    status: 'idle' | 'downloading' | 'installing' | 'error';
    progress: number;
    downloadedMB: number;
    totalMB: number;
    message?: string;
  } = { status: 'idle', progress: 0, downloadedMB: 0, totalMB: 0 };

  app.get('/api/app/update-progress', async (req, reply) => {
    if (!isLocalHostRequest(req.ip, req.headers)) {
      return reply.code(403).send({ error: 'Localhost only.' });
    }
    return appUpdateState;
  });

  app.post('/api/app/install-update', async (req, reply) => {
    if (!isLocalHostRequest(req.ip, req.headers)) {
      return reply.code(403).send({ error: 'Only the local desktop app can install updates.' });
    }
    if (process.platform !== 'win32') {
      return reply.code(400).send({ error: 'In-app automatic installer is only supported on Windows 11.' });
    }
    const body = req.body as { url?: string };
    const url = String(body?.url || '').trim();
    if (!isValidTrustedUpdateUrl(url)) {
      return reply.code(400).send({ error: 'Invalid or untrusted update download URL.' });
    }
    if (appUpdateState.status === 'downloading' || appUpdateState.status === 'installing') {
      return appUpdateState;
    }

    appUpdateState = { status: 'downloading', progress: 1, downloadedMB: 0, totalMB: 0, message: 'Starting download...' };

    // Download & apply asynchronously while client polls /api/app/update-progress for live % updates
    void (async () => {
      const destExe = path.join(os.tmpdir(), 'WLauncher-update-setup.exe');
      const helperPs1 = path.join(os.tmpdir(), 'wlauncher-apply-update.ps1');
      let outStream: fs.WriteStream | null = null;
      try {
        try { fs.rmSync(destExe, { force: true }); } catch {}

        const res = await fetch(url, {
          redirect: 'follow',
          headers: { 'User-Agent': 'WLauncher-Updater/1.0.0' },
          signal: AbortSignal.timeout(180_000),
        });
        if (!res.ok || !res.body) {
          throw new Error(`GitHub download failed (HTTP ${res.status}).`);
        }

        const totalBytes = Number(res.headers.get('content-length') || 0);
        const totalMB = totalBytes > 0 ? Number((totalBytes / (1024 * 1024)).toFixed(1)) : 0;
        let receivedBytes = 0;
        outStream = fs.createWriteStream(destExe);
        let writeErr: Error | null = null;
        outStream.on('error', (e) => {
          writeErr = e;
        });
        const reader = res.body.getReader();

        while (true) {
          if (writeErr) throw writeErr;
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            const ok = outStream.write(Buffer.from(value));
            if (!ok) {
              await new Promise<void>((resolve, reject) => {
                outStream!.once('drain', resolve);
                outStream!.once('error', reject);
              });
            }
            receivedBytes += value.byteLength;
            const pct = totalBytes > 0 ? Math.min(99, Math.max(1, Math.round((receivedBytes / totalBytes) * 100))) : 50;
            appUpdateState = {
              status: 'downloading',
              progress: pct,
              downloadedMB: Number((receivedBytes / (1024 * 1024)).toFixed(1)),
              totalMB,
              message: totalMB > 0 ? `Downloading ${pct}% (${(receivedBytes / (1024 * 1024)).toFixed(1)} / ${totalMB} MB)` : `Downloading...`,
            };
          }
        }
        await new Promise<void>((resolve, reject) => {
          if (writeErr) return reject(writeErr);
          outStream!.on('finish', resolve);
          outStream!.on('error', reject);
          outStream!.end();
        });
        outStream = null;

        // Verify downloaded installer is a genuine PE executable (> 5 MB, starts with 'MZ')
        const stat = fs.statSync(destExe);
        if (stat.size < 5 * 1024 * 1024) {
          fs.rmSync(destExe, { force: true });
          throw new Error('Downloaded installer was incomplete. Please try again.');
        }
        const fd = fs.openSync(destExe, 'r');
        const magic = Buffer.alloc(2);
        fs.readSync(fd, magic, 0, 2, 0);
        fs.closeSync(fd);
        if (magic[0] !== 0x4d || magic[1] !== 0x5a) {
          fs.rmSync(destExe, { force: true });
          throw new Error('Downloaded file is not a valid Windows installer.');
        }

        appUpdateState = {
          status: 'installing',
          progress: 100,
          downloadedMB: Number((stat.size / (1024 * 1024)).toFixed(1)),
          totalMB: Number((stat.size / (1024 * 1024)).toFixed(1)),
          message: 'Installing update & restarting WLauncher...',
        };

        // Pass paths safely via PowerShell script parameters (zero cmd metacharacter injection & works for MSI/custom install paths!)
        const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
        const installedExe =
          process.env.WLAUNCHER_DESKTOP_EXE || path.join(localAppData, 'WLauncher', 'wlauncher-desktop.exe');
        const psScript = [
          'param([string]$SetupExe, [string]$AppExe, [int]$ServerPid)',
          'Start-Sleep -Seconds 1',
          'Get-Process -Name wlauncher-desktop -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue',
          'Stop-Process -Id $ServerPid -Force -ErrorAction SilentlyContinue',
          'Start-Sleep -Seconds 2',
          '$p = Start-Process -FilePath $SetupExe -ArgumentList "/S" -PassThru -Wait',
          'Start-Sleep -Seconds 1',
          'if (Test-Path $AppExe) { Start-Process -FilePath $AppExe }',
          'Remove-Item -LiteralPath $PSCommandPath -Force -ErrorAction SilentlyContinue',
        ].join('\r\n');
        fs.writeFileSync(helperPs1, psScript, 'utf-8');

        // Give client 600ms to read "Installing update & restarting..." before closing
        setTimeout(() => {
          tunnelManager.stop();
          hlsManager.destroy();
          torrentManager.destroy();
          const child = spawn(
            'powershell.exe',
            [
              '-NoProfile',
              '-ExecutionPolicy',
              'Bypass',
              '-WindowStyle',
              'Hidden',
              '-File',
              helperPs1,
              '-SetupExe',
              destExe,
              '-AppExe',
              installedExe,
              '-ServerPid',
              String(process.pid),
            ],
            {
              detached: true,
              stdio: 'ignore',
              windowsHide: true,
            }
          );
          child.unref();
          setTimeout(() => process.exit(0), 250);
        }, 600);
      } catch (err) {
        if (outStream) {
          try { outStream.destroy(); } catch {}
        }
        try { fs.rmSync(destExe, { force: true }); } catch {}
        appUpdateState = {
          status: 'error',
          progress: 0,
          downloadedMB: 0,
          totalMB: 0,
          message: (err as Error)?.message || 'Update failed. Please try again.',
        };
      }
    })();

    return appUpdateState;
  });

  app.get('/api/samples', async () => SAMPLE_MEDIA);

  app.get('/api/media/list', async (req) => {
    const local = isLocalHostRequest(req.ip, req.headers);
    return mediaManager.listRegisteredMedia().map((f) => ({
      id: f.id,
      title: f.title,
      mimeType: f.mimeType,
      sizeBytes: f.sizeBytes,
      ext: f.ext,
      ...(local ? { filePath: f.filePath } : {}),
    }));
  });

  // Host-only local filesystem browser (blocked for remote tunnel visitors)
  app.get('/api/host/browse', async (req, reply) => {
    if (!isLocalHostRequest(req.ip, req.headers)) {
      return reply.code(403).send({ error: 'Only the localhost host can browse local PC folders.' });
    }
    const query = req.query as { dir?: string };
    try {
      return mediaManager.listDirectory(query.dir);
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  app.post('/api/host/register-file', async (req, reply) => {
    if (!isLocalHostRequest(req.ip, req.headers)) {
      return reply.code(403).send({ error: 'Only the localhost host can register local files.' });
    }
    const body = req.body as { filePath?: string; addedBy?: string };
    if (!body?.filePath) {
      return reply.code(400).send({ error: 'filePath is required.' });
    }
    try {
      return mediaManager.registerLocalVideo(body.filePath, body.addedBy);
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  app.post('/api/host/register-subtitle', async (req, reply) => {
    if (!isLocalHostRequest(req.ip, req.headers)) {
      return reply.code(403).send({ error: 'Only the localhost host can register local subtitle files.' });
    }
    const body = req.body as { filePath?: string; label?: string };
    if (!body?.filePath) {
      return reply.code(400).send({ error: 'filePath is required.' });
    }
    try {
      return mediaManager.registerLocalSubtitle(body.filePath, body.label);
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  app.post('/api/media/upload', async (req, reply) => {
    if (!isLocalHostRequest(req.ip, req.headers)) {
      return reply.code(403).send({ error: 'Only the localhost host can upload video files to the host PC.' });
    }
    const file = await req.file();
    if (!file) {
      return reply.code(400).send({ error: 'No file uploaded.' });
    }
    const ext = path.extname(file.filename).toLowerCase();
    if (!ALLOWED_VIDEO_UPLOAD_EXTS.has(ext)) {
      file.file.resume();
      return reply.code(400).send({ error: 'Unsupported video file type.' });
    }
    const safeName = path.basename(file.filename).replace(/[^a-zA-Z0-9._ -]/g, '_');
    const targetPath = path.join(mediaManager.uploadDir, `${Date.now()}-${safeName}`);
    try {
      await pipeline(file.file, fs.createWriteStream(targetPath));
      if (file.file.truncated) {
        fs.rmSync(targetPath, { force: true });
        return reply.code(413).send({ error: 'Video file exceeds 4 GB limit.' });
      }
      return mediaManager.registerLocalVideo(targetPath, 'Upload');
    } catch (err) {
      fs.rmSync(targetPath, { force: true });
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  const uploadedSubFiles: string[] = [];
  let subUploadWindowStart = Date.now();
  let subUploadCountInWindow = 0;

  app.post('/api/subtitles/upload', async (req, reply) => {
    const now = Date.now();
    if (now - subUploadWindowStart > 60_000) {
      subUploadWindowStart = now;
      subUploadCountInWindow = 0;
    }
    if (!isLocalHostRequest(req.ip, req.headers) && subUploadCountInWindow >= 15) {
      return reply.code(429).send({ error: 'Too many subtitle uploads. Try again in a minute.' });
    }
    subUploadCountInWindow += 1;

    const file = await req.file({ limits: { fileSize: MAX_SUBTITLE_UPLOAD_BYTES } });
    if (!file) {
      return reply.code(400).send({ error: 'No subtitle uploaded.' });
    }
    const ext = path.extname(file.filename).toLowerCase();
    if (!ALLOWED_SUB_UPLOAD_EXTS.has(ext)) {
      file.file.resume();
      return reply.code(400).send({ error: 'Only .vtt, .srt, .ass, and .ssa subtitle files are allowed.' });
    }
    const safeName = path.basename(file.filename).replace(/[^a-zA-Z0-9._ -]/g, '_');
    const targetPath = path.join(mediaManager.uploadDir, `${Date.now()}-${safeName}`);
    try {
      await pipeline(file.file, fs.createWriteStream(targetPath));
      if (file.file.truncated) {
        fs.rmSync(targetPath, { force: true });
        return reply.code(413).send({ error: 'Subtitle file exceeds 5 MB limit.' });
      }
      uploadedSubFiles.push(targetPath);
      while (uploadedSubFiles.length > 50) {
        const old = uploadedSubFiles.shift();
        if (old) {
          try { fs.rmSync(old, { force: true }); } catch {}
        }
      }
      return mediaManager.registerLocalSubtitle(targetPath, safeName);
    } catch (err) {
      fs.rmSync(targetPath, { force: true });
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  app.get('/api/media/:id/stream', (req, reply) => {
    const { id } = req.params as { id: string };
    mediaManager.streamMedia(req, reply, id);
  });

  app.get('/api/subtitles/:id', (req, reply) => {
    const { id } = req.params as { id: string };
    mediaManager.serveSubtitle(req, reply, id);
  });

  app.get('/api/media/:id/embedded-sub/:streamIndex', async (req, reply) => {
    const { id, streamIndex } = req.params as { id: string; streamIndex: string };
    await mediaManager.serveEmbeddedSubtitle(req, reply, id, Number(streamIndex));
  });

  // --- Phase 2: Seanime-Style Catalog (AniList + TMDB) & Watchlist API ---

  app.get('/api/host/config', async (req) => {
    const cfg = catalogManager.getConfigSummary();
    if (!isLocalHostRequest(req.ip, req.headers)) {
      return { hasTmdbApiKey: cfg.hasTmdbApiKey, downloadDir: '' };
    }
    return cfg;
  });

  app.post('/api/host/config', async (req, reply) => {
    if (!isLocalHostRequest(req.ip, req.headers)) {
      return reply.code(403).send({ error: 'Only the localhost host can update host settings.' });
    }
    const body = req.body as { tmdbApiKey?: string | null; downloadDir?: string };
    // Validate & create downloadDir BEFORE persisting config.json so an invalid path can never brick startup!
    if (body?.downloadDir && typeof body.downloadDir === 'string' && body.downloadDir.trim()) {
      const candidate = path.resolve(body.downloadDir.trim());
      try {
        if (fs.existsSync(candidate) && !fs.statSync(candidate).isDirectory()) {
          return reply.code(400).send({ error: 'Download path must be a folder, not a file.' });
        }
        fs.mkdirSync(candidate, { recursive: true });
      } catch (err) {
        return reply.code(400).send({ error: `Cannot use download directory: ${(err as Error).message}` });
      }
    }
    const updated = catalogManager.updateConfig(body ?? {});
    torrentManager.setDownloadDir(updated.downloadDir);
    return updated;
  });

  app.get('/api/catalog/anime', async (req, reply) => {
    const query = req.query as { category?: string; q?: string; page?: string };
    const page = Math.max(1, Number(query.page || 1) || 1);
    try {
      if (query.category === 'tagalog-dub' || query.category === 'english-dub') {
        return await catalogManager.getSourceVerifiedDubCatalog(
          providerManager,
          query.category,
          query.q || '',
          page
        );
      }
      if (query.q && query.q.trim()) {
        return await catalogManager.searchAnime(query.q, page);
      }
      const cat =
        query.category === 'airing' || query.category === 'movies' || query.category === 'top'
          ? query.category
          : 'trending';
      return await catalogManager.getAnimeCatalog(cat, page);
    } catch (err) {
      return reply.code(502).send({ error: (err as Error).message, items: [], page, hasNextPage: false });
    }
  });

  app.get('/api/catalog/tmdb', async (req, reply) => {
    const query = req.query as { type?: string; q?: string; page?: string };
    const type = query.type === 'tv' ? 'tv' : 'movie';
    const page = Math.max(1, Number(query.page || 1) || 1);
    try {
      return await catalogManager.getTmdbCatalog(type, query.q, page);
    } catch (err) {
      return reply.code(502).send({ error: (err as Error).message, needsApiKey: false, items: [] });
    }
  });

  app.get('/api/watchlist', async () => catalogManager.listWatchlist());

  app.post('/api/watchlist', async (req, reply) => {
    if (!isLocalHostRequest(req.ip, req.headers)) {
      return reply.code(403).send({ error: 'Only the localhost host can modify the shared watchlist.' });
    }
    const body = req.body as {
      item?: any;
      status?: 'watching' | 'plan' | 'completed';
      watchedEpisodes?: number;
    };
    if (!body?.item?.id || typeof body.item.id !== 'string' || typeof body.item.title !== 'string') {
      return reply.code(400).send({ error: 'Valid catalog item required.' });
    }
    const existingList = catalogManager.listWatchlist();
    const isExisting = existingList.some((w) => w.item.id === body.item.id);
    if (!isExisting && existingList.length >= 500) {
      return reply.code(400).send({ error: 'Watchlist limit reached (500 items).' });
    }
    return catalogManager.upsertWatchlist(body.item, body.status ?? 'watching', body.watchedEpisodes ?? 0);
  });

  app.delete('/api/watchlist/:id', async (req, reply) => {
    if (!isLocalHostRequest(req.ip, req.headers)) {
      return reply.code(403).send({ error: 'Only the localhost host can remove watchlist entries.' });
    }
    const { id } = req.params as { id: string };
    return { removed: catalogManager.removeWatchlist(id) };
  });

  // --- Torrent Browser & Indexer Providers API ---

  app.get('/api/providers', async (req) => {
    const local = isLocalHostRequest(req.ip, req.headers);
    return providerManager.listProviders().map((p) => (local ? p : { ...p, url: undefined }));
  });

  app.post('/api/providers', async (req, reply) => {
    if (!isLocalHostRequest(req.ip, req.headers)) {
      return reply.code(403).send({ error: 'Only the localhost host can manage torrent providers.' });
    }
    const body = req.body as {
      name?: string;
      type?: 'torznab' | 'rss';
      url?: string;
      apiKey?: string;
      description?: string;
    };
    try {
      return providerManager.addProvider({
        name: body?.name || '',
        type: body?.type === 'torznab' ? 'torznab' : 'rss',
        url: body?.url || '',
        apiKey: body?.apiKey,
        description: body?.description,
      });
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  app.patch('/api/providers/:id', async (req, reply) => {
    if (!isLocalHostRequest(req.ip, req.headers)) {
      return reply.code(403).send({ error: 'Only the localhost host can toggle torrent providers.' });
    }
    const { id } = req.params as { id: string };
    const body = req.body as { enabled?: boolean };
    const updated = providerManager.toggleProvider(id, Boolean(body?.enabled));
    if (!updated) return reply.code(404).send({ error: 'Provider not found.' });
    return updated;
  });

  app.post('/api/providers/toggle-all', async (req, reply) => {
    if (!isLocalHostRequest(req.ip, req.headers)) {
      return reply.code(403).send({ error: 'Only the localhost host can toggle torrent providers.' });
    }
    const body = req.body as { enabled?: boolean };
    return providerManager.setAllEnabled(Boolean(body?.enabled));
  });

  app.delete('/api/providers/:id', async (req, reply) => {
    if (!isLocalHostRequest(req.ip, req.headers)) {
      return reply.code(403).send({ error: 'Only the localhost host can remove torrent providers.' });
    }
    const { id } = req.params as { id: string };
    return { removed: providerManager.removeProvider(id) };
  });

  app.get('/api/providers/bridge-status', async (req) => {
    if (!isLocalHostRequest(req.ip, req.headers)) {
      return { prowlarrRunning: false, jackettRunning: false };
    }
    return providerManager.detectLocalBridgeApps();
  });

  app.post('/api/providers/sync-bridge', async (req, reply) => {
    if (!isLocalHostRequest(req.ip, req.headers)) {
      return reply.code(403).send({ error: 'Only the localhost host can sync Prowlarr or Jackett.' });
    }
    const body = req.body as { app?: 'prowlarr' | 'jackett'; url?: string; apiKey?: string };
    try {
      if (body?.app === 'jackett') {
        return await providerManager.syncFromJackett(body.url || 'http://localhost:9117', body.apiKey || '');
      }
      return await providerManager.syncFromProwlarr(body?.url || 'http://localhost:9696', body?.apiKey || '');
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  app.get('/api/torrents/search', async (req, reply) => {
    if (!isLocalHostRequest(req.ip, req.headers)) {
      return reply.code(403).send({ error: 'Only the localhost host can search torrent indexers.' });
    }
    const query = req.query as { q?: string; providerId?: string };
    return providerManager.searchAll(query.q || '', query.providerId || undefined);
  });

  app.post('/api/torrents/add-batch', async (req, reply) => {
    if (!isLocalHostRequest(req.ip, req.headers)) {
      return reply.code(403).send({ error: 'Only the localhost host can add torrents.' });
    }
    const body = req.body as { sources?: string[] };
    const sources = Array.isArray(body?.sources) ? body.sources.slice(0, 15) : [];
    const added: any[] = [];
    const failed: Array<{ source: string; error: string }> = [];

    for (const src of sources) {
      try {
        const info = await torrentManager.addTorrent(src);
        added.push(info);
      } catch (err) {
        failed.push({ source: src, error: (err as Error).message });
      }
    }
    return { added, failed };
  });

  // --- Phase 2: Sequential Magnet / Torrent Streaming Engine API ---

  app.get('/api/torrents', async () => torrentManager.listTorrents());

  app.post('/api/torrents/add', async (req, reply) => {
    if (!isLocalHostRequest(req.ip, req.headers)) {
      return reply.code(403).send({ error: 'Only the localhost host can add torrents.' });
    }
    try {
      if (req.isMultipart()) {
        const file = await req.file({ limits: { fileSize: 10 * 1024 * 1024 } });
        if (!file) return reply.code(400).send({ error: 'No .torrent file uploaded.' });
        const buf = await file.toBuffer();
        if (file.file.truncated) {
          return reply.code(413).send({ error: '.torrent file exceeds 10 MB limit.' });
        }
        return await torrentManager.addTorrent(buf);
      }
      const body = req.body as { magnet?: string };
      if (!body?.magnet) {
        return reply.code(400).send({ error: 'Magnet URI is required.' });
      }
      return await torrentManager.addTorrent(body.magnet);
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  app.post('/api/torrents/:infoHash/media', async (req, reply) => {
    const { infoHash } = req.params as { infoHash: string };
    const body = req.body as { fileIndex?: number; addedBy?: string };
    try {
      return await torrentManager.buildMediaItem(infoHash, Number(body?.fileIndex ?? 0), body?.addedBy || 'Host');
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  app.delete('/api/torrents/:infoHash', async (req, reply) => {
    if (!isLocalHostRequest(req.ip, req.headers)) {
      return reply.code(403).send({ error: 'Only the localhost host can remove torrents.' });
    }
    const { infoHash } = req.params as { infoHash: string };
    const query = req.query as { deleteFiles?: string };
    // Release any open HLS FFmpeg file handles on Windows before deleting torrent files
    hlsManager.destroyBySourcePrefix(`torrent:${infoHash.toLowerCase()}:`);
    const removed = await torrentManager.removeTorrent(infoHash, query.deleteFiles === '1');
    return { removed };
  });

  app.get('/api/torrents/:infoHash/files/:fileIndex/stream', async (req, reply) => {
    const { infoHash, fileIndex } = req.params as { infoHash: string; fileIndex: string };
    await torrentManager.streamFile(req, reply, infoHash, Number(fileIndex));
  });

  app.get('/api/torrents/:infoHash/files/:fileIndex/meta', async (req) => {
    const { infoHash, fileIndex } = req.params as { infoHash: string; fileIndex: string };
    return await torrentManager.probeFileMeta(infoHash, Number(fileIndex), 6000);
  });

  app.get('/api/torrents/:infoHash/files/:fileIndex/subtitle', async (req, reply) => {
    const { infoHash, fileIndex } = req.params as { infoHash: string; fileIndex: string };
    await torrentManager.serveSubtitleFile(req, reply, infoHash, Number(fileIndex));
  });

  app.get('/api/torrents/:infoHash/files/:fileIndex/embedded-sub/:streamIndex', async (req, reply) => {
    const { infoHash, fileIndex, streamIndex } = req.params as {
      infoHash: string;
      fileIndex: string;
      streamIndex: string;
    };
    await torrentManager.serveEmbeddedSubtitle(req, reply, infoHash, Number(fileIndex), Number(streamIndex));
  });

  // --- Shared ABR VOD HLS Streaming API (Multi-tier 1080p High / 1080p Crisp / 720p Smooth + 64MB RAM LRU cache) ---

  app.get('/api/hls/local/:id/master.m3u8', async (req, reply) => {
    const { id } = req.params as { id: string };
    const query = req.query as { audio?: string };
    const audioIdx = query.audio !== undefined && /^\d+$/.test(query.audio) ? Number(query.audio) : null;
    const warmQuality = isRemoteTunnelRequest(req) ? '1080' : '1080-high';
    const desc = mediaManager.getHlsSourceDescriptor(id, audioIdx, warmQuality);
    if (!desc) {
      return reply.code(404).send({ error: 'Local media not found' });
    }
    const audioQs = audioIdx !== null ? `audio=${audioIdx}` : '';
    hlsManager.serveMasterPlaylist(reply, `/api/hls/local/${encodeURIComponent(id)}`, audioQs, desc);
  });

  app.get('/api/hls/torrent/:infoHash/:fileIndex/master.m3u8', async (req, reply) => {
    const { infoHash, fileIndex } = req.params as { infoHash: string; fileIndex: string };
    const query = req.query as { audio?: string };
    const audioIdx = query.audio !== undefined && /^\d+$/.test(query.audio) ? Number(query.audio) : null;
    const warmQuality = isRemoteTunnelRequest(req) ? '1080' : '1080-high';
    const desc = await torrentManager.getHlsSourceDescriptor(infoHash, Number(fileIndex), audioIdx, warmQuality);
    if (!desc) {
      return reply.code(404).send({ error: 'Torrent file not found' });
    }
    const audioQs = audioIdx !== null ? `audio=${audioIdx}` : '';
    hlsManager.serveMasterPlaylist(
      reply,
      `/api/hls/torrent/${encodeURIComponent(infoHash)}/${Number(fileIndex)}`,
      audioQs,
      desc
    );
  });

  app.get('/api/hls/local/:id/index.m3u8', async (req, reply) => {
    const { id } = req.params as { id: string };
    const query = req.query as { audio?: string; quality?: string };
    const audioIdx = query.audio !== undefined && /^\d+$/.test(query.audio) ? Number(query.audio) : null;
    const desc = mediaManager.getHlsSourceDescriptor(id, audioIdx, parseHlsQuality(query.quality));
    if (!desc) {
      return reply.code(404).send({ error: 'Local media not found' });
    }
    hlsManager.servePlaylist(reply, desc);
  });

  app.get('/api/hls/torrent/:infoHash/:fileIndex/index.m3u8', async (req, reply) => {
    const { infoHash, fileIndex } = req.params as { infoHash: string; fileIndex: string };
    const query = req.query as { audio?: string; quality?: string };
    const audioIdx = query.audio !== undefined && /^\d+$/.test(query.audio) ? Number(query.audio) : null;
    const desc = await torrentManager.getHlsSourceDescriptor(
      infoHash,
      Number(fileIndex),
      audioIdx,
      parseHlsQuality(query.quality)
    );
    if (!desc) {
      return reply.code(404).send({ error: 'Torrent file not found' });
    }
    hlsManager.servePlaylist(reply, desc);
  });

  app.get('/api/hls/seg/:sessionId/:segName', async (req, reply) => {
    const { sessionId, segName } = req.params as { sessionId: string; segName: string };
    await hlsManager.serveSegment(req, reply, sessionId, segName);
  });

  // --- Tunnel / Share Link API ---

  app.get('/api/tunnel/status', async (req) => {
    const query = req.query as { room?: string };
    return tunnelManager.getStatus(query?.room?.trim() || undefined);
  });

  app.post('/api/tunnel/start', async (req, reply) => {
    if (!isLocalHostRequest(req.ip, req.headers)) {
      return reply.code(403).send({ error: 'Only the host can start the public tunnel.' });
    }
    return tunnelManager.startCloudflared();
  });

  app.post('/api/tunnel/start-backup', async (req, reply) => {
    if (!isLocalHostRequest(req.ip, req.headers)) {
      return reply.code(403).send({ error: 'Only the host can start the backup tunnel.' });
    }
    return tunnelManager.startReliableBackup();
  });

  app.post('/api/tunnel/stop', async (req, reply) => {
    if (!isLocalHostRequest(req.ip, req.headers)) {
      return reply.code(403).send({ error: 'Only the host can stop the public tunnel.' });
    }
    tunnelManager.stop();
    return tunnelManager.getStatus();
  });

  app.post('/api/tunnel/custom', async (req, reply) => {
    if (!isLocalHostRequest(req.ip, req.headers)) {
      return reply.code(403).send({ error: 'Only the host can configure a custom share URL.' });
    }
    const body = req.body as { url?: string | null };
    return tunnelManager.setCustomUrl(body?.url ?? null);
  });

  // --- WebRTC STUN / Optional Custom TURN Relay Config ---
  const ICE_CONFIG_PATH = path.join(DATA_DIR, 'ice.json');
  const DEFAULT_STUN_SERVERS: Array<{ urls: string | string[]; username?: string; credential?: string }> = [
    { urls: 'stun:stun.cloudflare.com:3478' },
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
  ];

  const loadCustomTurnServers = (): Array<{ urls: string | string[]; username?: string; credential?: string }> => {
    try {
      if (process.env.WLAUNCHER_ICE_SERVERS) {
        const parsed = JSON.parse(process.env.WLAUNCHER_ICE_SERVERS);
        if (Array.isArray(parsed)) return parsed;
      }
      if (fs.existsSync(ICE_CONFIG_PATH)) {
        const parsed = JSON.parse(fs.readFileSync(ICE_CONFIG_PATH, 'utf-8'));
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {
      // ignore invalid config
    }
    return [];
  };

  app.get('/api/webrtc/ice', async () => {
    const custom = loadCustomTurnServers();
    return {
      iceServers: [...DEFAULT_STUN_SERVERS, ...custom],
      hasTurn: custom.some((s) => {
        const list = Array.isArray(s.urls) ? s.urls : [s.urls];
        return list.some((u) => /^turns?:/i.test(String(u)));
      }),
    };
  });

  app.post('/api/host/ice', async (req, reply) => {
    if (!isLocalHostRequest(req.ip, req.headers)) {
      return reply.code(403).send({ error: 'Only the localhost host can configure TURN relay settings.' });
    }
    const body = req.body as { urls?: string; username?: string; credential?: string; clear?: boolean };
    if (body?.clear || !body?.urls?.trim()) {
      fs.rmSync(ICE_CONFIG_PATH, { force: true });
      return { iceServers: DEFAULT_STUN_SERVERS, hasTurn: false };
    }
    const urls = body.urls
      .split(/[\n,]+/)
      .map((u) => u.trim())
      .filter((u) => /^(turns?|stun):/i.test(u));
    if (urls.length === 0) {
      return reply.code(400).send({ error: 'Enter a valid turn:, turns:, or stun: URL.' });
    }
    const entry: { urls: string[]; username?: string; credential?: string } = { urls };
    if (body.username?.trim()) entry.username = body.username.trim();
    if (body.credential?.trim()) entry.credential = body.credential.trim();
    fs.writeFileSync(ICE_CONFIG_PATH, JSON.stringify([entry], null, 2), 'utf-8');
    return {
      iceServers: [...DEFAULT_STUN_SERVERS, entry],
      hasTurn: urls.some((u) => /^turns?:/i.test(u)),
    };
  });

  // --- 1-Click Tailscale Auto-Setup & Status API (Localhost Only) ---

  app.get('/api/tailscale/status', async (req, reply) => {
    if (!isLocalHostRequest(req.ip, req.headers)) {
      return reply.code(403).send({ error: 'Only the local desktop host can inspect Tailscale status.' });
    }
    const query = req.query as { refresh?: string };
    return tailscaleManager.getStatus(query.refresh === '1');
  });

  app.post('/api/tailscale/install', async (req, reply) => {
    if (!isLocalHostRequest(req.ip, req.headers)) {
      return reply.code(403).send({ error: 'Only the local desktop host can install Tailscale.' });
    }
    return tailscaleManager.install();
  });

  app.post('/api/tailscale/connect', async (req, reply) => {
    if (!isLocalHostRequest(req.ip, req.headers)) {
      return reply.code(403).send({ error: 'Only the local desktop host can start Tailscale sign-in.' });
    }
    return tailscaleManager.connect();
  });

  // --- Built-in Prowlarr Auto-Downloader & In-App Source Store API (Localhost Only) ---

  app.get('/api/prowlarr/status', async (req, reply) => {
    if (!isLocalHostRequest(req.ip, req.headers)) {
      return reply.code(403).send({ error: 'Only the local desktop host can inspect Prowlarr.' });
    }
    return prowlarrManager.getStatus();
  });

  app.post('/api/prowlarr/install', async (req, reply) => {
    if (!isLocalHostRequest(req.ip, req.headers)) {
      return reply.code(403).send({ error: 'Only the local desktop host can install Prowlarr.' });
    }
    void prowlarrManager.ensureReadyInBackground((apiKey) => {
      void providerManager.syncFromProwlarr(prowlarrManager.getUrl(), apiKey).catch(() => {});
    });
    return prowlarrManager.getStatus();
  });

  app.get('/api/prowlarr/catalog', async (req, reply) => {
    if (!isLocalHostRequest(req.ip, req.headers)) {
      return reply.code(403).send({ error: 'Only the local desktop host can browse Prowlarr sources.' });
    }
    const query = req.query as { q?: string; privacy?: string };
    try {
      return await prowlarrManager.browseCatalog(query.q || '', query.privacy || 'public');
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  app.post('/api/prowlarr/install-indexer', async (req, reply) => {
    if (!isLocalHostRequest(req.ip, req.headers)) {
      return reply.code(403).send({ error: 'Only the local desktop host can install Prowlarr sources.' });
    }
    const body = req.body as { definitionName?: string };
    if (!body?.definitionName?.trim()) {
      return reply.code(400).send({ error: 'definitionName is required.' });
    }
    try {
      const installed = await prowlarrManager.installIndexer(body.definitionName.trim());
      const apiKey = prowlarrManager.getApiKey();
      let providers = providerManager.listProviders();
      if (apiKey) {
        const synced = await providerManager.syncFromProwlarr(prowlarrManager.getUrl(), apiKey);
        providers = synced.providers;
      }
      return { ok: true, indexer: installed, providers };
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  app.delete('/api/prowlarr/indexer/:id', async (req, reply) => {
    if (!isLocalHostRequest(req.ip, req.headers)) {
      return reply.code(403).send({ error: 'Only the local desktop host can remove Prowlarr sources.' });
    }
    const { id } = req.params as { id: string };
    const numId = Number(id);
    if (!Number.isInteger(numId) || numId <= 0) {
      return reply.code(400).send({ error: 'Invalid indexer id.' });
    }
    try {
      await prowlarrManager.removeIndexer(numId);
      providerManager.removeProvider(`prowlarr-${numId}`);
      return { ok: true, providers: providerManager.listProviders() };
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  app.post('/api/prowlarr/sync', async (req, reply) => {
    if (!isLocalHostRequest(req.ip, req.headers)) {
      return reply.code(403).send({ error: 'Only the local desktop host can sync Prowlarr sources.' });
    }
    const apiKey = prowlarrManager.getApiKey();
    if (!apiKey) {
      return reply.code(400).send({ error: 'Prowlarr API key not ready yet. Wait for Prowlarr to finish starting.' });
    }
    try {
      return await providerManager.syncFromProwlarr(prowlarrManager.getUrl(), apiKey);
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  // --- Serve built Web SPA on the same single port when built (with fast gzip for remote website visitors) ---

  if (fs.existsSync(WEB_DIST_DIR)) {
    const gzipCache = new Map<string, Buffer>();
    const MIME_BY_EXT: Record<string, string> = {
      '.js': 'application/javascript; charset=utf-8',
      '.mjs': 'application/javascript; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
      '.html': 'text/html; charset=utf-8',
      '.svg': 'image/svg+xml',
      '.json': 'application/json; charset=utf-8',
    };

    const sendGzippedStatic = (
      req: { headers: Record<string, string | string[] | undefined> },
      reply: any,
      relPath: string,
      isImmutableAsset: boolean
    ) => {
      const normalized = path.normalize(relPath).replace(/^(\.\.(\/|\\|$))+/, '');
      const absPath = path.resolve(WEB_DIST_DIR, normalized);
      if (
        !absPath.startsWith(path.resolve(WEB_DIST_DIR)) ||
        !fs.existsSync(absPath) ||
        fs.statSync(absPath).isDirectory()
      ) {
        return null;
      }
      const ext = path.extname(absPath).toLowerCase();
      const mime = MIME_BY_EXT[ext];
      const acceptEnc = String(req.headers['accept-encoding'] || '');
      if (!mime || !/\bgzip\b/i.test(acceptEnc)) {
        return null;
      }
      let gz = gzipCache.get(absPath);
      if (!gz) {
        gz = zlib.gzipSync(fs.readFileSync(absPath), { level: 6 });
        if (gzipCache.size < 64) gzipCache.set(absPath, gz);
      }
      reply
        .header('Content-Type', mime)
        .header('Content-Encoding', 'gzip')
        .header('Vary', 'Accept-Encoding')
        .header('Cache-Control', isImmutableAsset ? 'public, max-age=31536000, immutable' : 'no-cache');
      return reply.send(gz);
    };

    app.get('/assets/*', (req, reply) => {
      const rawUrl = (req.url || '').split('?')[0].replace(/^\/+/, '');
      const handled = sendGzippedStatic(req, reply, rawUrl, true);
      if (handled) return handled;
      return reply.sendFile(rawUrl);
    });

    await app.register(fastifyStatic, {
      root: WEB_DIST_DIR,
      prefix: '/',
      wildcard: false,
      cacheControl: false,
      setHeaders: (res, filePath) => {
        if (/[/\\]assets[/\\]/.test(filePath)) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        } else {
          res.setHeader('Cache-Control', 'no-cache');
        }
      },
    });

    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/') || req.url.startsWith('/socket.io')) {
        return reply.code(404).send({ error: 'Not found' });
      }
      const handled = sendGzippedStatic(req, reply, 'index.html', false);
      if (handled) return handled;
      return reply.sendFile('index.html');
    });
  }

  // --- Socket.IO Real-Time Sync, Chat & WebRTC Signaling ---

  const io = new SocketIOServer<ClientToServerEvents, ServerToClientEvents>(app.server, {
    serveClient: false, // Prevents ESM bundle ReferenceError (__dirname) on /socket.io/socket.io.js!
    cors: { origin: true, credentials: true },
    pingTimeout: 60000,
    pingInterval: 20000,
  });

  const broadcastRoomSummaries = () => {
    io.emit('rooms:updated', roomManager.listSummaries());
  };

  io.on('connection', (socket) => {
    const isLocalClient = isLocalHostRequest(
      socket.handshake.address,
      socket.handshake.headers as Record<string, string | string[] | undefined>
    );

    socket.on('clock:ping', (clientSentMs, cb) => {
      if (typeof cb === 'function') cb(Date.now(), Number(clientSentMs) || 0);
    });

    socket.on('rooms:list', (cb) => {
      if (typeof cb === 'function') cb(roomManager.listSummaries());
    });

    socket.on('room:create', (req, cb) => {
      const ack = typeof cb === 'function' ? cb : () => {};
      if (!req || typeof req !== 'object' || typeof req.name !== 'string') {
        ack({ ok: false, error: 'Invalid room create request.' });
        return;
      }
      const res = roomManager.createRoom(req, socket.id);
      if (res.ok) broadcastRoomSummaries();
      ack(res);
    });

    socket.on('room:delete', (roomId, cb) => {
      const ack = typeof cb === 'function' ? cb : () => {};
      if (typeof roomId !== 'string' || !roomId) {
        ack({ ok: false, error: 'Invalid room ID.' });
        return;
      }
      const res = roomManager.deleteRoom(socket.id, roomId, isLocalClient);
      if (!res.ok) {
        ack({ ok: false, error: res.error });
        return;
      }
      io.to(roomId).emit('room:deleted', { roomId, fallbackRoomId: res.fallbackRoomId });
      for (const sid of res.affectedSocketIds ?? []) {
        io.sockets.sockets.get(sid)?.leave(roomId);
      }
      broadcastRoomSummaries();
      ack({ ok: true });
    });

    socket.on('profile:update', (req, cb) => {
      const ack = typeof cb === 'function' ? cb : () => {};
      if (!req || typeof req !== 'object' || typeof req.name !== 'string') {
        ack({ ok: false, error: 'Invalid profile update.' });
        return;
      }
      const res = roomManager.updateMemberProfile(socket.id, req.name, req.avatarColor, req.avatarUrl);
      if (!res.ok) {
        ack({ ok: false, error: res.error });
        return;
      }
      if (res.roomId && res.members) {
        io.to(res.roomId).emit('room:members', res.members);
        if (res.systemMessage) {
          io.to(res.roomId).emit('chat:message', res.systemMessage);
        }
      }
      ack({ ok: true, name: res.name, avatarColor: res.avatarColor, avatarUrl: res.avatarUrl });
    });

    socket.on('room:join', (req, cb) => {
      const ack = typeof cb === 'function' ? cb : () => {};
      if (!req || typeof req !== 'object' || typeof req.roomId !== 'string' || typeof req.name !== 'string') {
        ack({ ok: false, error: 'Invalid join request.' });
        return;
      }
      const prevRoomId = roomManager.getRoomIdForSocket(socket.id);
      const result = roomManager.joinRoom(
        socket.id,
        req.roomId,
        req.name,
        req.avatarColor,
        req.passcode,
        isLocalClient,
        req.avatarUrl
      );

      if (!result.ok || !result.room) {
        ack({ ok: false, error: result.error });
        return;
      }

      if (prevRoomId && prevRoomId !== req.roomId) {
        socket.leave(prevRoomId);
        io.to(prevRoomId).emit('webrtc:peer-left', { peerId: socket.id });
        const prevState = roomManager.getRoomState(prevRoomId);
        if (prevState) {
          io.to(prevRoomId).emit('room:members', prevState.members);
        }
      }

      socket.join(req.roomId);
      io.to(req.roomId).emit('room:members', result.room.members);
      if (result.systemMessage) {
        io.to(req.roomId).emit('chat:message', result.systemMessage);
      }
      broadcastRoomSummaries();

      ack({
        ok: true,
        selfId: socket.id,
        room: result.room,
        serverTimeMs: Date.now(),
      });
    });

    socket.on('room:leave', () => {
      const left = roomManager.leaveRoom(socket.id);
      if (left.roomId) {
        socket.leave(left.roomId);
      }
      if (left.roomId && left.members) {
        io.to(left.roomId).emit('room:members', left.members);
        if (left.playback) {
          io.to(left.roomId).emit('playback:sync', left.playback, Date.now());
        }
        if (left.wasInCall) {
          io.to(left.roomId).emit('webrtc:peer-left', { peerId: socket.id });
        }
        if (left.systemMessage) {
          io.to(left.roomId).emit('chat:message', left.systemMessage);
        }
        broadcastRoomSummaries();
      }
    });

    socket.on('room:settings', (req) => {
      if (!req || typeof req !== 'object' || typeof req.roomId !== 'string') return;
      const updated = roomManager.updateSettings(socket.id, req);
      if (updated) {
        io.to(req.roomId).emit('room:state', updated, Date.now());
        broadcastRoomSummaries();
      }
    });

    socket.on('playback:command', (cmd) => {
      if (!cmd || typeof cmd !== 'object' || typeof cmd.roomId !== 'string') return;
      const res = roomManager.handlePlaybackCommand(socket.id, cmd);
      if (res.error) {
        socket.emit('room:error', res.error);
        return;
      }
      if (res.members) {
        io.to(cmd.roomId).emit('room:members', res.members);
      }
      if (res.playback) {
        io.to(cmd.roomId).emit('playback:sync', res.playback, Date.now());
      }
    });

    socket.on('playback:buffering', (payload) => {
      if (!payload || typeof payload !== 'object' || typeof payload.roomId !== 'string') return;
      const { roomId, isBuffering, bufferProgress, readyToPlay } = payload;
      const res = roomManager.setBuffering(socket.id, roomId, Boolean(isBuffering), bufferProgress, readyToPlay);
      if (res.members) {
        io.to(roomId).emit('room:members', res.members);
      }
      if (res.playback) {
        io.to(roomId).emit('playback:sync', res.playback, Date.now());
      }
    });

    socket.on('media:set', (payload) => {
      if (!payload || typeof payload !== 'object' || typeof payload.roomId !== 'string' || !payload.media) return;
      const { roomId, media } = payload;
      if (roomManager.getRoomIdForSocket(socket.id) !== roomId) return;
      if (!isSafeStreamOrSubUrl(media?.streamUrl)) {
        socket.emit('room:error', 'Invalid stream URL scheme.');
        return;
      }
      const sanitizedMedia = { ...media, filePath: undefined };
      const res = roomManager.setMedia(socket.id, roomId, sanitizedMedia);
      if (res.error) {
        socket.emit('room:error', res.error);
        return;
      }
      io.to(roomId).emit('media:updated', {
        currentMedia: res.currentMedia ?? null,
        queue: res.queue ?? [],
      });
      if (res.members) {
        io.to(roomId).emit('room:members', res.members);
      }
      if (res.playback) {
        io.to(roomId).emit('playback:sync', res.playback, Date.now());
      }
      if (res.systemMessage) {
        io.to(roomId).emit('chat:message', res.systemMessage);
      }
      broadcastRoomSummaries();
    });

    socket.on('media:queue:add', (payload) => {
      if (!payload || typeof payload !== 'object' || typeof payload.roomId !== 'string' || !payload.media) return;
      const { roomId, media } = payload;
      if (roomManager.getRoomIdForSocket(socket.id) !== roomId) return;
      if (!isSafeStreamOrSubUrl(media?.streamUrl)) {
        socket.emit('room:error', 'Invalid stream URL scheme.');
        return;
      }
      const sanitizedMedia = { ...media, filePath: undefined };
      const res = roomManager.addToQueue(socket.id, roomId, sanitizedMedia);
      if (res.error) {
        socket.emit('room:error', res.error);
        return;
      }
      io.to(roomId).emit('media:updated', {
        currentMedia: res.currentMedia ?? null,
        queue: res.queue ?? [],
      });
      if (res.members) {
        io.to(roomId).emit('room:members', res.members);
      }
      if (res.playback) {
        io.to(roomId).emit('playback:sync', res.playback, Date.now());
      }
      broadcastRoomSummaries();
    });

    socket.on('media:queue:remove', (payload) => {
      if (!payload || typeof payload !== 'object' || typeof payload.roomId !== 'string' || typeof payload.mediaId !== 'string') return;
      const { roomId, mediaId } = payload;
      if (roomManager.getRoomIdForSocket(socket.id) !== roomId) return;
      const res = roomManager.removeFromQueue(socket.id, roomId, mediaId);
      if (res.queue !== undefined) {
        io.to(roomId).emit('media:updated', {
          currentMedia: res.currentMedia ?? null,
          queue: res.queue,
        });
      }
    });

    socket.on('media:queue:next', (payload) => {
      if (!payload || typeof payload !== 'object' || typeof payload.roomId !== 'string') return;
      const { roomId, expectedMediaId } = payload;
      if (roomManager.getRoomIdForSocket(socket.id) !== roomId) return;
      const res = roomManager.playNextInQueue(socket.id, roomId, expectedMediaId);
      if (res.queue !== undefined) {
        io.to(roomId).emit('media:updated', {
          currentMedia: res.currentMedia ?? null,
          queue: res.queue,
        });
        if (res.members) {
          io.to(roomId).emit('room:members', res.members);
        }
        if (res.playback) {
          io.to(roomId).emit('playback:sync', res.playback, Date.now());
        }
        if (res.systemMessage) {
          io.to(roomId).emit('chat:message', res.systemMessage);
        }
        broadcastRoomSummaries();
      }
    });

    socket.on('media:subtitle:add', (payload) => {
      if (!payload || typeof payload !== 'object' || typeof payload.roomId !== 'string' || !payload.subtitle) return;
      const { roomId, subtitle } = payload;
      if (roomManager.getRoomIdForSocket(socket.id) !== roomId) return;
      if (!isSafeStreamOrSubUrl(subtitle?.url)) {
        socket.emit('room:error', 'Invalid subtitle URL.');
        return;
      }
      const res = roomManager.addSubtitle(socket.id, roomId, subtitle);
      if (res.currentMedia !== undefined) {
        io.to(roomId).emit('media:updated', {
          currentMedia: res.currentMedia,
          queue: res.queue ?? [],
        });
      }
    });

    socket.on('chat:send', (payload) => {
      if (!payload || typeof payload !== 'object' || typeof payload.roomId !== 'string' || typeof payload.text !== 'string') return;
      const { roomId, text, videoTimeSec } = payload;
      if (roomManager.getRoomIdForSocket(socket.id) !== roomId) return;
      const msg = roomManager.addChatMessage(socket.id, roomId, text, videoTimeSec);
      if (msg) {
        io.to(roomId).emit('chat:message', msg);
      }
    });

    socket.on('reaction:send', (payload) => {
      if (!payload || typeof payload !== 'object' || typeof payload.roomId !== 'string' || typeof payload.emoji !== 'string') return;
      const { roomId, emoji } = payload;
      if (roomManager.getRoomIdForSocket(socket.id) !== roomId) return;
      const reaction = roomManager.createReaction(socket.id, roomId, emoji);
      if (reaction) {
        io.to(roomId).emit('reaction:burst', reaction);
      }
    });

    socket.on('call:state', (state) => {
      if (!state || typeof state !== 'object' || typeof state.roomId !== 'string') return;
      if (roomManager.getRoomIdForSocket(socket.id) !== state.roomId) return;
      const res = roomManager.updateCallState(socket.id, state);
      if (res.members) {
        io.to(state.roomId).emit('room:members', res.members);
        if (res.leftCall) {
          io.to(state.roomId).emit('webrtc:peer-left', { peerId: socket.id });
        }
        broadcastRoomSummaries();
      }
    });

    // WebRTC P2P Mesh Signaling (strictly isolated to peers in the exact same room!)
    const isSameRoomPeer = (targetPeerId: string): boolean => {
      if (!targetPeerId || targetPeerId === socket.id) return false;
      const myRoom = roomManager.getRoomIdForSocket(socket.id);
      const targetRoom = roomManager.getRoomIdForSocket(targetPeerId);
      return Boolean(myRoom && myRoom === targetRoom);
    };

    socket.on('webrtc:offer', (payload) => {
      if (!payload || typeof payload !== 'object' || typeof payload.targetPeerId !== 'string') return;
      if (!isSameRoomPeer(payload.targetPeerId)) return;
      io.to(payload.targetPeerId).emit('webrtc:offer', { fromPeerId: socket.id, sdp: payload.sdp });
    });

    socket.on('webrtc:answer', (payload) => {
      if (!payload || typeof payload !== 'object' || typeof payload.targetPeerId !== 'string') return;
      if (!isSameRoomPeer(payload.targetPeerId)) return;
      io.to(payload.targetPeerId).emit('webrtc:answer', { fromPeerId: socket.id, sdp: payload.sdp });
    });

    socket.on('webrtc:ice', (payload) => {
      if (!payload || typeof payload !== 'object' || typeof payload.targetPeerId !== 'string') return;
      if (!isSameRoomPeer(payload.targetPeerId)) return;
      io.to(payload.targetPeerId).emit('webrtc:ice', { fromPeerId: socket.id, candidate: payload.candidate });
    });

    socket.on('disconnect', () => {
      const left = roomManager.leaveRoom(socket.id);
      if (left.roomId && left.members) {
        io.to(left.roomId).emit('room:members', left.members);
        if (left.playback) {
          io.to(left.roomId).emit('playback:sync', left.playback, Date.now());
        }
        io.to(left.roomId).emit('webrtc:peer-left', { peerId: socket.id });
        if (left.systemMessage) {
          io.to(left.roomId).emit('chat:message', left.systemMessage);
        }
        broadcastRoomSummaries();
      }
    });
  });

  const shutdown = () => {
    tunnelManager.stop();
    prowlarrManager.stop();
    hlsManager.destroy();
    torrentManager.destroy();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  await app.listen({ port: PORT, host: '0.0.0.0' });
  console.log(`\n🎬 WLauncher Localhost Server running at http://localhost:${PORT}`);
  console.log(`   FFmpeg: ${mediaManager.ffmpegPath ? 'Available (MKV remux/transcode enabled)' : 'Not detected'}`);
  console.log(`   Cloudflared: ${tunnelManager.isCloudflaredAvailable() ? 'Available (1-click public link ready)' : 'Install via winget install Cloudflare.cloudflared'}\n`);
}

main().catch((err) => {
  console.error('Failed to start WLauncher server:', err);
  process.exit(1);
});
