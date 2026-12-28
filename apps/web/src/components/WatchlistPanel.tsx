import { useState } from 'react';
import { Bookmark, Film, Magnet, Play, Plus, Star, Trash2 } from 'lucide-react';
import type { WatchlistEntry } from '@wlauncher/shared';
import { getApiBaseUrl } from '../lib/socket';

interface WatchlistPanelProps {
  serverUrl: string;
  isLocalHost: boolean;
  entries: WatchlistEntry[];
  onRefresh: () => void;
  onOpenTorrentsWithTitle: (title: string) => void;
  onOpenLocalMediaPicker: () => void;
}

export function WatchlistPanel({
  serverUrl,
  isLocalHost,
  entries,
  onRefresh,
  onOpenTorrentsWithTitle,
  onOpenLocalMediaPicker,
}: WatchlistPanelProps) {
  const [filter, setFilter] = useState<'all' | 'watching' | 'plan' | 'completed'>('all');
  const base = getApiBaseUrl(serverUrl);

  const filtered = filter === 'all' ? entries : entries.filter((e) => e.status === filter);

  const updateEntry = async (
    entry: WatchlistEntry,
    status: 'watching' | 'plan' | 'completed',
    watchedEpisodes: number
  ) => {
    if (!isLocalHost) return;
    try {
      const res = await fetch(`${base}/api/watchlist`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ item: entry.item, status, watchedEpisodes }),
      });
      if (res.ok) onRefresh();
    } catch {
      // ignore transient network errors
    }
  };

  const removeEntry = async (id: string) => {
    if (!isLocalHost) return;
    try {
      const res = await fetch(`${base}/api/watchlist/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (res.ok) onRefresh();
    } catch {
      // ignore
    }
  };

  return (
    <div className="h-full w-full overflow-y-auto wl-bg-ambient p-4 lg:p-6 space-y-5 wl-animate-page">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-white flex items-center gap-2">
            <Bookmark className="w-5 h-5 text-emerald-400" />
            Shared Watchlist & Progress
          </h2>
          <p className="text-xs text-slate-400">Saved locally on the host PC — track episodes you watch together</p>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          {(['all', 'watching', 'plan', 'completed'] as const).map((f) => (
            <button
              key={f}
              type="button"
              onClick={() => setFilter(f)}
              className={`px-3 py-1.5 rounded-xl text-xs font-medium capitalize border transition cursor-pointer ${
                filter === f
                  ? 'wl-pill-active font-semibold'
                  : 'wl-bg-panel text-slate-400 hover:text-white'
              }`}
            >
              {f === 'plan' ? 'Plan to Watch' : f}
            </button>
          ))}
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="py-16 text-center rounded-2xl border border-dashed border-white/10 bg-[#10131e]/50 space-y-2">
          <Bookmark className="w-8 h-8 text-slate-600 mx-auto" />
          <p className="text-sm font-semibold text-slate-300">No Saved Anime or Movies Yet</p>
          <p className="text-xs text-slate-500">
            Bookmark shows in the Discover tab to track your watch-party progress here.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {filtered.map((entry) => {
            const total = entry.item.episodes || 0;
            const pct = total > 0 ? Math.min(100, Math.round((entry.watchedEpisodes / total) * 100)) : 0;
            return (
              <div
                key={entry.item.id}
                className="rounded-2xl wl-bg-panel border p-3.5 flex gap-3.5 wl-card-hover"
              >
                <div className="w-20 h-28 rounded-xl overflow-hidden bg-[#0b0d14] shrink-0">
                  {entry.item.coverImage ? (
                    <img
                      src={entry.item.coverImage}
                      alt={entry.item.title}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center text-slate-600">
                      <Film className="w-6 h-6" />
                    </div>
                  )}
                </div>

                <div className="flex-1 min-w-0 flex flex-col justify-between">
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <h3 className="text-xs font-bold text-white line-clamp-2">{entry.item.title}</h3>
                      {isLocalHost && (
                        <button
                          type="button"
                          onClick={() => void removeEntry(entry.item.id)}
                          className="text-slate-500 hover:text-rose-400 cursor-pointer shrink-0"
                          title="Remove from watchlist"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>

                    <div className="flex items-center gap-2 mt-1 text-[11px] text-slate-400">
                      {entry.item.score && (
                        <span className="text-amber-300 flex items-center gap-0.5 font-medium">
                          <Star className="w-3 h-3 fill-amber-400 text-amber-400" />
                          {entry.item.score}
                        </span>
                      )}
                      {isLocalHost ? (
                        <select
                          value={entry.status}
                          onChange={(e) =>
                            void updateEntry(
                              entry,
                              e.target.value as 'watching' | 'plan' | 'completed',
                              entry.watchedEpisodes
                            )
                          }
                          className="wl-bg-input border rounded-md px-1.5 py-0.5 text-[10px] text-slate-200 outline-none cursor-pointer"
                        >
                          <option value="watching">Watching</option>
                          <option value="plan">Plan to Watch</option>
                          <option value="completed">Completed</option>
                        </select>
                      ) : (
                        <span className="px-1.5 py-0.5 rounded-md bg-white/5 text-[10px] capitalize text-slate-300">
                          {entry.status === 'plan' ? 'Plan to Watch' : entry.status}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Episode Progress */}
                  <div className="space-y-1.5 mt-2">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-slate-300 font-mono">
                        Ep {entry.watchedEpisodes}
                        {total > 0 ? ` / ${total}` : ''}
                      </span>
                      {isLocalHost && (
                        <button
                          type="button"
                          onClick={() => {
                            const nextEp = entry.watchedEpisodes + 1;
                            const nextStatus = total > 0 && nextEp >= total ? 'completed' : 'watching';
                            void updateEntry(entry, nextStatus, nextEp);
                          }}
                          className="px-2 py-0.5 rounded-md bg-emerald-600/20 hover:bg-emerald-600/35 text-emerald-300 text-[10px] font-semibold flex items-center gap-0.5 cursor-pointer"
                        >
                          <Plus className="w-3 h-3" />
                          1 Ep
                        </button>
                      )}
                    </div>
                    {total > 0 && (
                      <div className="h-1 rounded-full bg-white/10 overflow-hidden">
                        <div className="h-full bg-emerald-400" style={{ width: `${pct}%` }} />
                      </div>
                    )}

                    <div className="flex items-center gap-1.5 pt-1">
                      <button
                        type="button"
                        onClick={() => onOpenTorrentsWithTitle(entry.item.title)}
                        className="flex-1 py-1 rounded-lg wl-btn-accent text-[11px] font-semibold flex items-center justify-center gap-1 cursor-pointer"
                      >
                        <Magnet className="w-3 h-3" />
                        Torrent
                      </button>
                      <button
                        type="button"
                        onClick={onOpenLocalMediaPicker}
                        className="flex-1 py-1 rounded-lg bg-white/5 hover:bg-white/15 text-[11px] font-medium text-slate-200 flex items-center justify-center gap-1 cursor-pointer"
                      >
                        <Play className="w-3 h-3 fill-current" />
                        Local
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
