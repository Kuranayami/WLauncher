import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  parseEpisodeMeta,
  type TorrentAudioTag,
  type TorrentProvider,
  type TorrentProviderType,
  type TorrentSearchResponse,
  type TorrentSearchResult,
} from '@wlauncher/shared';

interface StoredProvider {
  id: string;
  name: string;
  type: TorrentProviderType;
  enabled: boolean;
  builtIn?: boolean;
  url?: string;
  apiKey?: string;
  description?: string;
}

const DEFAULT_PROVIDERS: StoredProvider[] = [];

function detectQuality(title: string): TorrentSearchResult['quality'] {
  const t = title.toLowerCase();
  if (/\b(batch|complete|s\d+\s*-\s*s\d+|01-\d{2})\b/i.test(t)) return 'Batch';
  if (/\b(2160p|4k|uhd)\b/i.test(t)) return '4K';
  if (/\b1080p\b/i.test(t)) return '1080p';
  if (/\b720p\b/i.test(t)) return '720p';
  if (/\b480p\b/i.test(t)) return '480p';
  return 'Other';
}

function detectAudioTag(title: string): TorrentAudioTag {
  const t = title.toLowerCase();
  if (
    /\b(tagalog|filipino|tag[\s._-]*dub|fil[\s._-]*dub|ph[\s._-]*dub|pinoy[\s._-]*dub|tagalog[\s._-]*dub(?:bed)?|filipino[\s._-]*dub(?:bed)?)\b/i.test(
      t
    )
  ) {
    return 'tagalog';
  }
  if (
    /\b(dual[\s._-]*audio|multi[\s._-]*audio|eng[\s+&._-]*jpn|jpn[\s+&._-]*eng|sub[\s+&._-]*dub|dub[\s+&._-]*sub)\b/i.test(
      t
    )
  ) {
    return 'dual';
  }
  if (/\b(eng(?:lish)?[\s._-]*dub|dubbed|\bdub\b)\b/i.test(t)) {
    return 'dub';
  }
  if (
    /\b(eng(?:lish)?[\s._-]*sub|multi[\s._-]*sub|esub|subbed|\bsub\b|softsub|hardsub)\b/i.test(t) ||
    /\[(?:subsplease|erai-raws|judas|ember|asw|horriblesubs|varyg|dkb|toons?hub)\]/i.test(t)
  ) {
    return 'sub';
  }
  return 'other';
}

function decodeXmlEntities(str: string): string {
  return str
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const cp = parseInt(hex, 16);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : _;
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const cp = parseInt(dec, 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : _;
    })
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .trim();
}

function extractTag(xml: string, tag: string): string | undefined {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i');
  const m = xml.match(re);
  return m ? decodeXmlEntities(m[1]) : undefined;
}

function extractAttr(xml: string, tag: string, attr: string): string | undefined {
  const re = new RegExp(`<${tag}[^>]*\\s${attr}=["']([^"']+)["'][^>]*>`, 'i');
  const m = xml.match(re);
  return m ? decodeXmlEntities(m[1]) : undefined;
}

function parseTorznabAttrs(itemXml: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const tagRe = /<(?:torznab|newznab):attr\s+([^>]+)\/?>/gi;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(itemXml)) !== null) {
    const body = m[1];
    const nameMatch = body.match(/\bname=["']([^"']+)["']/i);
    const valMatch = body.match(/\bvalue=["']([^"']*)["']/i);
    if (nameMatch && valMatch) {
      attrs[nameMatch[1].toLowerCase()] = decodeXmlEntities(valMatch[1]);
    }
  }
  return attrs;
}

