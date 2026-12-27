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

export type TorrentAudioTag = 'dual' | 'dub' | 'sub' | 'other';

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
  kind: 'sub' | 'dub' | 'other';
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
  provider: 'cloudflared' | 'custom' | 'none';
  running: boolean;
  cloudflaredInstalled: boolean;
  error?: string;
  qrDataUrl?: string;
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
  'profile:update': (req: { name: string; avatarColor?: string }, cb: (res: { ok: boolean; error?: string; name?: string; avatarColor?: string }) => void) => void;
  'room:settings': (req: { roomId: string; hostOnlyControl?: boolean; waitForBuffering?: boolean; passcode?: string | null }) => void;
  'playback:command': (cmd: PlaybackCommand) => void;
  'playback:buffering': (req: { roomId: string; isBuffering: boolean; bufferProgress?: number; readyToPlay?: boolean }) => void;
  'media:set': (req: { roomId: string; media: MediaItem }) => void;
  'media:queue:add': (req: { roomId: string; media: MediaItem }) => void;
  'media:queue:remove': (req: { roomId: string; mediaId: string }) => void;
  'media:queue:next': (req: { roomId: string }) => void;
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
