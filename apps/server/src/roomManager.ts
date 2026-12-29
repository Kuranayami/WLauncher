import crypto from 'node:crypto';
import type {
  CallStateUpdate,
  ChatMessage,
  CreateRoomRequest,
  MediaItem,
  PlaybackCommand,
  PlaybackState,
  ReactionEvent,
  RoomMember,
  RoomState,
  RoomSummary,
  SubtitleTrack,
} from '@wlauncher/shared';
import { computeExpectedPositionSec } from '@wlauncher/shared';

interface InternalRoom {
  id: string;
  name: string;
  description?: string;
  passcode: string | null;
  createdBySocketId?: string;
  hostOnlyControl: boolean;
  waitForBuffering: boolean;
  pausedForBuffering?: boolean;
  lastAutoResumeAtMs?: number;
  members: Map<string, RoomMember>;
  currentMedia: MediaItem | null;
  queue: MediaItem[];
  playback: PlaybackState;
  messages: ChatMessage[];
}

const AVATAR_COLORS = [
  '#7c3aed',
  '#ec4899',
  '#06b6d4',
  '#10b981',
  '#f59e0b',
  '#ef4444',
  '#3b82f6',
  '#8b5cf6',
];

function randomColor(): string {
  return AVATAR_COLORS[Math.floor(Math.random() * AVATAR_COLORS.length)];
}

const MAX_AVATAR_DATA_URL_LEN = 65536; // 64 KB max base64 avatar
const SAFE_AVATAR_DATA_RE = /^data:image\/(jpeg|jpg|png|webp|gif);base64,[A-Za-z0-9+/=]+$/i;

function sanitizeAvatarUrl(raw?: string | null): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_AVATAR_DATA_URL_LEN) return undefined;
  if (SAFE_AVATAR_DATA_RE.test(trimmed)) return trimmed;
  return undefined;
}

function slugify(input: string): string {
  const base = input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return base || `room-${crypto.randomBytes(2).toString('hex')}`;
}

export class RoomManager {
  private rooms = new Map<string, InternalRoom>();
  private socketToRoom = new Map<string, string>();

  constructor() {
    this.seedDefaultRooms();
  }

  private seedDefaultRooms(): void {
    this.createRoomInternal('anime-theater', 'Anime Theater', 'Sync seasonal anime & episodes with friends');
    this.createRoomInternal('movie-lounge', 'Movie Lounge', 'Cozy movie night with video call & chat');
  }

  private createRoomInternal(
    id: string,
    name: string,
    description?: string,
    passcode?: string
  ): InternalRoom {
    const room: InternalRoom = {
      id,
      name,
      description,
      passcode: passcode?.trim() ? passcode.trim() : null,
      hostOnlyControl: false,
      waitForBuffering: false,
      members: new Map(),
      currentMedia: null,
      queue: [],
      playback: {
        mediaId: null,
        status: 'paused',
        positionSec: 0,
        playbackRate: 1,
        updatedAtMs: Date.now(),
        updatedBy: 'system',
      },
      messages: [
        {
          id: crypto.randomUUID(),
          roomId: id,
          senderId: 'system',
          senderName: 'WLauncher',
          avatarColor: '#7c3aed',
          text: `Welcome to #${name}! Pick a local video or stream URL to watch together, or join the video call.`,
          timestampMs: Date.now(),
          isSystem: true,
        },
      ],
    };
    this.rooms.set(id, room);
    return room;
  }

  listSummaries(): RoomSummary[] {
    return Array.from(this.rooms.values()).map((r) => ({
      id: r.id,
      name: r.name,
      description: r.description,
      hasPasscode: Boolean(r.passcode),
      memberCount: r.members.size,
      inCallCount: Array.from(r.members.values()).filter((m) => m.inCall).length,
      nowPlayingTitle: r.currentMedia?.title,
    }));
  }