function parseRssOrTorznabXml(
  xml: string,
  provider: StoredProvider,
  queryFilter?: string
): TorrentSearchResult[] {
  const items: TorrentSearchResult[] = [];
  const itemRegex = /<item\b[^>]*>([\s\S]*?)<\/item>/gi;
  const tokens = (queryFilter || '')
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);

  let match: RegExpExecArray | null;
  while ((match = itemRegex.exec(xml)) !== null) {
    const block = match[1];
    const title = extractTag(block, 'title');
    if (!title) continue;

    // For static RSS feeds (not search endpoints), filter locally by query words if provided
    if (provider.type === 'rss' && tokens.length > 0) {
      const hay = title.toLowerCase();
      if (!tokens.every((tok) => hay.includes(tok))) continue;
    }

    const attrs = parseTorznabAttrs(block);
    const enclosureUrl = extractAttr(block, 'enclosure', 'url');
    const enclosureLength = Number(extractAttr(block, 'enclosure', 'length') || 0) || undefined;
    const link = extractTag(block, 'link');
    const guid = extractTag(block, 'guid');
    const pubDate = extractTag(block, 'pubDate');
    const category = extractTag(block, 'category');
    const comments = extractTag(block, 'comments');

    let magnetOrUrl = attrs['magneturl'] || '';
    if (!magnetOrUrl && enclosureUrl) magnetOrUrl = enclosureUrl;
    if (!magnetOrUrl && link && (link.startsWith('magnet:') || link.includes('.torrent') || link.includes('download'))) {
      magnetOrUrl = link;
    }
    if (!magnetOrUrl && guid && guid.startsWith('magnet:')) {
      magnetOrUrl = guid;
    }
    if (!magnetOrUrl && attrs['infohash']) {
      magnetOrUrl = `magnet:?xt=urn:btih:${attrs['infohash']}&dn=${encodeURIComponent(title)}`;
    }
    if (!magnetOrUrl && link) {
      magnetOrUrl = link;
    }
    if (!magnetOrUrl) continue;

    const sizeBytes =
      Number(attrs['size'] || extractTag(block, 'size') || enclosureLength || 0) || undefined;
    const parseOptNum = (raw?: string): number | undefined => {
      if (raw === undefined || raw.trim() === '') return undefined;
      const n = Number(raw);
      return Number.isFinite(n) ? n : undefined;
    };
    const seeders = parseOptNum(attrs['seeders']) ?? parseOptNum(extractTag(block, 'nyaa:seeders'));
    const leechers = parseOptNum(attrs['peers']) ?? parseOptNum(attrs['leechers']);

    const epMeta = parseEpisodeMeta(title);

    items.push({
      id: `${provider.id}:${crypto.createHash('sha1').update(magnetOrUrl).digest('hex').slice(0, 12)}`,
      providerId: provider.id,
      providerName: provider.name,
      title,
      magnetOrUrl,
      sizeBytes,
      seeders: Number.isFinite(seeders) ? seeders : undefined,
      leechers: Number.isFinite(leechers) ? leechers : undefined,
      publishedAt: pubDate,
      quality: detectQuality(title),
      audioTag: detectAudioTag(title),
      season: epMeta.season,
      episode: epMeta.episode,
      episodeEnd: epMeta.episodeEnd,
      category,
      infoUrl: comments || (link && !link.startsWith('magnet:') ? link : undefined),
    });

    if (items.length >= 60) break;
  }

  return items;
}

export class ProviderManager {
  private readonly storePath: string;
  private providers: StoredProvider[] = [];
  private searchCache = new Map<string, { expiresAt: number; response: TorrentSearchResponse }>();

