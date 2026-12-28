import { useEffect, useState } from 'react';
import { Check, UserPen, X } from 'lucide-react';
import type { UserProfile } from '../hooks/useRoom';

const AVATAR_COLORS = [
  '#7c3aed',
  '#ec4899',
  '#06b6d4',
  '#10b981',
  '#f59e0b',
  '#ef4444',
  '#3b82f6',
  '#a855f7',
];

interface ProfileModalProps {
  open: boolean;
  profile: UserProfile;
  onSave: (next: UserProfile) => Promise<{ ok: boolean; error?: string }>;
  onClose: () => void;
}

export function ProfileModal({ open, profile, onSave, onClose }: ProfileModalProps) {
  const [name, setName] = useState(profile.name);
  const [avatarColor, setAvatarColor] = useState(profile.avatarColor);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setName(profile.name);
    setAvatarColor(profile.avatarColor);
    setError(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, profile.name, profile.avatarColor, onClose]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = name.trim();
    if (clean.length < 2) {
      setError('Username must be at least 2 characters.');
      return;
    }
    setSaving(true);
    setError(null);
    const res = await onSave({ name: clean, avatarColor });
    setSaving(false);
    if (!res.ok) {
      setError(res.error || 'Could not update profile.');
      return;
    }
    onClose();
  };

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-md flex items-center justify-center p-4 wl-animate-fade"
    >
      <form
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md wl-bg-panel border rounded-3xl shadow-2xl overflow-hidden wl-animate-modal"
      >
        <div className="px-5 py-4 border-b border-white/[0.08] flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl wl-btn-accent flex items-center justify-center">
              <UserPen className="w-4 h-4 text-white" />
            </div>
            <div>
              <h3 className="text-sm font-extrabold text-white">Edit Your Profile</h3>
              <p className="text-[11px] text-slate-400">Usernames are unique across active rooms</p>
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

        <div className="p-5 space-y-4">
          <div className="flex items-center gap-3">
            <div
              className="w-12 h-12 rounded-full flex items-center justify-center text-white font-bold text-lg shrink-0 border border-white/20 shadow"
              style={{ backgroundColor: avatarColor }}
            >
              {(name.trim()[0] || '?').toUpperCase()}
            </div>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={28}
              placeholder="Enter unique display name..."
              autoFocus
              className="flex-1 wl-bg-input border focus:border-white/30 rounded-xl px-3.5 py-2.5 text-sm text-white outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-400 mb-2">Avatar Color</label>
            <div className="flex items-center gap-2 flex-wrap">
              {AVATAR_COLORS.map((color) => (
                <button
                  key={color}
                  type="button"
                  onClick={() => setAvatarColor(color)}
                  className={`w-7 h-7 rounded-full transition cursor-pointer ${
                    avatarColor === color
                      ? 'ring-2 ring-white ring-offset-2 ring-offset-[#0c0f1a] scale-110'
                      : 'opacity-75 hover:opacity-100'
                  }`}
                  style={{ backgroundColor: color }}
                  aria-label={`Color ${color}`}
                />
              ))}
            </div>
          </div>

          {error && (
            <div className="px-3 py-2 rounded-xl bg-rose-500/15 border border-rose-500/35 text-xs text-rose-200">
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 rounded-xl text-xs text-slate-400 hover:text-white cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving || !name.trim()}
              className="px-4 py-2 rounded-xl wl-btn-accent disabled:opacity-45 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
            >
              <Check className="w-3.5 h-3.5" />
              {saving ? 'Saving...' : 'Save Changes'}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
