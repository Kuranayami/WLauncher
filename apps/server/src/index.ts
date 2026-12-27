import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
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
import { MediaManager, SAMPLE_MEDIA } from './mediaManager.js';
import { TunnelManager } from './tunnelManager.js';
import { CatalogManager } from './catalogManager.js';
import { TorrentManager } from './torrentManager.js';
import { ProviderManager } from './providerManager.js';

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

function isLocalHostRequest(ip: string, headers: Record<string, string | string[] | undefined>): boolean {
  // If request arrived through a reverse proxy / tunnel (Cloudflare, ngrok, etc.), treat as remote
  if (headers['cf-connecting-ip'] || headers['x-forwarded-for'] || headers['x-real-ip']) {
    return false;
  }
  return isLoopbackAddress(ip);
}

async function main() {
  const app = Fastify({ logger: false });
  await app.register(cors, { origin: true, credentials: true });
  await app.register(multipart, {
    limits: {
      fileSize: 4 * 1024 * 1024 * 1024, // 4GB max local upload
    },
  });

  const roomManager = new RoomManager();
  const mediaManager = new MediaManager(DATA_DIR);
  const tunnelManager = new TunnelManager(PORT);
  const catalogManager = new CatalogManager(DATA_DIR);
  const torrentManager = new TorrentManager(
    catalogManager.getConfigSummary().downloadDir,
    mediaManager.ffmpegPath
  );
  const providerManager = new ProviderManager(DATA_DIR);

  // --- REST API ---

  app.get('/api/info', async (req) => {
    const info: ServerInfo = {
      appName: 'WLauncher',
      version: '0.1.0',
      port: PORT,
      ffmpegAvailable: Boolean(mediaManager.ffmpegPath),
      cloudflaredAvailable: tunnelManager.isCloudflaredAvailable(),
      hostIsLocalRequest: isLocalHostRequest(req.ip, req.headers),
    };
    return info;
  });

  app.get('/api/samples', async () => SAMPLE_MEDIA);

  app.get('/api/media/list', async () => mediaManager.listRegisteredMedia());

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
    const file = await req.file();
    if (!file) {
      return reply.code(400).send({ error: 'No file uploaded.' });
    }
    const safeName = file.filename.replace(/[^a-zA-Z0-9._ -]/g, '_');
    const targetPath = path.join(mediaManager.uploadDir, `${Date.now()}-${safeName}`);
    await pipeline(file.file, fs.createWriteStream(targetPath));
    const media = mediaManager.registerLocalVideo(targetPath, 'Upload');
    return media;
  });

  app.post('/api/subtitles/upload', async (req, reply) => {
    const file = await req.file();
    if (!file) {
      return reply.code(400).send({ error: 'No subtitle uploaded.' });
    }
    const safeName = file.filename.replace(/[^a-zA-Z0-9._ -]/g, '_');
    const targetPath = path.join(mediaManager.uploadDir, `${Date.now()}-${safeName}`);
    await pipeline(file.file, fs.createWriteStream(targetPath));
    return mediaManager.registerLocalSubtitle(targetPath, file.filename);
  });

  app.get('/api/media/:id/stream', (req, reply) => {
    const { id } = req.params as { id: string };
    mediaManager.streamMedia(req, reply, id);
  });

  app.get('/api/subtitles/:id', (req, reply) => {
    const { id } = req.params as { id: string };
    mediaManager.serveSubtitle(req, reply, id);
  });

  app.get('/api/media/:id/embedded-sub/:streamIndex', (req, reply) => {
    const { id, streamIndex } = req.params as { id: string; streamIndex: string };
    mediaManager.serveEmbeddedSubtitle(reply, id, Number(streamIndex));
  });

  // --- Phase 2: Seanime-Style Catalog (AniList + TMDB) & Watchlist API ---

  app.get('/api/host/config', async () => catalogManager.getConfigSummary());

  app.post('/api/host/config', async (req, reply) => {
    if (!isLocalHostRequest(req.ip, req.headers)) {
      return reply.code(403).send({ error: 'Only the localhost host can update host settings.' });
    }
    const body = req.body as { tmdbApiKey?: string | null; downloadDir?: string };
    const updated = catalogManager.updateConfig(body ?? {});
    torrentManager.setDownloadDir(updated.downloadDir);
    return updated;
  });

  app.get('/api/catalog/anime', async (req, reply) => {
    const query = req.query as { category?: string; q?: string; page?: string };
    const page = Math.max(1, Number(query.page || 1) || 1);
    try {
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
    const body = req.body as {
      item?: any;
      status?: 'watching' | 'plan' | 'completed';
      watchedEpisodes?: number;
    };
    if (!body?.item?.id) {
      return reply.code(400).send({ error: 'Valid catalog item required.' });
    }
    return catalogManager.upsertWatchlist(body.item, body.status ?? 'watching', body.watchedEpisodes ?? 0);
  });

  app.delete('/api/watchlist/:id', async (req) => {
    const { id } = req.params as { id: string };
    return { removed: catalogManager.removeWatchlist(decodeURIComponent(id)) };
  });

  // --- Torrent Browser & Indexer Providers API ---

  app.get('/api/providers', async () => providerManager.listProviders());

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

  app.get('/api/providers/bridge-status', async () => providerManager.detectLocalBridgeApps());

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

  app.get('/api/torrents/search', async (req) => {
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
        const file = await req.file();
        if (!file) return reply.code(400).send({ error: 'No .torrent file uploaded.' });
        const buf = await file.toBuffer();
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
    const removed = await torrentManager.removeTorrent(infoHash, query.deleteFiles === '1');
    return { removed };
  });

  app.get('/api/torrents/:infoHash/files/:fileIndex/stream', async (req, reply) => {
    const { infoHash, fileIndex } = req.params as { infoHash: string; fileIndex: string };
    await torrentManager.streamFile(req, reply, infoHash, Number(fileIndex));
  });

  app.get('/api/torrents/:infoHash/files/:fileIndex/subtitle', async (req, reply) => {
    const { infoHash, fileIndex } = req.params as { infoHash: string; fileIndex: string };
    await torrentManager.serveSubtitleFile(req, reply, infoHash, Number(fileIndex));
  });

  // --- Tunnel / Share Link API ---

  app.get('/api/tunnel/status', async () => tunnelManager.getStatus());

  app.post('/api/tunnel/start', async (req, reply) => {
    if (!isLocalHostRequest(req.ip, req.headers)) {
      return reply.code(403).send({ error: 'Only the host can start the public tunnel.' });
    }
    return tunnelManager.startCloudflared();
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

  // --- Serve built Web SPA on the same single port when built ---

  if (fs.existsSync(WEB_DIST_DIR)) {
    await app.register(fastifyStatic, {
      root: WEB_DIST_DIR,
      prefix: '/',
      wildcard: false,
    });

    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/') || req.url.startsWith('/socket.io')) {
        return reply.code(404).send({ error: 'Not found' });
      }
      return reply.sendFile('index.html');
    });
  }

  // --- Socket.IO Real-Time Sync, Chat & WebRTC Signaling ---

  const io = new SocketIOServer<ClientToServerEvents, ServerToClientEvents>(app.server, {
    cors: { origin: true, credentials: true },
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
      cb(Date.now(), clientSentMs);
    });

    socket.on('rooms:list', (cb) => {
      cb(roomManager.listSummaries());
    });

    socket.on('room:create', (req, cb) => {
      const res = roomManager.createRoom(req);
      if (res.ok) broadcastRoomSummaries();
      cb(res);
    });

    socket.on('room:join', (req, cb) => {
      const prevRoomId = roomManager.getRoomIdForSocket(socket.id);
      const result = roomManager.joinRoom(
        socket.id,
        req.roomId,
        req.name,
        req.avatarColor,
        req.passcode,
        isLocalClient
      );

      if (!result.ok || !result.room) {
        cb({ ok: false, error: result.error });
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

      cb({
        ok: true,
        selfId: socket.id,
        room: result.room,
        serverTimeMs: Date.now(),
      });
    });

    socket.on('room:leave', (roomId) => {
      const left = roomManager.leaveRoom(socket.id);
      socket.leave(roomId);
      if (left.roomId && left.members) {
        io.to(left.roomId).emit('room:members', left.members);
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
      const updated = roomManager.updateSettings(socket.id, req);
      if (updated) {
        io.to(req.roomId).emit('room:state', updated, Date.now());
        broadcastRoomSummaries();
      }
    });

    socket.on('playback:command', (cmd) => {
      const res = roomManager.handlePlaybackCommand(socket.id, cmd);
      if (res.error) {
        socket.emit('room:error', res.error);
        return;
      }
      if (res.playback) {
        io.to(cmd.roomId).emit('playback:sync', res.playback, Date.now());
      }
    });

    socket.on('playback:buffering', ({ roomId, isBuffering, bufferProgress, readyToPlay }) => {
      const res = roomManager.setBuffering(socket.id, roomId, isBuffering, bufferProgress, readyToPlay);
      if (res.members) {
        io.to(roomId).emit('room:members', res.members);
      }
      if (res.playback) {
        io.to(roomId).emit('playback:sync', res.playback, Date.now());
      }
    });

    socket.on('media:set', ({ roomId, media }) => {
      const res = roomManager.setMedia(socket.id, roomId, media);
      if (res.error) {
        socket.emit('room:error', res.error);
        return;
      }
      io.to(roomId).emit('media:updated', {
        currentMedia: res.currentMedia ?? null,
        queue: res.queue ?? [],
      });
      if (res.playback) {
        io.to(roomId).emit('playback:sync', res.playback, Date.now());
      }
      if (res.systemMessage) {
        io.to(roomId).emit('chat:message', res.systemMessage);
      }
      broadcastRoomSummaries();
    });

    socket.on('media:queue:add', ({ roomId, media }) => {
      const res = roomManager.addToQueue(socket.id, roomId, media);
      if (res.error) {
        socket.emit('room:error', res.error);
        return;
      }
      io.to(roomId).emit('media:updated', {
        currentMedia: res.currentMedia ?? null,
        queue: res.queue ?? [],
      });
      if (res.playback) {
        io.to(roomId).emit('playback:sync', res.playback, Date.now());
      }
      broadcastRoomSummaries();
    });

    socket.on('media:queue:remove', ({ roomId, mediaId }) => {
      const res = roomManager.removeFromQueue(socket.id, roomId, mediaId);
      if (res.queue !== undefined) {
        io.to(roomId).emit('media:updated', {
          currentMedia: res.currentMedia ?? null,
          queue: res.queue,
        });
      }
    });

    socket.on('media:queue:next', ({ roomId }) => {
      const res = roomManager.playNextInQueue(socket.id, roomId);
      if (res.queue !== undefined) {
        io.to(roomId).emit('media:updated', {
          currentMedia: res.currentMedia ?? null,
          queue: res.queue,
        });
        if (res.playback) {
          io.to(roomId).emit('playback:sync', res.playback, Date.now());
        }
        if (res.systemMessage) {
          io.to(roomId).emit('chat:message', res.systemMessage);
        }
        broadcastRoomSummaries();
      }
    });

    socket.on('media:subtitle:add', ({ roomId, subtitle }) => {
      const res = roomManager.addSubtitle(socket.id, roomId, subtitle);
      if (res.currentMedia !== undefined) {
        io.to(roomId).emit('media:updated', {
          currentMedia: res.currentMedia,
          queue: res.queue ?? [],
        });
      }
    });

    socket.on('chat:send', ({ roomId, text, videoTimeSec }) => {
      const msg = roomManager.addChatMessage(socket.id, roomId, text, videoTimeSec);
      if (msg) {
        io.to(roomId).emit('chat:message', msg);
      }
    });

    socket.on('reaction:send', ({ roomId, emoji }) => {
      const reaction = roomManager.createReaction(socket.id, roomId, emoji);
      if (reaction) {
        io.to(roomId).emit('reaction:burst', reaction);
      }
    });

    socket.on('call:state', (state) => {
      const res = roomManager.updateCallState(socket.id, state);
      if (res.members) {
        io.to(state.roomId).emit('room:members', res.members);
        if (res.leftCall) {
          io.to(state.roomId).emit('webrtc:peer-left', { peerId: socket.id });
        }
        broadcastRoomSummaries();
      }
    });

    // WebRTC P2P Mesh Signaling
    socket.on('webrtc:offer', ({ targetPeerId, sdp }) => {
      io.to(targetPeerId).emit('webrtc:offer', { fromPeerId: socket.id, sdp });
    });

    socket.on('webrtc:answer', ({ targetPeerId, sdp }) => {
      io.to(targetPeerId).emit('webrtc:answer', { fromPeerId: socket.id, sdp });
    });

    socket.on('webrtc:ice', ({ targetPeerId, candidate }) => {
      io.to(targetPeerId).emit('webrtc:ice', { fromPeerId: socket.id, candidate });
    });

    socket.on('disconnect', () => {
      const left = roomManager.leaveRoom(socket.id);
      if (left.roomId && left.members) {
        io.to(left.roomId).emit('room:members', left.members);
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
