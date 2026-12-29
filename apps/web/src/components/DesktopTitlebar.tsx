import { memo, useEffect, useState } from 'react';
import { Check, Copy, Download, Loader2, Minus, Palette, RefreshCw, Square, Tv, X } from 'lucide-react';
import { useAppUpdater } from '../hooks/useAppUpdater';

interface TauriWindowHandle {
  minimize: () => Promise<void>;
  toggleMaximize: () => Promise<void>;
  isMaximized: () => Promise<boolean>;
  hide: () => Promise<void>;
  close: () => Promise<void>;
  startDragging: () => Promise<void>;
}

interface TauriGlobal {
  window?: {
    getCurrentWindow: () => TauriWindowHandle;
  };
  core?: {
    invoke: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
  };
}

export function isTauriDesktop(): boolean {
  const w = window as unknown as { __TAURI__?: TauriGlobal; __TAURI_INTERNALS__?: unknown };
  return Boolean(w.__TAURI__ || w.__TAURI_INTERNALS__);
}

function getTauriWin(): TauriWindowHandle | null {
  const w = window as unknown as { __TAURI__?: TauriGlobal };
  try {
    return w.__TAURI__?.window?.getCurrentWindow?.() ?? null;
  } catch {
    return null;
  }
}

async function fallbackInvoke<T = unknown>(cmd: string): Promise<T | undefined> {
  const w = window as unknown as { __TAURI__?: TauriGlobal };
  try {
    return await w.__TAURI__?.core?.invoke<T>(cmd);
  } catch {
    return undefined;
  }
}

interface DesktopTitlebarProps {
  onOpenTheme?: () => void;
}

