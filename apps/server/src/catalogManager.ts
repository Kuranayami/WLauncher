import fs from 'node:fs';
import path from 'node:path';
import type { CatalogItem, HostConfigSummary, WatchlistEntry } from '@wlauncher/shared';

interface PersistedConfig {
  tmdbApiKey?: string;
  downloadDir?: string;
}

interface CacheEntry<T> {
  expiresAt: number;
  data: T;
}

export interface CatalogPageResult {
  items: CatalogItem[];
  page: number;
  hasNextPage: boolean;
}

const ANILIST_ENDPOINT = 'https://graphql.anilist.co';
const TMDB_BASE = 'https://api.themoviedb.org/3';
const TMDB_IMG = 'https://image.tmdb.org/t/p';
const CINEMETA_BASE = 'https://v3-cinemeta.strem.io';

const ANILIST_MEDIA_FIELDS = `
  id
  title {
    romaji
    english
    native
  }
  coverImage {
    extraLarge
    large
  }
  bannerImage
  description(asHtml: false)
  episodes
  duration
  averageScore
  seasonYear
  startDate { year }
  status
  format
  genres
  nextAiringEpisode {
    episode
    airingAt
  }
`;

function stripHtml(text?: string | null): string | undefined {
  if (!text) return undefined;
  return text.replace(/<[^>]+>/g, '').replace(/\s+\n/g, '\n').trim();
}

function mapAniListNode(node: any): CatalogItem {
  const title = node.title?.english || node.title?.romaji || node.title?.native || 'Untitled';
  const format: string | undefined = node.format ?? undefined;
  return {
    id: `anilist:${node.id}`,
    externalId: String(node.id),
    provider: 'anilist',
    mediaType: format === 'MOVIE' ? 'movie' : 'anime',
    title,
    nativeTitle: node.title?.native || node.title?.romaji || undefined,
    coverImage: node.coverImage?.extraLarge || node.coverImage?.large || '',
    bannerImage: node.bannerImage || undefined,
    description: stripHtml(node.description),
    episodes: node.episodes ?? null,
    durationMin: node.duration ?? null,
    score: node.averageScore ? Number((node.averageScore / 10).toFixed(1)) : null,
    year: node.seasonYear || node.startDate?.year || null,
    status: node.status ?? undefined,
    format,
    genres: Array.isArray(node.genres) ? node.genres : [],
    nextAiringEpisode: node.nextAiringEpisode
      ? {
          episode: node.nextAiringEpisode.episode,
          airingAt: node.nextAiringEpisode.airingAt,
        }
      : null,
  };
}

function mapCinemetaNode(node: any, mediaType: 'movie' | 'tv'): CatalogItem {
  const yearMatch = String(node.releaseInfo || node.year || '').match(/\d{4}/);
  const year = yearMatch ? Number(yearMatch[0]) : null;
  const runtimeMatch = String(node.runtime || '').match(/\d+/);
  const durationMin = runtimeMatch ? Number(runtimeMatch[0]) : null;
  const rating = Number(node.imdbRating);
  const episodes = Array.isArray(node.videos) && node.videos.length > 0 ? node.videos.length : null;
  const genres = Array.isArray(node.genres)
    ? node.genres
    : Array.isArray(node.genre)
      ? node.genre
      : [];

  return {
    id: `cinemeta:${mediaType}:${node.id || node.imdb_id}`,
    externalId: String(node.id || node.imdb_id || ''),
    provider: 'cinemeta',
    mediaType,
    title: node.name || 'Untitled',
    coverImage: node.poster || '',
    bannerImage: node.background || undefined,
    description: node.description || undefined,
    episodes,
    durationMin,
    score: Number.isFinite(rating) && rating > 0 ? Number(rating.toFixed(1)) : null,
    year,
    status: node.status || (mediaType === 'movie' ? 'MOVIE' : 'SERIES'),
    format: mediaType === 'movie' ? 'MOVIE' : 'TV',
    genres,
    nextAiringEpisode: null,
  };
}

