import { Check, Palette, Sparkles, X } from 'lucide-react';
import { WLAUNCHER_THEMES, type ThemeId } from '../lib/themes';

interface ThemePickerModalProps {
  open: boolean;
  activeThemeId: ThemeId;
  onSelectTheme: (id: ThemeId) => void;
  onClose: () => void;
}

export function ThemePickerModal({
  open,
  activeThemeId,
  onSelectTheme,
  onClose,
}: ThemePickerModalProps) {
  if (!open) return null;

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-md flex items-center justify-center p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg wl-bg-panel border rounded-3xl shadow-2xl overflow-hidden"
      >
        <div className="px-5 py-4 border-b border-white/[0.08] flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl wl-btn-accent flex items-center justify-center">
              <Palette className="w-4 h-4 text-white" />
            </div>
            <div>
              <h3 className="text-sm font-extrabold text-white flex items-center gap-1.5">
                Appearance &amp; Cinema Themes
                <Sparkles className="w-3.5 h-3.5 wl-accent-text" />
              </h3>
              <p className="text-[11px] text-slate-400">
                Switch themes live — saved automatically on this device
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-xl hover:bg-white/10 text-slate-400 hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 grid grid-cols-1 gap-2.5 max-h-[75vh] overflow-y-auto">
          {WLAUNCHER_THEMES.map((theme) => {
            const active = theme.id === activeThemeId;
            return (
              <button
                key={theme.id}
                type="button"
                onClick={() => onSelectTheme(theme.id)}
                className={`w-full text-left p-3.5 rounded-2xl border transition-all flex items-center justify-between gap-3 cursor-pointer ${
                  active
                    ? 'wl-pill-active shadow-lg'
                    : 'wl-bg-elevated hover:border-white/25'
                }`}
              >
                <div className="flex items-center gap-3.5 min-w-0">
                  {/* Live mini cinema swatch preview */}
                  <div
                    className="w-14 h-10 rounded-xl border border-white/15 p-1.5 flex flex-col justify-between shrink-0 shadow-inner overflow-hidden relative"
                    style={{ backgroundColor: theme.preview.bg }}
                  >
                    <div
                      className="w-full h-2.5 rounded-sm"
                      style={{
                        background: `linear-gradient(90deg, ${theme.preview.accent1}, ${theme.preview.accent2})`,
                      }}
                    />
                    <div className="flex gap-1">
                      <div
                        className="h-2.5 flex-1 rounded-sm"
                        style={{ backgroundColor: theme.preview.panel }}
                      />
                      <div
                        className="h-2.5 w-3 rounded-sm"
                        style={{ backgroundColor: theme.preview.accent2, opacity: 0.7 }}
                      />
                    </div>
                  </div>

                  <div className="min-w-0">
                    <p className="text-xs font-bold text-white flex items-center gap-2">
                      {theme.name}
                      {active && (
                        <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-white/15 text-white">
                          Active
                        </span>
                      )}
                    </p>
                    <p className="text-[11px] text-slate-400 truncate mt-0.5">{theme.tagline}</p>
                  </div>
                </div>

                <div
                  className={`w-6 h-6 rounded-full flex items-center justify-center shrink-0 border ${
                    active
                      ? 'bg-white text-black border-white'
                      : 'border-white/20 text-transparent'
                  }`}
                >
                  <Check className="w-3.5 h-3.5" />
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
