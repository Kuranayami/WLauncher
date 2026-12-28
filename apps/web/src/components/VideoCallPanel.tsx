import { useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  HeadphoneOff,
  Headphones,
  Mic,
  MicOff,
  MonitorUp,
  PhoneCall,
  PhoneOff,
  Video,
  VideoOff,
  Volume2,
  Waves,
} from 'lucide-react';
import type { RoomMember } from '@wlauncher/shared';

interface PeerTileProps {
  member: RoomMember;
  stream: MediaStream | null;
  isSelf: boolean;
  isSpeaking: boolean;
  deafened: boolean;
  compact: boolean;
}

function PeerTile({ member, stream, isSelf, isSpeaking, deafened, compact }: PeerTileProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [peerVolume, setPeerVolume] = useState(1);

  const hasLiveVideo = Boolean(
    stream && stream.getVideoTracks().some((t) => t.readyState === 'live' && t.enabled)
  );

  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.srcObject = hasLiveVideo ? stream : null;
    }
  }, [stream, hasLiveVideo]);

  useEffect(() => {
    if (audioRef.current && !isSelf) {
      audioRef.current.srcObject = stream;
      audioRef.current.volume = deafened ? 0 : peerVolume;
      audioRef.current.muted = deafened;
    }
  }, [stream, isSelf, deafened, peerVolume]);

  return (
    <div
      className={`relative rounded-xl overflow-hidden bg-[#151928] border transition-all group ${
        isSpeaking
          ? 'border-emerald-400 ring-2 ring-emerald-400/50 shadow-lg shadow-emerald-500/20'
          : 'border-white/10'
      } ${compact ? 'w-28 h-16 sm:w-44 sm:h-28 shrink-0' : 'aspect-video w-full'}`}
    >
      {hasLiveVideo ? (
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted={isSelf || deafened}
          className={`w-full h-full object-cover ${isSelf && !member.screenSharing ? '-scale-x-100' : ''}`}
        />
      ) : (
        <div className="w-full h-full flex flex-col items-center justify-center bg-[radial-gradient(circle_at_center,_rgba(124,92,255,0.16),_#10131e_70%)]">
          <div
            className={`rounded-full flex items-center justify-center font-bold text-white shadow-lg transition-transform ${
              isSpeaking ? 'scale-105 ring-4 ring-emerald-400/40' : ''
            } ${compact ? 'w-8 h-8 text-xs sm:w-11 sm:h-11 sm:text-base' : 'w-16 h-16 text-xl'}`}
            style={{ backgroundColor: member.avatarColor }}
          >
            {member.name[0]?.toUpperCase() || '?'}
          </div>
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
}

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
  onJoinCall: (withVideo: boolean) => void;
  onLeaveCall: () => void;
  onToggleMute: () => void;
  onToggleVideo: () => void;
  onToggleScreenShare: () => void;
  onToggleDeafen: () => void;
  onToggleVoiceDucking: () => void;
}

export function VideoCallPanel({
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
  onJoinCall,
  onLeaveCall,
  onToggleMute,
  onToggleVideo,
  onToggleScreenShare,
  onToggleDeafen,
  onToggleVoiceDucking,
}: VideoCallPanelProps) {
  const inCallMembers = members.filter((m) => m.inCall);
  const [stripCollapsed, setStripCollapsed] = useState(false);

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
}
