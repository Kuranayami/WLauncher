import { memo, useCallback, useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  HeadphoneOff,
  Headphones,
  Loader2,
  Mic,
  MicOff,
  MonitorUp,
  PhoneCall,
  PhoneOff,
  RefreshCw,
  Video,
  VideoOff,
  Volume2,
  Waves,
} from 'lucide-react';
import type { RoomMember } from '@wlauncher/shared';
import type { PeerConnectionStatus } from '../hooks/useWebRTC';
import { UserAvatar } from './UserAvatar';

interface PeerTileProps {
  member: RoomMember;
  stream: MediaStream | null;
  isSelf: boolean;
  isSpeaking: boolean;
  deafened: boolean;
  compact: boolean;
  connectionState?: PeerConnectionStatus;
  onAudioBlocked?: () => void;
  audioUnlockSeq?: number;
}

const PeerTile = memo(function PeerTile({
  member,
  stream,
  isSelf,
  isSpeaking,
  deafened,
  compact,
  connectionState,
  onAudioBlocked,
  audioUnlockSeq,
}: PeerTileProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [peerVolume, setPeerVolume] = useState(1);
  const [, setTrackRevision] = useState(0);

  // Re-render immediately if a remote track unmutes/mutes/ends after initial attach
  useEffect(() => {
    if (!stream) return;
    const bump = () => setTrackRevision((n) => n + 1);
    const tracks = stream.getTracks();
    tracks.forEach((t) => {
      t.addEventListener('unmute', bump);
      t.addEventListener('mute', bump);
      t.addEventListener('ended', bump);
    });
    stream.addEventListener('addtrack', bump);
    stream.addEventListener('removetrack', bump);
    return () => {
      tracks.forEach((t) => {
        t.removeEventListener('unmute', bump);
        t.removeEventListener('mute', bump);
        t.removeEventListener('ended', bump);
      });
      stream.removeEventListener('addtrack', bump);
      stream.removeEventListener('removetrack', bump);
    };
  }, [stream]);

  const hasVideoTrack = Boolean(
    stream && stream.getVideoTracks().some((t) => t.readyState === 'live' && t.enabled)
  );
  const hasUnmutedVideoTrack = Boolean(
    stream && stream.getVideoTracks().some((t) => t.readyState === 'live' && t.enabled && !t.muted)
  );
  const [hasDecodedFrame, setHasDecodedFrame] = useState(false);

  // Reset decoded frame flag when remote peer turns off camera so frozen last frame doesn't linger
  useEffect(() => {
    if (!hasVideoTrack || (!isSelf && !member.videoEnabled && !hasUnmutedVideoTrack)) {
      setHasDecodedFrame(false);
    }
  }, [hasVideoTrack, isSelf, member.videoEnabled, hasUnmutedVideoTrack]);

  const hasLiveVideo = Boolean(
    hasVideoTrack && (isSelf || member.videoEnabled || (hasDecodedFrame && hasUnmutedVideoTrack))
  );

  useEffect(() => {
    const vid = videoRef.current;
    if (!vid) return;
    if (hasVideoTrack && stream) {
      if (vid.srcObject !== stream) vid.srcObject = stream;
      vid.play().catch(() => {});
    } else {
      vid.srcObject = null;
      setHasDecodedFrame(false);
    }
  }, [stream, hasVideoTrack]);

  useEffect(() => {
    const aud = audioRef.current;
    if (!aud || isSelf) return;
    if (aud.srcObject !== stream) aud.srcObject = stream;
    // Double-silence remote audio when either we are deafened OR the remote peer muted their mic!
    const shouldSilence = deafened || member.audioMuted;
    aud.volume = shouldSilence ? 0 : peerVolume;
    aud.muted = shouldSilence;
    if (shouldSilence) {
      aud.pause();
    } else if (stream && stream.getAudioTracks().some((t) => t.readyState === 'live')) {
      aud.play().catch(() => {
        onAudioBlocked?.();
      });
    }
  }, [stream, isSelf, deafened, member.audioMuted, peerVolume, audioUnlockSeq, onAudioBlocked]);

  return (
    <div
      className={`relative rounded-xl overflow-hidden bg-[#151928] border transition-all group ${
        isSpeaking
          ? 'border-emerald-400 ring-2 ring-emerald-400/50 shadow-lg shadow-emerald-500/20'
          : 'border-white/10'
      } ${compact ? 'w-28 h-16 sm:w-44 sm:h-28 shrink-0' : 'aspect-video w-full'}`}
    >
      {hasVideoTrack && (
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          onLoadedData={() => setHasDecodedFrame(true)}
          onPlaying={() => setHasDecodedFrame(true)}
          onResize={(e) => {
            if (e.currentTarget.videoWidth > 0) setHasDecodedFrame(true);
          }}
          className={`w-full h-full object-cover ${isSelf && !member.screenSharing ? '-scale-x-100' : ''} ${
            hasLiveVideo ? 'opacity-100' : 'opacity-0'
          }`}
        />
      )}
      {!hasLiveVideo && (
        <div className="absolute inset-0 w-full h-full flex flex-col items-center justify-center wl-bg-elevated">
          <UserAvatar
            name={member.name}
            avatarUrl={member.avatarUrl}
            className={`shadow-lg transition-transform ${
              isSpeaking ? 'scale-105 ring-4 ring-emerald-400/40' : ''
            } ${compact ? 'w-9 h-9 sm:w-11 sm:h-11' : 'w-16 h-16'}`}
            iconClassName={compact ? 'w-4 h-4 sm:w-5 sm:h-5' : 'w-7 h-7'}
          />
        </div>
      )}

      {/* Connection status indicator for remote peers */}
      {!isSelf && connectionState === 'connecting' && (
        <div className="absolute top-1.5 left-1.5 flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-black/75 text-[9px] font-semibold text-amber-300 border border-amber-500/30">
          <Loader2 className="w-2.5 h-2.5 animate-spin" />
          Connecting
        </div>
      )}
      {!isSelf && connectionState === 'failed' && (
        <div className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded-md bg-rose-600/90 text-[9px] font-bold text-white">
          Blocked (NAT)
        </div>
      )}
      {!isSelf && connectionState === 'relay' && (
        <div className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded-md bg-cyan-600/75 text-[9px] font-semibold text-white">
          Relay
        </div>
      )}

      {/* Hidden audio element for remote peer voice */}
      {!isSelf && <audio ref={audioRef} autoPlay playsInline />}

      {/* Bottom Name & Status Pill */}
      <div className="absolute bottom-1.5 inset-x-1.5 flex items-center justify-between gap-1">
        <span className="text-[11px] font-medium text-white bg-black/70 backdrop-blur px-2 py-0.5 rounded-md truncate">
          {member.name}
          {isSelf ? ' (You)' : ''}
        </span>
        <div className="flex items-center gap-1">
          {member.screenSharing && (
            <span className="text-[9px] font-bold uppercase px-1.5 py-0.5 rounded bg-rose-500 text-white">
              Live
            </span>
          )}
          {member.audioMuted && (
            <span className="p-1 rounded-md bg-rose-500/90 text-white">
              <MicOff className="w-2.5 h-2.5" />
            </span>
          )}
        </div>
      </div>

      {/* Per-user volume slider on hover for remote peers */}
      {!isSelf && (
        <div className="absolute top-1.5 right-1.5 opacity-0 group-hover:opacity-100 transition bg-black/80 backdrop-blur px-2 py-1 rounded-lg flex items-center gap-1.5">
          <Volume2 className="w-3 h-3 text-slate-300" />
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={peerVolume}
            onChange={(e) => setPeerVolume(Number(e.target.value))}
            className="w-14 h-1 accent-emerald-400 cursor-pointer"
            title={`Volume for ${member.name}`}
          />
        </div>
      )}
    </div>
  );
});