  createRoom(req: CreateRoomRequest, creatorSocketId?: string): { ok: boolean; room?: RoomSummary; error?: string } {
    if (this.rooms.size >= 20) {
      return { ok: false, error: 'Room limit reached (max 20 rooms).' };
    }
    const name = req.name?.trim();
    if (!name || name.length < 2) {
      return { ok: false, error: 'Room name must be at least 2 characters.' };
    }
    let id = slugify(name);
    if (this.rooms.has(id)) {
      id = `${id}-${crypto.randomBytes(2).toString('hex')}`;
    }
    const created = this.createRoomInternal(id, name.slice(0, 40), req.description?.trim(), req.passcode);
    created.createdBySocketId = creatorSocketId;
    return {
      ok: true,
      room: {
        id: created.id,
        name: created.name,
        description: created.description,
        hasPasscode: Boolean(created.passcode),
        memberCount: 0,
        inCallCount: 0,
      },
    };
  }

  isUsernameTaken(name: string, excludeSocketId?: string): boolean {
    const target = name.trim().toLowerCase();
    if (!target) return false;
    for (const room of this.rooms.values()) {
      for (const member of room.members.values()) {
        if (excludeSocketId && member.id === excludeSocketId) continue;
        if (member.name.trim().toLowerCase() === target) return true;
      }
    }
    return false;
  }

  deleteRoom(
    socketId: string,
    roomId: string,
    isLocalHostClient: boolean
  ): { ok: boolean; error?: string; affectedSocketIds?: string[]; fallbackRoomId?: string } {
    const room = this.rooms.get(roomId);
    if (!room) return { ok: false, error: 'Room not found.' };
    if (this.rooms.size <= 1) {
      return { ok: false, error: 'Cannot delete the last remaining room.' };
    }

    const memberInTarget = room.members.get(socketId);
    const isCreator = Boolean(room.createdBySocketId && room.createdBySocketId === socketId);

    if (!isLocalHostClient && !memberInTarget?.isHost && !isCreator) {
      return { ok: false, error: 'Only a room host can delete rooms.' };
    }

    const affectedSocketIds = Array.from(room.members.keys());
    for (const sid of affectedSocketIds) {
      this.socketToRoom.delete(sid);
    }
    this.rooms.delete(roomId);

    const fallbackRoomId = this.rooms.keys().next().value as string | undefined;
    return { ok: true, affectedSocketIds, fallbackRoomId };
  }

  updateMemberProfile(
    socketId: string,
    name: string,
    avatarColor?: string,
    avatarUrl?: string | null
  ): {
    ok: boolean;
    error?: string;
    roomId?: string;
    members?: RoomMember[];
    systemMessage?: ChatMessage;
    name?: string;
    avatarColor?: string;
    avatarUrl?: string;
  } {
    const cleanName = name.trim().slice(0, 28);
    if (!cleanName || cleanName.length < 2) {
      return { ok: false, error: 'Username must be at least 2 characters.' };
    }
    if (this.isUsernameTaken(cleanName, socketId)) {
      return { ok: false, error: `Username "${cleanName}" is already taken.` };
    }

    const sanitizedAvatar =
      avatarUrl === null || avatarUrl === '' ? undefined : sanitizeAvatarUrl(avatarUrl);
    if (avatarUrl && !sanitizedAvatar) {
      return { ok: false, error: 'Invalid avatar image format or size (max 64 KB).' };
    }

    const roomId = this.socketToRoom.get(socketId);
    if (!roomId) {
      return { ok: true, name: cleanName, avatarColor, avatarUrl: sanitizedAvatar };
    }
    const room = this.rooms.get(roomId);
    const member = room?.members.get(socketId);
    if (!room || !member) {
      return { ok: true, name: cleanName, avatarColor, avatarUrl: sanitizedAvatar };
    }

    const oldName = member.name;
    member.name = cleanName;
    if (avatarColor && /^#[0-9a-fA-F]{6}$/.test(avatarColor)) {
      member.avatarColor = avatarColor;
    }
    if (avatarUrl !== undefined) {
      member.avatarUrl = sanitizedAvatar;
    }

    const systemMessage =
      oldName !== cleanName
        ? this.pushMessage(room, {
            id: crypto.randomUUID(),
            roomId,
            senderId: 'system',
            senderName: 'WLauncher',
            avatarColor: '#27272a',
            text: `${oldName} changed their name to ${cleanName}.`,
            timestampMs: Date.now(),
            isSystem: true,
          })
        : undefined;

    return {
      ok: true,
      roomId,
      members: Array.from(room.members.values()),
      systemMessage,
      name: member.name,
      avatarColor: member.avatarColor,
      avatarUrl: member.avatarUrl,
    };
  }

