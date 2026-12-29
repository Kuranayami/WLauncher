import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  CallStateUpdate,
  ChatMessage,
  MediaItem,
  PlaybackCommand,
  ReactionEvent,
  RoomState,
  RoomSummary,
  ServerInfo,
  SubtitleTrack,
} from '@wlauncher/shared';
import { createWLauncherSocket, getApiBaseUrl, type TypedSocket } from '../lib/socket';

export interface FloatingReaction extends ReactionEvent {
  leftPct: number;
}

export interface UserProfile {
  name: string;
  avatarColor: string;
  avatarUrl?: string;
}

export function useRoom(serverUrl: string) {
  const socketRef = useRef<TypedSocket | null>(null);
  const [socket, setSocket] = useState<TypedSocket | null>(null);
  const [connected, setConnected] = useState(false);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [selfId, setSelfId] = useState<string | null>(null);
  const [serverInfo, setServerInfo] = useState<ServerInfo | null>(null);
  const [rooms, setRooms] = useState<RoomSummary[]>([]);
  const [room, setRoom] = useState<RoomState | null>(null);
  const [clockOffsetMs, setClockOffsetMs] = useState(0);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [reactions, setReactions] = useState<FloatingReaction[]>([]);

  const roomRef = useRef<RoomState | null>(null);
  roomRef.current = room;
  const lastJoinedRef = useRef<{ roomId: string; profile: UserProfile; passcode?: string } | null>(null);

  const syncClock = useCallback((sock: TypedSocket) => {
    const sent = Date.now();
    sock.emit('clock:ping', sent, (serverNowMs, originalSent) => {
      const rtt = Date.now() - originalSent;
      const estimatedServerAtReceive = serverNowMs + rtt / 2;
      setClockOffsetMs(estimatedServerAtReceive - Date.now());
    });
  }, []);

  useEffect(() => {
    const base = getApiBaseUrl(serverUrl);
    fetch(`${base}/api/info`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data: ServerInfo | null) => {
        if (data) setServerInfo(data);
      })
      .catch(() => {
        setServerInfo(null);
      });

    setConnectionError(null);
    const sock = createWLauncherSocket(serverUrl);
    socketRef.current = sock;
    setSocket(sock);

    sock.on('connect', () => {
      setConnected(true);
      setConnectionError(null);
      setSelfId(sock.id ?? null);
      syncClock(sock);
      sock.emit('rooms:list', (list) => setRooms(list));

      // Seamless recovery after a Wi-Fi blip or tunnel reconnect:
      // Server removed our old socket.id on disconnect, so re-join our active room automatically!
      const prevJoin = lastJoinedRef.current;
      if (roomRef.current && prevJoin) {
        sock.emit(
          'room:join',
          {
            roomId: prevJoin.roomId,
            name: prevJoin.profile.name,
            avatarColor: prevJoin.profile.avatarColor,
            avatarUrl: prevJoin.profile.avatarUrl,
            passcode: prevJoin.passcode,
          },
          (res) => {
            if (res.ok && res.room) {
              setSelfId(res.selfId ?? sock.id ?? null);
              setRoom(res.room);
              if (res.serverTimeMs) {
                setClockOffsetMs(res.serverTimeMs - Date.now());
              }
            }
          }
        );
      }
    });

    sock.on('connect_error', (err) => {
      setConnected(false);
      setConnectionError(err?.message || 'Unable to reach host server.');
    });

    sock.on('disconnect', () => {
      setConnected(false);
    });

    sock.on('rooms:updated', (list) => setRooms(list));

    sock.on('room:deleted', ({ roomId }) => {
      if (lastJoinedRef.current?.roomId === roomId) {
        lastJoinedRef.current = null;
      }
      setRoom((prev) => (prev && prev.id === roomId ? null : prev));
      setErrorBanner('The room was deleted by the host.');
      setTimeout(() => setErrorBanner(null), 4500);
    });

    sock.on('room:state', (nextRoom, serverTimeMs) => {
      setRoom(nextRoom);
      setClockOffsetMs((prev) => (prev === 0 ? serverTimeMs - Date.now() : prev));
    });

    sock.on('room:members', (members) => {
      setRoom((prev) => (prev ? { ...prev, members } : prev));
    });

    sock.on('playback:sync', (playback, serverTimeMs) => {
      setClockOffsetMs((prev) => (prev === 0 ? serverTimeMs - Date.now() : prev));
      setRoom((prev) => (prev ? { ...prev, playback } : prev));
    });

    sock.on('media:updated', ({ currentMedia, queue }) => {
      setRoom((prev) => (prev ? { ...prev, currentMedia, queue } : prev));
    });

    sock.on('chat:message', (message: ChatMessage) => {
      setRoom((prev) => {
        if (!prev || prev.id !== message.roomId) return prev;
        if (prev.messages.some((m) => m.id === message.id)) return prev;
        return { ...prev, messages: [...prev.messages.slice(-199), message] };
      });
    });

    sock.on('reaction:burst', (reaction) => {
      const item: FloatingReaction = {
        ...reaction,
        leftPct: 14 + Math.random() * 72,
      };
      setReactions((prev) => [...prev.slice(-24), item]);
      setTimeout(() => {
        setReactions((prev) => prev.filter((r) => r.id !== item.id));
      }, 2700);
    });

    sock.on('room:error', (msg) => {
      setErrorBanner(msg);
      setTimeout(() => setErrorBanner((cur) => (cur === msg ? null : cur)), 4500);
    });

    const clockInterval = setInterval(() => {
      if (sock.connected) syncClock(sock);
    }, 20000);

    return () => {
      clearInterval(clockInterval);
      sock.disconnect();
      socketRef.current = null;
    };
  }, [serverUrl, syncClock]);

  const createRoom = useCallback(
    (name: string, description?: string, passcode?: string): Promise<{ ok: boolean; room?: RoomSummary; error?: string }> => {
      return new Promise((resolve) => {
        const sock = socketRef.current;
        if (!sock) return resolve({ ok: false, error: 'Not connected to server.' });
        sock.emit('room:create', { name, description, passcode }, (res) => resolve(res));
      });
    },
    []
  );

  const deleteRoom = useCallback(
    (roomId: string): Promise<{ ok: boolean; error?: string }> => {
      return new Promise((resolve) => {
        const sock = socketRef.current;
        if (!sock) return resolve({ ok: false, error: 'Not connected to server.' });
        sock.emit('room:delete', roomId, (res) => resolve(res));
      });
    },
    []
  );

  const updateProfile = useCallback(
    (
      profile: UserProfile
    ): Promise<{ ok: boolean; error?: string; name?: string; avatarColor?: string; avatarUrl?: string }> => {
      return new Promise((resolve) => {
        const sock = socketRef.current;
        if (!sock) return resolve({ ok: false, error: 'Not connected to server.' });
        sock.emit(
          'profile:update',
          {
            name: profile.name,
            avatarColor: profile.avatarColor,
            avatarUrl: profile.avatarUrl ?? null,
          },
          (res) => {
            if (res.ok && lastJoinedRef.current) {
              lastJoinedRef.current = {
                ...lastJoinedRef.current,
                profile: {
                  name: res.name || profile.name,
                  avatarColor: res.avatarColor || profile.avatarColor,
                  avatarUrl: res.avatarUrl,
                },
              };
            }
            resolve(res);
          }
        );
      });
    },
    []
  );

  const joinRoom = useCallback(
    (roomId: string, profile: UserProfile, passcode?: string): Promise<{ ok: boolean; error?: string }> => {
      return new Promise((resolve) => {
        const sock = socketRef.current;
        if (!sock) return resolve({ ok: false, error: 'Not connected to server.' });
        sock.emit(
          'room:join',
          {
            roomId,
            name: profile.name,
            avatarColor: profile.avatarColor,
            avatarUrl: profile.avatarUrl,
            passcode,
          },
          (res) => {
            if (res.ok && res.room) {
              lastJoinedRef.current = { roomId, profile, passcode };
              setSelfId(res.selfId ?? sock.id ?? null);
              setRoom(res.room);
              if (res.serverTimeMs) {
                setClockOffsetMs(res.serverTimeMs - Date.now());
              }
              resolve({ ok: true });
            } else {
              resolve({ ok: false, error: res.error || 'Failed to join room.' });
            }
          }
        );
      });
    },
    []
  );

  const leaveRoom = useCallback(() => {
    lastJoinedRef.current = null;
    const sock = socketRef.current;
    if (sock && room) {
      sock.emit('room:leave', room.id);
    }
    setRoom(null);
  }, [room]);

  const sendPlaybackCommand = useCallback(
    (cmd: Omit<PlaybackCommand, 'roomId'>) => {
      const sock = socketRef.current;
      if (!sock || !room) return;
      sock.emit('playback:command', { ...cmd, roomId: room.id });
    },
    [room]
  );

  const setBuffering = useCallback(
    (isBuffering: boolean, bufferProgress?: number, readyToPlay?: boolean) => {
      const sock = socketRef.current;
      if (!sock || !room) return;
      sock.emit('playback:buffering', { roomId: room.id, isBuffering, bufferProgress, readyToPlay });
    },
    [room]
  );

  const setMedia = useCallback(
    (media: MediaItem) => {
      const sock = socketRef.current;
      if (!sock || !room) return;
      sock.emit('media:set', { roomId: room.id, media });
    },
    [room]
  );

  const addToQueue = useCallback(
    (media: MediaItem) => {
      const sock = socketRef.current;
      if (!sock || !room) return;
      sock.emit('media:queue:add', { roomId: room.id, media });
    },
    [room]
  );

  const removeFromQueue = useCallback(
    (mediaId: string) => {
      const sock = socketRef.current;
      if (!sock || !room) return;
      sock.emit('media:queue:remove', { roomId: room.id, mediaId });
    },
    [room]
  );

  const playNextInQueue = useCallback(() => {
    const sock = socketRef.current;
    if (!sock || !room) return;
    sock.emit('media:queue:next', { roomId: room.id });
  }, [room]);

  const addSubtitle = useCallback(
    (subtitle: SubtitleTrack) => {
      const sock = socketRef.current;
      if (!sock || !room) return;
      sock.emit('media:subtitle:add', { roomId: room.id, subtitle });
    },
    [room]
  );

  const sendChat = useCallback(
    (text: string, videoTimeSec?: number) => {
      const sock = socketRef.current;
      if (!sock || !room) return;
      sock.emit('chat:send', { roomId: room.id, text, videoTimeSec });
    },
    [room]
  );

  const sendReaction = useCallback(
    (emoji: string) => {
      const sock = socketRef.current;
      if (!sock || !room) return;
      sock.emit('reaction:send', { roomId: room.id, emoji });
    },
    [room]
  );

  const updateRoomSettings = useCallback(
    (patch: { hostOnlyControl?: boolean; waitForBuffering?: boolean; passcode?: string | null }) => {
      const sock = socketRef.current;
      if (!sock || !room) return;
      sock.emit('room:settings', { roomId: room.id, ...patch });
    },
    [room]
  );

  const broadcastCallState = useCallback(
    (state: Omit<CallStateUpdate, 'roomId'>) => {
      const sock = socketRef.current;
      if (!sock || !room) return;
      sock.emit('call:state', { roomId: room.id, ...state });
    },
    [room]
  );

  const selfMember = room?.members.find((m) => m.id === selfId) ?? null;

  return {
    socket,
    connected,
    connectionError,
    selfId,
    selfMember,
    serverInfo,
    rooms,
    room,
    clockOffsetMs,
    errorBanner,
    reactions,
    createRoom,
    deleteRoom,
    updateProfile,
    joinRoom,
    leaveRoom,
    sendPlaybackCommand,
    setBuffering,
    setMedia,
    addToQueue,
    removeFromQueue,
    playNextInQueue,
    addSubtitle,
    sendChat,
    sendReaction,
    updateRoomSettings,
    broadcastCallState,
  };
}
