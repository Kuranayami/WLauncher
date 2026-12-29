import { useCallback, useEffect, useRef, useState } from 'react';
import type { CallStateUpdate, RoomMember } from '@wlauncher/shared';
import { getApiBaseUrl, type TypedSocket } from '../lib/socket';

const DEFAULT_ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.cloudflare.com:3478' },
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
];

export type PeerConnectionStatus = 'connecting' | 'connected' | 'relay' | 'failed';

interface PeerEntry {
  pc: RTCPeerConnection;
  audioTransceiver: RTCRtpTransceiver | null;
  videoTransceiver: RTCRtpTransceiver | null;
  makingOffer: boolean;
  ignoreOffer: boolean;
  isSettingRemoteAnswerPending: boolean;
  pendingIce: RTCIceCandidateInit[];
  restartAttempts: number;
  disconnectTimer: number | null;
  remoteTracks: Map<string, MediaStreamTrack>;
}

interface UseWebRTCParams {
  socket: TypedSocket | null;
  serverUrl: string;
  roomId: string | null;
  selfId: string | null;
  members: RoomMember[];
  onCallStateChange: (state: Omit<CallStateUpdate, 'roomId'>) => void;
}

export function useWebRTC({
  socket,
  serverUrl,
  roomId,
  selfId,
  members,
  onCallStateChange,
}: UseWebRTCParams) {
  const [inCall, setInCall] = useState(false);
  const [audioMuted, setAudioMuted] = useState(false);
  const [videoEnabled, setVideoEnabled] = useState(false);
  const [screenSharing, setScreenSharing] = useState(false);
  const [deafened, setDeafened] = useState(false);
  const [callError, setCallError] = useState<string | null>(null);
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [remoteStreams, setRemoteStreams] = useState<Record<string, MediaStream>>({});
  const [speakingPeers, setSpeakingPeers] = useState<Record<string, boolean>>({});
  const [peerStates, setPeerStates] = useState<Record<string, PeerConnectionStatus>>({});

  const localStreamRef = useRef<MediaStream | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const peersRef = useRef<Map<string, PeerEntry>>(new Map());
  const iceServersRef = useRef<RTCIceServer[]>(DEFAULT_ICE_SERVERS);
  const bufferedOffersRef = useRef<Map<string, RTCSessionDescriptionInit>>(new Map());
  const earlyIceRef = useRef<Map<string, RTCIceCandidateInit[]>>(new Map());
  const audioCtxRef = useRef<AudioContext | null>(null);
  const analysersRef = useRef<
    Map<string, { analyser: AnalyserNode; source: MediaStreamAudioSourceNode; data: Uint8Array }>
  >(new Map());

  const inCallRef = useRef(inCall);
  inCallRef.current = inCall;
  const audioMutedRef = useRef(audioMuted);
  audioMutedRef.current = audioMuted;
  const videoEnabledRef = useRef(videoEnabled);
  videoEnabledRef.current = videoEnabled;
  const screenSharingRef = useRef(screenSharing);
  screenSharingRef.current = screenSharing;
  const onCallStateChangeRef = useRef(onCallStateChange);
  onCallStateChangeRef.current = onCallStateChange;
  const mediaPendingRef = useRef(false);
  const localMonitorKeyRef = useRef<string | null>(null);
  const lastBroadcastSelfIdRef = useRef<string | null>(null);
  const membersRef = useRef(members);
  membersRef.current = members;
  const selfIdRef = useRef(selfId);
  selfIdRef.current = selfId;
  const roomIdRef = useRef(roomId);
  roomIdRef.current = roomId;
  const socketRef = useRef(socket);
  socketRef.current = socket;

  const refreshIceServers = useCallback(async () => {
    const base = getApiBaseUrl(serverUrl);
    try {
      const r = await fetch(`${base}/api/webrtc/ice`, { cache: 'no-store' });
      const data = r.ok ? ((await r.json()) as { iceServers?: RTCIceServer[] } | null) : null;
      if (data?.iceServers && Array.isArray(data.iceServers) && data.iceServers.length > 0) {
        iceServersRef.current = data.iceServers;
      }
    } catch {
      if (iceServersRef.current.length === 0) {
        iceServersRef.current = DEFAULT_ICE_SERVERS;
      }
    }
  }, [serverUrl]);

  // Fetch host-provided STUN + optional TURN relay servers
  useEffect(() => {
    void refreshIceServers();
  }, [refreshIceServers]);

  const attachAudioMonitor = useCallback((peerId: string, stream: MediaStream) => {
    if (stream.getAudioTracks().length === 0) return;
    try {
      if (!audioCtxRef.current) {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtx) return;
        audioCtxRef.current = new AudioCtx();
      }
      const ctx = audioCtxRef.current;
      if (ctx.state === 'suspended') {
        void ctx.resume();
      }
      const existing = analysersRef.current.get(peerId);
      if (existing) {
        existing.source.disconnect();
      }
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);
      analysersRef.current.set(peerId, {
        analyser,
        source,
        data: new Uint8Array(analyser.frequencyBinCount),
      });
    } catch {
      // Ignore audio monitor errors on restricted browsers
    }
  }, []);

  const detachAudioMonitor = useCallback((peerId: string) => {
    const existing = analysersRef.current.get(peerId);
    if (existing) {
      try {
        existing.source.disconnect();
      } catch {
        // ignore
      }
      analysersRef.current.delete(peerId);
    }
    setSpeakingPeers((prev) => {
      if (!(peerId in prev)) return prev;
      const next = { ...prev };
      delete next[peerId];
      return next;
    });
  }, []);

  // Poll speaking levels for Discord-style speaking rings & voice ducking
  useEffect(() => {
    if (!inCall) {
      setSpeakingPeers({});
      return;
    }
    const interval = window.setInterval(() => {
      const next: Record<string, boolean> = {};
      for (const [peerId, entry] of analysersRef.current.entries()) {
        const peerMember = membersRef.current.find((m) => m.id === peerId);
        if ((peerId === selfId && audioMuted) || peerMember?.audioMuted) {
          next[peerId] = false;
          continue;
        }
        entry.analyser.getByteFrequencyData(entry.data as Uint8Array<ArrayBuffer>);
        let sum = 0;
        for (let i = 0; i < entry.data.length; i++) sum += entry.data[i];
        const avg = sum / entry.data.length;
        next[peerId] = avg > 18;
      }
      setSpeakingPeers((prev) => {
        const prevKeys = Object.keys(prev);
        const nextKeys = Object.keys(next);
        if (prevKeys.length === nextKeys.length && nextKeys.every((k) => prev[k] === next[k])) {
          return prev;
        }
        return next;
      });
    }, 180);
    return () => window.clearInterval(interval);
  }, [inCall, selfId, audioMuted]);

  const setPeerStatus = useCallback((peerId: string, status: PeerConnectionStatus) => {
    setPeerStates((prev) => (prev[peerId] === status ? prev : { ...prev, [peerId]: status }));
  }, []);

  const closePeer = useCallback(
    (peerId: string) => {
      const entry = peersRef.current.get(peerId);
      if (entry) {
        if (entry.disconnectTimer) window.clearTimeout(entry.disconnectTimer);
        entry.pc.ontrack = null;
        entry.pc.onicecandidate = null;
        entry.pc.onconnectionstatechange = null;
        entry.pc.oniceconnectionstatechange = null;
        entry.pc.onnegotiationneeded = null;
        entry.pc.close();
        peersRef.current.delete(peerId);
      }
      bufferedOffersRef.current.delete(peerId);
      earlyIceRef.current.delete(peerId);
      detachAudioMonitor(peerId);
      setRemoteStreams((prev) => {
        if (!(peerId in prev)) return prev;
        const copy = { ...prev };
        delete copy[peerId];
        return copy;
      });
      setPeerStates((prev) => {
        if (!(peerId in prev)) return prev;
        const copy = { ...prev };
        delete copy[peerId];
        return copy;
      });
    },
    [detachAudioMonitor]
  );

  const publishRemoteStream = useCallback(
    (peerId: string, entry: PeerEntry) => {
      const liveTracks = Array.from(entry.remoteTracks.values()).filter((t) => t.readyState === 'live');
      const fresh = new MediaStream(liveTracks);
      setRemoteStreams((prev) => ({ ...prev, [peerId]: fresh }));
      if (fresh.getAudioTracks().length > 0) {
        attachAudioMonitor(peerId, fresh);
      }
    },
    [attachAudioMonitor]
  );

  const syncLocalTracksToPeer = useCallback(async (entry: PeerEntry) => {
    const stream = localStreamRef.current;
    const rawAudio = stream?.getAudioTracks().find((t) => t.readyState === 'live') ?? null;
    // When muted, detach audio track from RTP sender completely so ZERO mic audio/noise can ever leak!
    const localAudio = rawAudio && !audioMutedRef.current ? rawAudio : null;
    const localVideo = stream?.getVideoTracks().find((t) => t.readyState === 'live') ?? null;

    if (entry.audioTransceiver) {
      if (entry.audioTransceiver.sender.track !== localAudio) {
        await entry.audioTransceiver.sender.replaceTrack(localAudio).catch(() => {});
      }
      // Keep audio transceiver sendrecv whenever we have a mic (even while muted) so unmuting needs zero renegotiation!
      const desiredAudioDir: RTCRtpTransceiverDirection = rawAudio ? 'sendrecv' : 'recvonly';
      if (entry.audioTransceiver.direction !== desiredAudioDir) {
        entry.audioTransceiver.direction = desiredAudioDir;
      }
    }

    if (entry.videoTransceiver) {
      if (entry.videoTransceiver.sender.track !== localVideo) {
        await entry.videoTransceiver.sender.replaceTrack(localVideo).catch(() => {});
      }
      const desiredVideoDir: RTCRtpTransceiverDirection = localVideo ? 'sendrecv' : 'recvonly';
      if (entry.videoTransceiver.direction !== desiredVideoDir) {
        entry.videoTransceiver.direction = desiredVideoDir;
      }
    }
  }, []);

  const negotiatePeer = useCallback(async (peerId: string, entry: PeerEntry, iceRestart = false) => {
    const sock = socketRef.current;
    const rId = roomIdRef.current;
    if (!sock || !rId) return;
    if (entry.pc.signalingState === 'closed') return;
    if (entry.makingOffer) return;

    try {
      entry.makingOffer = true;
      const offer = await entry.pc.createOffer(iceRestart ? { iceRestart: true } : undefined);
      if (peersRef.current.get(peerId) !== entry) return;
      await entry.pc.setLocalDescription(offer);
      sock.emit('webrtc:offer', {
        roomId: rId,
        targetPeerId: peerId,
        sdp: {
          type: entry.pc.localDescription!.type,
          sdp: entry.pc.localDescription!.sdp,
        },
      });
    } catch {
      // ignore transient glare errors; remote offer or retry will recover
    } finally {
      entry.makingOffer = false;
    }
  }, []);

  const getOrCreatePeer = useCallback(
    (peerId: string, isInitiator = true): PeerEntry => {
      const existing = peersRef.current.get(peerId);
      if (existing) return existing;

      const pc = new RTCPeerConnection({
        iceServers: iceServersRef.current,
        iceCandidatePoolSize: 4,
      });

      // CRITICAL WebRTC spec rule:
      // - Initiator creates audio & video transceivers before createOffer().
      // - Answerer MUST NOT call addTransceiver() before setRemoteDescription(offer),
      //   otherwise setRemoteDescription creates separate recvonly transceivers and the answerer sends NO mic/cam!
      let audioTransceiver: RTCRtpTransceiver | null = null;
      let videoTransceiver: RTCRtpTransceiver | null = null;

      if (isInitiator) {
        const stream = localStreamRef.current;
        const rawAudio = stream?.getAudioTracks().find((t) => t.readyState === 'live') ?? null;
        const localAudio = rawAudio && !audioMutedRef.current ? rawAudio : null;
        const localVideo = stream?.getVideoTracks().find((t) => t.readyState === 'live') ?? null;

        audioTransceiver = pc.addTransceiver(localAudio ?? 'audio', {
          direction: rawAudio ? 'sendrecv' : 'recvonly',
          streams: localAudio && stream ? [stream] : [],
        });
        videoTransceiver = pc.addTransceiver(localVideo ?? 'video', {
          direction: localVideo ? 'sendrecv' : 'recvonly',
          streams: localVideo && stream ? [stream] : [],
        });
      }

      const earlyCandidates = earlyIceRef.current.get(peerId) ?? [];
      earlyIceRef.current.delete(peerId);

      const entry: PeerEntry = {
        pc,
        audioTransceiver,
        videoTransceiver,
        makingOffer: false,
        ignoreOffer: false,
        isSettingRemoteAnswerPending: false,
        pendingIce: [...earlyCandidates],
        restartAttempts: 0,
        disconnectTimer: null,
        remoteTracks: new Map(),
      };
      peersRef.current.set(peerId, entry);
      setPeerStatus(peerId, 'connecting');

      pc.onicecandidate = (event) => {
        const sock = socketRef.current;
        const rId = roomIdRef.current;
        if (event.candidate && sock && rId) {
          sock.emit('webrtc:ice', {
            roomId: rId,
            targetPeerId: peerId,
            candidate: event.candidate.toJSON(),
          });
        }
      };

      pc.ontrack = (event) => {
        const track = event.track;
        entry.remoteTracks.set(track.kind, track);
        publishRemoteStream(peerId, entry);

        const refresh = () => {
          if (peersRef.current.get(peerId) !== entry) return;
          publishRemoteStream(peerId, entry);
        };
        track.onunmute = refresh;
        track.onmute = refresh;
        track.onended = () => {
          if (entry.remoteTracks.get(track.kind)?.id === track.id) {
            entry.remoteTracks.delete(track.kind);
            refresh();
          }
        };
      };

      const checkStatsForRelay = async () => {
        try {
          const stats = await pc.getStats();
          let usingRelay = false;
          stats.forEach((report) => {
            if (report.type === 'candidate-pair' && report.state === 'succeeded' && report.nominated) {
              const localCand = stats.get(report.localCandidateId);
              const remoteCand = stats.get(report.remoteCandidateId);
              if (localCand?.candidateType === 'relay' || remoteCand?.candidateType === 'relay') {
                usingRelay = true;
              }
            }
          });
          setPeerStatus(peerId, usingRelay ? 'relay' : 'connected');
        } catch {
          setPeerStatus(peerId, 'connected');
        }
      };

      const handlePossibleFailure = () => {
        const state = pc.iceConnectionState;
        const connState = pc.connectionState;
        if (state === 'connected' || state === 'completed' || connState === 'connected') {
          if (entry.disconnectTimer) {
            window.clearTimeout(entry.disconnectTimer);
            entry.disconnectTimer = null;
          }
          entry.restartAttempts = 0;
          void checkStatsForRelay();
          return;
        }
        if (state === 'failed' || connState === 'failed') {
          if (entry.restartAttempts < 3) {
            entry.restartAttempts += 1;
            setPeerStatus(peerId, 'connecting');
            window.setTimeout(() => {
              if (peersRef.current.get(peerId) === entry && entry.pc.signalingState !== 'closed') {
                void negotiatePeer(peerId, entry, true);
              }
            }, 800 * entry.restartAttempts);
          } else {
            setPeerStatus(peerId, 'failed');
          }
          return;
        }
        if (state === 'disconnected' && !entry.disconnectTimer) {
          entry.disconnectTimer = window.setTimeout(() => {
            entry.disconnectTimer = null;
            if (
              peersRef.current.get(peerId) === entry &&
              (pc.iceConnectionState === 'disconnected' || pc.iceConnectionState === 'failed')
            ) {
              if (entry.restartAttempts < 3) {
                entry.restartAttempts += 1;
                void negotiatePeer(peerId, entry, true);
              } else {
                setPeerStatus(peerId, 'failed');
              }
            }
          }, 3500);
        }
      };

      pc.oniceconnectionstatechange = handlePossibleFailure;
      pc.onconnectionstatechange = handlePossibleFailure;

      return entry;
    },
    [negotiatePeer, publishRemoteStream, setPeerStatus]
  );

  // Process incoming offer with true WebRTC Perfect Negotiation (zero glare!)
  const processIncomingOffer = useCallback(
    async (fromPeerId: string, sdp: RTCSessionDescriptionInit) => {
      const sock = socketRef.current;
      const rId = roomIdRef.current;
      const myId = selfIdRef.current;
      if (!sock || !rId || !myId) return;

      const entry = getOrCreatePeer(fromPeerId, false);
      const polite = myId < fromPeerId;

      try {
        const readyForOffer =
          !entry.makingOffer &&
          (entry.pc.signalingState === 'stable' || entry.isSettingRemoteAnswerPending);
        const offerCollision = sdp.type === 'offer' && !readyForOffer;
        entry.ignoreOffer = !polite && offerCollision;
        if (entry.ignoreOffer) return;

        entry.isSettingRemoteAnswerPending = sdp.type === 'answer';
        await entry.pc.setRemoteDescription(new RTCSessionDescription(sdp));
        entry.isSettingRemoteAnswerPending = false;

        // Bind to the ASSOCIATED transceivers (mid !== null) created by the remote offer!
        const transceivers = entry.pc.getTransceivers();
        const aT =
          transceivers.find((t) => t.mid !== null && t.receiver.track.kind === 'audio') ??
          transceivers.find((t) => t.receiver.track.kind === 'audio') ??
          null;
        const vT =
          transceivers.find((t) => t.mid !== null && t.receiver.track.kind === 'video') ??
          transceivers.find((t) => t.receiver.track.kind === 'video') ??
          null;
        if (aT) entry.audioTransceiver = aT;
        if (vT) entry.videoTransceiver = vT;
        await syncLocalTracksToPeer(entry);

        // Flush queued ICE candidates now that remoteDescription is set
        const queued = entry.pendingIce.splice(0, entry.pendingIce.length);
        for (const c of queued) {
          await entry.pc.addIceCandidate(new RTCIceCandidate(c)).catch(() => {});
        }

        if (sdp.type === 'offer') {
          const answer = await entry.pc.createAnswer();
          await entry.pc.setLocalDescription(answer);
          sock.emit('webrtc:answer', {
            roomId: rId,
            targetPeerId: fromPeerId,
            sdp: {
              type: entry.pc.localDescription!.type,
              sdp: entry.pc.localDescription!.sdp,
            },
          });
        }
      } catch {
        entry.isSettingRemoteAnswerPending = false;
      }
    },
    [getOrCreatePeer, syncLocalTracksToPeer]
  );

  // Socket WebRTC signaling listeners
  useEffect(() => {
    if (!socket || !roomId) return;

    const handleOffer = ({ fromPeerId, sdp }: { fromPeerId: string; sdp: RTCSessionDescriptionInit }) => {
      if (!inCallRef.current) {
        // Save offer briefly in case user is still tapping "Allow" on Android mic/cam prompt
        bufferedOffersRef.current.set(fromPeerId, sdp);
        return;
      }
      void processIncomingOffer(fromPeerId, sdp);
    };

    const handleAnswer = async ({
      fromPeerId,
      sdp,
    }: {
      fromPeerId: string;
      sdp: RTCSessionDescriptionInit;
    }) => {
      const entry = peersRef.current.get(fromPeerId);
      if (!entry || entry.pc.signalingState === 'closed') return;
      try {
        entry.isSettingRemoteAnswerPending = true;
        await entry.pc.setRemoteDescription(new RTCSessionDescription(sdp));
        entry.isSettingRemoteAnswerPending = false;
        const queued = entry.pendingIce.splice(0, entry.pendingIce.length);
        for (const c of queued) {
          await entry.pc.addIceCandidate(new RTCIceCandidate(c)).catch(() => {});
        }
      } catch {
        entry.isSettingRemoteAnswerPending = false;
      }
    };

    const handleIce = async ({
      fromPeerId,
      candidate,
    }: {
      fromPeerId: string;
      candidate: RTCIceCandidateInit;
    }) => {
      const entry = peersRef.current.get(fromPeerId);
      if (!inCallRef.current || !entry) {
        const list = earlyIceRef.current.get(fromPeerId) ?? [];
        if (list.length < 64) {
          list.push(candidate);
          earlyIceRef.current.set(fromPeerId, list);
        }
        return;
      }
      if (entry.ignoreOffer || entry.pc.signalingState === 'closed') return;
      if (!entry.pc.remoteDescription) {
        if (entry.pendingIce.length < 64) {
          entry.pendingIce.push(candidate);
        }
        return;
      }
      await entry.pc.addIceCandidate(new RTCIceCandidate(candidate)).catch(() => {});
    };

    const handlePeerLeft = ({ peerId }: { peerId: string }) => {
      closePeer(peerId);
    };

    socket.on('webrtc:offer', handleOffer);
    socket.on('webrtc:answer', handleAnswer);
    socket.on('webrtc:ice', handleIce);
    socket.on('webrtc:peer-left', handlePeerLeft);

    return () => {
      socket.off('webrtc:offer', handleOffer);
      socket.off('webrtc:answer', handleAnswer);
      socket.off('webrtc:ice', handleIce);
      socket.off('webrtc:peer-left', handlePeerLeft);
    };
  }, [socket, roomId, processIncomingOffer, closePeer]);

  // Connect to other in-call members deterministically (and process any buffered offers)
  useEffect(() => {
    if (!inCall || !selfId) return;
    const callPeers = members.filter((m) => m.inCall && m.id !== selfId);
    const activeIds = new Set(callPeers.map((m) => m.id));

    for (const existingId of Array.from(peersRef.current.keys())) {
      if (!activeIds.has(existingId)) {
        closePeer(existingId);
      }
    }

    for (const peer of callPeers) {
      const bufferedOffer = bufferedOffersRef.current.get(peer.id);
      if (bufferedOffer) {
        bufferedOffersRef.current.delete(peer.id);
        void processIncomingOffer(peer.id, bufferedOffer);
        continue;
      }
      if (!peersRef.current.has(peer.id) && selfId < peer.id) {
        const entry = getOrCreatePeer(peer.id, true);
        void negotiatePeer(peer.id, entry, false);
      }
    }
  }, [inCall, selfId, members, closePeer, getOrCreatePeer, negotiatePeer, processIncomingOffer]);

  // Re-sync local audio monitor & broadcast call state if selfId changes after a socket reconnect
  useEffect(() => {
    if (!inCall || !selfId || !roomId) return;
    if (localMonitorKeyRef.current && localMonitorKeyRef.current !== selfId) {
      detachAudioMonitor(localMonitorKeyRef.current);
      localMonitorKeyRef.current = null;
    }
    const stream = localStreamRef.current;
    if (stream && stream.getAudioTracks().length > 0 && localMonitorKeyRef.current !== selfId) {
      attachAudioMonitor(selfId, stream);
      localMonitorKeyRef.current = selfId;
    }
    if (lastBroadcastSelfIdRef.current !== selfId) {
      lastBroadcastSelfIdRef.current = selfId;
      onCallStateChangeRef.current({
        inCall: true,
        audioMuted: audioMutedRef.current,
        videoEnabled: videoEnabledRef.current,
        screenSharing: screenSharingRef.current,
      });
    }
  }, [inCall, selfId, roomId, attachAudioMonitor, detachAudioMonitor]);

  const stopAllLocalMedia = useCallback(() => {
    if (screenStreamRef.current) {
      screenStreamRef.current.getTracks().forEach((t) => {
        t.onended = null;
        t.stop();
      });
      screenStreamRef.current = null;
    }
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((t) => {
        t.onended = null;
        t.stop();
      });
      localStreamRef.current = null;
    }
    setLocalStream(null);
  }, []);

  const leaveCall = useCallback(() => {
    for (const peerId of Array.from(peersRef.current.keys())) {
      closePeer(peerId);
    }
    if (localMonitorKeyRef.current) {
      detachAudioMonitor(localMonitorKeyRef.current);
      localMonitorKeyRef.current = null;
    }
    if (selfIdRef.current) detachAudioMonitor(selfIdRef.current);
    lastBroadcastSelfIdRef.current = null;
    bufferedOffersRef.current.clear();
    earlyIceRef.current.clear();
    stopAllLocalMedia();
    setInCall(false);
    setAudioMuted(false);
    setVideoEnabled(false);
    setScreenSharing(false);
    setCallError(null);
    onCallStateChangeRef.current({
      inCall: false,
      audioMuted: false,
      videoEnabled: false,
      screenSharing: false,
    });
  }, [closePeer, detachAudioMonitor, stopAllLocalMedia]);

  // Reset all call state & resources automatically if room changes or hook unmounts
  useEffect(() => {
    return () => {
      for (const peerId of Array.from(peersRef.current.keys())) {
        const entry = peersRef.current.get(peerId);
        if (entry) {
          if (entry.disconnectTimer) window.clearTimeout(entry.disconnectTimer);
          entry.pc.ontrack = null;
          entry.pc.onicecandidate = null;
          entry.pc.onconnectionstatechange = null;
          entry.pc.oniceconnectionstatechange = null;
          entry.pc.onnegotiationneeded = null;
          entry.pc.close();
        }
      }
      peersRef.current.clear();
      bufferedOffersRef.current.clear();
      earlyIceRef.current.clear();
      for (const entry of analysersRef.current.values()) {
        try {
          entry.source.disconnect();
        } catch {
          // ignore
        }
      }
      analysersRef.current.clear();
      localMonitorKeyRef.current = null;
      lastBroadcastSelfIdRef.current = null;
      stopAllLocalMedia();
      setInCall(false);
      setAudioMuted(false);
      setVideoEnabled(false);
      setScreenSharing(false);
      setRemoteStreams({});
      setPeerStates({});
      setSpeakingPeers({});
      setCallError(null);
    };
  }, [roomId, stopAllLocalMedia]);

  const joinCall = useCallback(
    async (withVideo: boolean) => {
      if (mediaPendingRef.current || inCallRef.current) return;
      mediaPendingRef.current = true;
      setCallError(null);
      try {
        await refreshIceServers();
        let stream: MediaStream | null = null;
        let hasVideo = false;
        let hasAudio = false;

        if (!navigator.mediaDevices?.getUserMedia) {
          setCallError(
            'Camera/mic requires HTTPS or localhost. Use a Cloudflare Quick Tunnel link when inviting remote friends.'
          );
          stream = new MediaStream();
        } else {
          try {
            stream = await navigator.mediaDevices.getUserMedia({
              audio: {
                echoCancellation: true,
                noiseSuppression: true,
                autoGainControl: true,
              },
              video: withVideo
                ? {
                    facingMode: 'user',
                    width: { ideal: 640 },
                    height: { ideal: 360 },
                    frameRate: { ideal: 24 },
                  }
                : false,
            });
            hasAudio = stream.getAudioTracks().length > 0;
            hasVideo = stream.getVideoTracks().length > 0;
          } catch {
            // Fallback 1: try audio-only if camera failed
            try {
              stream = await navigator.mediaDevices.getUserMedia({
                audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
                video: false,
              });
              hasAudio = stream.getAudioTracks().length > 0;
              if (withVideo) {
                setCallError('Camera unavailable — joined with microphone only.');
              }
            } catch {
              // Fallback 2: try video-only if mic failed
              if (withVideo) {
                try {
                  stream = await navigator.mediaDevices.getUserMedia({
                    audio: false,
                    video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 360 } },
                  });
                  hasVideo = stream.getVideoTracks().length > 0;
                  setCallError('Microphone unavailable — joined with camera only.');
                } catch {
                  stream = new MediaStream();
                  setCallError('No microphone/camera permission — joined in listen-only mode.');
                }
              } else {
                stream = new MediaStream();
                setCallError('No microphone permission — joined in listen-only mode.');
              }
            }
          }
        }

        // Ensure AudioContext unlocks on user gesture so speaking rings & ducking work immediately
        try {
          if (audioCtxRef.current?.state === 'suspended') {
            void audioCtxRef.current.resume();
          }
        } catch {
          // ignore
        }

        localStreamRef.current = stream;
        audioMutedRef.current = !hasAudio;
        videoEnabledRef.current = hasVideo;
        screenSharingRef.current = false;
        setLocalStream(stream);
        setInCall(true);
        setAudioMuted(!hasAudio);
        setVideoEnabled(hasVideo);
        setScreenSharing(false);

        const curSelfId = selfIdRef.current;
        if (curSelfId && hasAudio) {
          attachAudioMonitor(curSelfId, stream);
          localMonitorKeyRef.current = curSelfId;
        }
        lastBroadcastSelfIdRef.current = curSelfId;

        onCallStateChangeRef.current({
          inCall: true,
          audioMuted: !hasAudio,
          videoEnabled: hasVideo,
          screenSharing: false,
        });
      } finally {
        mediaPendingRef.current = false;
      }
    },
    [attachAudioMonitor, refreshIceServers]
  );

  const retryCalls = useCallback(() => {
    setCallError(null);
    void (async () => {
      await refreshIceServers();
      const myId = selfIdRef.current;
      if (!myId || !inCallRef.current) return;
      const activePeers = membersRef.current.filter((m) => m.inCall && m.id !== myId);
      for (const peer of activePeers) {
        const existing = peersRef.current.get(peer.id);
        if (
          existing &&
          existing.pc.signalingState !== 'closed' &&
          existing.pc.iceConnectionState !== 'failed' &&
          existing.pc.connectionState !== 'failed'
        ) {
          existing.restartAttempts = 0;
          setPeerStatus(peer.id, 'connecting');
          void negotiatePeer(peer.id, existing, true);
        } else {
          closePeer(peer.id);
          const entry = getOrCreatePeer(peer.id, true);
          void negotiatePeer(peer.id, entry, true);
        }
      }
    })();
  }, [refreshIceServers, setPeerStatus, closePeer, getOrCreatePeer, negotiatePeer]);

  const toggleMute = useCallback(() => {
    const stream = localStreamRef.current;
    if (!stream) return;
    const tracks = stream.getAudioTracks();
    if (tracks.length === 0) return;
    const nextMuted = !audioMuted;
    audioMutedRef.current = nextMuted;
    tracks.forEach((t) => {
      t.enabled = !nextMuted;
    });
    const activeTrack = !nextMuted ? tracks.find((t) => t.readyState === 'live') ?? null : null;
    for (const entry of peersRef.current.values()) {
      if (entry.pc.signalingState !== 'closed' && entry.audioTransceiver) {
        void entry.audioTransceiver.sender.replaceTrack(activeTrack).catch(() => {});
      }
    }
    setAudioMuted(nextMuted);
    onCallStateChange({
      inCall: true,
      audioMuted: nextMuted,
      videoEnabled,
      screenSharing,
    });
  }, [audioMuted, videoEnabled, screenSharing, onCallStateChange]);

  const replaceVideoTrackOnPeers = useCallback(
    async (newTrack: MediaStreamTrack | null) => {
      const stream = localStreamRef.current;
      if (!stream) return;

      for (const oldTrack of stream.getVideoTracks()) {
        stream.removeTrack(oldTrack);
        oldTrack.stop();
      }
      if (newTrack) {
        stream.addTrack(newTrack);
      }

      const refreshed = new MediaStream(stream.getTracks());
      localStreamRef.current = refreshed;
      setLocalStream(refreshed);

      for (const [peerId, entry] of peersRef.current.entries()) {
        if (entry.pc.signalingState === 'closed') continue;
        await syncLocalTracksToPeer(entry);
        await negotiatePeer(peerId, entry, false);
      }
    },
    [syncLocalTracksToPeer, negotiatePeer]
  );

  const toggleVideo = useCallback(async () => {
    if (!inCallRef.current || mediaPendingRef.current) return;
    mediaPendingRef.current = true;
    setCallError(null);

    try {
      if (videoEnabledRef.current && !screenSharingRef.current) {
        await replaceVideoTrackOnPeers(null);
        videoEnabledRef.current = false;
        setVideoEnabled(false);
        onCallStateChangeRef.current({
          inCall: true,
          audioMuted: audioMutedRef.current,
          videoEnabled: false,
          screenSharing: false,
        });
        return;
      }

      const cam = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: 'user',
          width: { ideal: 640 },
          height: { ideal: 360 },
          frameRate: { ideal: 24 },
        },
      });
      const track = cam.getVideoTracks()[0];
      if (!track) return;
      if (!inCallRef.current) {
        track.stop();
        return;
      }
      if (screenStreamRef.current) {
        screenStreamRef.current.getTracks().forEach((t) => {
          t.onended = null;
          t.stop();
        });
        screenStreamRef.current = null;
      }
      await replaceVideoTrackOnPeers(track);
      videoEnabledRef.current = true;
      screenSharingRef.current = false;
      setVideoEnabled(true);
      setScreenSharing(false);
      onCallStateChangeRef.current({
        inCall: true,
        audioMuted: audioMutedRef.current,
        videoEnabled: true,
        screenSharing: false,
      });
    } catch {
      setCallError('Could not access camera.');
    } finally {
      mediaPendingRef.current = false;
    }
  }, [replaceVideoTrackOnPeers]);

  const toggleScreenShare = useCallback(async () => {
    if (!inCallRef.current || mediaPendingRef.current) return;
    mediaPendingRef.current = true;
    setCallError(null);

    try {
      if (screenSharingRef.current) {
        if (screenStreamRef.current) {
          screenStreamRef.current.getTracks().forEach((t) => {
            t.onended = null;
            t.stop();
          });
          screenStreamRef.current = null;
        }
        await replaceVideoTrackOnPeers(null);
        screenSharingRef.current = false;
        videoEnabledRef.current = false;
        setScreenSharing(false);
        setVideoEnabled(false);
        onCallStateChangeRef.current({
          inCall: true,
          audioMuted: audioMutedRef.current,
          videoEnabled: false,
          screenSharing: false,
        });
        return;
      }

      const display = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: 30 } },
        audio: false,
      });
      const track = display.getVideoTracks()[0];
      if (!track) return;
      if (!inCallRef.current) {
        track.stop();
        return;
      }
      screenStreamRef.current = display;
      track.onended = () => {
        screenStreamRef.current = null;
        if (!inCallRef.current) return;
        void replaceVideoTrackOnPeers(null);
        screenSharingRef.current = false;
        videoEnabledRef.current = false;
        setScreenSharing(false);
        setVideoEnabled(false);
        onCallStateChangeRef.current({
          inCall: true,
          audioMuted: audioMutedRef.current,
          videoEnabled: false,
          screenSharing: false,
        });
      };
      await replaceVideoTrackOnPeers(track);
      screenSharingRef.current = true;
      videoEnabledRef.current = true;
      setScreenSharing(true);
      setVideoEnabled(true);
      onCallStateChangeRef.current({
        inCall: true,
        audioMuted: audioMutedRef.current,
        videoEnabled: true,
        screenSharing: true,
      });
    } catch {
      // User cancelled screen picker
    } finally {
      mediaPendingRef.current = false;
    }
  }, [replaceVideoTrackOnPeers]);

  const someoneSpeaking = Object.entries(speakingPeers).some(
    ([peerId, speaking]) => speaking && peerId !== selfId
  );

  return {
    inCall,
    audioMuted,
    videoEnabled,
    screenSharing,
    deafened,
    setDeafened,
    callError,
    localStream,
    remoteStreams,
    speakingPeers,
    peerStates,
    someoneSpeaking,
    joinCall,
    leaveCall,
    retryCalls,
    toggleMute,
    toggleVideo,
    toggleScreenShare,
  };
}