  getRoomState(roomId: string): RoomState | null {
    const room = this.rooms.get(roomId);
    if (!room) return null;
    return {
      id: room.id,
      name: room.name,
      description: room.description,
      hasPasscode: Boolean(room.passcode),
      hostOnlyControl: room.hostOnlyControl,
      waitForBuffering: room.waitForBuffering,
      members: Array.from(room.members.values()),
      currentMedia: room.currentMedia,
      queue: room.queue,
      playback: room.playback,
      messages: room.messages,
    };
  }

  getRoomIdForSocket(socketId: string): string | undefined {
    return this.socketToRoom.get(socketId);
  }

  joinRoom(
    socketId: string,
    roomId: string,
    name: string,
    avatarColor: string | undefined,
    passcode: string | undefined,
    isLocalHostClient: boolean,
    avatarUrl?: string
  ): { ok: boolean; error?: string; room?: RoomState; systemMessage?: ChatMessage; leftRoomId?: string } {
    const room = this.rooms.get(roomId);
    if (!room) {
      return { ok: false, error: 'Room not found.' };
    }

    if (room.passcode && !isLocalHostClient && room.passcode !== (passcode ?? '').trim()) {
      return { ok: false, error: 'Incorrect room passcode.' };
    }

    if (room.members.size >= 12 && !room.members.has(socketId)) {
      return { ok: false, error: 'Room is full (max 12 members).' };
    }

    const cleanName = name.trim().slice(0, 28);
    if (!cleanName || cleanName.length < 2) {
      return { ok: false, error: 'Username must be at least 2 characters.' };
    }
    if (this.isUsernameTaken(cleanName, socketId)) {
      return { ok: false, error: `Username "${cleanName}" is already taken. Pick a different name.` };
    }

    let leftRoomId: string | undefined;
    const prevRoomId = this.socketToRoom.get(socketId);
    if (prevRoomId && prevRoomId !== roomId) {
      this.leaveRoom(socketId);
      leftRoomId = prevRoomId;
    }

    const prevMemberInSameRoom = prevRoomId === roomId ? room.members.get(socketId) : undefined;
    const hasOtherHost = Array.from(room.members.values()).some((m) => m.id !== socketId && m.isHost);
    const isHost = isLocalHostClient || Boolean(prevMemberInSameRoom?.isHost) || !hasOtherHost;
    const safeColor = avatarColor && /^#[0-9a-fA-F]{6}$/.test(avatarColor) ? avatarColor : randomColor();

    const member: RoomMember = {
      id: socketId,
      name: cleanName,
      avatarColor: safeColor,
      avatarUrl: sanitizeAvatarUrl(avatarUrl),
      isHost,
      joinedAt: prevMemberInSameRoom?.joinedAt ?? Date.now(),
      inCall: prevMemberInSameRoom?.inCall ?? false,
      audioMuted: prevMemberInSameRoom?.audioMuted ?? false,
      videoEnabled: prevMemberInSameRoom?.videoEnabled ?? false,
      screenSharing: prevMemberInSameRoom?.screenSharing ?? false,
      isBuffering: false,
    };

    room.members.set(socketId, member);
    this.socketToRoom.set(socketId, roomId);

    const systemMessage = this.pushMessage(room, {
      id: crypto.randomUUID(),
      roomId,
      senderId: 'system',
      senderName: 'WLauncher',
      avatarColor: '#7c3aed',
      text: `${cleanName} joined the room.`,
      timestampMs: Date.now(),
      isSystem: true,
    });

    return { ok: true, room: this.getRoomState(roomId)!, systemMessage, leftRoomId };
  }

