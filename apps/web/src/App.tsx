import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Bookmark,
  Compass,
  Film,
  LayoutGrid,
  Link2,
  Loader2,
  Magnet,
  MessageSquare,
  Palette,
  PanelLeft,
  PhoneCall,
  Tv,
  Users,
} from 'lucide-react';
import type { WatchlistEntry } from '@wlauncher/shared';
import { getApiBaseUrl, getSavedServerUrl, setSavedServerUrl } from './lib/socket';
import { applyTheme, getSavedThemeId, type ThemeId } from './lib/themes';
import { useRoom, type UserProfile } from './hooks/useRoom';
import { useWebRTC } from './hooks/useWebRTC';
import { JoinScreen } from './components/JoinScreen';
import { RoomSidebar } from './components/RoomSidebar';
import { SyncedPlayer } from './components/SyncedPlayer';
import { VideoCallPanel } from './components/VideoCallPanel';
import { ChatPanel } from './components/ChatPanel';
import { DesktopTitlebar, isTauriDesktop } from './components/DesktopTitlebar';
import { UserAvatar } from './components/UserAvatar';

const MediaPickerModal = lazy(() =>
  import('./components/MediaPickerModal').then((m) => ({ default: m.MediaPickerModal }))
);
const ShareModal = lazy(() =>
  import('./components/ShareModal').then((m) => ({ default: m.ShareModal }))
);
const DiscoverHub = lazy(() =>
  import('./components/DiscoverHub').then((m) => ({ default: m.DiscoverHub }))
);
const TorrentsPanel = lazy(() =>
  import('./components/TorrentsPanel').then((m) => ({ default: m.TorrentsPanel }))
);
const WatchlistPanel = lazy(() =>
  import('./components/WatchlistPanel').then((m) => ({ default: m.WatchlistPanel }))
);
const ThemePickerModal = lazy(() =>
  import('./components/ThemePickerModal').then((m) => ({ default: m.ThemePickerModal }))
);
const ProfileModal = lazy(() =>
  import('./components/ProfileModal').then((m) => ({ default: m.ProfileModal }))
);

type NavSection = 'watch' | 'discover' | 'torrents' | 'watchlist';

interface SavedSession {
  roomId: string;
  passcode?: string;
  activeNav?: NavSection;
}

const SESSION_KEY = 'wlauncher_session';

function loadSavedProfile(): UserProfile {
  try {
    const raw = localStorage.getItem('wlauncher_profile');
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<UserProfile>;
      if (parsed.name) {
        return {
          name: parsed.name,
          avatarColor: parsed.avatarColor || '#27272a',
          avatarUrl: typeof parsed.avatarUrl === 'string' ? parsed.avatarUrl : undefined,
        };
      }
    }
  } catch {
    // ignore
  }
  return { name: '', avatarColor: '#27272a' };
}

function loadSavedSession(): SavedSession | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SavedSession>;
    if (parsed.roomId) {
      return {
        roomId: parsed.roomId,
        passcode: parsed.passcode,
        activeNav: parsed.activeNav,
      };
    }
  } catch {
    // ignore
  }
  return null;
}

function saveSession(session: SavedSession | null): void {
  try {
    if (session) localStorage.setItem(SESSION_KEY, JSON.stringify(session));
    else localStorage.removeItem(SESSION_KEY);
  } catch {
    // ignore
  }
}

