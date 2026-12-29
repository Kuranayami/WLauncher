import { useEffect, useRef, useState } from 'react';
import {
  ArrowUp,
  Film,
  Folder,
  FolderOpen,
  Globe,
  ListPlus,
  Play,
  Sparkles,
  Subtitles,
  Upload,
  X,
} from 'lucide-react';
import type { MediaItem } from '@wlauncher/shared';
import { getApiBaseUrl } from '../lib/socket';

interface DirectoryEntry {
  name: string;
  path: string;
  isDirectory: boolean;
  sizeBytes?: number;
  kind?: 'video' | 'subtitle' | 'other';
}

interface MediaPickerModalProps {
  open: boolean;
  serverUrl: string;
  isLocalHost: boolean;
  userName: string;
  onClose: () => void;
  onPlayNow: (media: MediaItem) => void;
  onAddQueue: (media: MediaItem) => void;
}

export function MediaPickerModal({
  open,
  serverUrl,
  isLocalHost,
  userName,
  onClose,
  onPlayNow,
  onAddQueue,
}: MediaPickerModalProps) {
  const [tab, setTab] = useState<'local' | 'url' | 'upload'>(isLocalHost ? 'local' : 'url');
  const [samples, setSamples] = useState<MediaItem[]>([]);

  // Host PC browser state
  const [currentDir, setCurrentDir] = useState('');
  const [parentDir, setParentDir] = useState<string | null>(null);
  const [entries, setEntries] = useState<DirectoryEntry[]>([]);
  const [pathInput, setPathInput] = useState('');
  const [browseError, setBrowseError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  // Direct URL state
  const [urlTitle, setUrlTitle] = useState('');
  const [directUrl, setDirectUrl] = useState('');
  const [urlError, setUrlError] = useState<string | null>(null);

  // Upload state
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const browseSeqRef = useRef(0);

  useEffect(() => {
    if (!isLocalHost && tab === 'local') {
      setTab('url');
    }
  }, [isLocalHost, tab]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const base = getApiBaseUrl(serverUrl);

  const loadDir = async (dir?: string) => {
    if (!isLocalHost) return;
    const seq = ++browseSeqRef.current;
    setLoading(true);
    setBrowseError(null);
    try {
      const qs = dir ? `?dir=${encodeURIComponent(dir)}` : '';
      const res = await fetch(`${base}/api/host/browse${qs}`);
      const data = await res.json().catch(() => ({}));
      if (seq !== browseSeqRef.current) return;
      if (!res.ok) {
        setBrowseError(data.error || 'Could not browse directory.');
      } else {
        setCurrentDir(data.currentDir);
        setPathInput(data.currentDir);
        setParentDir(data.parentDir);
        setEntries(data.entries);
      }
    } catch {
      if (seq === browseSeqRef.current) {
        setBrowseError('Failed to connect to local media browser.');
      }
    } finally {
      if (seq === browseSeqRef.current) {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    if (!open) return;
    fetch(`${base}/api/samples`)
      .then((r) => (r.ok ? r.json() : []))
      .then((list: MediaItem[]) => setSamples(list))
      .catch(() => {});
    if (isLocalHost) {
      void loadDir(currentDir || undefined);
    }
  }, [open, isLocalHost]);

  if (!open) return null;

  const registerAndDispatch = async (filePath: string, mode: 'play' | 'queue') => {
    setLoading(true);
    setBrowseError(null);
    try {
      const res = await fetch(`${base}/api/host/register-file`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filePath, addedBy: userName }),
      });
      const data = await res.json();
      if (!res.ok) {
        setBrowseError(data.error || 'Failed to load video.');
        return;
      }
      if (mode === 'play') onPlayNow(data);
      else onAddQueue(data);
      onClose();
    } catch {
      setBrowseError('Error registering file.');
    } finally {
      setLoading(false);
    }
  };

  const handleDirectUrl = (mode: 'play' | 'queue') => {
    const cleanUrl = directUrl.trim();
    if (!cleanUrl) return;
    if (!/^https?:\/\/.+/i.test(cleanUrl)) {
      setUrlError('Please enter a valid http:// or https:// video stream URL.');
      return;
    }
    setUrlError(null);
    const item: MediaItem = {
      id: `url-${Date.now()}`,
      title: urlTitle.trim() || cleanUrl.split('/').pop()?.split('?')[0] || 'Direct Stream',
      subtitle: 'Direct Stream URL',
      sourceType: 'url',
      streamUrl: cleanUrl,
      subtitles: [],
      addedBy: userName,
      addedAt: Date.now(),
    };
    if (mode === 'play') onPlayNow(item);
    else onAddQueue(item);
    setDirectUrl('');
    setUrlTitle('');
    onClose();
  };

  const handleUpload = async (file: File, mode: 'play' | 'queue') => {
    setUploading(true);
    setUploadError(null);
    try {
      const form = new FormData();
      form.append('file', file);
      const res = await fetch(`${base}/api/media/upload`, { method: 'POST', body: form });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setUploadError(data.error || 'Upload failed (only host PC can upload video files).');
        return;
      }
      const media: MediaItem = data;
      if (mode === 'play') onPlayNow(media);
      else onAddQueue(media);
      onClose();
    } catch {
      setUploadError('Could not upload file to host server.');
    } finally {
      setUploading(false);
    }
  };

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4 wl-animate-fade"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl wl-bg-panel border rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[85vh] wl-animate-modal"
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-white/10 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <Film className="w-5 h-5 wl-accent-text" />
            <div>
              <h3 className="text-sm font-bold text-white">Load Anime or Movie</h3>
              <p className="text-[11px] text-slate-400">
                Stream from Host PC, paste a direct URL, or try an instant test clip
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

        {/* Tabs */}
        <div className="px-5 pt-3 flex items-center gap-2 border-b border-white/10">
          {isLocalHost && (
            <button
              type="button"
              onClick={() => setTab('local')}
              className={`px-3 py-2 text-xs font-medium border-b-2 transition flex items-center gap-1.5 cursor-pointer ${
                tab === 'local'
                  ? 'border-violet-500 text-white'
                  : 'border-transparent text-slate-400 hover:text-slate-200'
              }`}
            >
              <FolderOpen className="w-3.5 h-3.5" />
              Host PC Files
            </button>
          )}
          <button
            type="button"
            onClick={() => setTab('url')}
            className={`px-3 py-2 text-xs font-medium border-b-2 transition flex items-center gap-1.5 cursor-pointer ${
              tab === 'url'
                ? 'border-violet-500 text-white'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <Globe className="w-3.5 h-3.5" />
            Stream URL & Samples
          </button>
          <button
            type="button"
            onClick={() => setTab('upload')}
            className={`px-3 py-2 text-xs font-medium border-b-2 transition flex items-center gap-1.5 cursor-pointer ${
              tab === 'upload'
                ? 'border-violet-500 text-white'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <Upload className="w-3.5 h-3.5" />
            Upload Video
          </button>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto flex-1">
          {tab === 'local' && isLocalHost && (
            <div className="space-y-3">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void loadDir(pathInput);
                }}
                className="flex items-center gap-2"
              >
                <button
                  type="button"
                  disabled={!parentDir}
                  onClick={() => parentDir && void loadDir(parentDir)}
                  className="p-2 rounded-lg bg-white/5 hover:bg-white/10 disabled:opacity-35 text-slate-200 cursor-pointer"
                  title="Up one folder"
                >
                  <ArrowUp className="w-4 h-4" />
                </button>
                <input
                  type="text"
                  value={pathInput}
                  onChange={(e) => setPathInput(e.target.value)}
                  placeholder="C:\Users\...\Videos or D:\Anime"
                  className="flex-1 bg-[#0b0d14] border border-white/10 rounded-lg px-3 py-2 text-xs text-white font-mono outline-none focus:border-violet-500"
                />
                <button
                  type="submit"
                  className="px-3 py-2 rounded-lg bg-white/10 hover:bg-white/15 text-xs font-medium text-white cursor-pointer"
                >
                  Open
                </button>
              </form>

              {browseError && (
                <div className="text-xs text-rose-300 bg-rose-500/15 border border-rose-500/30 rounded-lg px-3 py-2">
                  {browseError}
                </div>
              )}

              <div className="border border-white/10 rounded-xl bg-[#0b0d14] divide-y divide-white/5 max-h-80 overflow-y-auto">
                {loading && entries.length === 0 ? (
                  <div className="p-6 text-center text-xs text-slate-400">Scanning folder...</div>
                ) : entries.length === 0 ? (
                  <div className="p-6 text-center text-xs text-slate-500">
                    No folders or video files (.mp4, .mkv, .webm) here. Enter another path above (e.g. D:\Anime).
                  </div>
                ) : (
                  entries.map((entry) => (
                    <div
                      key={entry.path}
                      className="px-3 py-2.5 flex items-center justify-between gap-2 hover:bg-white/[0.03]"
                    >
                      <button
                        type="button"
                        disabled={loading}
                        onClick={() => {
                          if (entry.isDirectory) void loadDir(entry.path);
                          else if (entry.kind === 'video') void registerAndDispatch(entry.path, 'play');
                        }}
                        className="flex items-center gap-2.5 min-w-0 text-left flex-1 cursor-pointer disabled:opacity-50"
                      >
                        {entry.isDirectory ? (
                          <Folder className="w-4 h-4 text-amber-400 shrink-0" />
                        ) : entry.kind === 'subtitle' ? (
                          <Subtitles className="w-4 h-4 text-cyan-400 shrink-0" />
                        ) : (
                          <Film className="w-4 h-4 text-violet-400 shrink-0" />
                        )}
                        <div className="min-w-0">
                          <p className="text-xs text-slate-100 truncate">{entry.name}</p>
                          {entry.sizeBytes !== undefined && (
                            <p className="text-[10px] text-slate-500">
                              {(entry.sizeBytes / (1024 * 1024)).toFixed(1)} MB
                            </p>
                          )}
                        </div>
                      </button>

                      {entry.kind === 'video' && (
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            disabled={loading}
                            onClick={() => void registerAndDispatch(entry.path, 'play')}
                            className="px-2.5 py-1 rounded-lg bg-violet-600 hover:bg-violet-500 disabled:opacity-50 text-[11px] font-semibold text-white flex items-center gap-1 cursor-pointer"
                          >
                            <Play className="w-3 h-3 fill-current" />
                            Play
                          </button>
                          <button
                            type="button"
                            disabled={loading}
                            onClick={() => void registerAndDispatch(entry.path, 'queue')}
                            className="p-1.5 rounded-lg bg-white/5 hover:bg-white/15 disabled:opacity-50 text-slate-300 cursor-pointer"
                            title="Add to Queue"
                          >
                            <ListPlus className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}
                    </div>
                  ))
                )}
              </div>
              <p className="text-[11px] text-slate-500">
                Tip: Matching .ass, .srt, or .vtt subtitle files in the same folder are loaded automatically!
              </p>
            </div>
          )}

          {tab === 'url' && (
            <div className="space-y-5">
              <div className="space-y-2.5">
                <label className="block text-xs font-medium text-slate-300">Direct Video URL (MP4 / WebM)</label>
                <input
                  type="text"
                  value={urlTitle}
                  onChange={(e) => setUrlTitle(e.target.value)}
                  placeholder="Title (e.g. Jujutsu Kaisen Ep 1)"
                  className="w-full bg-[#0b0d14] border border-white/10 rounded-xl px-3 py-2 text-xs text-white outline-none focus:border-violet-500"
                />
                <input
                  type="url"
                  value={directUrl}
                  onChange={(e) => {
                    setDirectUrl(e.target.value);
                    if (urlError) setUrlError(null);
                  }}
                  placeholder="https://example.com/video.mp4"
                  className="w-full wl-bg-input border rounded-xl px-3 py-2 text-xs text-white outline-none focus:border-white/30"
                />
                {urlError && (
                  <p className="text-[11px] text-rose-300">{urlError}</p>
                )}
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={!directUrl.trim()}
                    onClick={() => handleDirectUrl('play')}
                    className="px-4 py-2 rounded-xl wl-btn-accent disabled:opacity-40 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                  >
                    <Play className="w-3.5 h-3.5 fill-current" />
                    Play Now
                  </button>
                  <button
                    type="button"
                    disabled={!directUrl.trim()}
                    onClick={() => handleDirectUrl('queue')}
                    className="px-4 py-2 rounded-xl bg-white/10 hover:bg-white/15 disabled:opacity-40 text-xs font-medium text-slate-200 flex items-center gap-1.5 cursor-pointer"
                  >
                    <ListPlus className="w-3.5 h-3.5" />
                    Add to Queue
                  </button>
                </div>
              </div>

              <div className="pt-4 border-t border-white/10">
                <h4 className="text-xs font-semibold text-slate-300 mb-2.5 flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-cyan-400" />
                  Instant Sync Test Movies
                </h4>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {samples.map((s) => (
                    <div
                      key={s.id}
                      className="p-3 rounded-xl bg-[#0b0d14] border border-white/10 flex flex-col justify-between gap-2.5"
                    >
                      <div>
                        <p className="text-xs font-semibold text-white">{s.title}</p>
                        <p className="text-[11px] text-slate-400 mt-0.5">{s.subtitle}</p>
                      </div>
                      <div className="flex gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            onPlayNow({ ...s, addedBy: userName });
                            onClose();
                          }}
                          className="flex-1 py-1.5 rounded-lg wl-btn-accent text-[11px] font-semibold cursor-pointer"
                        >
                          Watch Now
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            onAddQueue({ ...s, addedBy: userName });
                            onClose();
                          }}
                          className="px-2.5 py-1.5 rounded-lg bg-white/5 hover:bg-white/15 text-[11px] text-slate-300 cursor-pointer"
                        >
                          Queue
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {tab === 'upload' && (
            <div className="py-8 text-center border-2 border-dashed border-white/15 rounded-2xl wl-bg-input">
              <Upload className="w-8 h-8 wl-accent-text mx-auto mb-3" />
              <p className="text-sm font-semibold text-white mb-1">
                {uploading ? 'Uploading to host server...' : 'Upload an MP4 / MKV / WebM file'}
              </p>
              <p className="text-xs text-slate-400 mb-4">
                Uploaded videos are saved on the host server and streamed to everyone in sync.
              </p>
              {uploadError && (
                <p className="text-xs text-rose-300 mb-3 px-4">{uploadError}</p>
              )}
              <label className="inline-flex items-center gap-2 px-4 py-2 rounded-xl wl-btn-accent text-xs font-semibold cursor-pointer">
                <Upload className="w-3.5 h-3.5" />
                Choose File
                <input
                  type="file"
                  accept="video/*,.mkv"
                  disabled={uploading}
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void handleUpload(file, 'play');
                    e.currentTarget.value = '';
                  }}
                />
              </label>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