  leaveRoom(socketId: string): {
    roomId?: string;
    members?: RoomMember[];
    playback?: PlaybackState;
    systemMessage?: ChatMessage;
    wasInCall?: boolean;
  } {
    const roomId = this.socketToRoom.get(socketId);
    if (!roomId) return {};
    this.socketToRoom.delete(socketId);

    const room = this.rooms.get(roomId);
    if (!room) return {};

    const leaving = room.members.get(socketId);
    if (!leaving) return {};

    room.members.delete(socketId);

    // Promote oldest remaining member if host left
    if (leaving.isHost && room.members.size > 0) {
      const nextHost = Array.from(room.members.values()).sort((a, b) => a.joinedAt - b.joinedAt)[0];
      if (nextHost) {
        nextHost.isHost = true;
      }
    }

    let playback: PlaybackState | undefined;
    // Pause if room is now empty; or auto-resume if the departing member was the last buffering viewer!
    if (room.members.size === 0 && room.playback.status === 'playing') {
      room.pausedForBuffering = false;
      room.playback = {
        ...room.playback,
        status: 'paused',
        positionSec: computeExpectedPositionSec(room.playback),
        updatedAtMs: Date.now(),
        updatedBy: 'system',
      };
      playback = room.playback;
    } else if (
      room.waitForBuffering &&
      room.pausedForBuffering &&
      room.playback.status === 'paused' &&
      room.members.size > 0 &&
      !Array.from(room.members.values()).some((m) => m.isBuffering)
    ) {
      room.pausedForBuffering = false;
      room.lastAutoResumeAtMs = Date.now();
      room.playback = {
        ...room.playback,
        status: 'playing',
        updatedAtMs: Date.now(),
        updatedBy: 'auto-resume',
      };
      playback = room.playback;
    }

    const systemMessage = this.pushMessage(room, {
      id: crypto.randomUUID(),
      roomId,
      senderId: 'system',
      senderName: 'WLauncher',
      avatarColor: '#7c3aed',
      text: `${leaving.name} left the room.`,
      timestampMs: Date.now(),
      isSystem: true,
    });

    return {
      roomId,
      members: Array.from(room.members.values()),
      playback,
      systemMessage,
      wasInCall: leaving.inCall,
    };
  }

  private canControl(room: InternalRoom, socketId: string): boolean {
    const member = room.members.get(socketId);
    if (!member) return false;
    if (!room.hostOnlyControl) return true;
    return member.isHost;
  }

  updateSettings(
    socketId: string,
    req: { roomId: string; hostOnlyControl?: boolean; waitForBuffering?: boolean; passcode?: string | null }
  ): RoomState | null {
    const room = this.rooms.get(req.roomId);
    if (!room) return null;
    const member = room.members.get(socketId);
    if (!member?.isHost) return null;

    if (typeof req.hostOnlyControl === 'boolean') {
      room.hostOnlyControl = req.hostOnlyControl;
    }
    if (typeof req.waitForBuffering === 'boolean') {
      room.waitForBuffering = req.waitForBuffering;
    }
    if (req.passcode !== undefined) {
      room.passcode = req.passcode?.trim() ? req.passcode.trim() : null;
    }
    return this.getRoomState(req.roomId);
  }

