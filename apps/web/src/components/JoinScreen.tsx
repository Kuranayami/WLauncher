import { useEffect, useRef, useState } from 'react';
import {
  Camera,
  Check,
  Download,
  ExternalLink,
  Film,
  Globe,
  ImagePlus,
  Loader2,
  Lock,
  LogIn,
  Palette,
  Plus,
  QrCode,
  Radio,
  Shield,
  Sparkles,
  Trash2,
  Tv,
  Users,
  Video,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import type { RoomSummary, ServerInfo, TailscaleStatus } from '@wlauncher/shared';
import type { UserProfile } from '../hooks/useRoom';
import { useAppUpdater } from '../hooks/useAppUpdater';
import { getRecentHostUrls, isCapacitorNative, parseHostInviteInput } from '../lib/socket';
import { isTauriDesktop } from './DesktopTitlebar';
import { processAvatarImageFile, UserAvatar } from './UserAvatar';

interface JoinScreenProps {
  connected: boolean;
  connectionError?: string | null;
  serverUrl: string;
  serverInfo: ServerInfo | null;
  rooms: RoomSummary[];
  initialRoomId?: string;
  initialProfile: UserProfile;
  onChangeServerUrl: (url: string) => void;
  onJoinRoom: (roomId: string, profile: UserProfile, passcode?: string) => Promise<{ ok: boolean; error?: string }>;
  onCreateRoom: (name: string, description?: string, passcode?: string) => Promise<{ ok: boolean; room?: RoomSummary; error?: string }>;
  onOpenThemePicker?: () => void;
}

export function JoinScreen({
  connected,
  connectionError,
  serverUrl,
  serverInfo,
  rooms,
  initialRoomId,
  initialProfile,
  onChangeServerUrl,
  onJoinRoom,
  onCreateRoom,
  onOpenThemePicker,
}: JoinScreenProps) {
  const [name, setName] = useState(initialProfile.name);
  const [avatarUrl, setAvatarUrl] = useState<string | undefined>(initialProfile.avatarUrl);
  const [processingAvatar, setProcessingAvatar] = useState(false);
  const avatarFileInputRef = useRef<HTMLInputElement | null>(null);
  const {
    status: updateStatus,
    progress: updateProgress,
    statusMessage: updateStatusMsg,
    updateInfo,
    error: updateError,
    isDesktop: isDesktopApp,
    installUpdate,
  } = useAppUpdater();
  const [selectedRoomId, setSelectedRoomId] = useState(initialRoomId || 'anime-theater');
  const [passcode, setPasscode] = useState('');
  const [joining, setJoining] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [showCreate, setShowCreate] = useState(false);
  const [newRoomName, setNewRoomName] = useState('');
  const [newRoomDesc, setNewRoomDesc] = useState('');
  const [newRoomPass, setNewRoomPass] = useState('');

  const isNativeAndroid = isCapacitorNative();
  const isDesktopWin = isTauriDesktop();
  const [showServerInput, setShowServerInput] = useState(isNativeAndroid && !serverUrl);
  const [draftServerUrl, setDraftServerUrl] = useState(serverUrl);
  const [recentHosts, setRecentHosts] = useState<string[]>(() => getRecentHostUrls());
  const [scanningQr, setScanningQr] = useState(false);
  const [qrError, setQrError] = useState<string | null>(null);
  const qrVideoRef = useRef<HTMLVideoElement | null>(null);
  const qrStreamRef = useRef<MediaStream | null>(null);
  const qrTimerRef = useRef<number | null>(null);
  const pendingInviteRoomIdRef = useRef<string | null>(initialRoomId || null);

  // Local PC Tailscale status on Windows 11 Desktop (works even when joining a friend's remote host link!)
  const [localTs, setLocalTs] = useState<TailscaleStatus | null>(null);
  const [tsBusy, setTsBusy] = useState(false);
  const openedTsAuthRef = useRef<string | null>(null);

  const openExternalSafely = async (url: string) => {
    const w = window as unknown as {
      __TAURI__?: { core?: { invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> } };
    };
    if (w.__TAURI__?.core?.invoke) {
      try {
        await w.__TAURI__.core.invoke('plugin:shell|open', { path: url });
        return;
      } catch {
        // fall through
      }
    }
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  const fetchLocalTailscale = async (refresh = false) => {
    if (!isDesktopWin) return;
    try {
      const origin =
        window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost'
          ? window.location.origin
          : 'http://127.0.0.1:4000';
      const res = await fetch(`${origin}/api/tailscale/status${refresh ? '?refresh=1' : ''}`, {
        cache: 'no-store',
      });
      if (res.ok) {
        const data: TailscaleStatus = await res.json();
        setLocalTs(data);
        if (data.authUrl && openedTsAuthRef.current !== data.authUrl) {
          openedTsAuthRef.current = data.authUrl;
          void openExternalSafely(data.authUrl);
        }
        if (data.state === 'connected') {
          openedTsAuthRef.current = null;
        }
      }
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    if (!isDesktopWin) return;
    void fetchLocalTailscale(false);
  }, [isDesktopWin]);

  useEffect(() => {
    if (!isDesktopWin || !localTs) return;
    if (localTs.state !== 'installing' && localTs.state !== 'needs-login' && localTs.state !== 'stopped') return;
    const timer = window.setInterval(() => void fetchLocalTailscale(false), 2000);
    return () => window.clearInterval(timer);
  }, [isDesktopWin, localTs?.state]);

  const handleJoinScreenTailscale = async () => {
    if (isNativeAndroid) {
      void openExternalSafely('https://play.google.com/store/apps/details?id=com.tailscale.ipn');
      return;
    }
    if (!isDesktopWin) return;
    setTsBusy(true);
    try {
      const origin =
        window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost'
          ? window.location.origin
          : 'http://127.0.0.1:4000';
      const endpoint = localTs?.installed ? '/api/tailscale/connect' : '/api/tailscale/install';
      const res = await fetch(`${origin}${endpoint}`, { method: 'POST' });
      if (res.ok) {
        const data: TailscaleStatus = await res.json();
        setLocalTs(data);
        if (data.authUrl) {
          openedTsAuthRef.current = data.authUrl;
          void openExternalSafely(data.authUrl);
        }
      }
    } catch {
      // ignore
    } finally {
      setTsBusy(false);
    }
  };

  const stopQrScanner = () => {
    if (qrTimerRef.current !== null) {
      window.clearTimeout(qrTimerRef.current);
      qrTimerRef.current = null;
    }
    if (qrStreamRef.current) {
      qrStreamRef.current.getTracks().forEach((t) => t.stop());
      qrStreamRef.current = null;
    }
    setScanningQr(false);
  };

  useEffect(() => {
    return () => stopQrScanner();
  }, []);

  const applyInviteLink = (rawInput: string) => {
    const parsed = parseHostInviteInput(rawInput);
    if (parsed.roomId) {
      pendingInviteRoomIdRef.current = parsed.roomId;
      setSelectedRoomId(parsed.roomId);
    }
    onChangeServerUrl(parsed.serverUrl);
    setDraftServerUrl(parsed.serverUrl);
    setRecentHosts(getRecentHostUrls());
    setShowServerInput(false);
  };

  const startQrScanner = async () => {
    stopQrScanner();
    setQrError(null);
    const DetectorCtor = (window as unknown as { BarcodeDetector?: new (opts: { formats: string[] }) => { detect: (src: HTMLVideoElement) => Promise<Array<{ rawValue?: string }>> } }).BarcodeDetector;
    if (!DetectorCtor || !navigator.mediaDevices?.getUserMedia) {
      setQrError('In-app QR scanning is supported on Android Chrome/WebView. Paste the invite link below instead.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      });
      qrStreamRef.current = stream;
      setScanningQr(true);
      const detector = new DetectorCtor({ formats: ['qr_code'] });

      window.setTimeout(() => {
        if (qrVideoRef.current && qrStreamRef.current === stream) {
          qrVideoRef.current.srcObject = stream;
          void qrVideoRef.current.play();
        }
      }, 60);

      const scanLoop = async () => {
        if (qrStreamRef.current !== stream) return;
        const vid = qrVideoRef.current;
        if (vid && vid.readyState >= 2) {
          try {
            const codes = await detector.detect(vid);
            const value = codes[0]?.rawValue;
            if (value) {
              stopQrScanner();
              applyInviteLink(value);
              return;
            }
          } catch {
            // keep scanning
          }
        }
        if (qrStreamRef.current === stream) {
          qrTimerRef.current = window.setTimeout(() => void scanLoop(), 300);
        }
      };
      void scanLoop();
    } catch {
      setQrError('Camera permission denied. Paste the host link manually below.');
    }
  };

  const selectedRoom = rooms.find((r) => r.id === selectedRoomId) || rooms[0];

  useEffect(() => {
    if (rooms.length === 0) return;
    if (pendingInviteRoomIdRef.current && rooms.some((r) => r.id === pendingInviteRoomIdRef.current)) {
      setSelectedRoomId(pendingInviteRoomIdRef.current);
      pendingInviteRoomIdRef.current = null;
      return;
    }
    if (!rooms.some((r) => r.id === selectedRoomId)) {
      setSelectedRoomId(rooms[0].id);
    }
  }, [rooms, selectedRoomId]);

  const handleAvatarFile = async (file?: File | null) => {
    if (!file) return;
    setProcessingAvatar(true);
    setError(null);
    try {
      const processed = await processAvatarImageFile(file);
      setAvatarUrl(processed);
    } catch (err) {
      setError((err as Error).message || 'Could not load profile picture.');
    } finally {
      setProcessingAvatar(false);
      if (avatarFileInputRef.current) avatarFileInputRef.current.value = '';
    }
  };

  const handleJoin = async (roomIdToJoin?: string, passcodeOverride?: string) => {
    const cleanName = name.trim();
    if (cleanName.length < 2) {
      setError('Display name must be at least 2 characters.');
      return;
    }
    const targetId = roomIdToJoin || selectedRoom?.id || selectedRoomId;
    const effectivePasscode = passcodeOverride !== undefined ? passcodeOverride : passcode;
    setError(null);
    setJoining(true);
    const res = await onJoinRoom(
      targetId,
      { name: cleanName, avatarColor: initialProfile.avatarColor || '#27272a', avatarUrl },
      effectivePasscode
    );
    setJoining(false);
    if (!res.ok) {
      setError(res.error || 'Could not join room.');
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newRoomName.trim()) return;
    setError(null);
    const createdPass = newRoomPass;
    const res = await onCreateRoom(newRoomName, newRoomDesc, createdPass);
    if (!res.ok || !res.room) {
      setError(res.error || 'Failed to create room.');
      return;
    }
    setSelectedRoomId(res.room.id);
    setPasscode(createdPass);
    setShowCreate(false);
    setNewRoomName('');
    setNewRoomDesc('');
    setNewRoomPass('');
    if (name.trim().length >= 2) {
      await handleJoin(res.room.id, createdPass);
    }
  };

  return (
    <div className="min-h-screen w-full wl-bg-ambient flex flex-col items-center justify-center p-4 overflow-y-auto relative wl-animate-page">
      {onOpenThemePicker && !isTauriDesktop() && (
        <button
          type="button"
          onClick={onOpenThemePicker}
          className="fixed top-4 right-4 px-3.5 py-2 rounded-xl wl-glass border text-xs font-semibold text-slate-200 hover:text-white flex items-center gap-1.5 shadow-lg cursor-pointer transition"
        >
          <Palette className="w-3.5 h-3.5 wl-accent-text" />
          Theme
        </button>
      )}
      <div className="w-full max-w-4xl grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        {/* Left Brand & Profile Card */}
        <div className="lg:col-span-5 wl-glass border rounded-3xl p-6 shadow-2xl flex flex-col justify-between">
          <div>
            <div className="flex items-center gap-3 mb-5">
              <div className="w-12 h-12 rounded-2xl wl-btn-accent flex items-center justify-center">
                <Tv className="w-6 h-6 text-white" />
              </div>
              <div>
                <h1 className="text-xl font-bold tracking-tight text-white flex items-center gap-2">
                  WLauncher
                  <span className="text-[10px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded-full bg-violet-500/20 text-violet-300 border border-violet-400/30">
                    Host Edition
                  </span>
                </h1>
                <p className="text-xs text-slate-400">Discord + Seanime · Watch Together</p>
              </div>
            </div>

            <div className="flex flex-col gap-1.5 text-xs mb-6 px-3 py-2.5 rounded-xl bg-white/[0.03] border border-white/5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  {connected ? (
                    <>
                      <Wifi className="w-4 h-4 text-emerald-400 shrink-0" />
                      <span className="text-emerald-300 font-medium truncate">
                        {serverInfo?.hostIsLocalRequest ? 'Connected to your Localhost Host' : 'Connected to Host Server'}
                      </span>
                    </>
                  ) : (
                    <>
                      <WifiOff className="w-4 h-4 text-amber-400 shrink-0" />
                      <span className="text-amber-300 font-medium truncate">
                        {connectionError ? 'Cannot reach host link' : 'Connecting to server...'}
                      </span>
                    </>
                  )}
                </div>
                {!connected && serverUrl && (
                  <button
                    type="button"
                    onClick={() => {
                      setDraftServerUrl(serverUrl);
                      setShowServerInput(true);
                    }}
                    className="text-[11px] font-semibold px-2 py-0.5 rounded-md bg-white/10 hover:bg-white/20 text-white shrink-0 cursor-pointer"
                  >
                    Change Link
                  </button>
                )}
              </div>
              {!connected && connectionError && (
                <p className="text-[11px] text-amber-200/80 leading-snug">
                  {serverUrl
                    ? 'The saved Cloudflare / host link may have expired or restarted. Ask the host for their latest Invite Link or scan their QR code.'
                    : 'Make sure the WLauncher host server is running.'}
                </p>
              )}
            </div>

            {(updateStatus === 'available' || updateStatus === 'downloading' || updateStatus === 'installing') &&
              updateInfo && (
                <div className="flex items-center justify-between gap-2.5 text-xs mb-5 px-3 py-2.5 rounded-xl bg-white/[0.04] border border-white/15">
                  <div className="min-w-0">
                    <p className="text-white font-semibold truncate flex items-center gap-1.5">
                      <Download className="w-3.5 h-3.5 wl-accent-text shrink-0" />
                      Update available ({updateInfo.sizeMB} MB)
                    </p>
                    <p className="text-[11px] text-slate-400 truncate">
                      {updateError
                        ? updateError
                        : updateStatusMsg
                          ? updateStatusMsg
                          : isDesktopApp
                            ? 'Installs silently in-place & restarts — no uninstall needed'
                            : 'Downloads latest Android APK in-place'}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={updateStatus === 'downloading' || updateStatus === 'installing'}
                    onClick={() => void installUpdate()}
                    className="px-3 py-1.5 rounded-lg wl-btn-accent text-[11px] font-bold shrink-0 flex items-center gap-1.5 cursor-pointer disabled:opacity-80"
                  >
                    {updateStatus === 'installing' ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        Installing...
                      </>
                    ) : updateStatus === 'downloading' ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        {updateProgress > 0 ? `${updateProgress}%` : 'Updating...'}
                      </>
                    ) : (
                      'Update Now'
                    )}
                  </button>
                </div>
              )}

            <div className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-2">Profile Picture &amp; Name</label>
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => avatarFileInputRef.current?.click()}
                    disabled={processingAvatar}
                    className="relative group rounded-full shrink-0 cursor-pointer focus:outline-none focus:ring-2 focus:ring-white/40"
                    title="Upload profile picture"
                  >
                    <UserAvatar
                      name={name}
                      avatarUrl={avatarUrl}
                      className="w-14 h-14 border-2 border-white/20 shadow"
                      iconClassName="w-6 h-6"
                    />
                    <div className="absolute inset-0 rounded-full bg-black/55 opacity-0 group-hover:opacity-100 transition flex items-center justify-center">
                      <Camera className="w-4 h-4 text-white" />
                    </div>
                  </button>
                  <input
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void handleJoin();
                    }}
                    placeholder="e.g. Gojo, Yuki, Alex..."
                    maxLength={28}
                    className="w-full wl-bg-input border focus:border-white/30 rounded-xl px-3.5 py-2.5 text-sm text-white outline-none transition"
                  />
                </div>
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                <button
                  type="button"
                  onClick={() => avatarFileInputRef.current?.click()}
                  disabled={processingAvatar}
                  className="px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/18 border border-white/12 text-xs font-semibold text-white flex items-center gap-1.5 transition cursor-pointer"
                >
                  <ImagePlus className="w-3.5 h-3.5" />
                  {processingAvatar ? 'Processing...' : avatarUrl ? 'Change Picture' : 'Upload Picture'}
                </button>
                {avatarUrl && (
                  <button
                    type="button"
                    onClick={() => setAvatarUrl(undefined)}
                    className="px-2.5 py-1.5 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-xs font-medium text-rose-200 flex items-center gap-1 transition cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Remove
                  </button>
                )}
                <input
                  ref={avatarFileInputRef}
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(e) => void handleAvatarFile(e.target.files?.[0])}
                />
              </div>
            </div>
          </div>

          <div className="mt-6 pt-4 border-t border-white/10 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setShowServerInput((v) => !v)}
                className="text-xs text-slate-300 hover:text-white flex items-center gap-1.5 transition cursor-pointer truncate"
              >
                <Globe className="w-3.5 h-3.5 wl-accent-text shrink-0" />
                <span className="truncate">
                  {serverUrl ? `Host: ${serverUrl}` : 'Connect to a friend’s Host Link / QR'}
                </span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowServerInput(true);
                  void startQrScanner();
                }}
                className="px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/15 text-[11px] font-semibold text-white flex items-center gap-1 shrink-0 cursor-pointer"
                title="Scan Host QR Code"
              >
                <QrCode className="w-3.5 h-3.5 wl-accent-text" />
                Scan QR
              </button>
            </div>

            {scanningQr && (
              <div className="relative rounded-xl overflow-hidden border border-white/15 bg-black">
                <video ref={qrVideoRef} playsInline muted className="w-full h-44 object-cover" />
                <button
                  type="button"
                  onClick={stopQrScanner}
                  className="absolute top-2 right-2 p-1.5 rounded-full bg-black/75 text-white cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
                <div className="absolute bottom-2 inset-x-2 text-center text-[11px] text-white bg-black/70 rounded-lg py-1 flex items-center justify-center gap-1.5">
                  <Camera className="w-3.5 h-3.5" />
                  Point camera at host&apos;s WLauncher QR code
                </div>
              </div>
            )}

            {qrError && <p className="text-[11px] text-amber-300">{qrError}</p>}

            {showServerInput && (
              <div className="space-y-2">
                <div className="flex gap-2">
                  <input
                    type="url"
                    value={draftServerUrl}
                    onChange={(e) => setDraftServerUrl(e.target.value)}
                    placeholder="https://xxxx.trycloudflare.com/?room=..."
                    className="flex-1 wl-bg-input border rounded-xl px-2.5 py-2 text-xs text-white outline-none focus:border-white/30"
                  />
                  <button
                    type="button"
                    onClick={() => applyInviteLink(draftServerUrl)}
                    className="px-3.5 py-2 rounded-xl wl-btn-accent text-xs font-bold cursor-pointer"
                  >
                    Connect
                  </button>
                </div>
                {recentHosts.length > 0 && (
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="text-[10px] text-slate-500">Recent:</span>
                    {recentHosts.map((host) => (
                      <button
                        key={host}
                        type="button"
                        onClick={() => applyInviteLink(host)}
                        className="text-[10px] px-2 py-0.5 rounded-md bg-white/5 hover:bg-white/15 text-slate-300 truncate max-w-44 cursor-pointer"
                      >
                        {host.replace(/^https?:\/\//, '')}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* 1-Click Tailscale Direct P2P Setup (Desktop Windows 11 & Android) */}
            {(isDesktopWin || isNativeAndroid) && (
              <div className="pt-2 border-t border-white/10 flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 min-w-0">
                  <Shield
                    className={`w-3.5 h-3.5 shrink-0 ${
                      localTs?.state === 'connected' ? 'text-emerald-400' : 'text-slate-400'
                    }`}
                  />
                  <span className="text-[11px] text-slate-300 truncate">
                    {localTs?.state === 'connected'
                      ? `Tailscale Ready (${localTs.ip})`
                      : localTs?.state === 'installing'
                        ? 'Installing Tailscale...'
                        : localTs?.state === 'needs-login'
                          ? 'Tailscale waiting for sign-in...'
                          : 'Tailscale Direct P2P (Zero Drops)'}
                  </span>
                </div>

                {localTs?.state === 'connected' ? (
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 flex items-center gap-1 shrink-0">
                    <Check className="w-3 h-3" />
                    Connected
                  </span>
                ) : (
                  <button
                    type="button"
                    disabled={tsBusy || localTs?.state === 'installing'}
                    onClick={() => void handleJoinScreenTailscale()}
                    className="px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/18 border border-white/12 text-[11px] font-semibold text-white flex items-center gap-1 shrink-0 cursor-pointer disabled:opacity-60 transition"
                  >
                    {tsBusy || localTs?.state === 'installing' ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : isNativeAndroid ? (
                      <ExternalLink className="w-3 h-3" />
                    ) : localTs?.installed ? (
                      <LogIn className="w-3 h-3" />
                    ) : (
                      <Download className="w-3 h-3" />
                    )}
                    {isNativeAndroid
                      ? 'Get Tailscale'
                      : localTs?.state === 'installing'
                        ? 'Installing...'
                        : localTs?.installed
                          ? 'Sign In'
                          : 'Setup Tailscale'}
                  </button>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Right Room Selector Card */}
        <div className="lg:col-span-7 wl-glass border rounded-3xl p-6 shadow-2xl flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between mb-4">
              <div>
                <h2 className="text-base font-semibold text-white flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-violet-400" />
                  Watch Rooms
                </h2>
                <p className="text-xs text-slate-400">Pick a room to watch in sync & hop into video call</p>
              </div>
              <button
                type="button"
                onClick={() => setShowCreate((v) => !v)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-medium text-slate-200 transition cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                New Room
              </button>
            </div>

            {showCreate && (
              <form
                onSubmit={handleCreate}
                className="mb-4 p-3.5 rounded-xl bg-[#0b0d14] border border-violet-500/30 space-y-2.5"
              >
                <input
                  type="text"
                  value={newRoomName}
                  onChange={(e) => setNewRoomName(e.target.value)}
                  placeholder="Room name (e.g. Friday One Piece Night)"
                  className="w-full bg-[#121521] border border-white/10 rounded-lg px-3 py-2 text-xs text-white outline-none focus:border-violet-500"
                />
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="text"
                    value={newRoomDesc}
                    onChange={(e) => setNewRoomDesc(e.target.value)}
                    placeholder="Short description (optional)"
                    className="bg-[#121521] border border-white/10 rounded-lg px-3 py-2 text-xs text-white outline-none focus:border-violet-500"
                  />
                  <input
                    type="password"
                    value={newRoomPass}
                    onChange={(e) => setNewRoomPass(e.target.value)}
                    placeholder="Passcode (optional)"
                    className="bg-[#121521] border border-white/10 rounded-lg px-3 py-2 text-xs text-white outline-none focus:border-violet-500"
                  />
                </div>
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShowCreate(false)}
                    className="px-3 py-1.5 rounded-lg text-xs text-slate-400 hover:text-white cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={!connected || !newRoomName.trim()}
                    className="px-3.5 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-500 disabled:opacity-40 text-xs font-semibold text-white cursor-pointer"
                  >
                    Create & Join
                  </button>
                </div>
              </form>
            )}

            <div className="space-y-2.5 max-h-64 overflow-y-auto pr-1">
              {rooms.map((r) => {
                const active = (selectedRoom?.id ?? selectedRoomId) === r.id;
                return (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => setSelectedRoomId(r.id)}
                    className={`w-full text-left p-3.5 rounded-xl border transition cursor-pointer ${
                      active
                        ? 'bg-violet-600/15 border-violet-500/60 shadow-lg shadow-violet-900/20'
                        : 'bg-[#0d1019] border-white/5 hover:border-white/15 hover:bg-white/[0.03]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <Film className={`w-4 h-4 shrink-0 ${active ? 'text-violet-400' : 'text-slate-400'}`} />
                        <span className="font-semibold text-sm text-white truncate">{r.name}</span>
                        {r.hasPasscode && <Lock className="w-3.5 h-3.5 text-amber-400 shrink-0" />}
                      </div>
                      <div className="flex items-center gap-2.5 text-xs text-slate-400 shrink-0">
                        <span className="flex items-center gap-1">
                          <Users className="w-3.5 h-3.5" />
                          {r.memberCount}
                        </span>
                        {r.inCallCount > 0 && (
                          <span className="flex items-center gap-1 text-emerald-400 font-medium">
                            <Video className="w-3.5 h-3.5" />
                            {r.inCallCount}
                          </span>
                        )}
                      </div>
                    </div>
                    {r.description && <p className="text-xs text-slate-400 mt-1 truncate">{r.description}</p>}
                    {r.nowPlayingTitle && (
                      <div className="mt-2 inline-flex items-center gap-1.5 text-[11px] text-cyan-300 bg-cyan-500/10 border border-cyan-500/20 px-2 py-0.5 rounded-md">
                        <Radio className="w-3 h-3 animate-pulse" />
                        Now Watching: {r.nowPlayingTitle}
                      </div>
                    )}
                  </button>
                );
              })}
            </div>

            {selectedRoom?.hasPasscode && !serverInfo?.hostIsLocalRequest && (
              <div className="mt-4">
                <label className="block text-xs font-medium text-amber-300 mb-1.5">
                  Room Passcode Required
                </label>
                <input
                  type="password"
                  value={passcode}
                  onChange={(e) => setPasscode(e.target.value)}
                  placeholder="Enter room passcode..."
                  className="w-full bg-[#0b0d14] border border-amber-500/30 rounded-xl px-3.5 py-2 text-sm text-white outline-none focus:border-amber-400"
                />
              </div>
            )}
          </div>

          <div className="mt-6">
            {error && (
              <div className="mb-3 px-3 py-2 rounded-xl bg-rose-500/15 border border-rose-500/30 text-xs text-rose-200">
                {error}
              </div>
            )}
            <button
              type="button"
              disabled={!connected || joining}
              onClick={() => void handleJoin()}
              className="w-full py-3.5 rounded-2xl wl-btn-accent disabled:opacity-50 font-bold text-sm cursor-pointer"
            >
              {joining ? 'Joining Room...' : `Enter ${selectedRoom?.name ?? 'Watch Room'}`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