export const DesktopTitlebar = memo(function DesktopTitlebar({ onOpenTheme }: DesktopTitlebarProps) {
  const [maximized, setMaximized] = useState(false);
  const { status, progress, statusMessage, updateInfo, error, buildMeta, checkForUpdates, installUpdate } =
    useAppUpdater();
  const [justCheckedUpToDate, setJustCheckedUpToDate] = useState(false);
  const desktop = isTauriDesktop();

  useEffect(() => {
    if (!desktop) return;
    const syncMax = async () => {
      const win = getTauriWin();
      if (win) {
        const isMax = await win.isMaximized().catch(() => false);
        setMaximized(Boolean(isMax));
      } else {
        const isMax = await fallbackInvoke<boolean>('window_is_maximized');
        if (typeof isMax === 'boolean') setMaximized(isMax);
      }
    };
    void syncMax();
    window.addEventListener('resize', syncMax);
    return () => window.removeEventListener('resize', syncMax);
  }, [desktop]);

  if (!desktop) return null;

  const handleManualCheck = async () => {
    setJustCheckedUpToDate(false);
    await checkForUpdates(true);
    setJustCheckedUpToDate(true);
    window.setTimeout(() => setJustCheckedUpToDate(false), 3000);
  };

  const handleMinimize = async () => {
    const win = getTauriWin();
    if (win) {
      await win.minimize().catch(() => {});
    } else {
      await fallbackInvoke('window_minimize');
    }
  };

  const handleToggleMaximize = async () => {
    const win = getTauriWin();
    if (win) {
      await win.toggleMaximize().catch(() => {});
      const isMax = await win.isMaximized().catch(() => !maximized);
      setMaximized(Boolean(isMax));
    } else {
      const isMax = await fallbackInvoke<boolean>('window_toggle_maximize');
      setMaximized(typeof isMax === 'boolean' ? isMax : !maximized);
    }
  };

  const handleClose = async () => {
    const win = getTauriWin();
    if (win) {
      // Close triggers our Rust CloseRequested handler which hides cleanly to System Tray
      await win.hide().catch(async () => {
        await win.close().catch(() => {});
      });
    } else {
      await fallbackInvoke('window_close');
    }
  };

  return (
    <div
      data-tauri-drag-region
      style={{
        background: 'var(--wl-titlebar-bg)',
        borderBottom: '1px solid var(--wl-border)',
      }}
      className="h-10 w-full px-3 flex items-center justify-between gap-2 select-none shrink-0 z-50"
    >
      {/* Left Brand + Version (SKlauncher-inspired clean mark) */}
      <div data-tauri-drag-region className="flex items-center gap-2.5 min-w-0">
        <div
          data-tauri-drag-region
          className="w-6 h-6 rounded-md bg-white text-[#09090b] flex items-center justify-center shrink-0"
        >
          <Tv className="w-3.5 h-3.5 pointer-events-none" />
        </div>
        <div data-tauri-drag-region className="flex items-center gap-2 min-w-0">
          <span data-tauri-drag-region className="text-[13px] font-bold tracking-tight text-white">
            WLauncher
          </span>
          <span data-tauri-drag-region className="text-[11px] font-medium text-white/60">
            {buildMeta.version}
          </span>
        </div>
      </div>

      {/* Right Action Pill + Native-Style Window Controls (no duplicate room name or invite button) */}
      <div className="flex items-center gap-1.5 shrink-0">
        {status === 'available' || status === 'downloading' || status === 'installing' ? (
          <div className="flex items-center gap-1.5">
            {error && (
              <span className="hidden md:inline text-[10px] font-medium text-rose-300 bg-rose-500/15 border border-rose-500/30 px-2 py-0.5 rounded-md max-w-44 truncate">
                {error}
              </span>
            )}
            <button
              type="button"
              disabled={status === 'downloading' || status === 'installing'}
              onClick={() => void installUpdate()}
              title={
                error
                  ? error
                  : statusMessage
                    ? statusMessage
                    : updateInfo
                      ? `Update to ${updateInfo.tagName} (${updateInfo.commit}, ${updateInfo.sizeMB} MB) — installs silently in-place and restarts WLauncher`
                      : 'Install latest WLauncher update'
              }
              className="h-7 px-2.5 rounded-lg wl-btn-accent text-[11px] font-bold flex items-center gap-1.5 transition active:scale-95 cursor-pointer disabled:opacity-80"
            >
              {status === 'installing' ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Installing...</span>
                </>
              ) : status === 'downloading' ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>{progress > 0 ? `Updating ${progress}%` : 'Downloading...'}</span>
                </>
              ) : (
                <>
                  <Download className="w-3.5 h-3.5" />
                  <span>Update Available</span>
                </>
              )}
            </button>
          </div>
        ) : (
          <button
            type="button"
            disabled={status === 'checking'}
            onClick={() => void handleManualCheck()}
            title={error ? error : 'Check for WLauncher updates'}
            className="h-7 px-2 rounded-lg bg-white/5 hover:bg-white/15 border border-white/10 text-[11px] font-medium text-white/75 hover:text-white flex items-center gap-1 transition active:scale-95 cursor-pointer disabled:opacity-60"
          >
            {status === 'checking' ? (
              <Loader2 className="w-3 h-3 animate-spin" />
            ) : justCheckedUpToDate && status === 'up-to-date' ? (
              <>
                <Check className="w-3 h-3 text-emerald-400" />
                <span className="hidden md:inline text-emerald-300">Up to date</span>
              </>
            ) : (
              <>
                <RefreshCw className="w-3 h-3" />
                <span className="hidden lg:inline">Updates</span>
              </>
            )}
          </button>
        )}

        {onOpenTheme && (
          <button
            type="button"
            onClick={onOpenTheme}
            className="h-7 px-2.5 rounded-lg bg-white/10 hover:bg-white/20 border border-white/10 text-[11px] font-semibold text-white flex items-center gap-1.5 transition active:scale-95 cursor-pointer"
          >
            <Palette className="w-3.5 h-3.5" />
            <span className="hidden md:inline">Themes</span>
          </button>
        )}

        <div className="w-px h-4 bg-white/15 mx-1" />

        <button
          type="button"
          onClick={() => void handleMinimize()}
          title="Minimize"
          className="w-8 h-7 rounded-lg hover:bg-white/15 text-white/85 hover:text-white flex items-center justify-center transition cursor-pointer"
        >
          <Minus className="w-4 h-4" />
        </button>

        <button
          type="button"
          onClick={() => void handleToggleMaximize()}
          title={maximized ? 'Restore' : 'Maximize'}
          className="w-8 h-7 rounded-lg hover:bg-white/15 text-white/85 hover:text-white flex items-center justify-center transition cursor-pointer"
        >
          {maximized ? <Copy className="w-3.5 h-3.5" /> : <Square className="w-3.5 h-3.5" />}
        </button>

        <button
          type="button"
          onClick={() => void handleClose()}
          title="Minimize to System Tray"
          className="w-8 h-7 rounded-lg hover:bg-rose-500/85 text-white/85 hover:text-white flex items-center justify-center transition cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
});
