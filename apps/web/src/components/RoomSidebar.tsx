import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Crown,
  Film,
  Hash,
  Link2,
  ListVideo,
  Loader2,
  Lock,
  LogOut,
  MicOff,
  Pencil,
  Plus,
  Trash2,
  Tv,
  Video,
  X,
} from 'lucide-react';
import type { RoomState, RoomSummary } from '@wlauncher/shared';
import type { UserProfile } from '../hooks/useRoom';

interface RoomSidebarProps {
  rooms: RoomSummary[];
  currentRoom: RoomState;
  selfId: string | null;
  profile: UserProfile;
  speakingPeers: Record<string, boolean>;
  canControl: boolean;
  canManageRooms: boolean;
  isLocalHost?: boolean;
  onSwitchRoom: (roomId: string, passcode?: string) => Promise<{ ok: boolean; error?: string }>;
  onCreateRoom: (name: string, passcode?: string) => Promise<{ ok: boolean; error?: string }>;
  onDeleteRoom: (roomId: string) => Promise<{ ok: boolean; error?: string }>;
  onOpenEditProfile: () => void;
  onOpenShare: () => void;
  onOpenMediaPicker: () => void;
  onRemoveQueueItem: (mediaId: string) => void;
  onPlayNextQueue: () => void;
  onLeave: () => void;
}

