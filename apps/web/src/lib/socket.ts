import { io, type Socket } from 'socket.io-client';
import type { ClientToServerEvents, ServerToClientEvents } from '@wlauncher/shared';

export type TypedSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

const STORAGE_KEY = 'wlauncher_server_url';
const RECENT_HOSTS_KEY = 'wlauncher_recent_hosts';

export function isCapacitorNative(): boolean {
  const win = window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } };
  return Boolean(win.Capacitor?.isNativePlatform?.());
}

export function getSavedServerUrl(): string {
  // When opened directly via a public website tunnel link (e.g. https://...serveousercontent.com)
  // in a normal web browser, ALWAYS talk to that same origin instead of any stale saved URL!
  if (!isCapacitorNative() && typeof window !== 'undefined') {
    const host = window.location.hostname;
    const isLocal = host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
    if (!isLocal && /^https?:$/i.test(window.location.protocol)) {
      return '';
    }
  }
  try {
    return localStorage.getItem(STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

export function setSavedServerUrl(url: string): void {
  try {
    const clean = url.trim().replace(/\/+$/, '');
    if (clean) {
      localStorage.setItem(STORAGE_KEY, clean);
      const prev = getRecentHostUrls().filter((u) => u !== clean);
      localStorage.setItem(RECENT_HOSTS_KEY, JSON.stringify([clean, ...prev].slice(0, 5)));
    } else {
      localStorage.removeItem(STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

export function getRecentHostUrls(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_HOSTS_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * Parses a full WLauncher invite link (e.g. https://abc.trycloudflare.com/?room=anime-theater)
 * into its base server URL and optional roomId.
 */
export function parseHostInviteInput(raw: string): { serverUrl: string; roomId?: string } {
  const trimmed = raw.replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
  if (!trimmed) return { serverUrl: '' };
  try {
    const isPrivateHost =
      /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/i.test(
        trimmed
      );
    const normalized = /^https?:\/\//i.test(trimmed)
      ? trimmed
      : `${isPrivateHost ? 'http' : 'https'}://${trimmed}`;
    const u = new URL(normalized);
    const roomId = u.searchParams.get('room') || undefined;
    return { serverUrl: `${u.protocol}//${u.host}`, roomId };
  } catch {
    return { serverUrl: trimmed.replace(/\/+$/, '') };
  }
}

/**
 * Resolves the active WLauncher server base URL.
 * Empty string means "same origin" (works automatically on localhost, Vite proxy, and Cloudflare Tunnel links!).
 * On Android / remote clients that pasted a host link, API/media/socket calls route there.
 */
export function getApiBaseUrl(overrideUrl?: string): string {
  const custom = (overrideUrl ?? getSavedServerUrl()).trim().replace(/\/+$/, '');
  return custom;
}

export function resolveMediaUrl(url: string, serverBaseUrl?: string): string {
  if (!url) return '';
  if (/^https?:\/\//i.test(url) || url.startsWith('blob:') || url.startsWith('data:')) {
    return url;
  }
  const base = getApiBaseUrl(serverBaseUrl);
  return base ? `${base}${url.startsWith('/') ? url : `/${url}`}` : url;
}

export function createWLauncherSocket(serverBaseUrl?: string): TypedSocket {
  const base = getApiBaseUrl(serverBaseUrl);
  // polling-first connects reliably through Cloudflare Quick Tunnels & mobile CGNAT, then auto-upgrades to WebSocket!
  return io(base || undefined, {
    transports: ['polling', 'websocket'],
    autoConnect: true,
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 5000,
    timeout: 15000,
  });
}
