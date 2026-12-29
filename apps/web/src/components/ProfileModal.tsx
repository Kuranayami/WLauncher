import { useEffect, useRef, useState } from 'react';
import { Camera, Check, ImagePlus, Trash2, UserPen, X } from 'lucide-react';
import type { UserProfile } from '../hooks/useRoom';
import { processAvatarImageFile, UserAvatar } from './UserAvatar';

interface ProfileModalProps {
  open: boolean;
  profile: UserProfile;
  onSave: (next: UserProfile) => Promise<{ ok: boolean; error?: string }>;
  onClose: () => void;
}

export function ProfileModal({ open, profile, onSave, onClose }: ProfileModalProps) {
  const [name, setName] = useState(profile.name);
  const [avatarUrl, setAvatarUrl] = useState<string | undefined>(profile.avatarUrl);
  const [processingImg, setProcessingImg] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setName(profile.name);
    setAvatarUrl(profile.avatarUrl);
    setError(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, profile.name, profile.avatarUrl, onClose]);

  if (!open) return null;

  const handleFileSelected = async (file?: File | null) => {
    if (!file) return;
    setProcessingImg(true);
    setError(null);
    try {
      const processed = await processAvatarImageFile(file);
      setAvatarUrl(processed);
    } catch (err) {
      setError((err as Error).message || 'Could not load image.');
    } finally {
      setProcessingImg(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handlePaste = (e: React.ClipboardEvent) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (const item of items) {
      if (item.type.startsWith('image/')) {
        const f = item.getAsFile();
        if (f) {
          e.preventDefault();
          void handleFileSelected(f);
          break;
        }
      }
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = name.trim();
    if (clean.length < 2) {
      setError('Username must be at least 2 characters.');
      return;
    }
    setSaving(true);
    setError(null);
    const res = await onSave({
      name: clean,
      avatarColor: profile.avatarColor || '#27272a',
      avatarUrl,
    });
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
      onPaste={handlePaste}
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-md flex items-center justify-center p-4 wl-animate-fade"
    >
      <form
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          const f = e.dataTransfer.files?.[0];
          if (f) void handleFileSelected(f);
        }}
        className="w-full max-w-md wl-bg-panel border rounded-3xl shadow-2xl overflow-hidden wl-animate-modal"
      >
        <div className="px-5 py-4 border-b border-white/[0.08] flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl wl-btn-accent flex items-center justify-center">
              <UserPen className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-extrabold text-white">Edit Your Profile</h3>
              <p className="text-[11px] text-slate-400">Set your display name &amp; profile picture</p>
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

        <div className="p-5 space-y-5">
          {/* Avatar Picture Upload Area */}
          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={processingImg}
              className="relative group rounded-full shrink-0 cursor-pointer focus:outline-none focus:ring-2 focus:ring-white/40"
              title="Click to upload profile picture"
            >
              <UserAvatar
                name={name}
                avatarUrl={avatarUrl}
                className="w-20 h-20 border-2 border-white/20 shadow-lg"
                iconClassName="w-8 h-8"
              />
              <div className="absolute inset-0 rounded-full bg-black/55 opacity-0 group-hover:opacity-100 transition flex items-center justify-center">
                <Camera className="w-5 h-5 text-white" />
              </div>
            </button>

            <div className="flex-1 min-w-0 space-y-2">
              <p className="text-xs font-semibold text-white">Profile Picture</p>
              <p className="text-[11px] text-slate-400 leading-snug">
                Choose a photo, drag &amp; drop, or paste an image. Automatically cropped &amp; synced to friends.
              </p>
              <div className="flex items-center gap-2 flex-wrap">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={processingImg}
                  className="px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/18 border border-white/12 text-xs font-semibold text-white flex items-center gap-1.5 transition cursor-pointer"
                >
                  <ImagePlus className="w-3.5 h-3.5" />
                  {processingImg ? 'Processing...' : avatarUrl ? 'Change Photo' : 'Upload Photo'}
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
              </div>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif,image/*"
                className="hidden"
                onChange={(e) => void handleFileSelected(e.target.files?.[0])}
              />
            </div>
          </div>

          {/* Display Name */}
          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">Display Name</label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={28}
              placeholder="Enter unique display name..."
              autoFocus
              className="w-full wl-bg-input border focus:border-white/30 rounded-xl px-3.5 py-2.5 text-sm text-white outline-none"
            />
          </div>

          {error && (
            <div className="px-3 py-2 rounded-xl bg-rose-500/15 border border-rose-500/35 text-xs text-rose-200">
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 rounded-xl text-xs text-slate-400 hover:text-white cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving || processingImg || !name.trim()}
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
