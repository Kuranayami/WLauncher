import { useEffect, useState } from 'react';
import { User } from 'lucide-react';

const TARGET_SIZE = 160;
const MAX_DATA_URL_CHARS = 58000; // comfortably under server's 64 KB limit

/**
 * Center-crops and resizes any user-picked image file (PNG, JPG, WebP, GIF)
 * into a lightweight 160x160 square data URL suitable for localStorage & Socket.IO sync.
 */
export function processAvatarImageFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!file.type || !file.type.startsWith('image/')) {
      reject(new Error('Please choose a valid image file (PNG, JPG, or WebP).'));
      return;
    }
    if (file.size > 15 * 1024 * 1024) {
      reject(new Error('Image file is too large (max 15 MB).'));
      return;
    }

    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read the selected image.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Unsupported or corrupted image file.'));
      img.onload = () => {
        try {
          const canvas = document.createElement('canvas');
          canvas.width = TARGET_SIZE;
          canvas.height = TARGET_SIZE;
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            reject(new Error('Canvas is unavailable in this browser.'));
            return;
          }

          // Center square crop (object-cover behavior)
          const minSide = Math.min(img.naturalWidth || img.width, img.naturalHeight || img.height);
          const sx = Math.max(0, ((img.naturalWidth || img.width) - minSide) / 2);
          const sy = Math.max(0, ((img.naturalHeight || img.height) - minSide) / 2);

          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = 'high';
          ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, TARGET_SIZE, TARGET_SIZE);

          // Try WebP first (smallest + sharpest), fall back to JPEG
          let dataUrl = '';
          for (const mime of ['image/webp', 'image/jpeg'] as const) {
            for (const q of [0.84, 0.72, 0.58, 0.44]) {
              const candidate = canvas.toDataURL(mime, q);
              if (candidate.startsWith(`data:${mime};base64,`) && candidate.length <= MAX_DATA_URL_CHARS) {
                dataUrl = candidate;
                break;
              }
            }
            if (dataUrl) break;
          }

          if (!dataUrl) {
            reject(new Error('Could not compress avatar image small enough. Try a simpler image.'));
            return;
          }
          resolve(dataUrl);
        } catch {
          reject(new Error('Failed to process avatar image.'));
        }
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  });
}

interface UserAvatarProps {
  name?: string;
  avatarUrl?: string;
  className?: string;
  iconClassName?: string;
}

export function UserAvatar({
  name,
  avatarUrl,
  className = 'w-8 h-8',
  iconClassName = 'w-4 h-4',
}: UserAvatarProps) {
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [avatarUrl]);

  const showImage = Boolean(avatarUrl && !imgFailed);

  return (
    <div
      className={`rounded-full overflow-hidden flex items-center justify-center shrink-0 border border-white/15 bg-zinc-800 text-zinc-300 select-none ${className}`}
      aria-label={name ? `${name}'s avatar` : 'User avatar'}
    >
      {showImage ? (
        <img
          src={avatarUrl}
          alt={name || 'Avatar'}
          onError={() => setImgFailed(true)}
          className="w-full h-full object-cover"
          draggable={false}
        />
      ) : (
        <User className={iconClassName} />
      )}
    </div>
  );
}
