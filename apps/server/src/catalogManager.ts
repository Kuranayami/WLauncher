import fs from 'node:fs';
import path from 'node:path';
import type { CatalogItem, HostConfigSummary, TorrentSearchResult, WatchlistEntry } from '@wlauncher/shared';
import type { ProviderManager } from './providerManager.js';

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
  emptyReason?: string;
}

const FILIPINO_ANIME_ALIASES: Record<string, string> = {
  'ghost fighter': 'Yu Yu Hakusho',
  'samurai x': 'Rurouni Kenshin',
  'knockout': 'Hajime no Ippo',
  'knock out': 'Hajime no Ippo',
  'eugene': 'Yu Yu Hakusho',
  'flame of recca': 'Flame of Recca',
  'recca': 'Flame of Recca',
  'zenki': 'Kishin Douji Zenki',
  'bt x': 'B\'T X',
  'btx': 'B\'T X',
  'voltes v': 'Choudenji Machine Voltes V',
  'daimos': 'Toushou Daimos',
  'mojako': 'Mojacko',
  'super boink': 'Tonde Buurin',
  'cedie': 'Shoukoushi Cedie',
  'sarah ang munting prinsesa': 'Shoukoujo Sara',
  'princess sarah': 'Shoukoujo Sara',
};

function extractAnimeNameFromTorrent(rawTitle: string): string {
  let s = rawTitle
    // Remove leading release group tags like [SubsPlease], [Judas], (PH-Dub)
    .replace(/^(?:\s*[\[\(][^\]\)]{1,40}[\]\)]\s*)+/, '')
    // Replace dots and underscores with spaces
    .replace(/[._]+/g, ' ')
    // Strip bracketed/parenthesized technical blocks
    .replace(/[\[\(][^\]\)]*(?:1080p|720p|480p|2160p|4k|hevc|x265|x264|h\.?264|h\.?265|10bit|8bit|aac|flac|opus|web-?dl|webrip|bluray|bdrip|bd|dvd|dual|multi|dub|sub|tagalog|filipino|eng|jpn|raw|batch|complete|remux|\d{4})[^\]\)]*[\]\)]/gi, ' ');

  // Cut off at episode/season/quality/dub markers
  const cutPatterns = [
    /\bS\d{1,2}\s*(?:E\d{1,4}|\s*-\s*S?\d{1,2}|\s+Complete|\s+Batch|\b)/i,
    /\bSeason\s*\d{1,2}\b/i,
    /\b(?:Episode|Eps?|E)\s*\d{1,4}\b/i,
    /\s+-\s+\d{1,4}(?:\s|$|v\d)/i,
    /\b(?:01|001)\s*[-~]\s*\d{2,4}\b/,
    /\b(?:1080p|720p|480p|2160p|4K|UHD|WEB-?DL|WEBRip|BluRay|BDRip|DVDRip|HEVC|x265|x264|10bit|AAC|FLAC)\b/i,
    /\b(?:Tagalog|Filipino|Pinoy|English|Eng|Dual|Multi)[\s-]*(?:Dub(?:bed)?|Audio|Sub(?:bed)?)\b/i,
    /\b(?:Tagalog|Filipino|Dubbed|Uncensored|Complete|Batch)\b/i,
    /\b(?:19\d{2}|20\d{2})\b/,
  ];

  for (const re of cutPatterns) {
    const idx = s.search(re);
    if (idx > 2) {
      s = s.slice(0, idx);
    }
  }

  s = s
    .replace(/[\[\]\(\)\{\}]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[\s\-–—:|/\\]+$/g, '')
    .trim();

  if (s.length < 2) return '';
  const alias = FILIPINO_ANIME_ALIASES[s.toLowerCase()];
  return alias || s;
}

const ANILIST_ENDPOINT = 'https://graphql.anilist.co';
const TMDB_BASE = 'https://api.themoviedb.org/3';
const TMDB_IMG = 'https://image.tmdb.org/t/p';
const CINEMETA_BASE = 'https://v3-cinemeta.strem.io';

