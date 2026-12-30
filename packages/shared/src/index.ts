export type MediaSourceType = 'local' | 'url' | 'sample' | 'torrent';

export type CatalogProvider = 'anilist' | 'tmdb' | 'cinemeta';
export type CatalogMediaType = 'anime' | 'movie' | 'tv';

export interface CatalogItem {
  id: string;
  externalId: string;
  provider: CatalogProvider;
  mediaType: CatalogMediaType;
  title: string;
  nativeTitle?: string;
  coverImage: string;
  bannerImage?: string;
  description?: string;
  episodes?: number | null;
  durationMin?: number | null;
  score?: number | null;
  year?: number | null;
  status?: string;
  format?: string;
  genres: string[];
  nextAiringEpisode?: {
    episode: number;
    airingAt: number;
  } | null;
}

export interface WatchlistEntry {
  item: CatalogItem;
  status: 'watching' | 'plan' | 'completed';
  watchedEpisodes: number;
  updatedAt: number;
}

export interface TorrentFileInfo {
  index: number;
  name: string;
  path: string;
  length: number;
  downloaded: number;
  progress: number;
  isVideo: boolean;
  isSubtitle: boolean;
}

export interface TorrentInfo {
  infoHash: string;
  name: string;
  magnetURI: string;
  progress: number;
  downloadSpeed: number;
  uploadSpeed: number;
  numPeers: number;
  downloaded: number;
  length: number;
  timeRemaining: number;
  ready: boolean;
  paused: boolean;
  files: TorrentFileInfo[];
}

export interface HostConfigSummary {
  hasTmdbApiKey: boolean;
  downloadDir: string;
}

// --- Torrent Browser & Indexer Providers (Torznab / RSS / Open Media) ---

export type TorrentProviderType = 'torznab' | 'rss' | 'archive-open';

export interface TorrentProvider {
  id: string;
  name: string;
  type: TorrentProviderType;
  enabled: boolean;
  builtIn?: boolean;
  url?: string;
  hasApiKey?: boolean;
  description?: string;
}

export type TorrentAudioTag = 'dual' | 'dub' | 'tagalog' | 'sub' | 'other';

export interface ParsedEpisodeMeta {
  season?: number;
  episode?: number;
  episodeEnd?: number;
  isBatch: boolean;
  cleanShowName: string;
}

export interface TorrentSearchResult {
  id: string;
  providerId: string;
  providerName: string;
  title: string;
  magnetOrUrl: string;
  sizeBytes?: number;
  seeders?: number;
  leechers?: number;
  publishedAt?: string;
  quality?: '4K' | '1080p' | '720p' | '480p' | 'Batch' | 'Other';
  audioTag?: TorrentAudioTag;
  season?: number;
  episode?: number;
  episodeEnd?: number;
  category?: string;
  infoUrl?: string;
}

export interface TorrentSearchResponse {
  query: string;
  results: TorrentSearchResult[];
  providerErrors: Array<{ providerId: string; providerName: string; error: string }>;
}

export interface SubtitleTrack {
  id: string;
  label: string;
  language?: string;
  format: 'vtt' | 'srt' | 'ass';
  url: string;
}

export interface AudioTrack {
  index: number;
  label: string;
  language?: string;
  kind: 'sub' | 'dub' | 'tagalog' | 'other';
  isDefault?: boolean;
}

export interface MediaItem {
  id: string;
  title: string;
  subtitle?: string;
  sourceType: MediaSourceType;
  streamUrl: string;
  filePath?: string;
  mimeType?: string;
  durationSec?: number;
  thumbnailUrl?: string;
  subtitles: SubtitleTrack[];
  audioTracks?: AudioTrack[];
  addedBy: string;
  addedAt: number;
}

export type PlaybackStatus = 'paused' | 'playing';

export interface PlaybackState {
  mediaId: string | null;
  status: PlaybackStatus;
  positionSec: number;
  playbackRate: number;
  updatedAtMs: number;
  updatedBy: string;
}