  handlePlaybackCommand(
    socketId: string,
    cmd: PlaybackCommand
  ): { playback?: PlaybackState; members?: RoomMember[]; error?: string } {
    const room = this.rooms.get(cmd.roomId);
    if (!room) return { error: 'Room not found.' };
    if (!this.canControl(room, socketId)) {
      return { error: 'Host-only playback control is enabled.' };
    }
    const member = room.members.get(socketId)!;
    const now = Date.now();
    const safePos = Number.isFinite(cmd.positionSec) && cmd.positionSec >= 0 ? cmd.positionSec : 0;
    const safeRate =
      cmd.playbackRate && Number.isFinite(cmd.playbackRate)
        ? Math.max(0.25, Math.min(2, cmd.playbackRate))
        : room.playback.playbackRate;

    let nextStatus = room.playback.status;
    let clearedAnyBuffering = false;
    if (cmd.action === 'play') {
      nextStatus = 'playing';
      room.pausedForBuffering = false;
      // Clear any stale buffering flags so host Play always unsticks paused-buffering clients
      for (const m of room.members.values()) {
        if (m.isBuffering) {
          m.isBuffering = false;
          m.bufferProgress = undefined;
          clearedAnyBuffering = true;
        }
      }
    }
    if (cmd.action === 'pause') {
      nextStatus = 'paused';
      room.pausedForBuffering = false;
    }

    room.playback = {
      mediaId: room.currentMedia?.id ?? null,
      status: nextStatus,
      positionSec: safePos,
      playbackRate: safeRate,
      updatedAtMs: now,
      updatedBy: member.name,
    };

    return {
      playback: room.playback,
      members: clearedAnyBuffering ? Array.from(room.members.values()) : undefined,
    };
  }

  setBuffering(
    socketId: string,
    roomId: string,
    isBuffering: boolean,
    bufferProgress?: number,
    readyToPlay?: boolean
  ): { members?: RoomMember[]; playback?: PlaybackState } {
    const room = this.rooms.get(roomId);
    if (!room) return {};
    const member = room.members.get(socketId);
    if (!member) return {};

    member.isBuffering = isBuffering;
    if (typeof bufferProgress === 'number' && isBuffering && bufferProgress > 0 && bufferProgress < 100) {
      member.bufferProgress = Math.max(1, Math.min(99, Math.round(bufferProgress)));
    } else {
      // Never leave stale "Preloading 0%..." when not actively RAM-preloading!
      member.bufferProgress = undefined;
    }
    if (typeof readyToPlay === 'boolean') {
      member.readyToPlay = readyToPlay;
    }
    let playback: PlaybackState | undefined;

    if (
      room.waitForBuffering &&
      isBuffering &&
      room.playback.status === 'playing' &&
      Date.now() - (room.lastAutoResumeAtMs ?? 0) >= 15000
    ) {
      room.pausedForBuffering = true;
      room.playback = {
        ...room.playback,
        status: 'paused',
        positionSec: computeExpectedPositionSec(room.playback),
        updatedAtMs: Date.now(),
        updatedBy: `${member.name} (buffering)`,
      };
      playback = room.playback;
    } else if (
      room.waitForBuffering &&
      !isBuffering &&
      room.pausedForBuffering &&
      room.playback.status === 'paused'
    ) {
      const stillBuffering = Array.from(room.members.values()).some((m) => m.isBuffering);
      if (!stillBuffering) {
        room.pausedForBuffering = false;
        room.lastAutoResumeAtMs = Date.now();
        room.playback = {
          ...room.playback,
          status: 'playing',
          updatedAtMs: Date.now(),
          updatedBy: 'auto-resume',
        };
        playback = room.playback;
      }
    }

    return { members: Array.from(room.members.values()), playback };
  }