// Curated popular anime with official / widely-aired Tagalog dubs
// (Muse PH, Ani-One PH, Netflix PH, Bilibili PH, GMA-7, ABS-CBN, TV5, Hero TV)
const TAGALOG_DUB_ANILIST_IDS: number[] = [
  151807, // Solo Leveling
  101922, // Demon Slayer: Kimetsu no Yaiba
  113415, // Jujutsu Kaisen
  21,     // One Piece
  140960, // Spy x Family
  171018, // DAN DA DAN
  154587, // Frieren: Beyond Journey's End
  153288, // Kaiju No. 8
  127230, // Chainsaw Man
  16498,  // Attack on Titan
  20,     // Naruto
  1735,   // Naruto: Shippuden
  813,    // Dragon Ball Z
  21175,  // Dragon Ball Super
  269,    // Bleach
  11061,  // Hunter x Hunter (2011)
  170,    // Slam Dunk
  392,    // Yu Yu Hakusho (Ghost Fighter)
  238,    // Flame of Recca
  21459,  // My Hero Academia
  21087,  // One Punch Man
  97940,  // Black Clover
  120120, // Tokyo Revengers
  20464,  // Haikyuu!!
  137822, // Blue Lock
  151801, // Mashle: Magic and Muscles
  163270, // Wind Breaker
  177709, // Sakamoto Days
  101280, // That Time I Got Reincarnated as a Slime
  99263,  // The Rising of the Shield Hero
  11757,  // Sword Art Online
  105333, // Dr. Stone
  105310, // Fire Force
  101348, // Vinland Saga
  21507,  // Mob Psycho 100
  5114,   // Fullmetal Alchemist: Brotherhood
  1535,   // Death Note
  1575,   // Code Geass
  6702,   // Fairy Tail
  249,    // Inuyasha
  45,     // Rurouni Kenshin (Samurai X)
  263,    // Hajime no Ippo (Knockout)
  235,    // Detective Conan
  20755,  // Assassination Classroom
  98659,  // Classroom of the Elite
  151970, // Shangri-La Frontier
  150672, // Oshi no Ko
  153518, // Delicious in Dungeon
  120377, // Cyberpunk: Edgerunners
  159831, // Zom 100: Bucket List of the Dead
  147103, // My Happy Marriage
  133965, // Komi Can't Communicate
  21827,  // Violet Evergarden
  21519,  // Your Name
  142770, // Suzume
  20954,  // A Silent Voice
  1604,   // Katekyo Hitman Reborn!
  15,     // Eyeshield 21
  154,    // Shaman King
  232,    // Cardcaptor Sakura
];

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
    if (this.cache.size >= 100) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey) this.cache.delete(oldestKey);
    }
    this.cache.set(key, { expiresAt: Date.now() + ttlMs, data });
  }

  // --- AniList Queries (No API key needed) ---

  private async queryAniList(
    query: string,
    variables: Record<string, unknown>,
    page: number,
    options?: { requireEnglishTitle?: boolean }
  ): Promise<CatalogPageResult> {
    const res = await fetch(ANILIST_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(12000),
    });
    if (res.status === 429) {
      throw new Error('AniList is briefly rate-limiting requests. Wait a few seconds and try again.');
    }
    if (!res.ok) {
      throw new Error(`AniList API returned ${res.status}`);
    }
    const json = (await res.json()) as {
      data?: { Page?: { pageInfo?: { hasNextPage?: boolean }; media?: any[] } };
    };
    let media = json.data?.Page?.media ?? [];
    if (options?.requireEnglishTitle) {
      const withEng = media.filter((m) => Boolean(m?.title?.english));
      if (withEng.length > 0) media = withEng;
    }
    const hasNextPage = Boolean(json.data?.Page?.pageInfo?.hasNextPage);
    return { items: media.map(mapAniListNode), page, hasNextPage };
  }

  async getAnimeCatalog(
    category: 'trending' | 'airing' | 'movies' | 'top' | 'tagalog-dub' | 'english-dub',
    page = 1
  ): Promise<CatalogPageResult> {
    const cacheKey = `anilist:${category}:${page}`;
    const cached = this.getCached(cacheKey);
    if (cached) return cached;

    if (category === 'tagalog-dub') {
      const pageSize = 20;
      const start = (page - 1) * pageSize;
      const sliceIds = TAGALOG_DUB_ANILIST_IDS.slice(start, start + pageSize);
      if (sliceIds.length === 0) {
        return { items: [], page, hasNextPage: false };
      }
      const query = `
        query ($ids: [Int]) {
          Page(page: 1, perPage: 20) {
            media(id_in: $ids, type: ANIME, isAdult: false) {
              ${ANILIST_MEDIA_FIELDS}
            }
          }
        }
      `;
      const raw = await this.queryAniList(query, { ids: sliceIds }, page);
      // Preserve our curated order (newest hits + beloved classics)
      const orderMap = new Map(sliceIds.map((id, idx) => [String(id), idx]));
      const ordered = [...raw.items].sort(
        (a, b) => (orderMap.get(a.externalId) ?? 999) - (orderMap.get(b.externalId) ?? 999)
      );
      const result: CatalogPageResult = {
        items: ordered,
        page,
        hasNextPage: start + pageSize < TAGALOG_DUB_ANILIST_IDS.length,
      };
      this.setCached(cacheKey, result, 10 * 60 * 1000);
      return result;
    }

    if (category === 'english-dub') {
      const query = `
        query ($page: Int) {
          Page(page: $page, perPage: 24) {
            pageInfo { hasNextPage }
            media(
              type: ANIME,
              isAdult: false,
              countryOfOrigin: JP,
              status_in: [FINISHED, RELEASING],
              format_in: [TV, MOVIE, ONA],
              popularity_greater: 35000,
              sort: [TRENDING_DESC, POPULARITY_DESC]
            ) {
              ${ANILIST_MEDIA_FIELDS}
            }
          }
        }
      `;
      const result = await this.queryAniList(query, { page }, page, { requireEnglishTitle: true });
      this.setCached(cacheKey, result, 5 * 60 * 1000);
      return result;
    }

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

  // --- Source-Verified Tagalog Dub & English Dub Discovery ---
  // Strictly queries the user's active torrent sources and ONLY returns anime that
  // actually have a matching Tagalog Dub or English Dub / Dual Audio torrent available.

  async getSourceVerifiedDubCatalog(
    providerManager: ProviderManager,
    dubKind: 'tagalog-dub' | 'english-dub',
    search = '',
    page = 1
  ): Promise<CatalogPageResult> {
    const activeProviders = providerManager.listProviders().filter((p) => p.enabled);
    if (activeProviders.length === 0) {
      return {
        items: [],
        page,
        hasNextPage: false,
        emptyReason:
          'No active torrent sources enabled. Connect or activate your sources in Torrent Browser → Sources to verify available dubs.',
      };
    }

    const providerSig = activeProviders
      .map((p) => p.id)
      .sort()
      .join(',');
    const cleanSearch = search.trim();
    const fullListCacheKey = `dub-verified:${dubKind}:${providerSig}:${cleanSearch.toLowerCase()}`;

    // Build / retrieve the full verified candidate title list from active sources (cached 2 min)
    let allVerifiedItems: CatalogItem[] | null = null;
    const cachedFull = this.getCached(fullListCacheKey);
    if (cachedFull) {
      allVerifiedItems = cachedFull.items;
    }

    if (!allVerifiedItems) {
      const queries =
        dubKind === 'tagalog-dub'
          ? cleanSearch
            ? [`${cleanSearch} tagalog`, `${cleanSearch} tagalog dub`, `${cleanSearch} filipino`]
            : ['tagalog dub', 'tagalog', 'filipino dub']
          : cleanSearch
            ? [`${cleanSearch} dub`, `${cleanSearch} dual audio`, `${cleanSearch} english dub`]
            : ['english dub', 'dual audio', 'dubbed anime'];

      const responses = await Promise.all(
        queries.map((q) => providerManager.searchAll(q).catch(() => ({ query: q, results: [], providerErrors: [] })))
      );

      const seenResultIds = new Set<string>();
      const matchingTorrents: TorrentSearchResult[] = [];
      for (const resp of responses) {
        for (const r of resp.results) {
          if (seenResultIds.has(r.id)) continue;
          seenResultIds.add(r.id);

          const isMatch =
            dubKind === 'tagalog-dub'
              ? r.audioTag === 'tagalog'
              : r.audioTag === 'dub' || r.audioTag === 'dual';
          if (!isMatch) continue;

          if (cleanSearch) {
            const hay = r.title.toLowerCase();
            const searchTokens = cleanSearch
              .toLowerCase()
              .split(/\s+/)
              .filter((t) => t.length >= 2);
            if (searchTokens.length > 0 && !searchTokens.every((tok) => hay.includes(tok))) {
              continue;
            }
          }
          matchingTorrents.push(r);
        }
      }

      if (matchingTorrents.length === 0) {
        const label = dubKind === 'tagalog-dub' ? 'Tagalog Dub' : 'English Dub';
        const emptyResult: CatalogPageResult = {
          items: [],
          page,
          hasNextPage: false,
          emptyReason: cleanSearch
            ? `No ${label} releases for "${cleanSearch}" were found in any of your active sources (${activeProviders.length} active).`
            : `No ${label} anime releases were found in any of your active sources (${activeProviders.length} active). Add or activate more sources in Torrent Browser → Sources.`,
        };
        this.setCached(fullListCacheKey, emptyResult, 45 * 1000);
        return emptyResult;
      }

      // Group matching torrents by clean extracted anime title, ranked by total seeders / count
      const titleStats = new Map<
        string,
        { displayTitle: string; count: number; maxSeeders: number; sampleTorrent: TorrentSearchResult }
      >();

      for (const t of matchingTorrents) {
        const extracted = extractAnimeNameFromTorrent(t.title);
        if (!extracted || extracted.length < 2) continue;
        const norm = extracted.toLowerCase();
        const existing = titleStats.get(norm);
        const seeds = t.seeders ?? 0;
        if (existing) {
          existing.count += 1;
          if (seeds > existing.maxSeeders) {
            existing.maxSeeders = seeds;
            existing.sampleTorrent = t;
          }
        } else {
          titleStats.set(norm, {
            displayTitle: extracted,
            count: 1,
            maxSeeders: seeds,
            sampleTorrent: t,
          });
        }
      }

      const rankedTitles = Array.from(titleStats.values())
        .sort((a, b) => b.maxSeeders - a.maxSeeders || b.count - a.count)
        .slice(0, 18); // Cap AniList lookups cleanly inside rate-limit budget

      // Resolve extracted titles against AniList in 1 single batched aliased GraphQL query
      const resolvedItems: CatalogItem[] = [];
      const seenAnilistIds = new Set<string>();

      if (rankedTitles.length > 0) {
        try {
          const aliasFields = rankedTitles
            .map(
              (entry, idx) =>
                `m${idx}: Page(page: 1, perPage: 1) { media(type: ANIME, isAdult: false, search: ${JSON.stringify(entry.displayTitle)}, sort: SEARCH_MATCH) { ${ANILIST_MEDIA_FIELDS} } }`
            )
            .join('\n');
          const res = await fetch(ANILIST_ENDPOINT, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ query: `query { ${aliasFields} }` }),
            signal: AbortSignal.timeout(12000),
          });
          if (!res.ok) throw new Error(`AniList HTTP ${res.status}`);
          const json = (await res.json()) as { data?: Record<string, { media?: any[] }> };
          if (!json?.data) throw new Error('AniList returned empty data');
          const dataObj = json.data;

          for (let idx = 0; idx < rankedTitles.length; idx++) {
            const entry = rankedTitles[idx];
            const node = dataObj[`m${idx}`]?.media?.[0];
            if (node?.id) {
              const mapped = mapAniListNode(node);
              // Verify the AniList match reasonably corresponds to the torrent title
              // (prevents non-anime Hollywood movies like "Dune Dual Audio" from matching random anime!)
              const candidateTitles = [
                mapped.title,
                node.title?.romaji,
                node.title?.english,
              ]
                .filter(Boolean)
                .map((x: string) => x.toLowerCase().replace(/[^a-z0-9\s]/g, ' '));
              const queryWords = entry.displayTitle
                .toLowerCase()
                .replace(/[^a-z0-9\s]/g, ' ')
                .split(/\s+/)
                .filter((w) => w.length >= 3);
              const matchesTitle =
                queryWords.length === 0 ||
                candidateTitles.some((ct) => {
                  const hits = queryWords.filter((w) => ct.includes(w)).length;
                  return hits >= Math.min(2, queryWords.length) || hits / queryWords.length >= 0.5;
                });

              if (matchesTitle && !seenAnilistIds.has(mapped.id)) {
                seenAnilistIds.add(mapped.id);
                resolvedItems.push({
                  ...mapped,
                  status: `${entry.count} ${dubKind === 'tagalog-dub' ? 'Tagalog Dub' : 'Eng Dub'} source${entry.count > 1 ? 's' : ''}`,
                });
              }
            } else if (dubKind === 'tagalog-dub') {
              // For Tagalog Dub, if a source genuinely carries a Tagalog Dub release that AniList didn't match,
              // still expose it so real Tagalog Dub torrents are never hidden
              resolvedItems.push({
                id: `source-tagalog:${entry.sampleTorrent.id}`,
                externalId: entry.sampleTorrent.id,
                provider: 'anilist',
                mediaType: 'anime',
                title: entry.displayTitle,
                coverImage: '',
                description: `Available in ${entry.sampleTorrent.providerName}: ${entry.sampleTorrent.title}`,
                episodes: null,
                durationMin: null,
                score: null,
                year: null,
                status: `${entry.count} Tagalog Dub source${entry.count > 1 ? 's' : ''}`,
                format: entry.sampleTorrent.quality || 'DUB',
                genres: ['Tagalog Dub'],
                nextAiringEpisode: null,
              });
            }
          }
        } catch {
          // If AniList is temporarily unreachable, fall back to clean source-verified cards
          for (const entry of rankedTitles) {
            resolvedItems.push({
              id: `source-${dubKind}:${entry.sampleTorrent.id}`,
              externalId: entry.sampleTorrent.id,
              provider: 'anilist',
              mediaType: 'anime',
              title: entry.displayTitle,
              coverImage: '',
              description: `Available in ${entry.sampleTorrent.providerName}: ${entry.sampleTorrent.title}`,
              episodes: null,
              durationMin: null,
              score: null,
              year: null,
              status: `${entry.count} source${entry.count > 1 ? 's' : ''}`,
              format: entry.sampleTorrent.quality || 'DUB',
              genres: [dubKind === 'tagalog-dub' ? 'Tagalog Dub' : 'English Dub'],
              nextAiringEpisode: null,
            });
          }
        }
      }

      allVerifiedItems = resolvedItems;
      const label = dubKind === 'tagalog-dub' ? 'Tagalog Dub' : 'English Dub';
      this.setCached(
        fullListCacheKey,
        {
          items: allVerifiedItems,
          page: 1,
          hasNextPage: false,
          emptyReason:
            allVerifiedItems.length === 0
              ? `No ${label} anime releases matched across your active sources (${activeProviders.length} active).`
              : undefined,
        },
        2 * 60 * 1000
      );
    }

    const pageSize = 20;
    const start = (page - 1) * pageSize;
    const paged = allVerifiedItems.slice(start, start + pageSize);
    const label = dubKind === 'tagalog-dub' ? 'Tagalog Dub' : 'English Dub';
    return {
      items: paged,
      page,
      hasNextPage: start + pageSize < allVerifiedItems.length,
      emptyReason:
        allVerifiedItems.length === 0
          ? cleanSearch
            ? `No ${label} anime for "${cleanSearch}" found across your active sources.`
            : `No ${label} anime found in any of your active Torrent Sources right now.`
          : undefined,
    };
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

    const res = await fetch(endpoint, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(12000),
    });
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