export interface RoomMember {
  id: string;
  name: string;
  avatarColor: string;
  avatarUrl?: string;
  isHost: boolean;
  joinedAt: number;
  inCall: boolean;
  audioMuted: boolean;
  videoEnabled: boolean;
  screenSharing: boolean;
  isBuffering: boolean;
  bufferProgress?: number;
  readyToPlay?: boolean;
}

export interface ChatMessage {
  id: string;
  roomId: string;
  senderId: string;
  senderName: string;
  avatarColor: string;
  avatarUrl?: string;
  text: string;
  timestampMs: number;
  videoTimeSec?: number;
  isSystem?: boolean;
}

export interface ReactionEvent {
  id: string;
  roomId: string;
  senderId: string;
  senderName: string;
  emoji: string;
  timestampMs: number;
}

export interface RoomSummary {
  id: string;
  name: string;
  description?: string;
  hasPasscode: boolean;
  memberCount: number;
  inCallCount: number;
  nowPlayingTitle?: string;
}

export interface RoomState {
  id: string;
  name: string;
  description?: string;
  hasPasscode: boolean;
  hostOnlyControl: boolean;
  waitForBuffering: boolean;
  members: RoomMember[];
  currentMedia: MediaItem | null;
  queue: MediaItem[];
  playback: PlaybackState;
  messages: ChatMessage[];
}

export interface TunnelStatus {
  localUrl: string;
  lanUrls: string[];
  publicUrl: string | null;
  provider: 'cloudflared' | 'serveo' | 'localhost-run' | 'custom' | 'none';
  running: boolean;
  cloudflaredInstalled: boolean;
  error?: string;
  dnsWarning?: string;
  qrDataUrl?: string;
}

export interface TailscaleStatus {
  installed: boolean;
  running: boolean;
  loggedIn: boolean;
  state: 'not-installed' | 'installing' | 'stopped' | 'needs-login' | 'connected' | 'error';
  ip: string | null;
  dnsName: string | null;
  directUrl: string | null;
  authUrl: string | null;
  shareAdminUrl: string;
  message?: string;
}

export interface ProwlarrStatus {
  installed: boolean;
  running: boolean;
  state: 'not-installed' | 'downloading' | 'extracting' | 'starting' | 'ready' | 'error';
  progress: number;
  hasApiKey: boolean;
  installedCount: number;
  url: string;
  message?: string;
}

export interface ProwlarrCatalogEntry {
  definitionName: string;
  name: string;
  description: string;
  language: string;
  privacy: 'public' | 'semi-private' | 'private' | string;
  infoLink?: string;
  installedId?: number;
  enabled?: boolean;
}

export interface ServerInfo {
  appName: string;
  version: string;
  port: number;
  ffmpegAvailable: boolean;
  cloudflaredAvailable: boolean;
  hostIsLocalRequest: boolean;
}

// --- WebRTC Signaling Payloads ---

export interface SignalOfferPayload {
  roomId: string;
  targetPeerId: string;
  sdp: RTCSessionDescriptionInit;
}

export interface SignalAnswerPayload {
  roomId: string;
  targetPeerId: string;
  sdp: RTCSessionDescriptionInit;
}

export interface SignalIcePayload {
  roomId: string;
  targetPeerId: string;
  candidate: RTCIceCandidateInit;
}

// Minimal WebRTC types so Node server doesn't need DOM lib for typechecking
export interface RTCSessionDescriptionInit {
  type: 'offer' | 'answer' | 'pranswer' | 'rollback';
  sdp?: string;
}

export interface RTCIceCandidateInit {
  candidate?: string;
  sdpMid?: string | null;
  sdpMLineIndex?: number | null;
  usernameFragment?: string | null;
}

// --- Sync Helpers ---

/**
 * Computes the authoritative playback position right now given the last
 * server snapshot and an optional estimated clock offset (serverMs - clientMs).
 */