function mapTmdbNode(node: any, mediaType: 'movie' | 'tv'): CatalogItem {
  const title = mediaType === 'movie' ? node.title || node.original_title : node.name || node.original_name;
  const dateStr: string | undefined = mediaType === 'movie' ? node.release_date : node.first_air_date;
  const year = dateStr ? Number(dateStr.slice(0, 4)) || null : null;
  return {
    id: `tmdb:${mediaType}:${node.id}`,
    externalId: String(node.id),
    provider: 'tmdb',
    mediaType,
    title: title || 'Untitled',
    nativeTitle: mediaType === 'movie' ? node.original_title : node.original_name,
    coverImage: node.poster_path ? `${TMDB_IMG}/w500${node.poster_path}` : '',
    bannerImage: node.backdrop_path ? `${TMDB_IMG}/w1280${node.backdrop_path}` : undefined,
    description: node.overview || undefined,
    episodes: null,
    durationMin: null,
    score: typeof node.vote_average === 'number' && node.vote_average > 0 ? Number(node.vote_average.toFixed(1)) : null,
    year,
    status: mediaType === 'movie' ? 'MOVIE' : 'TV',
    format: mediaType === 'movie' ? 'MOVIE' : 'TV',
    genres: [],
    nextAiringEpisode: null,
  };
}

export class CatalogManager {
  private readonly configPath: string;
  private readonly watchlistPath: string;
  private config: PersistedConfig = {};
  private watchlist = new Map<string, WatchlistEntry>();
  private cache = new Map<string, CacheEntry<CatalogPageResult>>();