  setMedia(
    socketId: string,
    roomId: string,
    media: MediaItem
  ): {
    currentMedia?: MediaItem | null;
    queue?: MediaItem[];
    playback?: PlaybackState;
    members?: RoomMember[];
    systemMessage?: ChatMessage;
    error?: string;
  } {
    const room = this.rooms.get(roomId);
    if (!room) return { error: 'Room not found.' };
    if (!this.canControl(room, socketId)) {
      return { error: 'Only the host can change media while host-only mode is enabled.' };
    }
    const member = room.members.get(socketId)!;
    const normalized: MediaItem = {
      ...media,
      id: media.id || crypto.randomUUID(),
      addedBy: media.addedBy || member.name,
      addedAt: media.addedAt || Date.now(),
      subtitles: media.subtitles ?? [],
    };

    room.currentMedia = normalized;
    room.pausedForBuffering = false;
    for (const m of room.members.values()) {
      m.bufferProgress = undefined;
      m.readyToPlay = false;
      m.isBuffering = false;
    }
    room.playback = {
      mediaId: normalized.id,
      status: 'paused',
      positionSec: 0,
      playbackRate: 1,
      updatedAtMs: Date.now(),
      updatedBy: member.name,
    };

    const systemMessage = this.pushMessage(room, {
      id: crypto.randomUUID(),
      roomId,
      senderId: 'system',
      senderName: 'WLauncher',
      avatarColor: '#7c3aed',
      text: `${member.name} loaded "${normalized.title}".`,
      timestampMs: Date.now(),
      isSystem: true,
    });

    return {
      currentMedia: room.currentMedia,
      queue: room.queue,
      playback: room.playback,
      members: Array.from(room.members.values()),
      systemMessage,
    };
  }

  addToQueue(
    socketId: string,
    roomId: string,
    media: MediaItem
  ): { currentMedia?: MediaItem | null; queue?: MediaItem[]; playback?: PlaybackState; members?: RoomMember[]; error?: string } {
    const room = this.rooms.get(roomId);
    if (!room) return { error: 'Room not found.' };
    if (!this.canControl(room, socketId)) {
      return { error: 'Only the host can modify the queue while host-only mode is enabled.' };
    }
    const member = room.members.get(socketId);
    if (!member) return { error: 'Not in room.' };
    if (room.queue.length >= 100) {
      return { error: 'Queue is full (max 100 items).' };
    }

    const normalized: MediaItem = {
      ...media,
      id: media.id || crypto.randomUUID(),
      addedBy: member.name,
      addedAt: Date.now(),
      subtitles: media.subtitles ?? [],
    };

    if (!room.currentMedia) {
      room.currentMedia = normalized;
      room.pausedForBuffering = false;
      for (const m of room.members.values()) {
        m.bufferProgress = undefined;
        m.readyToPlay = false;
        m.isBuffering = false;
      }
      room.playback = {
        mediaId: normalized.id,
        status: 'paused',
        positionSec: 0,
        playbackRate: 1,
        updatedAtMs: Date.now(),
        updatedBy: member.name,
      };
      return {
        currentMedia: room.currentMedia,
        queue: room.queue,
        playback: room.playback,
        members: Array.from(room.members.values()),
      };
    }

    // Give duplicate queued items a unique suffix ID so removing one doesn't delete all copies
    const existingIds = new Set(room.queue.map((q) => q.id));
    if (existingIds.has(normalized.id)) {
      normalized.id = `${normalized.id}#${crypto.randomBytes(2).toString('hex')}`;
    }

    room.queue.push(normalized);
    return { currentMedia: room.currentMedia, queue: room.queue };
  }

  removeFromQueue(
    socketId: string,
    roomId: string,
    mediaId: string
  ): { currentMedia?: MediaItem | null; queue?: MediaItem[] } {
    const room = this.rooms.get(roomId);
    if (!room || !this.canControl(room, socketId)) return {};
    room.queue = room.queue.filter((m) => m.id !== mediaId);
    return { currentMedia: room.currentMedia, queue: room.queue };
  }