export function computeExpectedPositionSec(
  playback: PlaybackState,
  nowClientMs: number = Date.now(),
  serverClockOffsetMs: number = 0
): number {
  if (playback.status !== 'playing') {
    return Math.max(0, playback.positionSec);
  }
  const estimatedServerNowMs = nowClientMs + serverClockOffsetMs;
  const elapsedSec = Math.max(0, (estimatedServerNowMs - playback.updatedAtMs) / 1000);
  return Math.max(0, playback.positionSec + elapsedSec * playback.playbackRate);
}

export interface DriftCorrection {
  action: 'none' | 'rate' | 'seek';
  driftSec: number;
  targetPositionSec: number;
  suggestedRate: number;
}

/**
 * Computes gentle drift correction:
 * - |drift| < 0.18s -> none
 * - 0.18s <= |drift| <= 1.2s -> slight playbackRate adjustment (0.95x / 1.05x)
 * - |drift| > 1.2s -> hard seek
 */
export function calculateDriftCorrection(
  localPositionSec: number,
  expectedPositionSec: number,
  baseRate: number = 1
): DriftCorrection {
  const driftSec = localPositionSec - expectedPositionSec;
  const absDrift = Math.abs(driftSec);

  if (absDrift < 0.18) {
    return {
      action: 'none',
      driftSec,
      targetPositionSec: expectedPositionSec,
      suggestedRate: baseRate,
    };
  }

  if (absDrift <= 1.2) {
    const adjustment = driftSec > 0 ? -0.05 : 0.05;
    return {
      action: 'rate',
      driftSec,
      targetPositionSec: expectedPositionSec,
      suggestedRate: Math.max(0.5, Math.min(2, Number((baseRate + adjustment).toFixed(2)))),
    };
  }

  return {
    action: 'seek',
    driftSec,
    targetPositionSec: expectedPositionSec,
    suggestedRate: baseRate,
  };
}