  constructor(private readonly dataDir: string) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.configPath = path.join(dataDir, 'config.json');
    this.watchlistPath = path.join(dataDir, 'watchlist.json');
    this.loadDiskState();
  }

  private loadDiskState(): void {
    try {
      if (fs.existsSync(this.configPath)) {
        this.config = JSON.parse(fs.readFileSync(this.configPath, 'utf-8')) as PersistedConfig;
      }
    } catch {
      this.config = {};
    }

    try {
      if (fs.existsSync(this.watchlistPath)) {
        const list = JSON.parse(fs.readFileSync(this.watchlistPath, 'utf-8')) as WatchlistEntry[];
        if (Array.isArray(list)) {
          for (const entry of list) {
            if (entry?.item?.id) this.watchlist.set(entry.item.id, entry);
          }
        }
      }
    } catch {
      // ignore corrupted watchlist
    }
  }

  private saveConfig(): void {
    fs.writeFileSync(this.configPath, JSON.stringify(this.config, null, 2), 'utf-8');
  }

  private saveWatchlist(): void {
    const arr = Array.from(this.watchlist.values()).sort((a, b) => b.updatedAt - a.updatedAt);
    fs.writeFileSync(this.watchlistPath, JSON.stringify(arr, null, 2), 'utf-8');
  }

  getConfigSummary(): HostConfigSummary {
    return {
      hasTmdbApiKey: Boolean(this.getTmdbKey()),
      downloadDir: this.config.downloadDir || path.join(this.dataDir, 'torrents'),
    };
  }

  getTmdbKey(): string | undefined {
    return this.config.tmdbApiKey?.trim() || process.env.TMDB_API_KEY?.trim() || undefined;
  }

  updateConfig(patch: { tmdbApiKey?: string | null; downloadDir?: string }): HostConfigSummary {
    if (patch.tmdbApiKey !== undefined) {
      this.config.tmdbApiKey = patch.tmdbApiKey?.trim() || undefined;
    }
    if (patch.downloadDir?.trim()) {
      this.config.downloadDir = path.resolve(patch.downloadDir.trim());
    }
    this.saveConfig();
    return this.getConfigSummary();
  }

  // --- Watchlist ---

  listWatchlist(): WatchlistEntry[] {
    return Array.from(this.watchlist.values()).sort((a, b) => b.updatedAt - a.updatedAt);
  }

  upsertWatchlist(
    item: CatalogItem,
    status: 'watching' | 'plan' | 'completed' = 'watching',
    watchedEpisodes: number = 0
  ): WatchlistEntry {
    const existing = this.watchlist.get(item.id);
    const entry: WatchlistEntry = {
      item,
      status,
      watchedEpisodes: Number.isFinite(watchedEpisodes) ? Math.max(0, watchedEpisodes) : existing?.watchedEpisodes ?? 0,
      updatedAt: Date.now(),
    };
    this.watchlist.set(item.id, entry);
    this.saveWatchlist();
    return entry;
  }

  removeWatchlist(id: string): boolean {
    const deleted = this.watchlist.delete(id);
    if (deleted) this.saveWatchlist();
    return deleted;
  }

  // --- Cached Fetch Helpers ---

  private getCached(key: string): CatalogPageResult | null {
    const entry = this.cache.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      this.cache.delete(key);
      return null;
    }
    return entry.data;
  }

  private setCached(key: string, data: CatalogPageResult, ttlMs = 5 * 60 * 1000): void {
    this.cache.set(key, { expiresAt: Date.now() + ttlMs, data });
  }

  // --- AniList Queries (No API key needed) ---

  private async queryAniList(
    query: string,
    variables: Record<string, unknown>,
    page: number
  ): Promise<CatalogPageResult> {
    const res = await fetch(ANILIST_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ query, variables }),
    });
    if (!res.ok) {
      throw new Error(`AniList API returned ${res.status}`);
    }
    const json = (await res.json()) as {
      data?: { Page?: { pageInfo?: { hasNextPage?: boolean }; media?: any[] } };
    };
    const media = json.data?.Page?.media ?? [];
    const hasNextPage = Boolean(json.data?.Page?.pageInfo?.hasNextPage);
    return { items: media.map(mapAniListNode), page, hasNextPage };
  }

  async getAnimeCatalog(
    category: 'trending' | 'airing' | 'movies' | 'top',
    page = 1
  ): Promise<CatalogPageResult> {
    const cacheKey = `anilist:${category}:${page}`;
    const cached = this.getCached(cacheKey);
    if (cached) return cached;

    let filterArgs = 'type: ANIME, isAdult: false, sort: TRENDING_DESC';
    if (category === 'airing') {
      filterArgs = 'type: ANIME, isAdult: false, status: RELEASING, sort: POPULARITY_DESC';
    } else if (category === 'movies') {
      filterArgs = 'type: ANIME, isAdult: false, format: MOVIE, sort: POPULARITY_DESC';
    } else if (category === 'top') {
      filterArgs = 'type: ANIME, isAdult: false, sort: SCORE_DESC';
    }

    const query = `
      query ($page: Int) {
        Page(page: $page, perPage: 20) {
          pageInfo { hasNextPage }
          media(${filterArgs}) {
            ${ANILIST_MEDIA_FIELDS}
          }
        }
      }
    `;

    const result = await this.queryAniList(query, { page }, page);
    this.setCached(cacheKey, result);
    return result;
  }

  async searchAnime(search: string, page = 1): Promise<CatalogPageResult> {
    const clean = search.trim();
    if (!clean) return this.getAnimeCatalog('trending', page);
    const cacheKey = `anilist:search:${clean.toLowerCase()}:${page}`;
    const cached = this.getCached(cacheKey);
    if (cached) return cached;

    const query = `
      query ($search: String, $page: Int) {
        Page(page: $page, perPage: 20) {
          pageInfo { hasNextPage }
          media(type: ANIME, isAdult: false, search: $search, sort: SEARCH_MATCH) {
            ${ANILIST_MEDIA_FIELDS}
          }
        }
      }
    `;

    const result = await this.queryAniList(query, { search: clean, page }, page);
    this.setCached(cacheKey, result, 2 * 60 * 1000);
    return result;
  }

  // --- Movies & TV (Uses TMDB when key is set, otherwise zero-API-key Cinemeta!) ---

  async getTmdbCatalog(
    type: 'movie' | 'tv',
    search?: string,
    page = 1
  ): Promise<{ needsApiKey: boolean; items: CatalogItem[]; page: number; hasNextPage: boolean }> {
    const apiKey = this.getTmdbKey();
    const clean = search?.trim() || '';

    if (!apiKey) {
      return this.getCinemetaCatalog(type, clean, page);
    }

    const cacheKey = `tmdb:${type}:${clean.toLowerCase()}:${page}`;
    const cached = this.getCached(cacheKey);
    if (cached) return { needsApiKey: false, ...cached };

    const endpoint = clean
      ? `${TMDB_BASE}/search/${type}?api_key=${encodeURIComponent(apiKey)}&query=${encodeURIComponent(clean)}&page=${page}&include_adult=false`
      : `${TMDB_BASE}/trending/${type}/week?api_key=${encodeURIComponent(apiKey)}&page=${page}`;

    const res = await fetch(endpoint, { headers: { Accept: 'application/json' } });
    if (!res.ok) {
      throw new Error(`TMDB API returned ${res.status}. Check your TMDB API key.`);
    }
    const json = (await res.json()) as { results?: any[]; total_pages?: number };
    const items = (json.results ?? [])
      .filter((r) => r.poster_path)
      .slice(0, 20)
      .map((r) => mapTmdbNode(r, type));
    const hasNextPage = typeof json.total_pages === 'number' ? page < json.total_pages : items.length >= 20;

    const pageResult: CatalogPageResult = { items, page, hasNextPage };
    this.setCached(cacheKey, pageResult, 3 * 60 * 1000);
    return { needsApiKey: false, ...pageResult };
  }

  private async getCinemetaCatalog(
    type: 'movie' | 'tv',
    search: string,
    page = 1
  ): Promise<{ needsApiKey: boolean; items: CatalogItem[]; page: number; hasNextPage: boolean }> {
    const cmType = type === 'tv' ? 'series' : 'movie';
    const pageSize = 24;
    const skip = (page - 1) * pageSize;
    const cacheKey = `cinemeta:${cmType}:${search.toLowerCase()}:${page}`;
    const cached = this.getCached(cacheKey);
    if (cached) return { needsApiKey: false, ...cached };

    let endpoint: string;
    if (search) {
      // Cinemeta search returns top matching titles in one page
      if (page > 1) {
        return { needsApiKey: false, items: [], page, hasNextPage: false };
      }
      endpoint = `${CINEMETA_BASE}/catalog/${cmType}/top/search=${encodeURIComponent(search)}.json`;
    } else {
      endpoint =
        skip > 0
          ? `${CINEMETA_BASE}/catalog/${cmType}/top/skip=${skip}.json`
          : `${CINEMETA_BASE}/catalog/${cmType}/top.json`;
    }

    const res = await fetch(endpoint, {
      headers: { Accept: 'application/json', 'User-Agent': 'WLauncher/0.2' },
      signal: AbortSignal.timeout(12000),
    });
    if (!res.ok) {
      throw new Error(`Movies/TV catalog returned HTTP ${res.status}`);
    }
    const json = (await res.json()) as { metas?: any[] };
    const metas = (json.metas ?? []).filter((m) => m?.name && m?.poster);
    const sliced = search ? metas.slice(0, 30) : metas.slice(0, pageSize);
    const items = sliced.map((m) => mapCinemetaNode(m, type));
    const hasNextPage = !search && metas.length >= pageSize && skip < 400;

    const pageResult: CatalogPageResult = { items, page, hasNextPage };
    this.setCached(cacheKey, pageResult, 5 * 60 * 1000);
    return { needsApiKey: false, ...pageResult };
  }
}
