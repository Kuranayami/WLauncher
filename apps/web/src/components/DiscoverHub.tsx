import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Bookmark,
  BookmarkCheck,
  Calendar,
  Clapperboard,
  Film,
  Flame,
  KeyRound,
  Languages,
  Loader2,
  Magnet,
  Mic,
  Play,
  Search,
  Server,
  Sparkles,
  Star,
  Tv,
  X,
} from 'lucide-react';
import type { CatalogItem, WatchlistEntry } from '@wlauncher/shared';
import { getApiBaseUrl } from '../lib/socket';

type DiscoverTab =
  | 'trending'
  | 'airing'
  | 'tagalog-dub'
  | 'english-dub'
  | 'movies'
  | 'top'
  | 'tmdb-movie'
  | 'tmdb-tv';

export type DiscoverAudioPref = 'all' | 'sub' | 'dub' | 'tagalog' | 'dual';

interface DiscoverHubProps {
  serverUrl: string;
  isLocalHost: boolean;
  watchlist: WatchlistEntry[];
  onRefreshWatchlist: () => void;
  onOpenTorrentsWithTitle: (title: string, audioPref?: DiscoverAudioPref) => void;
  onOpenLocalMediaPicker: () => void;
}

const HERO_BADGE_LABELS: Record<DiscoverTab, string> = {
  trending: 'Trending #1',
  airing: 'Airing Now #1',
  'tagalog-dub': 'Tagalog Dub Pick',
  'english-dub': 'English Dub Pick',
  movies: 'Top Anime Movie',
  top: 'Top Rated #1',
  'tmdb-movie': 'Featured Movie',
  'tmdb-tv': 'Featured Series',
};