export function formatTimeSec(totalSec: number): string {
  if (!Number.isFinite(totalSec) || totalSec < 0) return '00:00';
  const rounded = Math.floor(totalSec);
  const hours = Math.floor(rounded / 3600);
  const minutes = Math.floor((rounded % 3600) / 60);
  const seconds = rounded % 60;
  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

// --- Socket.IO Typed Events ---

export interface JoinRoomRequest {
  roomId: string;
  name: string;
  avatarColor?: string;
  avatarUrl?: string;
  passcode?: string;
}

export interface JoinRoomResponse {
  ok: boolean;
  error?: string;
  selfId?: string;
  room?: RoomState;
  serverTimeMs?: number;
}

export interface CreateRoomRequest {
  name: string;
  description?: string;
  passcode?: string;
}

export interface PlaybackCommand {
  roomId: string;
  action: 'play' | 'pause' | 'seek' | 'rate';
  positionSec: number;
  playbackRate?: number;
}

export interface CallStateUpdate {
  roomId: string;
  inCall: boolean;
  audioMuted: boolean;
  videoEnabled: boolean;
  screenSharing: boolean;
}

export interface ClientToServerEvents {
  'clock:ping': (clientSentMs: number, cb: (serverNowMs: number, clientSentMs: number) => void) => void;
  'rooms:list': (cb: (rooms: RoomSummary[]) => void) => void;
  'room:create': (req: CreateRoomRequest, cb: (res: { ok: boolean; room?: RoomSummary; error?: string }) => void) => void;
  'room:delete': (roomId: string, cb: (res: { ok: boolean; error?: string }) => void) => void;
  'room:join': (req: JoinRoomRequest, cb: (res: JoinRoomResponse) => void) => void;
  'room:leave': (roomId: string) => void;
  'profile:update': (
    req: { name: string; avatarColor?: string; avatarUrl?: string | null },
    cb: (res: { ok: boolean; error?: string; name?: string; avatarColor?: string; avatarUrl?: string }) => void
  ) => void;
  'room:settings': (req: { roomId: string; hostOnlyControl?: boolean; waitForBuffering?: boolean; passcode?: string | null }) => void;
  'playback:command': (cmd: PlaybackCommand) => void;
  'playback:buffering': (req: { roomId: string; isBuffering: boolean; bufferProgress?: number; readyToPlay?: boolean }) => void;
  'media:set': (req: { roomId: string; media: MediaItem }) => void;
  'media:queue:add': (req: { roomId: string; media: MediaItem }) => void;
  'media:queue:remove': (req: { roomId: string; mediaId: string }) => void;
  'media:queue:next': (req: { roomId: string; expectedMediaId?: string }) => void;
  'media:subtitle:add': (req: { roomId: string; subtitle: SubtitleTrack }) => void;
  'chat:send': (req: { roomId: string; text: string; videoTimeSec?: number }) => void;
  'reaction:send': (req: { roomId: string; emoji: string }) => void;
  'call:state': (state: CallStateUpdate) => void;
  'webrtc:offer': (payload: SignalOfferPayload) => void;
  'webrtc:answer': (payload: SignalAnswerPayload) => void;
  'webrtc:ice': (payload: SignalIcePayload) => void;
}

export interface ServerToClientEvents {
  'rooms:updated': (rooms: RoomSummary[]) => void;
  'room:deleted': (payload: { roomId: string; fallbackRoomId?: string }) => void;
  'room:state': (room: RoomState, serverTimeMs: number) => void;
  'room:members': (members: RoomMember[]) => void;
  'playback:sync': (playback: PlaybackState, serverTimeMs: number) => void;
  'media:updated': (payload: { currentMedia: MediaItem | null; queue: MediaItem[] }) => void;
  'chat:message': (message: ChatMessage) => void;
  'reaction:burst': (reaction: ReactionEvent) => void;
  'webrtc:offer': (payload: { fromPeerId: string; sdp: RTCSessionDescriptionInit }) => void;
  'webrtc:answer': (payload: { fromPeerId: string; sdp: RTCSessionDescriptionInit }) => void;
  'webrtc:ice': (payload: { fromPeerId: string; candidate: RTCIceCandidateInit }) => void;
  'webrtc:peer-left': (payload: { peerId: string }) => void;
  'room:error': (message: string) => void;
}

// --- Season & Episode Title Parser (Anime & TV Torrents / Files) ---

export function parseEpisodeMeta(rawTitle: string): ParsedEpisodeMeta {
  const withoutExt = rawTitle.replace(/\.(mkv|mp4|webm|avi|mov|m4v|ts|ogv)$/i, '');
  const normalized = withoutExt.replace(/[._]/g, ' ').replace(/\s+/g, ' ').trim();

  let season: number | undefined;
  let episode: number | undefined;
  let episodeEnd: number | undefined;
  let isBatch = /\b(batch|complete|full\s*series)\b/i.test(normalized);

  // 1. S01E01-E12 or S01E01-12 or S01E09
  const sxeRange = normalized.match(/\bS(\d{1,2})\s*E(\d{1,4})\s*[-~]\s*E?(\d{1,4})\b/i);
  const sxe = normalized.match(/\bS(\d{1,2})\s*E(\d{1,4})(?:v\d)?\b/i);
  const xNotation = normalized.match(/\b(\d{1,2})x(\d{1,4})\b/i);

  if (sxeRange) {
    season = Number(sxeRange[1]);
    episode = Number(sxeRange[2]);
    episodeEnd = Number(sxeRange[3]);
    isBatch = true;
  } else if (sxe) {
    season = Number(sxe[1]);
    episode = Number(sxe[2]);
  } else if (xNotation) {
    season = Number(xNotation[1]);
    episode = Number(xNotation[2]);
  }

  // 2. Standalone Season if not yet found (S02, Season 2, 2nd Season)
  if (season === undefined) {
    const sMatch =
      normalized.match(/\bSeason\s*(\d{1,2})\b/i) ||
      normalized.match(/\b(\d{1,2})(?:st|nd|rd|th)\s+Season\b/i) ||
      normalized.match(/\bS(\d{1,2})\b(?!\d)/i);
    if (sMatch) {
      season = Number(sMatch[1]);
    }
  }

  // 3. Batch range without SxxExx: (01-12), [01~24], EP 01-12, S01-S03
  if (episode === undefined) {
    const epRange =
      normalized.match(/\b(?:EP?|Episode)\s*(\d{1,4})\s*[-~]\s*(?:EP?)?(\d{1,4})\b/i) ||
      normalized.match(/[\s([\-](\d{2,3})\s*[-~]\s*(\d{2,3})(?=[\s)\]]|$)/);
    if (epRange) {
      const a = Number(epRange[1]);
      const b = Number(epRange[2]);
      if (b > a && a <= 2000 && b <= 2000 && !(a >= 1950 && a <= 2099)) {
        episode = a;
        episodeEnd = b;
        isBatch = true;
      }
    }
  }

  // 4. Standalone Episode: EP 09, Episode 9, - 09 (anime fansub format)
  if (episode === undefined) {
    const epExplicit = normalized.match(/\b(?:EP|Ep\.?|Episode)\s*(\d{1,4})(?:v\d)?\b/i);
    if (epExplicit) {
      episode = Number(epExplicit[1]);
    } else {
      // Fansub dash style: "[Group] Show Name - 09 [1080p]" or "Show Name - 12 (1080p)"
      const dashEp = normalized.match(/\s-\s(\d{1,4})(?:v\d)?(?=\s*(?:\[|\(|$|\d{3,4}p|WEB|BD|HEVC|x264|x265|AAC|FLAC|END))/i);
      if (dashEp) {
        const n = Number(dashEp[1]);
        if (!(n >= 1950 && n <= 2099) && n !== 480 && n !== 720 && n !== 1080 && n !== 2160) {
          episode = n;
        }
      }
    }
  }

  // Extract clean show name (strip leading [Group], SxxExx, year, resolution, codecs)
  let cleanShowName = withoutExt
    .replace(/^\[[^\]]+\]\s*/g, '')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/[._]/g, ' ');

  // Cut at the earliest marker (S01E09, Season 2, 1080p, year 20xx, - 09, Episode 9)
  const cutPatterns = [
    /\bS\d{1,2}\s*E\d{1,4}\b/i,
    /\bS\d{1,2}\b/i,
    /\bSeason\s*\d{1,2}\b/i,
    /\b\d{1,2}(?:st|nd|rd|th)\s+Season\b/i,
    /\b(?:EP|Episode)\s*\d{1,4}\b/i,
    /\s-\s\d{1,4}(?:v\d)?\b/i,
    /\b(19|20)\d{2}\b/,
    /\b(2160p|1080p|720p|480p|4k|uhd|web-?dl|webrip|bluray|bdrip|dual|multi|hevc|x264|x265|h264|h265|10bit|batch|complete)\b/i,
  ];
  let cutIdx = cleanShowName.length;
  for (const re of cutPatterns) {
    const m = cleanShowName.match(re);
    if (m && m.index !== undefined && m.index > 1 && m.index < cutIdx) {
      cutIdx = m.index;
    }
  }
  cleanShowName = cleanShowName
    .slice(0, cutIdx)
    .replace(/[-–—:|]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleanShowName) cleanShowName = normalized.slice(0, 48);

  return { season, episode, episodeEnd, isBatch, cleanShowName };
}

export function formatSeasonEpisode(meta: Pick<ParsedEpisodeMeta, 'season' | 'episode' | 'episodeEnd' | 'isBatch'>): string | null {
  const s = meta.season !== undefined ? `S${String(meta.season).padStart(2, '0')}` : null;
  const e =
    meta.episode !== undefined
      ? meta.episodeEnd !== undefined
        ? `EP ${String(meta.episode).padStart(2, '0')}-${String(meta.episodeEnd).padStart(2, '0')}`
        : `EP ${String(meta.episode).padStart(2, '0')}`
      : null;

  if (s && e) return `${s} · ${e}`;
  if (s && meta.isBatch) return `${s} Batch`;
  if (s) return s;
  if (e) return e;
  if (meta.isBatch) return 'Batch';
  return null;
}