interface VideoCallPanelProps {
  mode: 'strip' | 'grid';
  selfId: string | null;
  members: RoomMember[];
  inCall: boolean;
  audioMuted: boolean;
  videoEnabled: boolean;
  screenSharing: boolean;
  deafened: boolean;
  voiceDucking: boolean;
  callError: string | null;
  localStream: MediaStream | null;
  remoteStreams: Record<string, MediaStream>;
  speakingPeers: Record<string, boolean>;
  peerStates?: Record<string, PeerConnectionStatus>;
  onJoinCall: (withVideo: boolean) => void;
  onLeaveCall: () => void;
  onRetryCalls?: () => void;
  onToggleMute: () => void;
  onToggleVideo: () => void;
  onToggleScreenShare: () => void;
  onToggleDeafen: () => void;
  onToggleVoiceDucking: () => void;
}

export const VideoCallPanel = memo(function VideoCallPanel({
  mode,
  selfId,
  members,
  inCall,
  audioMuted,
  videoEnabled,
  screenSharing,
  deafened,
  voiceDucking,
  callError,
  localStream,
  remoteStreams,
  speakingPeers,
  peerStates = {},
  onJoinCall,
  onLeaveCall,
  onRetryCalls,
  onToggleMute,
  onToggleVideo,
  onToggleScreenShare,
  onToggleDeafen,
  onToggleVoiceDucking,
}: VideoCallPanelProps) {
  const inCallMembers = members.filter((m) => m.inCall);
  const [stripCollapsed, setStripCollapsed] = useState(false);
  const [audioBlocked, setAudioBlocked] = useState(false);
  const [audioUnlockSeq, setAudioUnlockSeq] = useState(0);
  const handleAudioBlocked = useCallback(() => setAudioBlocked(true), []);
  const hasFailedPeer = Object.values(peerStates).some((s) => s === 'failed');

  return (
    <div
      className={`wl-bg-panel border-t flex flex-col ${
        mode === 'grid' ? 'h-full p-4' : 'px-2.5 sm:px-3 py-1.5 sm:py-2.5'
      }`}
    >
      {/* Top Bar / Call Controls */}
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
          <span
            className={`w-2 h-2 rounded-full shrink-0 ${
              inCallMembers.length > 0 ? 'bg-emerald-400 animate-pulse' : 'bg-slate-600'
            }`}
          />
          <span className="text-[11px] sm:text-xs font-semibold text-slate-200 truncate">
            <span className="hidden sm:inline">Voice &amp; Video Call</span>
            <span className="sm:hidden">Call</span>
            <span className="text-slate-400 font-normal ml-1">
              ({inCallMembers.length})
            </span>
          </span>
          {mode === 'strip' && inCallMembers.length > 0 && (
            <button
              type="button"
              onClick={() => setStripCollapsed((c) => !c)}
              className="p-1 rounded-md hover:bg-white/10 text-zinc-400 hover:text-white cursor-pointer"
              title={stripCollapsed ? 'Show call tiles' : 'Hide call tiles (keep audio live)'}
            >
              {stripCollapsed ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </button>
          )}
          {callError && (
            <span className="text-[11px] text-amber-300 bg-amber-500/10 border border-amber-500/25 px-2 py-0.5 rounded-md truncate">
              {callError}
            </span>
          )}
          {inCall && audioBlocked && (
            <button
              type="button"
              onClick={() => {
                setAudioBlocked(false);
                setAudioUnlockSeq((n) => n + 1);
              }}
              className="text-[10px] font-bold px-2 py-0.5 rounded-md bg-emerald-500 text-black cursor-pointer animate-pulse"
            >
              Tap to Enable Call Audio
            </button>
          )}
          {inCall && hasFailedPeer && (
            <span className="text-[10px] text-rose-200 bg-rose-500/15 border border-rose-500/35 px-2 py-0.5 rounded-md">
              P2P blocked — try Retry or add TURN in Share Link
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {!inCall ? (
            <>
              <button
                type="button"
                onClick={() => onJoinCall(false)}
                className="px-2.5 sm:px-3 py-1 sm:py-1.5 rounded-xl bg-emerald-600/20 hover:bg-emerald-600/35 border border-emerald-500/40 text-emerald-300 text-[11px] sm:text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer"
              >
                <PhoneCall className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Join Voice</span>
                <span className="sm:hidden">Voice</span>
              </button>
              <button
                type="button"
                onClick={() => onJoinCall(true)}
                className="px-2.5 sm:px-3 py-1 sm:py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] sm:text-xs font-semibold flex items-center gap-1.5 shadow-md shadow-emerald-600/25 transition cursor-pointer"
              >
                <Video className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Join Video Call</span>
                <span className="sm:hidden">Video</span>
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={onToggleMute}
                title={audioMuted ? 'Unmute Mic' : 'Mute Mic'}
                className={`p-2 rounded-xl text-xs transition cursor-pointer ${
                  audioMuted
                    ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
                    : 'bg-white/10 hover:bg-white/15 text-white'
                }`}
              >
                {audioMuted ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
              </button>

              <button
                type="button"
                onClick={onToggleVideo}
                title={videoEnabled ? 'Turn Off Camera' : 'Turn On Camera'}
                className={`p-2 rounded-xl text-xs transition cursor-pointer ${
                  videoEnabled && !screenSharing
                    ? 'bg-violet-600 text-white'
                    : 'bg-white/10 hover:bg-white/15 text-slate-200'
                }`}
              >
                {videoEnabled && !screenSharing ? <Video className="w-4 h-4" /> : <VideoOff className="w-4 h-4" />}
              </button>

              <button
                type="button"
                onClick={onToggleScreenShare}
                title={screenSharing ? 'Stop Screen Share' : 'Share Screen / Anime Tab'}
                className={`p-2 rounded-xl text-xs transition cursor-pointer ${
                  screenSharing
                    ? 'bg-cyan-600 text-white'
                    : 'bg-white/10 hover:bg-white/15 text-slate-200'
                }`}
              >
                <MonitorUp className="w-4 h-4" />
              </button>

              <button
                type="button"
                onClick={onToggleDeafen}
                title={deafened ? 'Undeafen' : 'Deafen Call Audio'}
                className={`p-2 rounded-xl text-xs transition cursor-pointer ${
                  deafened
                    ? 'bg-amber-500/25 text-amber-300 border border-amber-500/40'
                    : 'bg-white/10 hover:bg-white/15 text-slate-200'
                }`}
              >
                {deafened ? <HeadphoneOff className="w-4 h-4" /> : <Headphones className="w-4 h-4" />}
              </button>

              <button
                type="button"
                onClick={onToggleVoiceDucking}
                title="Voice Ducking: automatically lowers movie volume when friends talk"
                className={`px-2.5 py-1.5 rounded-xl text-[11px] font-medium flex items-center gap-1 transition cursor-pointer ${
                  voiceDucking
                    ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/35'
                    : 'bg-white/5 text-slate-400 hover:text-slate-200'
                }`}
              >
                <Waves className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Ducking</span>
              </button>

              {onRetryCalls && hasFailedPeer && (
                <button
                  type="button"
                  onClick={onRetryCalls}
                  title="Reconnect call"
                  className="p-2 rounded-xl bg-amber-500/20 hover:bg-amber-500/35 text-amber-200 border border-amber-500/40 cursor-pointer"
                >
                  <RefreshCw className="w-4 h-4" />
                </button>
              )}

              <button
                type="button"
                onClick={onLeaveCall}
                title="Leave Call"
                className="px-3 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                <PhoneOff className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Leave</span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* Participant Tiles (always mounted when in call so audio keeps playing; visually hidden when collapsed) */}
      {inCallMembers.length > 0 ? (
        <div
          className={
            mode === 'grid'
              ? 'mt-4 flex-1 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 content-center max-w-5xl w-full mx-auto overflow-y-auto'
              : stripCollapsed
                ? 'sr-only'
                : 'mt-1.5 sm:mt-2.5 flex items-center gap-2 overflow-x-auto pb-0.5'
          }
        >
          {inCallMembers.map((member) => {
            const isSelf = member.id === selfId;
            return (
              <PeerTile
                key={member.id}
                member={member}
                stream={isSelf ? localStream : remoteStreams[member.id] ?? null}
                isSelf={isSelf}
                isSpeaking={Boolean(speakingPeers[member.id])}
                deafened={deafened}
                compact={mode === 'strip'}
                connectionState={isSelf ? undefined : peerStates[member.id]}
                audioUnlockSeq={audioUnlockSeq}
                onAudioBlocked={handleAudioBlocked}
              />
            );
          })}
        </div>
      ) : (
        mode === 'grid' && (
          <div className="flex-1 flex flex-col items-center justify-center text-center text-slate-400 gap-2">
            <Video className="w-10 h-10 text-slate-600" />
            <p className="text-sm font-medium text-slate-300">Nobody is in the video call yet</p>
            <p className="text-xs text-slate-500">Click &ldquo;Join Video Call&rdquo; above to hang out with friends while watching!</p>
          </div>
        )
      )}
    </div>
  );
});