export function DiscoverHub({
  serverUrl,
  isLocalHost,
  watchlist,
  onRefreshWatchlist,
  onOpenTorrentsWithTitle,
  onOpenLocalMediaPicker,
}: DiscoverHubProps) {
  const [tab, setTab] = useState<DiscoverTab>('trending');
  const [query, setQuery] = useState('');
  const [submittedQuery, setSubmittedQuery] = useState('');
  const [items, setItems] = useState<CatalogItem[]>([]);
  const [page, setPage] = useState(1);
  const [hasNextPage, setHasNextPage] = useState(true);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [emptyReason, setEmptyReason] = useState<string | null>(null);
  const [needsTmdbKey, setNeedsTmdbKey] = useState(false);
  const [tmdbKeyInput, setTmdbKeyInput] = useState('');
  const [savingKey, setSavingKey] = useState(false);
  const [selected, setSelected] = useState<CatalogItem | null>(null);

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const loadMoreSentinelRef = useRef<HTMLDivElement | null>(null);
  const isFetchingRef = useRef(false);
  const requestSeqRef = useRef(0);
  const abortControllerRef = useRef<AbortController | null>(null);

  const base = getApiBaseUrl(serverUrl);
  const watchlistMap = useMemo(() => new Map(watchlist.map((w) => [w.item.id, w])), [watchlist]);

  const activeAudioPref: DiscoverAudioPref =
    tab === 'tagalog-dub' ? 'tagalog' : tab === 'english-dub' ? 'dub' : 'all';

  const fetchPage = useCallback(
    async (activeTab: DiscoverTab, searchStr: string, pageNum: number, append: boolean) => {
      if (isFetchingRef.current && append) return;

      // Cancel any in-flight request when switching tabs or submitting a new search
      if (!append && abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
      const controller = new AbortController();
      abortControllerRef.current = controller;
      const reqSeq = ++requestSeqRef.current;

      isFetchingRef.current = true;
      if (append) setLoadingMore(true);
      else setLoading(true);

      setError(null);
      if (!append) {
        setNeedsTmdbKey(false);
        setEmptyReason(null);
      }

      try {
        let fetchedItems: CatalogItem[] = [];
        let nextAvailable = false;

        if (activeTab === 'tmdb-movie' || activeTab === 'tmdb-tv') {
          const type = activeTab === 'tmdb-movie' ? 'movie' : 'tv';
          const qs = new URLSearchParams({ type, page: String(pageNum) });
          if (searchStr.trim()) qs.set('q', searchStr.trim());
          const res = await fetch(`${base}/api/catalog/tmdb?${qs.toString()}`, { signal: controller.signal });
          const data = await res.json();
          if (reqSeq !== requestSeqRef.current) return;
          if (data.needsApiKey) {
            setNeedsTmdbKey(true);
            setItems([]);
            setHasNextPage(false);
            return;
          }
          if (!res.ok) {
            setError(data.error || 'Failed to load catalog.');
            if (!append) setItems([]);
            setHasNextPage(false);
            return;
          }
          fetchedItems = data.items ?? [];
          nextAvailable = Boolean(data.hasNextPage ?? fetchedItems.length >= 15);
          if (!append && fetchedItems.length === 0 && data.emptyReason) {
            setEmptyReason(data.emptyReason);
          }
        } else {
          const qs = new URLSearchParams({ category: activeTab, page: String(pageNum) });
          if (searchStr.trim()) qs.set('q', searchStr.trim());
          const res = await fetch(`${base}/api/catalog/anime?${qs.toString()}`, { signal: controller.signal });
          const data = await res.json();
          if (reqSeq !== requestSeqRef.current) return;
          if (!res.ok) {
            setError(data.error || 'Failed to load AniList catalog.');
            if (!append) setItems([]);
            setHasNextPage(false);
            return;
          }
          fetchedItems = data.items ?? [];
          nextAvailable = Boolean(data.hasNextPage ?? fetchedItems.length >= 15);
          if (!append && fetchedItems.length === 0 && data.emptyReason) {
            setEmptyReason(data.emptyReason);
          }
        }

        if (reqSeq !== requestSeqRef.current) return;

        setItems((prev) => {
          if (!append) return fetchedItems;
          const seen = new Set(prev.map((x) => x.id));
          const uniqueNew = fetchedItems.filter((x) => !seen.has(x.id));
          return [...prev, ...uniqueNew];
        });
        setPage(pageNum);
        setHasNextPage(nextAvailable && fetchedItems.length > 0);
      } catch (err) {
        if ((err as Error)?.name === 'AbortError' || reqSeq !== requestSeqRef.current) return;
        setError('Could not reach catalog API.');
        if (!append) setItems([]);
      } finally {
        if (reqSeq === requestSeqRef.current) {
          isFetchingRef.current = false;
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [base]
  );

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  // Close detail modal on Escape
  useEffect(() => {
    if (!selected) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSelected(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selected]);

  // Reset & load page 1 whenever tab or search query changes
  useEffect(() => {
    setPage(1);
    setHasNextPage(true);
    void fetchPage(tab, submittedQuery, 1, false);
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTop = 0;
    }
  }, [tab, submittedQuery, fetchPage]);

  // Automatic Infinite Scroll via IntersectionObserver
  useEffect(() => {
    const sentinel = loadMoreSentinelRef.current;
    const root = scrollContainerRef.current;
    if (!sentinel || !root || !hasNextPage || loading || needsTmdbKey) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting && !isFetchingRef.current && hasNextPage) {
          void fetchPage(tab, submittedQuery, page + 1, true);
        }
      },
      { root, rootMargin: '420px 0px' }
    );

    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [tab, submittedQuery, page, hasNextPage, loading, needsTmdbKey, fetchPage]);

  const handleSaveTmdbKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tmdbKeyInput.trim()) return;
    setSavingKey(true);
    try {
      const res = await fetch(`${base}/api/host/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tmdbApiKey: tmdbKeyInput.trim() }),
      });
      if (res.ok) {
        setTmdbKeyInput('');
        void fetchPage(tab, submittedQuery, 1, false);
      }
    } finally {
      setSavingKey(false);
    }
  };

  const toggleWatchlist = async (item: CatalogItem, status: 'watching' | 'plan' | 'completed' = 'watching') => {
    if (!isLocalHost) return;
    const existing = watchlistMap.get(item.id);
    try {
      const res = existing
        ? await fetch(`${base}/api/watchlist/${encodeURIComponent(item.id)}`, { method: 'DELETE' })
        : await fetch(`${base}/api/watchlist`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ item, status, watchedEpisodes: 0 }),
          });
      if (res.ok) {
        onRefreshWatchlist();
      }
    } catch {
      // ignore transient network errors
    }
  };

  const hero = !submittedQuery && items.length > 0 ? items[0] : null;
  const dubBadgeLabel =
    tab === 'tagalog-dub' ? 'TAGALOG DUB' : tab === 'english-dub' ? 'ENG DUB' : null;

  return (
    <div
      ref={scrollContainerRef}
      className={`h-full w-full wl-bg-ambient p-4 lg:p-6 space-y-6 wl-animate-page ${
        selected ? 'overflow-hidden' : 'overflow-y-auto'
      }`}
    >
      {/* Top Search + Category Bar */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-extrabold tracking-tight text-white flex items-center gap-2">
            <Sparkles className="w-5 h-5 wl-accent-text" />
            Discover Anime &amp; Movies
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            {tab === 'tagalog-dub'
              ? 'Only shows anime verified to have Tagalog Dub torrents in your active sources'
              : tab === 'english-dub'
                ? 'Only shows anime verified to have English Dub / Dual Audio torrents in your active sources'
                : 'Anime, Movies & TV ready out of the box (no API key needed) · Scroll to auto-load more'}
          </p>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            setSubmittedQuery(query);
          }}
          className="flex items-center gap-2 w-full md:w-96"
        >
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                if (!e.target.value.trim()) setSubmittedQuery('');
              }}
              placeholder={
                tab.startsWith('tmdb')
                  ? 'Search movies or TV series...'
                  : tab === 'tagalog-dub'
                    ? 'Search anime to stream in Tagalog Dub...'
                    : tab === 'english-dub'
                      ? 'Search anime to stream in English Dub...'
                      : 'Search anime (e.g. Frieren, One Piece, Solo Leveling)...'
              }
              className="w-full wl-bg-input border focus:border-white/30 rounded-xl pl-10 pr-3 py-2.5 text-xs text-white placeholder:text-slate-500 outline-none transition"
            />
          </div>
          <button
            type="submit"
            className="px-4 py-2.5 rounded-xl wl-btn-accent text-xs font-bold cursor-pointer"
          >
            Search
          </button>
        </form>
      </div>

      {/* Category Pills */}
      <div className="flex items-center gap-2 flex-wrap">
        {[
          { id: 'trending', label: 'Trending Anime', icon: Flame },
          { id: 'airing', label: 'Airing Now', icon: Tv },
          { id: 'tagalog-dub', label: 'Tagalog Dub', icon: Languages },
          { id: 'english-dub', label: 'English Dub', icon: Mic },
          { id: 'movies', label: 'Anime Movies', icon: Film },
          { id: 'top', label: 'Top Rated', icon: Star },
          { id: 'tmdb-movie', label: 'Movies', icon: Clapperboard },
          { id: 'tmdb-tv', label: 'TV Series', icon: Tv },
        ].map(({ id, label, icon: Icon }) => {
          const active = tab === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id as DiscoverTab)}
              className={`px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 border transition cursor-pointer ${
                active
                  ? 'wl-pill-active shadow-md'
                  : 'wl-bg-panel text-slate-400 hover:text-white hover:border-white/20'
              }`}
            >
              <Icon className={`w-3.5 h-3.5 ${active ? 'wl-accent-text' : ''}`} />
              {label}
            </button>
          );
        })}
      </div>

      {/* Cinematic Featured Hero Banner */}
      {hero && !loading && (
        <div
          onClick={() => setSelected(hero)}
          className="relative rounded-3xl overflow-hidden border border-white/10 wl-bg-panel min-h-64 flex items-end shadow-2xl shadow-black/50 cursor-pointer group"
        >
          {(hero.bannerImage || hero.coverImage) && (
            <img
              src={hero.bannerImage || hero.coverImage}
              alt={hero.title}
              className="absolute inset-0 w-full h-full object-cover opacity-45 group-hover:scale-[1.02] transition duration-700"
            />
          )}
          <div className="absolute inset-0 bg-gradient-to-t from-[#080a10] via-[#080a10]/70 to-transparent" />
          <div className="absolute inset-0 bg-gradient-to-r from-[#080a10]/90 via-[#080a10]/35 to-transparent" />
          <div className="relative p-6 lg:p-7 max-w-2xl space-y-3">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-[10px] font-bold uppercase tracking-wider px-2.5 py-0.5 rounded-full wl-btn-accent shadow">
                {HERO_BADGE_LABELS[tab]}
              </span>
              {hero.score && (
                <span className="text-xs font-semibold text-amber-300 bg-black/50 backdrop-blur px-2 py-0.5 rounded-full border border-white/10 flex items-center gap-1">
                  <Star className="w-3 h-3 fill-amber-400 text-amber-400" />
                  {hero.score}
                </span>
              )}
              {hero.year && (
                <span className="text-xs text-slate-200 bg-black/40 backdrop-blur px-2 py-0.5 rounded-full">
                  {hero.year}
                </span>
              )}
              {hero.episodes && (
                <span className="text-xs text-slate-200 bg-black/40 backdrop-blur px-2 py-0.5 rounded-full">
                  {hero.episodes} eps
                </span>
              )}
            </div>
            <h3 className="text-2xl lg:text-3xl font-black tracking-tight text-white leading-tight drop-shadow">
              {hero.title}
            </h3>
            {hero.description && (
              <p className="text-xs sm:text-sm text-slate-300/95 line-clamp-2 leading-relaxed">
                {hero.description}
              </p>
            )}
            <div
              onClick={(e) => e.stopPropagation()}
              className="flex items-center gap-2.5 pt-1 flex-wrap"
            >
              <button
                type="button"
                onClick={() => onOpenTorrentsWithTitle(hero.title, activeAudioPref)}
                className="px-4 py-2.5 rounded-xl wl-btn-accent text-xs font-bold flex items-center gap-1.5 cursor-pointer"
              >
                <Magnet className="w-3.5 h-3.5" />
                {tab === 'tagalog-dub'
                  ? 'Find Tagalog Dub & Stream'
                  : tab === 'english-dub'
                    ? 'Find English Dub & Stream'
                    : 'Find Torrent & Stream'}
              </button>
              <button
                type="button"
                onClick={onOpenLocalMediaPicker}
                className="px-4 py-2.5 rounded-xl bg-white/12 hover:bg-white/20 border border-white/15 text-xs font-semibold text-white flex items-center gap-1.5 backdrop-blur cursor-pointer transition"
              >
                <Play className="w-3.5 h-3.5 fill-current" />
                Play Local File
              </button>
              {isLocalHost && (
                <button
                  type="button"
                  onClick={() => void toggleWatchlist(hero)}
                  className="px-3.5 py-2.5 rounded-xl bg-black/45 hover:bg-white/15 border border-white/10 text-xs font-medium text-slate-100 flex items-center gap-1.5 backdrop-blur cursor-pointer transition"
                >
                  {watchlistMap.has(hero.id) ? (
                    <>
                      <BookmarkCheck className="w-3.5 h-3.5 text-emerald-400" />
                      Saved
                    </>
                  ) : (
                    <>
                      <Bookmark className="w-3.5 h-3.5" />
                      Watchlist
                    </>
                  )}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* TMDB API Key Prompt */}
      {needsTmdbKey && (
        <div className="p-6 rounded-2xl wl-bg-panel border max-w-lg mx-auto text-center space-y-3 shadow-xl">
          <KeyRound className="w-8 h-8 wl-accent-text mx-auto" />
          <h3 className="text-sm font-bold text-white">Connect Free TMDB API Key</h3>
          <p className="text-xs text-slate-400 leading-relaxed">
            AniList anime &amp; anime movies work out of the box. To browse Hollywood &amp; international Movies/TV from TMDB, paste a free TMDB v3 API key (saved locally on your host PC).
          </p>
          {isLocalHost ? (
            <form onSubmit={handleSaveTmdbKey} className="flex gap-2 pt-1">
              <input
                type="text"
                value={tmdbKeyInput}
                onChange={(e) => setTmdbKeyInput(e.target.value)}
                placeholder="Paste TMDB API key..."
                className="flex-1 wl-bg-input border rounded-xl px-3 py-2 text-xs text-white outline-none focus:border-white/30"
              />
              <button
                type="submit"
                disabled={savingKey || !tmdbKeyInput.trim()}
                className="px-4 py-2 rounded-xl wl-btn-accent disabled:opacity-40 text-xs font-semibold cursor-pointer"
              >
                {savingKey ? 'Saving...' : 'Save Key'}
              </button>
            </form>
          ) : (
            <p className="text-[11px] text-amber-300">Ask the localhost host to configure their TMDB API key.</p>
          )}
        </div>
      )}

      {error && (
        <div className="p-3 rounded-xl bg-rose-500/15 border border-rose-500/30 text-xs text-rose-200">
          {error}
        </div>
      )}

      {/* Poster Grid with Skeleton Shimmer */}
      {loading ? (
        <div className="space-y-4">
          {(tab === 'tagalog-dub' || tab === 'english-dub') && (
            <div className="flex items-center gap-2 text-xs text-slate-400 px-1">
              <Loader2 className="w-3.5 h-3.5 animate-spin wl-accent-text" />
              Checking your active torrent sources for available{' '}
              {tab === 'tagalog-dub' ? 'Tagalog Dub' : 'English Dub'} anime...
            </div>
          )}
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6 gap-4">
            {Array.from({ length: 12 }).map((_, idx) => (
              <div
                key={idx}
                className="rounded-2xl overflow-hidden wl-bg-panel border flex flex-col"
              >
                <div className="aspect-[2/3] skeleton-shimmer" />
                <div className="p-3 space-y-2">
                  <div className="h-3.5 w-4/5 rounded skeleton-shimmer" />
                  <div className="h-2.5 w-1/2 rounded skeleton-shimmer" />
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : items.length === 0 && !needsTmdbKey && !error ? (
        <div className="py-16 px-6 text-center rounded-3xl border border-dashed border-white/12 wl-bg-panel max-w-xl mx-auto space-y-3 wl-animate-modal">
          <div className="w-12 h-12 rounded-2xl bg-white/[0.06] border border-white/10 flex items-center justify-center mx-auto">
            {tab === 'tagalog-dub' ? (
              <Languages className="w-6 h-6 text-rose-400" />
            ) : tab === 'english-dub' ? (
              <Mic className="w-6 h-6 text-amber-400" />
            ) : (
              <Film className="w-6 h-6 text-slate-400" />
            )}
          </div>
          <h3 className="text-sm font-bold text-white">
            {tab === 'tagalog-dub'
              ? 'No Tagalog Dub Found in Your Sources'
              : tab === 'english-dub'
                ? 'No English Dub Found in Your Sources'
                : 'No Matching Titles Found'}
          </h3>
          <p className="text-xs text-slate-400 leading-relaxed max-w-md mx-auto">
            {emptyReason ||
              'Try a different search term or check your active sources in Torrent Browser.'}
          </p>
          {(tab === 'tagalog-dub' || tab === 'english-dub') && (
            <div className="pt-1 flex items-center justify-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={() => onOpenTorrentsWithTitle('', activeAudioPref)}
                className="px-4 py-2 rounded-xl wl-btn-accent text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Server className="w-3.5 h-3.5" />
                Open Torrent Browser &amp; Sources
              </button>
            </div>
          )}
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6 gap-4">
            {items.map((item) => {
              const saved = watchlistMap.has(item.id);
              return (
                <div
                  key={item.id}
                  onClick={() => setSelected(item)}
                  className="group rounded-2xl overflow-hidden wl-bg-panel border wl-card-hover wl-content-auto cursor-pointer flex flex-col"
                >
                  <div className="relative aspect-[2/3] bg-[#080a10] overflow-hidden">
                    {item.coverImage ? (
                      <img
                        src={item.coverImage}
                        alt={item.title}
                        loading="lazy"
                        className="w-full h-full object-cover group-hover:scale-105 transition duration-500"
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-slate-600">
                        <Film className="w-8 h-8" />
                      </div>
                    )}

                    {/* Subtle dark hover scrim + quick stream CTA */}
                    <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/15 to-transparent opacity-60 group-hover:opacity-90 transition" />

                    {item.score && (
                      <span className="absolute top-2 left-2 px-2 py-0.5 rounded-lg bg-black/75 backdrop-blur-md text-[10px] font-bold text-amber-300 border border-white/10 flex items-center gap-0.5">
                        <Star className="w-2.5 h-2.5 fill-amber-400 text-amber-400" />
                        {item.score}
                      </span>
                    )}

                    {isLocalHost && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void toggleWatchlist(item);
                        }}
                        className={`absolute top-2 right-2 p-1.5 rounded-lg backdrop-blur-md transition cursor-pointer ${
                          saved
                            ? 'bg-emerald-500/90 text-white shadow'
                            : 'bg-black/65 text-slate-200 hover:bg-white/20 border border-white/10'
                        }`}
                        title={saved ? 'Remove from Watchlist' : 'Add to Watchlist'}
                      >
                        {saved ? <BookmarkCheck className="w-3.5 h-3.5" /> : <Bookmark className="w-3.5 h-3.5" />}
                      </button>
                    )}

                    <div className="absolute inset-x-2 bottom-2 flex items-center justify-between gap-1.5">
                      {dubBadgeLabel ? (
                        <span
                          className={`text-[9px] font-bold px-2 py-0.5 rounded-md border backdrop-blur truncate ${
                            tab === 'tagalog-dub'
                              ? 'bg-rose-600/90 border-rose-400/40 text-white'
                              : 'bg-amber-600/90 border-amber-400/40 text-white'
                          }`}
                        >
                          {dubBadgeLabel}
                        </span>
                      ) : item.nextAiringEpisode ? (
                        <span className="text-[10px] font-semibold px-2 py-0.5 rounded-md wl-btn-accent truncate">
                          Ep {item.nextAiringEpisode.episode} soon
                        </span>
                      ) : (
                        <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-black/60 backdrop-blur text-slate-200">
                          {item.format || item.mediaType.toUpperCase()}
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenTorrentsWithTitle(item.title, activeAudioPref);
                        }}
                        className="opacity-0 group-hover:opacity-100 px-2 py-1 rounded-lg wl-btn-accent text-[10px] font-bold flex items-center gap-1 transition cursor-pointer shrink-0"
                        title={
                          tab === 'tagalog-dub'
                            ? 'Search Tagalog Dub torrents'
                            : tab === 'english-dub'
                              ? 'Search English Dub torrents'
                              : 'Search torrents for this title'
                        }
                      >
                        <Play className="w-2.5 h-2.5 fill-current" />
                        Watch
                      </button>
                    </div>
                  </div>

                  <div className="p-2.5 flex-1 flex flex-col justify-between">
                    <p className="text-xs font-semibold text-slate-100 line-clamp-2 group-hover:text-white transition leading-snug">
                      {item.title}
                    </p>
                    <div className="mt-1.5 flex items-center justify-between text-[10px] text-slate-400">
                      <span>{item.year || '—'}</span>
                      <span>{item.episodes ? `${item.episodes} eps` : item.status || ''}</span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Infinite Scroll Sentinel + Manual Fallback */}
          {items.length > 0 && (
            <div ref={loadMoreSentinelRef} className="py-6 flex flex-col items-center justify-center gap-2">
              {loadingMore ? (
                <div className="flex items-center gap-2 text-xs wl-accent-text">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Loading page {page + 1}...
                </div>
              ) : hasNextPage ? (
                <button
                  type="button"
                  onClick={() => void fetchPage(tab, submittedQuery, page + 1, true)}
                  className="px-4 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs text-slate-300 hover:text-white transition cursor-pointer"
                >
                  Load More Titles
                </button>
              ) : (
                <span className="text-[11px] text-slate-500">
                  You&apos;ve reached the end · {items.length} titles loaded
                </span>
              )}
            </div>
          )}
        </>
      )}

      {/* Detail Preview Modal — portaled to document.body so it stays fixed center even while scrolling */}
      {selected &&
        createPortal(
          <div
            onClick={() => setSelected(null)}
            className="fixed inset-0 z-[100] bg-black/80 backdrop-blur-md flex items-center justify-center p-4 sm:p-6 wl-animate-fade"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-2xl wl-bg-panel border border-white/12 rounded-3xl overflow-hidden shadow-2xl shadow-black/80 max-h-[88vh] flex flex-col wl-animate-modal"
            >
              <div className="relative h-52 sm:h-56 bg-black shrink-0">
                {(selected.bannerImage || selected.coverImage) && (
                  <img
                    src={selected.bannerImage || selected.coverImage}
                    alt={selected.title}
                    className="w-full h-full object-cover opacity-60"
                  />
                )}
                <div
                  className="absolute inset-0"
                  style={{
                    background:
                      'linear-gradient(to top, var(--wl-bg-panel) 4%, color-mix(in srgb, var(--wl-bg-panel) 50%, transparent) 55%, rgba(0,0,0,0.2) 100%)',
                  }}
                />
                <button
                  type="button"
                  onClick={() => setSelected(null)}
                  className="absolute top-3.5 right-3.5 p-2 rounded-full bg-black/65 hover:bg-black/90 border border-white/15 text-white transition cursor-pointer"
                  aria-label="Close preview"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="px-5 sm:px-6 pb-6 -mt-20 relative overflow-y-auto space-y-4">
                <div className="flex gap-4 items-end">
                  {selected.coverImage ? (
                    <img
                      src={selected.coverImage}
                      alt={selected.title}
                      className="w-24 sm:w-28 h-36 sm:h-40 object-cover rounded-2xl border-2 border-white/15 shadow-2xl shrink-0 bg-black"
                    />
                  ) : (
                    <div className="w-24 sm:w-28 h-36 sm:h-40 rounded-2xl border border-white/15 wl-bg-elevated flex items-center justify-center shrink-0">
                      <Film className="w-8 h-8 text-slate-500" />
                    </div>
                  )}
                  <div className="min-w-0 pb-1 space-y-1.5">
                    <h3 className="text-lg sm:text-xl font-extrabold text-white leading-snug">
                      {selected.title}
                    </h3>
                    {selected.nativeTitle && (
                      <p className="text-xs text-slate-400 truncate">{selected.nativeTitle}</p>
                    )}
                    <div className="flex items-center gap-2 pt-0.5 flex-wrap text-xs text-slate-300">
                      {dubBadgeLabel && (
                        <span
                          className={`text-[10px] font-bold px-2.5 py-0.5 rounded-full ${
                            tab === 'tagalog-dub'
                              ? 'bg-rose-500/20 text-rose-300 border border-rose-500/35'
                              : 'bg-amber-500/20 text-amber-300 border border-amber-500/35'
                          }`}
                        >
                          {dubBadgeLabel}
                        </span>
                      )}
                      {selected.status && (tab === 'tagalog-dub' || tab === 'english-dub') && (
                        <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                          {selected.status}
                        </span>
                      )}
                      {selected.score && (
                        <span className="flex items-center gap-1 text-amber-300 font-semibold">
                          <Star className="w-3.5 h-3.5 fill-amber-400 text-amber-400" />
                          {selected.score}
                        </span>
                      )}
                      {selected.year && (
                        <span className="flex items-center gap-1 text-slate-300">
                          <Calendar className="w-3 h-3 text-slate-400" />
                          {selected.year}
                        </span>
                      )}
                      {selected.episodes && <span>{selected.episodes} Episodes</span>}
                      {selected.durationMin && <span>{selected.durationMin}m</span>}
                    </div>
                  </div>
                </div>

                {selected.genres.length > 0 && (
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {selected.genres.map((g) => (
                      <span
                        key={g}
                        className="text-[11px] px-2.5 py-0.5 rounded-full bg-white/[0.06] border border-white/10 text-slate-300"
                      >
                        {g}
                      </span>
                    ))}
                  </div>
                )}

                {selected.description && (
                  <p className="text-xs sm:text-[13px] text-slate-300 leading-relaxed whitespace-pre-line">
                    {selected.description}
                  </p>
                )}

                <div className="flex items-center gap-2 pt-3 flex-wrap border-t border-white/10">
                  <button
                    type="button"
                    onClick={() => {
                      const t = selected.title;
                      setSelected(null);
                      onOpenTorrentsWithTitle(t, activeAudioPref);
                    }}
                    className="px-4 py-2.5 rounded-xl wl-btn-accent text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                  >
                    <Magnet className="w-3.5 h-3.5" />
                    {tab === 'tagalog-dub'
                      ? 'Stream Tagalog Dub'
                      : tab === 'english-dub'
                        ? 'Stream English Dub'
                        : 'Stream via Torrent Browser'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setSelected(null);
                      onOpenLocalMediaPicker();
                    }}
                    className="px-4 py-2.5 rounded-xl bg-white/10 hover:bg-white/18 border border-white/10 text-xs font-semibold text-white flex items-center gap-1.5 cursor-pointer transition"
                  >
                    <Play className="w-3.5 h-3.5 fill-current" />
                    Play Local File
                  </button>
                  {isLocalHost && (
                    <button
                      type="button"
                      onClick={() => void toggleWatchlist(selected)}
                      className="px-4 py-2.5 rounded-xl bg-white/[0.06] hover:bg-white/15 border border-white/10 text-xs font-medium text-slate-200 flex items-center gap-1.5 cursor-pointer transition"
                    >
                      {watchlistMap.has(selected.id) ? (
                        <>
                          <BookmarkCheck className="w-3.5 h-3.5 text-emerald-400" />
                          Saved
                        </>
                      ) : (
                        <>
                          <Bookmark className="w-3.5 h-3.5" />
                          Add to Watchlist
                        </>
                      )}
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}
