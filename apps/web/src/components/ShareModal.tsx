import { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Globe,
  Link2,
  Lock,
  QrCode,
  Shield,
  Smartphone,
  StopCircle,
  Wifi,
  X,
} from 'lucide-react';
import type { RoomState, TunnelStatus } from '@wlauncher/shared';
import { getApiBaseUrl } from '../lib/socket';

interface ShareModalProps {
  open: boolean;
  serverUrl: string;
  isLocalHost: boolean;
  room: RoomState;
  isRoomHost: boolean;
  onClose: () => void;
  onUpdateSettings: (patch: {
    hostOnlyControl?: boolean;
    waitForBuffering?: boolean;
    passcode?: string | null;
  }) => void;
}

export function ShareModal({
  open,
  serverUrl,
  isLocalHost,
  room,
  isRoomHost,
  onClose,
  onUpdateSettings,
}: ShareModalProps) {
  const [status, setStatus] = useState<TunnelStatus | null>(null);
  const [loadingTunnel, setLoadingTunnel] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [customUrl, setCustomUrl] = useState('');
  const [passcodeInput, setPasscodeInput] = useState('');
  const [hasTurn, setHasTurn] = useState(false);
  const [turnOpen, setTurnOpen] = useState(false);
  const [turnUrls, setTurnUrls] = useState('');
  const [turnUser, setTurnUser] = useState('');
  const [turnPass, setTurnPass] = useState('');
  const [turnMsg, setTurnMsg] = useState<string | null>(null);

  const base = getApiBaseUrl(serverUrl);

  const fetchStatus = async () => {
    try {
      const [tunnelRes, iceRes] = await Promise.all([
        fetch(`${base}/api/tunnel/status?room=${encodeURIComponent(room.id)}`),
        fetch(`${base}/api/webrtc/ice`),
      ]);
      if (tunnelRes.ok) {
        const data: TunnelStatus = await tunnelRes.json();
        if (data && Array.isArray(data.lanUrls)) {
          setStatus(data);
        }
      }
      if (iceRes.ok) {
        const ice = (await iceRes.json()) as { hasTurn?: boolean };
        setHasTurn(Boolean(ice.hasTurn));
      }
    } catch {
      // ignore
    }
  };

  const handleSaveTurn = async (clear = false) => {
    setTurnMsg(null);
    try {
      const res = await fetch(`${base}/api/host/ice`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          clear ? { clear: true } : { urls: turnUrls.trim(), username: turnUser.trim(), credential: turnPass.trim() }
        ),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setTurnMsg(data.error || 'Could not save TURN relay.');
        return;
      }
      setHasTurn(Boolean(data.hasTurn));
      if (clear) {
        setTurnUrls('');
        setTurnUser('');
        setTurnPass('');
        setTurnMsg('Cleared custom TURN relay.');
      } else {
        setTurnMsg('TURN relay saved! Have friends rejoin the call.');
      }
    } catch {
      setTurnMsg('Could not reach host server to save TURN relay.');
    }
  };

  useEffect(() => {
    if (!open) return;
    void fetchStatus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, room.id, onClose]);

  if (!open) return null;

  const withRoomQuery = (url: string) => `${url.replace(/\/+$/, '')}/?room=${encodeURIComponent(room.id)}`;

  const copyText = (key: string, text: string) => {
    const fallbackCopy = () => {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        document.execCommand('copy');
        ta.remove();
      } catch {
        // ignore
      }
    };
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).catch(fallbackCopy);
    } else {
      fallbackCopy();
    }
    setCopiedKey(key);
    setTimeout(() => setCopiedKey((c) => (c === key ? null : c)), 1800);
  };

  const applyTunnelResponse = async (res: Response) => {
    const data = (await res.json().catch(() => null)) as (TunnelStatus & { error?: string }) | null;
    if (res.ok && data && Array.isArray(data.lanUrls)) {
      setStatus(data);
      // Refresh status with ?room= so QR code embeds the exact active room
      void fetchStatus();
    } else {
      setStatus((prev) =>
        prev
          ? { ...prev, error: data?.error || 'Could not update public tunnel link.' }
          : {
              running: false,
              provider: 'none',
              localUrl: window.location.origin,
              publicUrl: null,
              lanUrls: [],
              cloudflaredInstalled: false,
              error: data?.error || 'Could not update public tunnel link.',
            }
      );
    }
  };

  const handleStartTunnel = async () => {
    setLoadingTunnel(true);
    try {
      const res = await fetch(`${base}/api/tunnel/start`, { method: 'POST' });
      await applyTunnelResponse(res);
    } catch {
      setStatus((prev) => (prev ? { ...prev, error: 'Could not reach host server.' } : prev));
    } finally {
      setLoadingTunnel(false);
    }
  };

  const handleStartBackupTunnel = async () => {
    setLoadingTunnel(true);
    try {
      const res = await fetch(`${base}/api/tunnel/start-backup`, { method: 'POST' });
      await applyTunnelResponse(res);
    } catch {
      setStatus((prev) => (prev ? { ...prev, error: 'Could not reach host server.' } : prev));
    } finally {
      setLoadingTunnel(false);
    }
  };

  const handleStopTunnel = async () => {
    setLoadingTunnel(true);
    try {
      const res = await fetch(`${base}/api/tunnel/stop`, { method: 'POST' });
      await applyTunnelResponse(res);
    } catch {
      setStatus((prev) => (prev ? { ...prev, error: 'Could not reach host server.' } : prev));
    } finally {
      setLoadingTunnel(false);
    }
  };

  const handleSaveCustomUrl = async () => {
    try {
      const res = await fetch(`${base}/api/tunnel/custom`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: customUrl.trim() || null }),
      });
      await applyTunnelResponse(res);
    } catch {
      setStatus((prev) => (prev ? { ...prev, error: 'Could not reach host server.' } : prev));
    }
  };

  const lanUrlsList = Array.isArray(status?.lanUrls) ? status!.lanUrls : [];
  const isTailscaleUrl = (u: string) => /^https?:\/\/100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(u);
  const tailscaleUrls = lanUrlsList.filter(isTailscaleUrl);
  const homeLanUrls = lanUrlsList.filter((u) => !isTailscaleUrl(u));
  const primaryInviteLink = status?.publicUrl
    ? withRoomQuery(status.publicUrl)
    : tailscaleUrls[0]
      ? withRoomQuery(tailscaleUrls[0])
      : homeLanUrls[0]
        ? withRoomQuery(homeLanUrls[0])
        : withRoomQuery(window.location.origin);

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4 wl-animate-fade"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="wl-animate-modal w-full max-w-xl wl-bg-panel border rounded-2xl shadow-2xl overflow-hidden max-h-[90vh] flex flex-col"
      >
        <div className="px-5 py-4 border-b border-white/10 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <Link2 className="w-5 h-5 text-cyan-400" />
            <div>
              <h3 className="text-sm font-bold text-white">Invite Friends to #{room.name}</h3>
              <p className="text-[11px] text-slate-400">
                Share your localhost server link — friends join on Web, Windows 11, or Android
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-white/10 text-slate-400 hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-5">
          {/* Tailscale Direct P2P Link (Zero Drops, Never Expires, Direct Video Calls!) */}
          {tailscaleUrls.length > 0 && (
            <div className="p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/35 space-y-2.5">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2">
                  <Shield className="w-4 h-4 text-emerald-400" />
                  <span className="text-xs font-bold text-white">Tailscale Direct Link (Recommended — Never Drops)</span>
                </div>
                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/35">
                  Direct P2P
                </span>
              </div>
              {tailscaleUrls.map((tsUrl) => {
                const full = withRoomQuery(tsUrl);
                return (
                  <div
                    key={tsUrl}
                    className="flex items-center gap-2 wl-bg-elevated border border-emerald-500/35 rounded-lg p-2"
                  >
                    <code className="flex-1 text-xs text-emerald-300 truncate">{full}</code>
                    <button
                      type="button"
                      onClick={() => copyText(`ts-${tsUrl}`, full)}
                      className="px-2.5 py-1 rounded-md bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white flex items-center gap-1 cursor-pointer"
                    >
                      {copiedKey === `ts-${tsUrl}` ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      {copiedKey === `ts-${tsUrl}` ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                );
              })}
              <p className="text-[11px] text-emerald-200/85 leading-snug">
                Direct encrypted connection between Tailscale devices — never times out during 2-hour movies, full 1080p speed, and fixes NAT-blocked video calls!
              </p>
            </div>
          )}

          {/* Public HTTPS Link Section */}
          <div className="p-4 rounded-xl wl-bg-input border space-y-3">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2">
                <Globe className="w-4 h-4 wl-accent-text" />
                <span className="text-xs font-semibold text-white">Public Website Link (Any Wi-Fi / Mobile Data)</span>
              </div>
              {isLocalHost && (
                status?.publicUrl && (status.provider === 'cloudflared' || status.provider === 'serveo' || status.provider === 'localhost-run') ? (
                  <div className="flex items-center gap-1.5">
                    {status.provider === 'cloudflared' && (
                      <button
                        type="button"
                        disabled={loadingTunnel}
                        onClick={() => void handleStartBackupTunnel()}
                        className="px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/15 text-slate-200 text-xs font-medium cursor-pointer disabled:opacity-50"
                        title="Switch to Serveo public HTTPS link (works on every ISP DNS)"
                      >
                        Switch to Serveo
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={loadingTunnel}
                      onClick={() => void handleStopTunnel()}
                      className="px-2.5 py-1 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 text-rose-300 text-xs font-medium flex items-center gap-1 cursor-pointer"
                    >
                      <StopCircle className="w-3.5 h-3.5" />
                      Stop Link
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <button
                      type="button"
                      disabled={loadingTunnel}
                      onClick={() => void handleStartBackupTunnel()}
                      className="px-3 py-1.5 rounded-lg wl-btn-accent text-xs font-bold cursor-pointer disabled:opacity-50"
                      title="Recommended: works on every Wi-Fi & mobile ISP DNS without setup"
                    >
                      {loadingTunnel ? 'Starting Link...' : 'Start Public Link'}
                    </button>
                    <button
                      type="button"
                      disabled={loadingTunnel}
                      onClick={() => void handleStartTunnel()}
                      className="px-2.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-xs font-medium text-slate-200 cursor-pointer disabled:opacity-50"
                      title="Alternative Cloudflare Quick Tunnel (*.trycloudflare.com)"
                    >
                      Cloudflare
                    </button>
                  </div>
                )
              )}
            </div>

            {status?.publicUrl ? (
              <div className="space-y-1.5">
                <div className="flex items-center gap-2 wl-bg-elevated border border-emerald-500/35 rounded-lg p-2">
                  <code className="flex-1 text-xs text-emerald-300 truncate">{withRoomQuery(status.publicUrl)}</code>
                  <button
                    type="button"
                    onClick={() => copyText('public', withRoomQuery(status.publicUrl!))}
                    className="px-2.5 py-1 rounded-md bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white flex items-center gap-1 cursor-pointer"
                  >
                    {copiedKey === 'public' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    {copiedKey === 'public' ? 'Copied' : 'Copy'}
                  </button>
                </div>
                <p className="text-[11px] text-emerald-300/80">
                  Friends on different Wi-Fi or mobile data can open this link directly in Chrome/Safari—no app install required.
                </p>
              </div>
            ) : (
              <p className="text-[11px] text-slate-400 leading-relaxed">
                Click <strong className="text-white">Start Public Link</strong> to generate an HTTPS website URL that friends on <strong className="text-slate-200">any Wi-Fi or mobile data</strong> can open directly in their browser (or Android app).
              </p>
            )}

            {status?.dnsWarning && (
              <div className="text-[11px] text-amber-200 bg-amber-500/10 border border-amber-500/30 rounded-lg p-2.5 leading-relaxed">
                {status.dnsWarning}
              </div>
            )}

            {status?.error && (
              <div className="text-[11px] text-amber-200 bg-amber-500/10 border border-amber-500/30 rounded-lg p-2.5 space-y-1.5">
                <p>{status.error}</p>
                {!status.cloudflaredInstalled && (
                  <div className="flex items-center justify-between gap-2 bg-black/40 rounded px-2 py-1.5 font-mono text-[11px]">
                    <span className="text-cyan-300">winget install Cloudflare.cloudflared</span>
                    <button
                      type="button"
                      onClick={() => copyText('winget', 'winget install Cloudflare.cloudflared')}
                      className="text-slate-300 hover:text-white cursor-pointer"
                    >
                      {copiedKey === 'winget' ? 'Copied!' : 'Copy'}
                    </button>
                  </div>
                )}
              </div>
            )}

            {isLocalHost && (
              <div className="pt-2 border-t border-white/5 flex items-center gap-2">
                <input
                  type="url"
                  value={customUrl}
                  onChange={(e) => setCustomUrl(e.target.value)}
                  placeholder="Or paste custom Tailscale / ngrok URL..."
                  className="flex-1 bg-[#121521] border border-white/10 rounded-lg px-2.5 py-1.5 text-xs text-white outline-none focus:border-violet-500"
                />
                <button
                  type="button"
                  onClick={() => void handleSaveCustomUrl()}
                  className="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-xs text-slate-200 cursor-pointer"
                >
                  Save
                </button>
              </div>
            )}
          </div>

          {/* Optional TURN Relay for Mobile Data / Strict NAT Voice & Video Calls */}
          {isLocalHost && (
            <div className="p-3.5 rounded-xl bg-[#0b0d14] border border-white/10 space-y-2.5">
              <button
                type="button"
                onClick={() => setTurnOpen((v) => !v)}
                className="w-full flex items-center justify-between text-left cursor-pointer"
              >
                <div className="flex items-center gap-2">
                  <Shield className="w-4 h-4 text-cyan-400" />
                  <span className="text-xs font-semibold text-white">
                    Call Relay / TURN (for Mobile Data &amp; Strict Wi-Fi)
                  </span>
                </div>
                <span
                  className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                    hasTurn
                      ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/35'
                      : 'bg-white/5 text-slate-400'
                  }`}
                >
                  {hasTurn ? 'Relay Active' : turnOpen ? 'Hide' : 'Configure'}
                </span>
              </button>
              {turnOpen && (
                <div className="space-y-2 pt-1">
                  <p className="text-[11px] text-slate-400 leading-relaxed">
                    If voice/camera fails when one friend is on mobile data (CGNAT), paste free TURN credentials (e.g. from Metered.ca, ExpressTurn, or Cloudflare Realtime TURN).
                  </p>
                  <input
                    type="text"
                    value={turnUrls}
                    onChange={(e) => setTurnUrls(e.target.value)}
                    placeholder="turn:global.relay.metered.ca:80, turns:global.relay.metered.ca:443"
                    className="w-full bg-[#121521] border border-white/10 rounded-lg px-2.5 py-1.5 text-[11px] text-white outline-none font-mono"
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="text"
                      value={turnUser}
                      onChange={(e) => setTurnUser(e.target.value)}
                      placeholder="Username"
                      className="bg-[#121521] border border-white/10 rounded-lg px-2.5 py-1.5 text-[11px] text-white outline-none"
                    />
                    <input
                      type="password"
                      value={turnPass}
                      onChange={(e) => setTurnPass(e.target.value)}
                      placeholder="Credential / Password"
                      className="bg-[#121521] border border-white/10 rounded-lg px-2.5 py-1.5 text-[11px] text-white outline-none"
                    />
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] text-emerald-300">{turnMsg}</span>
                    <div className="flex items-center gap-1.5">
                      {hasTurn && (
                        <button
                          type="button"
                          onClick={() => void handleSaveTurn(true)}
                          className="px-2.5 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/30 text-[11px] text-rose-300 cursor-pointer"
                        >
                          Clear
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void handleSaveTurn(false)}
                        className="px-3 py-1 rounded-lg wl-btn-accent text-[11px] font-bold cursor-pointer"
                      >
                        Save Relay
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* QR Code + Same-WiFi LAN Links */}
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-4 items-center">
            <div className="sm:col-span-5 bg-[#0b0d14] border border-white/10 rounded-xl p-3 flex flex-col items-center">
              {status?.qrDataUrl ? (
                <img src={status.qrDataUrl} alt="Room QR Code" className="w-36 h-36 rounded-lg" />
              ) : (
                <div className="w-36 h-36 flex items-center justify-center text-slate-600">
                  <QrCode className="w-10 h-10" />
                </div>
              )}
              <span className="text-[11px] text-slate-400 mt-2 flex items-center gap-1">
                <Smartphone className="w-3.5 h-3.5 text-cyan-400" />
                Scan on Android / Phone
              </span>
            </div>

            <div className="sm:col-span-7 space-y-2.5">
              <div className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
                <Wifi className="w-4 h-4 text-emerald-400" />
                Same Wi-Fi Only (Home LAN)
              </div>
              {(homeLanUrls.length ? homeLanUrls : [window.location.origin]).map((lan) => {
                const full = withRoomQuery(lan);
                return (
                  <div
                    key={lan}
                    className="flex items-center gap-2 wl-bg-input border rounded-lg p-2"
                  >
                    <code className="flex-1 text-[11px] text-slate-300 truncate">{full}</code>
                    <button
                      type="button"
                      onClick={() => copyText(lan, full)}
                      className="p-1.5 rounded bg-white/10 hover:bg-white/20 text-slate-200 cursor-pointer"
                    >
                      {copiedKey === lan ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                );
              })}
              <button
                type="button"
                onClick={() => copyText('primary', primaryInviteLink)}
                className="w-full py-2 rounded-lg wl-pill-active border text-xs font-semibold cursor-pointer hover:brightness-110 transition"
              >
                {copiedKey === 'primary'
                  ? 'Invite Link Copied!'
                  : status?.publicUrl
                    ? 'Copy Public Website Invite Link'
                    : 'Copy Same-WiFi Link (Start Public Link above for remote friends)'}
              </button>
            </div>
          </div>

          {/* Host Room Safety & Sync Controls */}
          {isRoomHost && (
            <div className="p-4 rounded-xl bg-[#0b0d14] border border-white/10 space-y-3">
              <div className="text-xs font-semibold text-white flex items-center gap-1.5">
                <Shield className="w-4 h-4 text-violet-400" />
                Room Controls (Host Only)
              </div>

              <label className="flex items-center justify-between text-xs text-slate-300 cursor-pointer">
                <span>Host-Only Play / Pause / Seek</span>
                <input
                  type="checkbox"
                  checked={room.hostOnlyControl}
                  onChange={(e) => onUpdateSettings({ hostOnlyControl: e.target.checked })}
                  className="accent-violet-500 w-4 h-4"
                />
              </label>

              <label className="flex items-center justify-between text-xs text-slate-300 cursor-pointer">
                <span>Auto-Pause when a friend buffers</span>
                <input
                  type="checkbox"
                  checked={room.waitForBuffering}
                  onChange={(e) => onUpdateSettings({ waitForBuffering: e.target.checked })}
                  className="accent-violet-500 w-4 h-4"
                />
              </label>

              <div className="flex items-center gap-2 pt-1">
                <Lock className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                <input
                  type="text"
                  value={passcodeInput}
                  onChange={(e) => setPasscodeInput(e.target.value)}
                  placeholder={room.hasPasscode ? 'Passcode set (enter new or clear)' : 'Set room passcode (optional)'}
                  className="flex-1 bg-[#121521] border border-white/10 rounded-lg px-2.5 py-1.5 text-xs text-white outline-none"
                />
                <button
                  type="button"
                  onClick={() => {
                    onUpdateSettings({ passcode: passcodeInput.trim() || null });
                    setPasscodeInput('');
                  }}
                  className="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-xs text-slate-200 cursor-pointer"
                >
                  {passcodeInput.trim() ? 'Lock' : 'Unlock'}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