export function RoomSidebar({
  rooms,
  currentRoom,
  selfId,
  profile,
  speakingPeers,
  canControl,
  canManageRooms,
  isLocalHost,
  onSwitchRoom,
  onCreateRoom,
  onDeleteRoom,
  onOpenEditProfile,
  onOpenShare,
  onOpenMediaPicker,
  onRemoveQueueItem,
  onPlayNextQueue,
  onLeave,
}: RoomSidebarProps) {
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [newPasscode, setNewPasscode] = useState('');
  const [roomErr, setRoomErr] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [passcodePromptRoomId, setPasscodePromptRoomId] = useState<string | null>(null);
  const [switchPasscode, setSwitchPasscode] = useState('');

  useEffect(() => {
    if (!confirmDeleteId) return;
    const t = window.setTimeout(() => setConfirmDeleteId(null), 5000);
    return () => window.clearTimeout(t);
  }, [confirmDeleteId]);

  const attemptSwitch = async (targetRoomId: string, hasPasscode: boolean, suppliedPass?: string) => {
    setRoomErr(null);
    if (hasPasscode && !isLocalHost && suppliedPass === undefined) {
      setPasscodePromptRoomId(targetRoomId);
      setSwitchPasscode('');
      return;
    }
    const res = await onSwitchRoom(targetRoomId, suppliedPass);
    if (!res.ok) {
      setRoomErr(res.error || 'Could not switch room.');
      if (hasPasscode && !isLocalHost) {
        setPasscodePromptRoomId(targetRoomId);
      }
      return;
    }
    setPasscodePromptRoomId(null);
    setSwitchPasscode('');
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    setRoomErr(null);
    const res = await onCreateRoom(newName.trim(), newPasscode.trim() || undefined);
    if (!res.ok) {
      setRoomErr(res.error || 'Could not create room.');
      return;
    }
    setNewName('');
    setNewPasscode('');
    setCreating(false);
  };

  return (
    <aside className="w-full h-full wl-bg-panel border-r flex flex-col">
      {/* App Header */}
      <div className="px-4 py-3 border-b border-white/[0.08] flex items-center justify-between">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-xl wl-btn-accent flex items-center justify-center shrink-0">
            <Tv className="w-4 h-4 text-white" />
          </div>
          <div className="min-w-0">
            <h1 className="text-sm font-bold text-white leading-tight truncate">WLauncher</h1>
            <p className="text-[10px] text-emerald-400">Localhost Watch Server</p>
          </div>
        </div>
        <button
          type="button"
          onClick={onOpenShare}
          title="Invite friends via link or QR"
          className="p-1.5 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-300 border border-cyan-500/30 transition cursor-pointer"
        >
          <Link2 className="w-4 h-4" />
        </button>
      </div>

      {/* Scrollable Sections */}
      <div className="flex-1 overflow-y-auto p-3 space-y-5">
        {/* Rooms / Channels */}
        <div>
          <div className="flex items-center justify-between px-1 mb-2">
            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
              Watch Channels
            </span>
            <button
              type="button"
              onClick={() => {
                setCreating((v) => !v);
                setRoomErr(null);
              }}
              className="px-2 py-0.5 rounded-lg bg-white/10 hover:bg-white/20 text-[10px] font-semibold text-white flex items-center gap-1 cursor-pointer"
              title="Create watch room"
            >
              <Plus className="w-3 h-3" />
              New
            </button>
          </div>

          {roomErr && (
            <div className="mb-2 px-2.5 py-1.5 rounded-lg bg-rose-500/15 border border-rose-500/35 text-[11px] text-rose-200">
              {roomErr}
            </div>
          )}

          {creating && (
            <form onSubmit={handleCreate} className="mb-2.5 p-2.5 rounded-xl wl-bg-input border space-y-2">
              <input
                type="text"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="Room name (e.g. Movie Night)..."
                maxLength={40}
                className="w-full wl-bg-elevated border rounded-lg px-2.5 py-1.5 text-xs text-white outline-none focus:border-white/30"
                autoFocus
              />
              <input
                type="password"
                value={newPasscode}
                onChange={(e) => setNewPasscode(e.target.value)}
                placeholder="Passcode (optional)"
                className="w-full wl-bg-elevated border rounded-lg px-2.5 py-1.5 text-xs text-white outline-none focus:border-white/30"
              />
              <div className="flex justify-end gap-1.5">
                <button
                  type="button"
                  onClick={() => setCreating(false)}
                  className="px-2 py-1 rounded-lg text-[11px] text-slate-400 hover:text-white cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-2.5 py-1 rounded-lg wl-btn-accent text-[11px] font-bold cursor-pointer"
                >
                  Create
                </button>
              </div>
            </form>
          )}

          <div className="space-y-1">
            {rooms.map((r) => {
              const active = r.id === currentRoom.id;
              const confirming = confirmDeleteId === r.id;
              const promptingPass = passcodePromptRoomId === r.id;
              return (
                <div key={r.id} className="space-y-1">
                  <div
                    className={`w-full flex items-center justify-between gap-1 px-2 py-1.5 rounded-xl text-xs transition border group ${
                      active
                        ? 'wl-pill-active font-semibold'
                        : 'border-transparent text-slate-400 hover:bg-white/5 hover:text-slate-200'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        if (!active) void attemptSwitch(r.id, r.hasPasscode);
                      }}
                      className="flex items-center gap-1.5 min-w-0 flex-1 text-left cursor-pointer"
                    >
                      <Hash className="w-3.5 h-3.5 shrink-0 opacity-75" />
                      <span className="truncate">{r.name}</span>
                      {r.hasPasscode && <Lock className="w-3 h-3 text-amber-400 shrink-0" />}
                    </button>

                    <div className="flex items-center gap-1 text-[10px] shrink-0">
                      {r.inCallCount > 0 && (
                        <span className="text-emerald-400 flex items-center gap-0.5">
                          <Video className="w-3 h-3" />
                          {r.inCallCount}
                        </span>
                      )}
                      <span className="px-1.5 py-0.5 rounded bg-white/5 text-slate-300">{r.memberCount}</span>

                      {canManageRooms && rooms.length > 1 && (
                        confirming ? (
                          <div className="flex items-center gap-0.5">
                            <button
                              type="button"
                              onClick={async (e) => {
                                e.stopPropagation();
                                setRoomErr(null);
                                const res = await onDeleteRoom(r.id);
                                setConfirmDeleteId(null);
                                if (!res.ok) setRoomErr(res.error || 'Could not delete room.');
                              }}
                              className="px-2 py-0.5 rounded bg-rose-600 hover:bg-rose-500 text-white font-bold cursor-pointer"
                            >
                              Delete
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setConfirmDeleteId(null);
                              }}
                              className="p-0.5 rounded hover:bg-white/10 text-slate-400 hover:text-white cursor-pointer"
                              title="Cancel"
                            >
                              <X className="w-3 h-3" />
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setRoomErr(null);
                              setConfirmDeleteId(r.id);
                            }}
                            className="p-1.5 rounded hover:bg-rose-500/20 text-slate-400 hover:text-rose-300 cursor-pointer"
                            title={`Delete #${r.name}`}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )
                      )}
                    </div>
                  </div>

                  {promptingPass && (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        void attemptSwitch(r.id, true, switchPasscode);
                      }}
                      className="flex items-center gap-1 px-2 py-1.5 rounded-xl wl-bg-input border"
                    >
                      <input
                        type="password"
                        value={switchPasscode}
                        onChange={(e) => setSwitchPasscode(e.target.value)}
                        placeholder="Room passcode..."
                        autoFocus
                        className="flex-1 min-w-0 bg-transparent text-xs text-white outline-none"
                      />
                      <button
                        type="submit"
                        className="px-2 py-0.5 rounded-lg wl-btn-accent text-[10px] font-bold cursor-pointer"
                      >
                        Join
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setPasscodePromptRoomId(null);
                          setSwitchPasscode('');
                        }}
                        className="p-0.5 text-slate-400 hover:text-white cursor-pointer"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </form>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Connected Members */}
        <div>
          <div className="px-1 mb-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-400">
            In Room — {currentRoom.members.length}
          </div>
          <div className="space-y-1.5">
            {currentRoom.members.map((m) => {
              const speaking = Boolean(speakingPeers[m.id]);
              return (
                <div
                  key={m.id}
                  className="px-2 py-1.5 rounded-lg flex items-center justify-between gap-2 bg-white/[0.02]"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <div
                      className={`w-7 h-7 rounded-full flex items-center justify-center text-[11px] font-bold text-white shrink-0 ${
                        speaking ? 'ring-2 ring-emerald-400' : ''
                      }`}
                      style={{ backgroundColor: m.avatarColor }}
                    >
                      {m.name[0]?.toUpperCase() || '?'}
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-slate-100 truncate flex items-center gap-1">
                        {m.name}
                        {m.id === selfId && <span className="text-[10px] text-slate-500">(you)</span>}
                        {m.isHost && (
                          <span title="Room Host">
                            <Crown className="w-3 h-3 text-amber-400 shrink-0" />
                          </span>
                        )}
                      </p>
                      <p className="text-[10px] text-slate-500">
                        {m.isBuffering
                          ? m.bufferProgress !== undefined
                            ? `Preloading ${m.bufferProgress}%...`
                            : 'Buffering...'
                          : m.readyToPlay && currentRoom.currentMedia
                            ? 'Ready (Zero-Lag)'
                            : m.inCall
                              ? m.videoEnabled
                                ? 'In Video Call'
                                : 'In Voice Call'
                              : 'Watching'}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {m.isBuffering && <Loader2 className="w-3.5 h-3.5 text-amber-400 animate-spin" />}
                    {!m.isBuffering && m.readyToPlay && currentRoom.currentMedia && (
                      <span title="Video preloaded and ready">
                        <CheckCircle2 className="w-3.5 h-3.5 text-cyan-400" />
                      </span>
                    )}
                    {m.inCall && m.audioMuted && <MicOff className="w-3.5 h-3.5 text-rose-400" />}
                    {m.inCall && !m.audioMuted && (
                      <span className={`w-2 h-2 rounded-full ${speaking ? 'bg-emerald-400' : 'bg-emerald-600/60'}`} />
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Up Next Queue */}
        <div>
          <div className="flex items-center justify-between px-1 mb-1.5">
            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1">
              <ListVideo className="w-3.5 h-3.5" />
              Up Next ({currentRoom.queue.length})
            </span>
            <button
              type="button"
              onClick={onOpenMediaPicker}
              className="text-[10px] text-violet-300 hover:text-violet-200 cursor-pointer"
            >
              + Add
            </button>
          </div>
          {currentRoom.queue.length === 0 ? (
            <p className="text-[11px] text-slate-500 px-1">Queue is empty. Add episodes for auto-next.</p>
          ) : (
            <div className="space-y-1.5">
              {currentRoom.queue.map((item, idx) => (
                <div
                  key={item.id}
                  className="px-2.5 py-2 rounded-lg bg-[#0b0d14] border border-white/5 flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <p className="text-[11px] font-medium text-slate-200 truncate">
                      {idx + 1}. {item.title}
                    </p>
                    <p className="text-[10px] text-slate-500 truncate">Added by {item.addedBy}</p>
                  </div>
                  {canControl && (
                    <button
                      type="button"
                      onClick={() => onRemoveQueueItem(item.id)}
                      className="p-1 text-slate-500 hover:text-rose-400 cursor-pointer"
                      title="Remove from queue"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  )}
                </div>
              ))}
              {canControl && (
                <button
                  type="button"
                  onClick={onPlayNextQueue}
                  className="w-full py-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-[11px] text-cyan-300 font-medium cursor-pointer"
                >
                  Play Next Now
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Footer Actions + Editable Profile Bar */}
      <div className="p-3 border-t border-white/[0.08] space-y-2 wl-bg-input">
        <button
          type="button"
          onClick={onOpenEditProfile}
          className="w-full px-2.5 py-2 rounded-xl wl-bg-elevated border hover:border-white/25 flex items-center justify-between gap-2 transition cursor-pointer"
          title="Edit your display name & avatar"
        >
          <div className="flex items-center gap-2 min-w-0">
            <div
              className="w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold text-white shrink-0"
              style={{ backgroundColor: profile.avatarColor }}
            >
              {(profile.name[0] || '?').toUpperCase()}
            </div>
            <div className="min-w-0 text-left">
              <p className="text-xs font-bold text-white truncate">{profile.name || 'Guest'}</p>
              <p className="text-[10px] text-slate-400">Edit username</p>
            </div>
          </div>
          <Pencil className="w-3.5 h-3.5 text-slate-400 shrink-0" />
        </button>

        <button
          type="button"
          onClick={onOpenMediaPicker}
          className="w-full py-2.5 rounded-xl wl-pill-active border text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer hover:brightness-110 transition"
        >
          <Film className="w-3.5 h-3.5" />
          Load Anime / Movie
        </button>
        <button
          type="button"
          onClick={onLeave}
          className="w-full py-1.5 rounded-lg hover:bg-white/5 text-xs text-slate-400 hover:text-rose-300 flex items-center justify-center gap-1.5 transition cursor-pointer"
        >
          <LogOut className="w-3.5 h-3.5" />
          Leave Room
        </button>
      </div>
    </aside>
  );
}