  constructor(dataDir: string) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.storePath = path.join(dataDir, 'providers.json');
    this.load();
  }

  private load(): void {
    try {
      if (fs.existsSync(this.storePath)) {
        const loaded = JSON.parse(fs.readFileSync(this.storePath, 'utf-8')) as StoredProvider[];
        if (Array.isArray(loaded)) {
          // Strip legacy removed archive-open provider if present in existing user config
          const cleaned = loaded.filter((p) => p.id !== 'builtin-archive-open' && p.type !== 'archive-open');
          this.providers = cleaned;
          if (cleaned.length !== loaded.length) {
            this.save();
          }
          return;
        }
      }
    } catch {
      // ignore corrupted file
    }
    this.providers = DEFAULT_PROVIDERS.map((p) => ({ ...p }));
    this.save();
  }

  private save(): void {
    this.searchCache.clear();
    fs.writeFileSync(this.storePath, JSON.stringify(this.providers, null, 2), 'utf-8');
  }

  private toPublic(p: StoredProvider): TorrentProvider {
    return {
      id: p.id,
      name: p.name,
      type: p.type,
      enabled: p.enabled,
      builtIn: p.builtIn,
      url: p.url,
      hasApiKey: Boolean(p.apiKey),
      description: p.description,
    };
  }

  listProviders(): TorrentProvider[] {
    return this.providers.map((p) => this.toPublic(p));
  }

  addProvider(input: {
    name: string;
    type: 'torznab' | 'rss';
    url: string;
    apiKey?: string;
    description?: string;
  }): TorrentProvider {
    const name = input.name?.trim();
    const url = input.url?.trim();
    if (!name || name.length < 2) throw new Error('Provider name is required.');
    try {
      const parsed = new URL(url || '');
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error('bad protocol');
      }
    } catch {
      throw new Error('A valid http:// or https:// URL is required.');
    }

    const created: StoredProvider = {
      id: `prov-${crypto.randomBytes(4).toString('hex')}`,
      name: name.slice(0, 60),
      type: input.type === 'torznab' ? 'torznab' : 'rss',
      enabled: true,
      url,
      apiKey: input.apiKey?.trim() || undefined,
      description: input.description?.trim() || (input.type === 'torznab' ? 'Torznab / Jackett / Prowlarr indexer' : 'RSS / Atom torrent feed'),
    };
    this.providers.push(created);
    this.save();
    return this.toPublic(created);
  }

  toggleProvider(id: string, enabled: boolean): TorrentProvider | null {
    const found = this.providers.find((p) => p.id === id);
    if (!found) return null;
    found.enabled = enabled;
    this.save();
    return this.toPublic(found);
  }

  setAllEnabled(enabled: boolean): TorrentProvider[] {
    for (const p of this.providers) {
      p.enabled = enabled;
    }
    this.save();
    return this.listProviders();
  }

  removeProvider(id: string): boolean {
    const target = this.providers.find((p) => p.id === id);
    if (!target || target.builtIn) return false;
    this.providers = this.providers.filter((p) => p.id !== id);
    this.save();
    return true;
  }

  async detectLocalBridgeApps(): Promise<{ prowlarrRunning: boolean; jackettRunning: boolean }> {
    const probe = async (url: string): Promise<boolean> => {
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(1500) });
        return res.status < 500;
      } catch {
        return false;
      }
    };
    const [prowlarrRunning, jackettRunning] = await Promise.all([
      probe('http://127.0.0.1:9696/ping'),
      probe('http://127.0.0.1:9117/UI/Dashboard'),
    ]);
    return { prowlarrRunning, jackettRunning };
  }

  async syncFromProwlarr(
    baseUrl: string,
    apiKey: string
  ): Promise<{ syncedCount: number; providers: TorrentProvider[] }> {
    const cleanBase = baseUrl.trim().replace(/\/+$/, '');
    const cleanKey = apiKey.trim();
    if (!cleanBase || !/^https?:\/\//i.test(cleanBase)) {
      throw new Error('Enter a valid Prowlarr URL (e.g. http://localhost:9696).');
    }
    if (!cleanKey) {
      throw new Error('Enter your Prowlarr API Key (Settings -> General -> Security).');
    }

    const res = await fetch(`${cleanBase}/api/v1/indexer`, {
      headers: { 'X-Api-Key': cleanKey, Accept: 'application/json' },
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) {
      throw new Error(`Prowlarr returned HTTP ${res.status}. Verify the URL and API key.`);
    }

    const indexers = (await res.json()) as Array<{
      id: number;
      name: string;
      enable?: boolean;
      protocol?: string;
    }>;

    const enabledTorrents = indexers.filter(
      (i) => i.enable !== false && (!i.protocol || i.protocol.toLowerCase() === 'torrent')
    );

    let syncedCount = 0;
    for (const idx of enabledTorrents) {
      const id = `prowlarr-${idx.id}`;
      const torznabUrl = `${cleanBase}/${idx.id}/api`;
      const existing = this.providers.find((p) => p.id === id);
      if (existing) {
        existing.name = `${idx.name} (Prowlarr)`;
        existing.url = torznabUrl;
        existing.apiKey = cleanKey;
        existing.enabled = true;
      } else {
        this.providers.push({
          id,
          name: `${idx.name} (Prowlarr)`,
          type: 'torznab',
          enabled: true,
          url: torznabUrl,
          apiKey: cleanKey,
          description: 'Synced from local Prowlarr instance',
        });
      }
      syncedCount++;
    }

    this.save();
    return { syncedCount, providers: this.listProviders() };
  }

  async syncFromJackett(
    baseUrl: string,
    apiKey: string
  ): Promise<{ syncedCount: number; providers: TorrentProvider[] }> {
    const cleanBase = baseUrl.trim().replace(/\/+$/, '');
    const cleanKey = apiKey.trim();
    if (!cleanBase || !/^https?:\/\//i.test(cleanBase)) {
      throw new Error('Enter a valid Jackett URL (e.g. http://localhost:9117).');
    }
    if (!cleanKey) {
      throw new Error('Enter your Jackett API Key (top-right of Jackett dashboard).');
    }

    const url = `${cleanBase}/api/v2.0/indexers/all/results/torznab/api?t=indexers&configured=true&apikey=${encodeURIComponent(cleanKey)}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(10000) });
    if (!res.ok) {
      throw new Error(`Jackett returned HTTP ${res.status}. Verify the URL and API key.`);
    }
    const xml = await res.text();
    const re = /<indexer\s+[^>]*id=["']([^"']+)["'][^>]*>([\s\S]*?)<\/indexer>/gi;
    let m: RegExpExecArray | null;
    let syncedCount = 0;

    while ((m = re.exec(xml)) !== null) {
      const indexerId = m[1];
      const title = extractTag(m[2], 'title') || indexerId;
      const id = `jackett-${indexerId}`;
      const torznabUrl = `${cleanBase}/api/v2.0/indexers/${encodeURIComponent(indexerId)}/results/torznab/api`;
      const existing = this.providers.find((p) => p.id === id);
      if (existing) {
        existing.name = `${title} (Jackett)`;
        existing.url = torznabUrl;
        existing.apiKey = cleanKey;
        existing.enabled = true;
      } else {
        this.providers.push({
          id,
          name: `${title} (Jackett)`,
          type: 'torznab',
          enabled: true,
          url: torznabUrl,
          apiKey: cleanKey,
          description: 'Synced from local Jackett instance',
        });
      }
      syncedCount++;
    }

    this.save();
    return { syncedCount, providers: this.listProviders() };
  }

  async searchAll(query: string, providerIdFilter?: string): Promise<TorrentSearchResponse> {
    const cleanQuery = query.trim();
    const cacheKey = `${cleanQuery.toLowerCase()}|${providerIdFilter || 'all'}`;
    const cached = this.searchCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.response;
    }

    const active = this.providers.filter(
      (p) => p.enabled && (!providerIdFilter || p.id === providerIdFilter)
    );

    const results: TorrentSearchResult[] = [];
    const providerErrors: Array<{ providerId: string; providerName: string; error: string }> = [];

    await Promise.all(
      active.map(async (provider) => {
        try {
          const found = await this.searchSingleProvider(provider, cleanQuery);
          results.push(...found);
        } catch (err) {
          const safeMsg = ((err as Error).message || 'Search failed').replace(
            /apikey=[^&\s]+/gi,
            'apikey=REDACTED'
          );
          providerErrors.push({
            providerId: provider.id,
            providerName: provider.name,
            error: safeMsg,
          });
        }
      })
    );

    // Sort by seeders descending when available
    results.sort((a, b) => (b.seeders ?? -1) - (a.seeders ?? -1));

    const response: TorrentSearchResponse = {
      query: cleanQuery,
      results,
      providerErrors,
    };

    // Cache successful searches for 30s (capped at 40 entries) for instant filter/tab switches
    if (providerErrors.length === 0) {
      if (this.searchCache.size >= 40) {
        const oldest = this.searchCache.keys().next().value;
        if (oldest) this.searchCache.delete(oldest);
      }
      this.searchCache.set(cacheKey, { expiresAt: Date.now() + 30000, response });
    }

    return response;
  }

  private async searchSingleProvider(
    provider: StoredProvider,
    query: string
  ): Promise<TorrentSearchResult[]> {
    if (provider.type === 'torznab') {
      if (!provider.url) throw new Error('Missing Torznab URL');
      const u = new URL(provider.url);
      if (!u.searchParams.has('t')) u.searchParams.set('t', 'search');
      if (query) u.searchParams.set('q', query);
      if (provider.apiKey && !u.searchParams.has('apikey')) {
        u.searchParams.set('apikey', provider.apiKey);
      }
      const res = await fetch(u.toString(), {
        headers: { 'User-Agent': 'WLauncher/0.2' },
        signal: AbortSignal.timeout(12000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} from Torznab endpoint`);
      const xml = await res.text();
      return parseRssOrTorznabXml(xml, provider);
    }

    if (provider.type === 'rss') {
      if (!provider.url) throw new Error('Missing RSS URL');
      // Support optional {query} template placeholder in RSS URLs
      const targetUrl = provider.url.includes('{query}')
        ? provider.url.replace(/\{query\}/g, encodeURIComponent(query))
        : provider.url;
      const res = await fetch(targetUrl, {
        headers: { 'User-Agent': 'WLauncher/0.2' },
        signal: AbortSignal.timeout(12000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} from RSS feed`);
      const xml = await res.text();
      const applyLocalFilter = !provider.url.includes('{query}') ? query : undefined;
      return parseRssOrTorznabXml(xml, provider, applyLocalFilter);
    }

    return [];
  }
}
