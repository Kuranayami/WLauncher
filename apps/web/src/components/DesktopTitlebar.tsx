import { useState } from 'react';
import { Copy, Link2, Minus, Palette, Sparkles, Square, Tv, X } from 'lucide-react';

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
  roomName?: string;
  onOpenTheme?: () => void;
  onOpenShare?: () => void;
}

export function DesktopTitlebar({ roomName, onOpenTheme, onOpenShare }: DesktopTitlebarProps) {
  const [maximized, setMaximized] = useState(false);

  if (!isTauriDesktop()) return null;

  const handleMouseDownDrag = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest('button, a, input, select')) return;
    const win = getTauriWin();
    if (win) {
      void win.startDragging().catch(() => {});
    } else {
      void fallbackInvoke('plugin:window|start_dragging');
    }
  };

  const handleMinimize = async () => {
    const win = getTauriWin();
    if (win) {
      await win.minimize().catch(() => {});
    } else {
      await fallbackInvoke('plugin:window|minimize');
    }
  };

  const handleToggleMaximize = async () => {
    const win = getTauriWin();
    if (win) {
      await win.toggleMaximize().catch(() => {});
      const isMax = await win.isMaximized().catch(() => !maximized);
      setMaximized(Boolean(isMax));
    } else {
      await fallbackInvoke('plugin:window|toggle_maximize');
      setMaximized((m) => !m);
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
      await fallbackInvoke('plugin:window|hide');
    }
  };

  return (
    <div
      data-tauri-drag-region
      onMouseDown={handleMouseDownDrag}
      onDoubleClick={(e) => {
        if ((e.target as HTMLElement).closest('button, a, input, select')) return;
        void handleToggleMaximize();
      }}
      style={{
        background:
          'linear-gradient(90deg, var(--wl-bg-rail) 0%, color-mix(in srgb, var(--wl-accent) 28%, var(--wl-bg-panel)) 48%, color-mix(in srgb, var(--wl-accent-2) 24%, var(--wl-accent) 32%) 100%)',
        borderBottom: '1px solid rgba(255,255,255,0.1)',
      }}
      className="h-10 w-full px-3 flex items-center justify-between gap-2 select-none shrink-0 z-50"
    >
      {/* Left Brand + Version (SKlauncher-inspired clean mark) */}
      <div data-tauri-drag-region className="flex items-center gap-2.5 min-w-0">
        <div
          data-tauri-drag-region
          className="w-6 h-6 rounded-lg bg-white/15 border border-white/25 flex items-center justify-center shrink-0"
        >
          <Tv className="w-3.5 h-3.5 text-white pointer-events-none" />
        </div>
        <div data-tauri-drag-region className="flex items-center gap-2 min-w-0">
          <span data-tauri-drag-region className="text-[13px] font-bold tracking-tight text-white">
            WLauncher
          </span>
          <span data-tauri-drag-region className="text-[11px] font-medium text-white/75">
            0.1.0
          </span>
          {roomName && (
            <span
              data-tauri-drag-region
              className="hidden sm:inline-flex items-center text-[11px] font-medium text-white/90 bg-black/25 border border-white/15 px-2 py-0.5 rounded-full truncate max-w-44"
            >
              #{roomName}
            </span>
          )}
        </div>
      </div>

      {/* Right Glass Action Pills + Crisp Native-Style Window Controls */}
      <div className="flex items-center gap-1.5 shrink-0">
        {onOpenTheme && (
          <button
            type="button"
            onClick={onOpenTheme}
            className="h-7 px-2.5 rounded-lg bg-white/15 hover:bg-white/25 border border-white/15 text-[11px] font-semibold text-white flex items-center gap-1.5 transition cursor-pointer"
          >
            <Palette className="w-3.5 h-3.5" />
            <span className="hidden md:inline">Themes</span>
          </button>
        )}

        {onOpenShare && (
          <button
            type="button"
            onClick={onOpenShare}
            className="h-7 px-2.5 rounded-lg bg-white/15 hover:bg-white/25 border border-white/15 text-[11px] font-semibold text-white flex items-center gap-1.5 transition cursor-pointer"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span className="hidden md:inline">Invite Link</span>
            <Link2 className="w-3 h-3 md:hidden" />
          </button>
        )}

        <div className="w-px h-4 bg-white/20 mx-1" />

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
}
