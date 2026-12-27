import { useCallback, useEffect, useRef, useState } from 'react';
import type { CallStateUpdate, RoomMember } from '@wlauncher/shared';
import type { TypedSocket } from '../lib/socket';

const ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
];

export interface RemotePeerMedia {
  peerId: string;
  stream: MediaStream;
}

interface UseWebRTCParams {
  socket: TypedSocket | null;
  roomId: string | null;
  selfId: string | null;
  members: RoomMember[];
  onCallStateChange: (state: Omit<CallStateUpdate, 'roomId'>) => void;
}

export function useWebRTC({
  socket,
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

  const localStreamRef = useRef<MediaStream | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const peersRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const pendingIceRef = useRef<Map<string, RTCIceCandidateInit[]>>(new Map());
  const audioCtxRef = useRef<AudioContext | null>(null);
  const analysersRef = useRef<Map<string, { analyser: AnalyserNode; source: MediaStreamAudioSourceNode; data: Uint8Array }>>(
    new Map()
  );

  const inCallRef = useRef(inCall);
  inCallRef.current = inCall;

  const attachAudioMonitor = useCallback((peerId: string, stream: MediaStream) => {
    if (stream.getAudioTracks().length === 0) return;
    try {
      if (!audioCtxRef.current) {
        const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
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
        if (peerId === selfId && audioMuted) {
          next[peerId] = false;
          continue;
        }
        entry.analyser.getByteFrequencyData(entry.data as Uint8Array<ArrayBuffer>);
        let sum = 0;
        for (let i = 0; i < entry.data.length; i++) sum += entry.data[i];
        const avg = sum / entry.data.length;
        next[peerId] = avg > 18;
      }
      setSpeakingPeers(next);
    }, 180);
    return () => window.clearInterval(interval);
  }, [inCall, selfId, audioMuted]);

  const closePeer = useCallback(
    (peerId: string) => {
      const pc = peersRef.current.get(peerId);
      if (pc) {
        pc.ontrack = null;
        pc.onicecandidate = null;
        pc.onconnectionstatechange = null;
        pc.close();
        peersRef.current.delete(peerId);
      }
      pendingIceRef.current.delete(peerId);
      detachAudioMonitor(peerId);
      setRemoteStreams((prev) => {
        if (!(peerId in prev)) return prev;
        const copy = { ...prev };
        delete copy[peerId];
        return copy;
      });
    },
    [detachAudioMonitor]
  );

  const getOrCreatePeer = useCallback(
    (peerId: string): RTCPeerConnection => {
      const existing = peersRef.current.get(peerId);
      if (existing) return existing;

      const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
      peersRef.current.set(peerId, pc);

      const stream = localStreamRef.current;
      if (stream) {
        for (const track of stream.getTracks()) {
          pc.addTrack(track, stream);
        }
      }

      pc.onicecandidate = (event) => {
        if (event.candidate && socket && roomId) {
          socket.emit('webrtc:ice', {
            roomId,
            targetPeerId: peerId,
            candidate: event.candidate.toJSON(),
          });
        }
      };

      pc.ontrack = (event) => {
        const remoteStream = event.streams[0] || new MediaStream([event.track]);
        setRemoteStreams((prev) => ({ ...prev, [peerId]: remoteStream }));
        attachAudioMonitor(peerId, remoteStream);
      };

      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
          closePeer(peerId);
        }
      };

      return pc;
    },
    [socket, roomId, attachAudioMonitor, closePeer]
  );

  const sendOfferTo = useCallback(
    async (peerId: string) => {
      if (!socket || !roomId) return;
      const pc = getOrCreatePeer(peerId);
      if (pc.signalingState !== 'stable') return;
      try {
        const offer = await pc.createOffer({ offerToReceiveAudio: true, offerToReceiveVideo: true });
        await pc.setLocalDescription(offer);
        socket.emit('webrtc:offer', {
          roomId,
          targetPeerId: peerId,
          sdp: { type: offer.type, sdp: offer.sdp },
        });
      } catch {
        // ignore transient negotiation errors
      }
    },
    [socket, roomId, getOrCreatePeer]
  );

  // Socket WebRTC signaling listeners
  useEffect(() => {
    if (!socket || !roomId) return;

    const handleOffer = async ({ fromPeerId, sdp }: { fromPeerId: string; sdp: RTCSessionDescriptionInit }) => {
      if (!inCallRef.current) return;
      const pc = getOrCreatePeer(fromPeerId);
      try {
        await pc.setRemoteDescription(new RTCSessionDescription(sdp));
        const queued = pendingIceRef.current.get(fromPeerId) ?? [];
        for (const c of queued) {
          await pc.addIceCandidate(new RTCIceCandidate(c)).catch(() => {});
        }
        pendingIceRef.current.delete(fromPeerId);

        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        socket.emit('webrtc:answer', {
          roomId,
          targetPeerId: fromPeerId,
          sdp: { type: answer.type, sdp: answer.sdp },
        });
      } catch {
        // ignore
      }
    };

    const handleAnswer = async ({ fromPeerId, sdp }: { fromPeerId: string; sdp: RTCSessionDescriptionInit }) => {
      const pc = peersRef.current.get(fromPeerId);
      if (!pc) return;
      try {
        await pc.setRemoteDescription(new RTCSessionDescription(sdp));
        const queued = pendingIceRef.current.get(fromPeerId) ?? [];
        for (const c of queued) {
          await pc.addIceCandidate(new RTCIceCandidate(c)).catch(() => {});
        }
        pendingIceRef.current.delete(fromPeerId);
      } catch {
        // ignore
      }
    };

    const handleIce = async ({ fromPeerId, candidate }: { fromPeerId: string; candidate: RTCIceCandidateInit }) => {
      const pc = peersRef.current.get(fromPeerId);
      if (!pc || !pc.remoteDescription) {
        const list = pendingIceRef.current.get(fromPeerId) ?? [];
        list.push(candidate);
        pendingIceRef.current.set(fromPeerId, list);
        return;
      }
      await pc.addIceCandidate(new RTCIceCandidate(candidate)).catch(() => {});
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
  }, [socket, roomId, getOrCreatePeer, closePeer]);

  // Connect to other in-call members using glare-free deterministic initiator rule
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
      if (!peersRef.current.has(peer.id) && selfId < peer.id) {
        void sendOfferTo(peer.id);
      }
    }
  }, [inCall, selfId, members, closePeer, sendOfferTo]);

  const stopAllLocalMedia = useCallback(() => {
    if (screenStreamRef.current) {
      screenStreamRef.current.getTracks().forEach((t) => t.stop());
      screenStreamRef.current = null;
    }
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((t) => t.stop());
      localStreamRef.current = null;
    }
    setLocalStream(null);
  }, []);

  const leaveCall = useCallback(() => {
    for (const peerId of Array.from(peersRef.current.keys())) {
      closePeer(peerId);
    }
    if (selfId) detachAudioMonitor(selfId);
    stopAllLocalMedia();
    setInCall(false);
    setAudioMuted(false);
    setVideoEnabled(false);
    setScreenSharing(false);
    setCallError(null);
    onCallStateChange({
      inCall: false,
      audioMuted: false,
      videoEnabled: false,
      screenSharing: false,
    });
  }, [closePeer, detachAudioMonitor, selfId, stopAllLocalMedia, onCallStateChange]);

  // Leave call automatically if room changes or unmounts
  useEffect(() => {
    return () => {
      if (inCallRef.current) {
        for (const peerId of Array.from(peersRef.current.keys())) {
          const pc = peersRef.current.get(peerId);
          pc?.close();
        }
        peersRef.current.clear();
        stopAllLocalMedia();
      }
    };
  }, [roomId, stopAllLocalMedia]);

  const joinCall = useCallback(
    async (withVideo: boolean) => {
      setCallError(null);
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
              ? { width: { ideal: 640 }, height: { ideal: 360 }, frameRate: { ideal: 24 } }
              : false,
          });
          hasAudio = stream.getAudioTracks().length > 0;
          hasVideo = stream.getVideoTracks().length > 0;
        } catch {
          // Fallback to audio-only if camera failed
          try {
            stream = await navigator.mediaDevices.getUserMedia({
              audio: { echoCancellation: true, noiseSuppression: true },
              video: false,
            });
            hasAudio = stream.getAudioTracks().length > 0;
            if (withVideo) {
              setCallError('Camera unavailable — joined with microphone only.');
            }
          } catch {
            // Listen-only fallback so user can still hear/see friends!
            stream = new MediaStream();
            setCallError('No microphone/camera permission — joined in listen-only mode.');
          }
        }
      }

      localStreamRef.current = stream;
      setLocalStream(stream);
      setInCall(true);
      setAudioMuted(!hasAudio);
      setVideoEnabled(hasVideo);
      setScreenSharing(false);

      if (selfId && hasAudio) {
        attachAudioMonitor(selfId, stream);
      }

      onCallStateChange({
        inCall: true,
        audioMuted: !hasAudio,
        videoEnabled: hasVideo,
        screenSharing: false,
      });
    },
    [selfId, attachAudioMonitor, onCallStateChange]
  );

  const toggleMute = useCallback(() => {
    const stream = localStreamRef.current;
    if (!stream) return;
    const tracks = stream.getAudioTracks();
    if (tracks.length === 0) return;
    const nextMuted = !audioMuted;
    tracks.forEach((t) => {
      t.enabled = !nextMuted;
    });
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

      for (const [peerId, pc] of peersRef.current.entries()) {
        const sender = pc.getSenders().find((s) => s.track?.kind === 'video');
        if (sender) {
          await sender.replaceTrack(newTrack);
        } else if (newTrack) {
          pc.addTrack(newTrack, refreshed);
          await sendOfferTo(peerId);
        }
      }
    },
    [sendOfferTo]
  );

  const toggleVideo = useCallback(async () => {
    if (!inCall) return;
    setCallError(null);

    if (videoEnabled && !screenSharing) {
      await replaceVideoTrackOnPeers(null);
      setVideoEnabled(false);
      onCallStateChange({ inCall: true, audioMuted, videoEnabled: false, screenSharing: false });
      return;
    }

    try {
      const cam = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 640 }, height: { ideal: 360 }, frameRate: { ideal: 24 } },
      });
      const track = cam.getVideoTracks()[0];
      if (!track) return;
      if (screenStreamRef.current) {
        screenStreamRef.current.getTracks().forEach((t) => t.stop());
        screenStreamRef.current = null;
      }
      await replaceVideoTrackOnPeers(track);
      setVideoEnabled(true);
      setScreenSharing(false);
      onCallStateChange({ inCall: true, audioMuted, videoEnabled: true, screenSharing: false });
    } catch {
      setCallError('Could not access camera.');
    }
  }, [inCall, videoEnabled, screenSharing, audioMuted, replaceVideoTrackOnPeers, onCallStateChange]);

  const toggleScreenShare = useCallback(async () => {
    if (!inCall) return;
    setCallError(null);

    if (screenSharing) {
      if (screenStreamRef.current) {
        screenStreamRef.current.getTracks().forEach((t) => t.stop());
        screenStreamRef.current = null;
      }
      await replaceVideoTrackOnPeers(null);
      setScreenSharing(false);
      setVideoEnabled(false);
      onCallStateChange({ inCall: true, audioMuted, videoEnabled: false, screenSharing: false });
      return;
    }

    try {
      const display = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: 30 } },
        audio: false,
      });
      const track = display.getVideoTracks()[0];
      if (!track) return;
      screenStreamRef.current = display;
      track.onended = () => {
        void replaceVideoTrackOnPeers(null);
        setScreenSharing(false);
        setVideoEnabled(false);
        onCallStateChange({ inCall: true, audioMuted, videoEnabled: false, screenSharing: false });
      };
      await replaceVideoTrackOnPeers(track);
      setScreenSharing(true);
      setVideoEnabled(true);
      onCallStateChange({ inCall: true, audioMuted, videoEnabled: true, screenSharing: true });
    } catch {
      // User cancelled screen picker
    }
  }, [inCall, screenSharing, audioMuted, replaceVideoTrackOnPeers, onCallStateChange]);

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
    someoneSpeaking,
    joinCall,
    leaveCall,
    toggleMute,
    toggleVideo,
    toggleScreenShare,
  };
}