export default function App() {
  const initialRoomFromUrl = useMemo(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('room') || undefined;
  }, []);

  const initialSavedSession = useMemo(() => loadSavedSession(), []);
  const initialSavedProfile = useMemo(() => loadSavedProfile(), []);

  const [serverUrl, setServerUrl] = useState<string>(() => getSavedServerUrl());
  const [profile, setProfile] = useState<UserProfile>(initialSavedProfile);
  const [activeNav, setActiveNav] = useState<NavSection>(initialSavedSession?.activeNav || 'watch');
  const [showLeftSidebar, setShowLeftSidebar] = useState(true);
  const [showChat, setShowChat] = useState(true);
  const [mobileDrawer, setMobileDrawer] = useState<'none' | 'rooms' | 'chat'>('none');
  const [stageMode, setStageMode] = useState<'cinema' | 'call-grid'>('cinema');
  const [voiceDucking, setVoiceDucking] = useState(true);
  const [mediaPickerOpen, setMediaPickerOpen] = useState(false);
  const [shareModalOpen, setShareModalOpen] = useState(false);
  const [themeModalOpen, setThemeModalOpen] = useState(false);
  const [profileModalOpen, setProfileModalOpen] = useState(false);
  const [activeThemeId, setActiveThemeId] = useState<ThemeId>(() => getSavedThemeId());
  const [currentVideoTimeSec, setCurrentVideoTimeSec] = useState(0);
  const lastWholeSecRef = useRef(-1);
  const handleTimeUpdateThrottled = useCallback((sec: number) => {
    const whole = Math.floor(sec);
    if (whole !== lastWholeSecRef.current) {
      lastWholeSecRef.current = whole;
      setCurrentVideoTimeSec(whole);
    }
  }, []);
  const isDesktop = useMemo(() => isTauriDesktop(), []);
  const [seekTrigger, setSeekTrigger] = useState<{ seq: number; sec: number } | null>(null);
  const [watchlist, setWatchlist] = useState<WatchlistEntry[]>([]);
  const [torrentContextTitle, setTorrentContextTitle] = useState<string | null>(null);
  const [torrentContextSeason, setTorrentContextSeason] = useState<number | null>(null);
  const [torrentContextEpisode, setTorrentContextEpisode] = useState<number | null>(null);
  const [torrentContextAudio, setTorrentContextAudio] = useState<'all' | 'sub' | 'dub' | 'tagalog' | 'dual' | null>(null);

  // Auto-rejoin state so refreshing the browser goes straight back into the video & room
  const autoRejoinRoomId = initialRoomFromUrl || initialSavedSession?.roomId;
  const shouldAutoRejoin = Boolean(initialSavedProfile.name.trim() && autoRejoinRoomId);
  const [autoRejoining, setAutoRejoining] = useState<boolean>(shouldAutoRejoin);
  const autoRejoinAttemptedRef = useRef(false);

  const {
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
  } = useRoom(serverUrl);

  const rtc = useWebRTC({
    socket,
    serverUrl,
    roomId: room?.id ?? null,
    selfId,
    members: room?.members ?? [],
    onCallStateChange: broadcastCallState,
  });

  const refreshWatchlist = useCallback(() => {
    const base = getApiBaseUrl(serverUrl);
    fetch(`${base}/api/watchlist`)
      .then((r) => (r.ok ? r.json() : []))
      .then((list: WatchlistEntry[]) => setWatchlist(list))
      .catch(() => {});
  }, [serverUrl]);

  useEffect(() => {
    if (connected) refreshWatchlist();
  }, [connected, refreshWatchlist]);

  // Perform automatic rejoin once socket connects
  useEffect(() => {
    if (!shouldAutoRejoin || !connected || room || autoRejoinAttemptedRef.current || !autoRejoinRoomId) {
      return;
    }
    autoRejoinAttemptedRef.current = true;
    void joinRoom(autoRejoinRoomId, initialSavedProfile, initialSavedSession?.passcode).then((res) => {
      if (!res.ok) {
        saveSession(null);
      }
      setAutoRejoining(false);
    });
  }, [shouldAutoRejoin, connected, room, autoRejoinRoomId, initialSavedProfile, initialSavedSession, joinRoom]);

  // Keep activeNav & URL ?room= persisted while inside a room
  useEffect(() => {
    if (!room) return;
    const prev = loadSavedSession();
    saveSession({
      roomId: room.id,
      passcode: prev?.roomId === room.id ? prev.passcode : undefined,
      activeNav,
    });
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.get('room') !== room.id) {
        url.searchParams.set('room', room.id);
        window.history.replaceState({}, '', url.toString());
      }
    } catch {
      // ignore history errors
    }
  }, [room?.id, activeNav]);

  const handleChangeServerUrl = (nextUrl: string) => {
    setSavedServerUrl(nextUrl);
    setServerUrl(nextUrl.trim().replace(/\/+$/, ''));
  };

  const handleJoinRoom = async (roomId: string, nextProfile: UserProfile, passcode?: string) => {
    setProfile(nextProfile);
    try {
      localStorage.setItem('wlauncher_profile', JSON.stringify(nextProfile));
    } catch {
      // ignore
    }
    const res = await joinRoom(roomId, nextProfile, passcode);
    if (res.ok) {
      saveSession({ roomId, passcode, activeNav: 'watch' });
    }
    return res;
  };

  const handleSwitchRoom = async (nextRoomId: string, passcode?: string) => {
    const res = await joinRoom(nextRoomId, profile, passcode);
    if (res.ok) {
      if (rtc.inCall) rtc.leaveCall();
      saveSession({ roomId: nextRoomId, passcode, activeNav });
    }
    return res;
  };

  const handleLeaveRoom = () => {
    if (rtc.inCall) rtc.leaveCall();
    saveSession(null);
    leaveRoom();
    try {
      const url = new URL(window.location.href);
      url.searchParams.delete('room');
      window.history.replaceState({}, '', url.toString());
    } catch {
      // ignore
    }
  };

  const handleSelectTheme = (id: ThemeId) => {
    applyTheme(id);
    setActiveThemeId(id);
  };

  const handleDeleteRoom = async (roomIdToDelete: string) => {
    const res = await deleteRoom(roomIdToDelete);
    if (res.ok && room && room.id === roomIdToDelete) {
      if (rtc.inCall) rtc.leaveCall();
      const nextRoom = rooms.find((r) => r.id !== roomIdToDelete);
      if (nextRoom) {
        await joinRoom(nextRoom.id, profile);
      }
    }
    return res;
  };

  const handleSaveProfile = async (next: UserProfile) => {
    const res = await updateProfile(next);
    if (!res.ok) return { ok: false, error: res.error };
    const updated: UserProfile = {
      name: res.name || next.name,
      avatarColor: res.avatarColor || next.avatarColor,
      avatarUrl: res.avatarUrl,
    };
    setProfile(updated);
    try {
      localStorage.setItem('wlauncher_profile', JSON.stringify(updated));
    } catch {
      // ignore
    }
    return { ok: true };
  };

  // Seamless Reconnecting Splash on Browser Reload
  if (!room && autoRejoining) {
    return (
      <div className="h-screen w-screen wl-bg-ambient flex flex-col overflow-hidden">
        <DesktopTitlebar onOpenTheme={() => setThemeModalOpen(true)} />
        <div className="flex-1 flex flex-col items-center justify-center p-6 text-center gap-4">
          <div className="w-16 h-16 rounded-2xl wl-btn-accent flex items-center justify-center">
            <Tv className="w-8 h-8 text-white" />
          </div>
          <div className="space-y-1">
            <p className="text-base font-bold text-white flex items-center justify-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin wl-accent-text" />
              Returning to #{autoRejoinRoomId}...
            </p>
            <p className="text-xs text-slate-400">Restoring your synced room &amp; playback session</p>
          </div>
          <button
            type="button"
            onClick={() => {
              saveSession(null);
              setAutoRejoining(false);
            }}
            className="text-xs text-slate-400 hover:text-white underline cursor-pointer mt-2"
          >
            Switch Account or Room Instead
          </button>
        </div>
      </div>
    );
  }

  if (!room) {
    return (
      <div className="h-screen w-screen wl-bg-app flex flex-col overflow-hidden">
        <DesktopTitlebar onOpenTheme={() => setThemeModalOpen(true)} />
        <div className="flex-1 min-h-0 overflow-y-auto">
          <JoinScreen
            connected={connected}
            connectionError={connectionError}
            serverUrl={serverUrl}
            serverInfo={serverInfo}
            rooms={rooms}
            initialRoomId={initialRoomFromUrl || initialSavedSession?.roomId}
            initialProfile={profile}
            onChangeServerUrl={handleChangeServerUrl}
            onJoinRoom={handleJoinRoom}
            onCreateRoom={createRoom}
            onOpenThemePicker={() => setThemeModalOpen(true)}
          />
        </div>
        <Suspense fallback={null}>
          {themeModalOpen && (
            <ThemePickerModal
              open={themeModalOpen}
              activeThemeId={activeThemeId}
              onSelectTheme={handleSelectTheme}
              onClose={() => setThemeModalOpen(false)}
            />
          )}
        </Suspense>
      </div>
    );
  }

  const isRoomHost = Boolean(selfMember?.isHost);
  const canControl = !room.hostOnlyControl || isRoomHost;
  const isLocalHost = Boolean(serverInfo?.hostIsLocalRequest);

  return (
    <div className="h-[100dvh] w-screen wl-bg-app text-slate-100 flex flex-col overflow-hidden pt-[env(safe-area-inset-top)]">
      <DesktopTitlebar onOpenTheme={() => setThemeModalOpen(true)} />
      {/* Top Room Header Bar */}
      <header className="min-h-12 py-1.5 px-3 wl-glass border-b flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          {activeNav === 'watch' && (
            <button
              type="button"
              onClick={() => setShowLeftSidebar((v) => !v)}
              className={`hidden md:inline-flex p-1.5 rounded-lg transition cursor-pointer shrink-0 ${
                showLeftSidebar ? 'bg-white/10 text-white' : 'text-slate-400 hover:bg-white/5 hover:text-white'
              }`}
              title="Toggle rooms & queue sidebar"
            >
              <PanelLeft className="w-4 h-4" />
            </button>
          )}

          <div className="flex items-center gap-2 min-w-0">
            <span className="text-sm font-extrabold tracking-tight text-white truncate">
              {activeNav === 'watch'
                ? `#${room.name}`
                : activeNav === 'discover'
                  ? 'Discover'
                  : activeNav === 'torrents'
                    ? 'Torrents'
                    : 'Watchlist'}
            </span>
            {room.currentMedia && (
              <button
                type="button"
                onClick={() => setActiveNav('watch')}
                className="hidden md:inline-flex items-center gap-1.5 text-[11px] font-medium text-cyan-200 bg-cyan-500/12 hover:bg-cyan-500/20 border border-cyan-500/25 px-2.5 py-0.5 rounded-full truncate max-w-xs cursor-pointer transition"
                title="Jump back to Theater"
              >
                <span className="w-1.5 h-1.5 rounded-full bg-cyan-400 animate-pulse shrink-0" />
                <span className="truncate">{room.currentMedia.title}</span>
              </button>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {activeNav === 'watch' && (
            <div className="flex items-center wl-bg-input p-0.5 rounded-xl border">
              <button
                type="button"
                onClick={() => setStageMode('cinema')}
                className={`px-2 sm:px-2.5 py-1 rounded-lg text-xs font-semibold flex items-center gap-1 transition cursor-pointer ${
                  stageMode === 'cinema'
                    ? 'wl-btn-accent'
                    : 'text-slate-400 hover:text-white'
                }`}
                title="Theater Mode"
              >
                <Tv className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Theater</span>
              </button>
              <button
                type="button"
                onClick={() => setStageMode('call-grid')}
                className={`px-2 sm:px-2.5 py-1 rounded-lg text-xs font-semibold flex items-center gap-1 transition cursor-pointer ${
                  stageMode === 'call-grid'
                    ? 'wl-btn-accent'
                    : 'text-slate-400 hover:text-white'
                }`}
                title="Video Call Grid"
              >
                <LayoutGrid className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Call Grid</span>
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={() => setMediaPickerOpen(true)}
            className="p-1.5 sm:px-2.5 sm:py-1.5 rounded-xl bg-white/[0.07] hover:bg-white/[0.13] border border-white/10 text-xs font-medium text-white flex items-center gap-1.5 cursor-pointer transition"
            title="Load Anime or Movie"
          >
            <Film className="w-4 h-4 sm:w-3.5 sm:h-3.5 wl-accent-text" />
            <span className="hidden sm:inline">Media</span>
          </button>

          <button
            type="button"
            onClick={() => setShareModalOpen(true)}
            className="p-1.5 sm:px-3.5 sm:py-1.5 rounded-xl wl-btn-accent text-xs font-bold flex items-center gap-1.5 cursor-pointer"
            title="Share Room Link & QR Code"
          >
            <Link2 className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
            <span className="hidden sm:inline">Share Link</span>
          </button>

          <span className="hidden lg:inline-flex items-center gap-1 text-xs text-slate-400 px-2">
            <Users className="w-3.5 h-3.5" />
            {room.members.length}
          </span>

          <button
            type="button"
            onClick={() => {
              if (window.innerWidth < 640) {
                setMobileDrawer((d) => (d === 'chat' ? 'none' : 'chat'));
              } else {
                setShowChat((v) => !v);
              }
            }}
            className={`p-1.5 rounded-xl transition cursor-pointer ${
              showChat || mobileDrawer === 'chat' ? 'bg-white/12 text-white' : 'text-slate-400 hover:bg-white/5 hover:text-white'
            }`}
            title="Toggle live chat"
          >
            <MessageSquare className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* Reconnecting Banner if socket briefly drops over tunnel */}
      {!connected && (
        <div className="px-4 py-1.5 bg-amber-500/20 border-b border-amber-500/40 text-xs text-amber-200 flex items-center justify-center gap-2 shrink-0">
          <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
          Reconnecting to host room...
        </div>
      )}

      {/* Error Toast Banner */}
      {errorBanner && (
        <div className="px-4 py-2 bg-rose-500/20 border-b border-rose-500/40 text-xs text-rose-200 flex items-center justify-center gap-2 shrink-0">
          <AlertCircle className="w-4 h-4 shrink-0" />
          {errorBanner}
        </div>
      )}

      {/* Main Workspace with Far-Left Discord + Seanime Navigation Rail */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* Far-Left Icon Rail (Desktop & Tablet) */}
        <nav className="hidden sm:flex w-16 wl-bg-rail border-r flex-col items-center py-3 justify-between shrink-0">
          <div className="flex flex-col items-center gap-2.5">
            {/* WLauncher Brand Mark */}
            <button
              type="button"
              onClick={() => setActiveNav('watch')}
              title="WLauncher Watch Room"
              className="w-10 h-10 rounded-2xl wl-btn-accent flex items-center justify-center mb-1 cursor-pointer"
            >
              <Tv className="w-5 h-5 text-white" />
            </button>

            <div className="w-7 h-px bg-white/10 mb-0.5" />

            {[
              { id: 'watch', label: 'Watch Room', icon: Tv },
              { id: 'discover', label: 'Discover Anime & Movies', icon: Compass },
              { id: 'torrents', label: 'Torrent Browser & Streamer', icon: Magnet },
              { id: 'watchlist', label: 'Shared Watchlist', icon: Bookmark },
            ].map(({ id, label, icon: Icon }) => {
              const active = activeNav === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setActiveNav(id as NavSection)}
                  title={label}
                  className={`relative w-10 h-10 rounded-xl flex items-center justify-center transition cursor-pointer ${
                    active
                      ? 'wl-btn-accent'
                      : 'text-slate-400 hover:bg-white/10 hover:text-white'
                  }`}
                >
                  {active && (
                    <span
                      className="absolute -left-3 w-1 h-6 rounded-r-full"
                      style={{ backgroundColor: 'var(--wl-accent-2)', boxShadow: '0 0 10px var(--wl-accent-2)' }}
                    />
                  )}
                  <Icon className="w-5 h-5" />
                </button>
              );
            })}
          </div>

          {/* Bottom Theme Switcher, Active Call Indicator & User Avatar */}
          <div className="flex flex-col items-center gap-2.5">
            {rtc.inCall && (
              <button
                type="button"
                onClick={() => setActiveNav('watch')}
                title="Voice/Video Call Active — Click to return to Room"
                className="w-10 h-10 rounded-xl bg-emerald-600/25 border border-emerald-500/50 text-emerald-300 flex items-center justify-center animate-pulse cursor-pointer"
              >
                <PhoneCall className="w-4 h-4" />
              </button>
            )}
            {/* Only show left-rail Theme icon on Web browsers (Windows 11 Desktop already has Themes in DesktopTitlebar) */}
            {!isDesktop && (
              <button
                type="button"
                onClick={() => setThemeModalOpen(true)}
                title="Change Theme"
                className="w-10 h-10 rounded-xl bg-white/[0.06] hover:bg-white/15 border border-white/10 text-slate-300 hover:text-white flex items-center justify-center transition cursor-pointer"
              >
                <Palette className="w-4 h-4 wl-accent-text" />
              </button>
            )}
            <button
              type="button"
              onClick={() => setProfileModalOpen(true)}
              title={`Edit Profile (${profile.name || 'Guest'})`}
              className="rounded-full hover:ring-2 hover:ring-white/60 shadow transition cursor-pointer"
            >
              <UserAvatar
                name={profile.name}
                avatarUrl={profile.avatarUrl}
                className="w-9 h-9 border-white/25"
                iconClassName="w-4 h-4"
              />
            </button>
          </div>
        </nav>

        {/* Room Sidebar (shown in Watch mode) */}
        {activeNav === 'watch' && showLeftSidebar && (
          <div className="w-60 shrink-0 hidden md:block h-full">
            <RoomSidebar
              rooms={rooms}
              currentRoom={room}
              selfId={selfId}
              profile={profile}
              speakingPeers={rtc.speakingPeers}
              canControl={canControl}
              canManageRooms={isRoomHost || isLocalHost}
              isLocalHost={isLocalHost}
              onSwitchRoom={handleSwitchRoom}
              onCreateRoom={async (name, passcode) => {
                const res = await createRoom(name, undefined, passcode);
                if (res.ok && res.room) {
                  await handleSwitchRoom(res.room.id, passcode);
                }
                return { ok: res.ok, error: res.error };
              }}
              onDeleteRoom={handleDeleteRoom}
              onOpenEditProfile={() => setProfileModalOpen(true)}
              onOpenShare={() => setShareModalOpen(true)}
              onOpenMediaPicker={() => setMediaPickerOpen(true)}
              onRemoveQueueItem={removeFromQueue}
              onPlayNextQueue={playNextInQueue}
              onLeave={handleLeaveRoom}
            />
          </div>
        )}

        {/* Center Main Stage */}
        <main className="flex-1 flex flex-col min-w-0 min-h-0 bg-black">
          <Suspense
            fallback={
              <div className="flex-1 flex items-center justify-center text-slate-400 gap-2 text-xs">
                <Loader2 className="w-4 h-4 animate-spin wl-accent-text" />
                Loading view...
              </div>
            }
          >
            {activeNav === 'discover' && (
              <DiscoverHub
                serverUrl={serverUrl}
                isLocalHost={isLocalHost}
                watchlist={watchlist}
                onRefreshWatchlist={refreshWatchlist}
                onOpenTorrentsWithTitle={(title, audioPref) => {
                  setTorrentContextTitle(title);
                  setTorrentContextSeason(null);
                  setTorrentContextEpisode(null);
                  setTorrentContextAudio(audioPref ?? null);
                  setActiveNav('torrents');
                }}
                onOpenLocalMediaPicker={() => setMediaPickerOpen(true)}
              />
            )}

            {activeNav === 'torrents' && (
              <TorrentsPanel
                serverUrl={serverUrl}
                isLocalHost={isLocalHost}
                userName={profile.name || 'Host'}
                currentMediaId={room.currentMedia?.id ?? null}
                contextTitle={torrentContextTitle}
                contextSeason={torrentContextSeason}
                contextEpisode={torrentContextEpisode}
                contextAudioFilter={torrentContextAudio}
                onClearContextTitle={() => {
                  setTorrentContextTitle(null);
                  setTorrentContextSeason(null);
                  setTorrentContextEpisode(null);
                  setTorrentContextAudio(null);
                }}
                onPlayMediaInRoom={(media) => {
                  setMedia(media);
                  setActiveNav('watch');
                  setStageMode('cinema');
                }}
                onAddMediaToQueue={(media) => {
                  addToQueue(media);
                }}
              />
            )}

            {activeNav === 'watchlist' && (
              <WatchlistPanel
                serverUrl={serverUrl}
                isLocalHost={isLocalHost}
                entries={watchlist}
                onRefresh={refreshWatchlist}
                onOpenTorrentsWithTitle={(title) => {
                  setTorrentContextTitle(title);
                  setTorrentContextSeason(null);
                  setTorrentContextEpisode(null);
                  setTorrentContextAudio(null);
                  setActiveNav('torrents');
                }}
                onOpenLocalMediaPicker={() => setMediaPickerOpen(true)}
              />
            )}
          </Suspense>

          {/* Keep Watch Room theater + WebRTC call mounted even while browsing Discover/Torrents */}
          <div className={activeNav === 'watch' ? 'flex-1 flex flex-col min-w-0 min-h-0' : 'hidden'}>
            {stageMode === 'cinema' ? (
              <>
                <div className="flex-1 min-h-0 relative">
                  <SyncedPlayer
                    serverUrl={serverUrl}
                    media={room.currentMedia}
                    members={room.members}
                    queueCount={room.queue.length}
                    playback={room.playback}
                    clockOffsetMs={clockOffsetMs}
                    canControl={canControl}
                    someoneSpeaking={rtc.someoneSpeaking}
                    voiceDucking={voiceDucking}
                    ffmpegAvailable={Boolean(serverInfo?.ffmpegAvailable)}
                    reactions={reactions}
                    onCommand={sendPlaybackCommand}
                    onBufferingChange={setBuffering}
                    onOpenMediaPicker={() => setMediaPickerOpen(true)}
                    onSwitchMedia={(nextMedia) => setMedia(nextMedia)}
                    onBrowseEpisode={(showTitle, season, episode) => {
                      setTorrentContextTitle(showTitle);
                      setTorrentContextSeason(season ?? null);
                      setTorrentContextEpisode(episode ?? null);
                      setActiveNav('torrents');
                    }}
                    userName={profile.name || 'Host'}
                    onNextInQueue={playNextInQueue}
                    onAddSubtitle={addSubtitle}
                    onSendReaction={sendReaction}
                    onTimeUpdateExternal={handleTimeUpdateThrottled}
                    seekTriggerSec={seekTrigger}
                  />
                </div>

                <div className="shrink-0">
                  <VideoCallPanel
                    mode="strip"
                    selfId={selfId}
                    members={room.members}
                    inCall={rtc.inCall}
                    audioMuted={rtc.audioMuted}
                    videoEnabled={rtc.videoEnabled}
                    screenSharing={rtc.screenSharing}
                    deafened={rtc.deafened}
                    voiceDucking={voiceDucking}
                    callError={rtc.callError}
                    localStream={rtc.localStream}
                    remoteStreams={rtc.remoteStreams}
                    speakingPeers={rtc.speakingPeers}
                    peerStates={rtc.peerStates}
                    onJoinCall={(withVideo) => void rtc.joinCall(withVideo)}
                    onLeaveCall={rtc.leaveCall}
                    onRetryCalls={rtc.retryCalls}
                    onToggleMute={rtc.toggleMute}
                    onToggleVideo={() => void rtc.toggleVideo()}
                    onToggleScreenShare={() => void rtc.toggleScreenShare()}
                    onToggleDeafen={() => rtc.setDeafened((d) => !d)}
                    onToggleVoiceDucking={() => setVoiceDucking((v) => !v)}
                  />
                </div>
              </>
            ) : (
              <div className="flex-1 min-h-0">
                <VideoCallPanel
                  mode="grid"
                  selfId={selfId}
                  members={room.members}
                  inCall={rtc.inCall}
                  audioMuted={rtc.audioMuted}
                  videoEnabled={rtc.videoEnabled}
                  screenSharing={rtc.screenSharing}
                  deafened={rtc.deafened}
                  voiceDucking={voiceDucking}
                  callError={rtc.callError}
                  localStream={rtc.localStream}
                  remoteStreams={rtc.remoteStreams}
                  speakingPeers={rtc.speakingPeers}
                  peerStates={rtc.peerStates}
                  onJoinCall={(withVideo) => void rtc.joinCall(withVideo)}
                  onLeaveCall={rtc.leaveCall}
                  onRetryCalls={rtc.retryCalls}
                  onToggleMute={rtc.toggleMute}
                  onToggleVideo={() => void rtc.toggleVideo()}
                  onToggleScreenShare={() => void rtc.toggleScreenShare()}
                  onToggleDeafen={() => rtc.setDeafened((d) => !d)}
                  onToggleVoiceDucking={() => setVoiceDucking((v) => !v)}
                />
              </div>
            )}
          </div>
        </main>

        {/* Right Sidebar: Live Chat */}
        {showChat && (
          <div className="w-72 lg:w-80 shrink-0 h-full hidden sm:block">
            <ChatPanel
              roomName={room.name}
              messages={room.messages}
              currentVideoTimeSec={currentVideoTimeSec}
              hasMedia={Boolean(room.currentMedia)}
              onSendMessage={sendChat}
              onSendReaction={sendReaction}
              onSeekToTimestamp={(sec) => {
                setActiveNav('watch');
                setStageMode('cinema');
                setSeekTrigger({ seq: Date.now(), sec });
              }}
            />
          </div>
        )}
      </div>

      {/* Mobile Bottom Navigation Bar (Android / Phone UX) */}
      <nav className="sm:hidden min-h-14 wl-bg-rail border-t flex items-center justify-around px-1 pt-1.5 pb-[max(0.5rem,env(safe-area-inset-bottom))] shrink-0">
        {[
          { id: 'watch', label: 'Watch', icon: Tv },
          { id: 'discover', label: 'Discover', icon: Compass },
          { id: 'torrents', label: 'Torrents', icon: Magnet },
          { id: 'watchlist', label: 'List', icon: Bookmark },
        ].map(({ id, label, icon: Icon }) => {
          const active = activeNav === id && mobileDrawer === 'none';
          return (
            <button
              key={id}
              type="button"
              onClick={() => {
                setMobileDrawer('none');
                setActiveNav(id as NavSection);
              }}
              className={`flex flex-col items-center justify-center gap-0.5 px-2.5 py-1 rounded-xl text-[10px] font-semibold transition cursor-pointer ${
                active ? 'wl-accent-text' : 'text-slate-400'
              }`}
            >
              <Icon className="w-4 h-4" />
              <span>{label}</span>
            </button>
          );
        })}
        <button
          type="button"
          onClick={() => setMobileDrawer((d) => (d === 'rooms' ? 'none' : 'rooms'))}
          className={`flex flex-col items-center justify-center gap-0.5 px-2.5 py-1 rounded-xl text-[10px] font-semibold cursor-pointer ${
            mobileDrawer === 'rooms' ? 'wl-accent-text' : 'text-slate-400'
          }`}
        >
          <Users className="w-4 h-4" />
          <span>Room</span>
        </button>
        <button
          type="button"
          onClick={() => setThemeModalOpen(true)}
          className="flex flex-col items-center justify-center gap-0.5 px-2 py-1 rounded-xl text-[10px] font-semibold text-slate-400 cursor-pointer"
        >
          <Palette className="w-4 h-4 wl-accent-text" />
          <span>Theme</span>
        </button>
      </nav>

      {/* Mobile Slide-Over Drawers (Rooms & Live Chat for Android phones) */}
      {mobileDrawer !== 'none' && (
        <div
          onClick={() => setMobileDrawer('none')}
          className="sm:hidden fixed inset-0 z-40 bg-black/70 backdrop-blur-sm flex"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className={`w-[85vw] max-w-xs h-full ${mobileDrawer === 'chat' ? 'ml-auto' : ''}`}
          >
            {mobileDrawer === 'rooms' ? (
              <RoomSidebar
                rooms={rooms}
                currentRoom={room}
                selfId={selfId}
                profile={profile}
                speakingPeers={rtc.speakingPeers}
                canControl={canControl}
                canManageRooms={isRoomHost || isLocalHost}
                isLocalHost={isLocalHost}
                onSwitchRoom={async (nextRoomId, passcode) => {
                  const res = await handleSwitchRoom(nextRoomId, passcode);
                  if (res.ok) setMobileDrawer('none');
                  return res;
                }}
                onCreateRoom={async (name, passcode) => {
                  const res = await createRoom(name, undefined, passcode);
                  if (res.ok && res.room) {
                    const joined = await handleSwitchRoom(res.room.id, passcode);
                    if (joined.ok) setMobileDrawer('none');
                  }
                  return { ok: res.ok, error: res.error };
                }}
                onDeleteRoom={handleDeleteRoom}
                onOpenEditProfile={() => {
                  setMobileDrawer('none');
                  setProfileModalOpen(true);
                }}
                onOpenShare={() => {
                  setMobileDrawer('none');
                  setShareModalOpen(true);
                }}
                onOpenMediaPicker={() => {
                  setMobileDrawer('none');
                  setMediaPickerOpen(true);
                }}
                onRemoveQueueItem={removeFromQueue}
                onPlayNextQueue={playNextInQueue}
                onLeave={() => {
                  setMobileDrawer('none');
                  handleLeaveRoom();
                }}
              />
            ) : (
              <ChatPanel
                roomName={room.name}
                messages={room.messages}
                currentVideoTimeSec={currentVideoTimeSec}
                hasMedia={Boolean(room.currentMedia)}
                onSendMessage={sendChat}
                onSendReaction={sendReaction}
                onSeekToTimestamp={(sec) => {
                  setMobileDrawer('none');
                  setActiveNav('watch');
                  setStageMode('cinema');
                  setSeekTrigger({ seq: Date.now(), sec });
                }}
              />
            )}
          </div>
        </div>
      )}

      {/* Modals (lazy-loaded on demand for faster app boot & lower memory) */}
      <Suspense fallback={null}>
        {mediaPickerOpen && (
          <MediaPickerModal
            open={mediaPickerOpen}
            serverUrl={serverUrl}
            isLocalHost={isLocalHost}
            userName={profile.name || 'Host'}
            onClose={() => setMediaPickerOpen(false)}
            onPlayNow={(media) => {
              setMedia(media);
              setActiveNav('watch');
              setStageMode('cinema');
            }}
            onAddQueue={addToQueue}
          />
        )}

        {shareModalOpen && (
          <ShareModal
            open={shareModalOpen}
            serverUrl={serverUrl}
            isLocalHost={isLocalHost}
            room={room}
            isRoomHost={isRoomHost}
            onClose={() => setShareModalOpen(false)}
            onUpdateSettings={updateRoomSettings}
          />
        )}

        {themeModalOpen && (
          <ThemePickerModal
            open={themeModalOpen}
            activeThemeId={activeThemeId}
            onSelectTheme={handleSelectTheme}
            onClose={() => setThemeModalOpen(false)}
          />
        )}

        {profileModalOpen && (
          <ProfileModal
            open={profileModalOpen}
            profile={profile}
            onSave={handleSaveProfile}
            onClose={() => setProfileModalOpen(false)}
          />
        )}
      </Suspense>
    </div>
  );
}