  playNextInQueue(
    socketId: string,
    roomId: string,
    expectedMediaId?: string
  ): {
    currentMedia?: MediaItem | null;
    queue?: MediaItem[];
    playback?: PlaybackState;
    members?: RoomMember[];
    systemMessage?: ChatMessage;
  } {
    const room = this.rooms.get(roomId);
    if (!room || !this.canControl(room, socketId)) return {};
    // Guard against multi-client onEnded double/triple skipping the queue!
    if (expectedMediaId && room.currentMedia && room.currentMedia.id !== expectedMediaId) {
      return {};
    }
    const next = room.queue.shift() ?? null;
    const member = room.members.get(socketId)!;

    room.currentMedia = next;
    room.pausedForBuffering = false;
    for (const m of room.members.values()) {
      m.bufferProgress = undefined;
      m.readyToPlay = false;
      m.isBuffering = false;
    }
    room.playback = {
      mediaId: next?.id ?? null,
      status: next ? 'playing' : 'paused',
      positionSec: 0,
      playbackRate: 1,
      updatedAtMs: Date.now(),
      updatedBy: member.name,
    };

    const systemMessage = next
      ? this.pushMessage(room, {
          id: crypto.randomUUID(),
          roomId,
          senderId: 'system',
          senderName: 'WLauncher',
          avatarColor: '#7c3aed',
          text: `Now playing from queue: "${next.title}".`,
          timestampMs: Date.now(),
          isSystem: true,
        })
      : undefined;

    return {
      currentMedia: room.currentMedia,
      queue: room.queue,
      playback: room.playback,
      members: Array.from(room.members.values()),
      systemMessage,
    };
  }

  addSubtitle(
    socketId: string,
    roomId: string,
    subtitle: SubtitleTrack
  ): { currentMedia?: MediaItem | null; queue?: MediaItem[] } {
    const room = this.rooms.get(roomId);
    if (!room || !room.currentMedia || !this.canControl(room, socketId)) return {};
    if (room.currentMedia.subtitles.length >= 30) return {};
    room.currentMedia = {
      ...room.currentMedia,
      subtitles: [...room.currentMedia.subtitles.filter((s) => s.id !== subtitle.id), subtitle],
    };
    return { currentMedia: room.currentMedia, queue: room.queue };
  }

  addChatMessage(
    socketId: string,
    roomId: string,
    text: string,
    videoTimeSec?: number
  ): ChatMessage | null {
    const room = this.rooms.get(roomId);
    if (!room) return null;
    const member = room.members.get(socketId);
    if (!member) return null;
    const clean = text.trim().slice(0, 1000);
    if (!clean) return null;

    return this.pushMessage(room, {
      id: crypto.randomUUID(),
      roomId,
      senderId: member.id,
      senderName: member.name,
      avatarColor: member.avatarColor,
      avatarUrl: member.avatarUrl,
      text: clean,
      timestampMs: Date.now(),
      videoTimeSec,
    });
  }

  createReaction(socketId: string, roomId: string, emoji: string): ReactionEvent | null {
    const room = this.rooms.get(roomId);
    if (!room) return null;
    const member = room.members.get(socketId);
    if (!member) return null;
    const cleanEmoji = emoji.trim().slice(0, 12);
    if (!cleanEmoji) return null;
    return {
      id: crypto.randomUUID(),
      roomId,
      senderId: member.id,
      senderName: member.name,
      emoji: cleanEmoji,
      timestampMs: Date.now(),
    };
  }

  updateCallState(socketId: string, update: CallStateUpdate): { members?: RoomMember[]; leftCall?: boolean } {
    const room = this.rooms.get(update.roomId);
    if (!room) return {};
    const member = room.members.get(socketId);
    if (!member) return {};

    const leftCall = member.inCall && !update.inCall;
    member.inCall = update.inCall;
    member.audioMuted = update.audioMuted;
    member.videoEnabled = update.videoEnabled;
    member.screenSharing = update.screenSharing;

    return { members: Array.from(room.members.values()), leftCall };
  }

  private pushMessage(room: InternalRoom, message: ChatMessage): ChatMessage {
    room.messages.push(message);
    if (room.messages.length > 200) {
      room.messages.splice(0, room.messages.length - 200);
    }
    return message;
  }
}
