import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  CheckSquare,
  Download,
  ExternalLink,
  Film,
  ListPlus,
  Loader2,
  Magnet,
  Play,
  Plus,
  Power,
  RefreshCw,
  Rss,
  Search,
  Server,
  Square,
  Subtitles,
  Trash2,
  Upload,
  Users,
} from 'lucide-react';
import {
  formatSeasonEpisode,
  parseEpisodeMeta,
  type MediaItem,
  type ProwlarrCatalogEntry,
  type ProwlarrStatus,
  type TorrentInfo,
  type TorrentProvider,
  type TorrentSearchResponse,
  type TorrentSearchResult,
} from '@wlauncher/shared';
import { getApiBaseUrl } from '../lib/socket';

function formatBytes(bytes?: number): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val.toFixed(idx >= 2 ? 1 : 0)} ${units[idx]}`;
}

type SubTab = 'browser' | 'active' | 'sources';

interface TorrentsPanelProps {
  serverUrl: string;
  isLocalHost: boolean;
  userName: string;
  currentMediaId?: string | null;
  contextTitle?: string | null;
  contextSeason?: number | null;
  contextEpisode?: number | null;
  contextAudioFilter?: 'all' | 'sub' | 'dub' | 'tagalog' | 'dual' | null;
  onClearContextTitle?: () => void;
  onPlayMediaInRoom: (media: MediaItem) => void;
  onAddMediaToQueue: (media: MediaItem) => void;
}

export function TorrentsPanel({
  serverUrl,
  isLocalHost,
  userName,
  currentMediaId,
  contextTitle,
  contextSeason,
  contextEpisode,
  contextAudioFilter,
  onClearContextTitle,
  onPlayMediaInRoom,
  onAddMediaToQueue,
}: TorrentsPanelProps) {
  const [subTab, setSubTab] = useState<SubTab>(isLocalHost ? 'browser' : 'active');

  // Active streamer state
  const [torrents, setTorrents] = useState<TorrentInfo[]>([]);
  const [magnetInput, setMagnetInput] = useState('');
  const [adding, setAdding] = useState(false);
  const [busyFileKey, setBusyFileKey] = useState<string | null>(null);
  const [queueingAllHash, setQueueingAllHash] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Providers state
  const [providers, setProviders] = useState<TorrentProvider[]>([]);
  const [newProvName, setNewProvName] = useState('');
  const [newProvType, setNewProvType] = useState<'torznab' | 'rss'>('torznab');
  const [newProvUrl, setNewProvUrl] = useState('');
  const [newProvKey, setNewProvKey] = useState('');
  const [savingProv, setSavingProv] = useState(false);

  // Prowlarr / Jackett bridge sync state
  const [bridgeStatus, setBridgeStatus] = useState<{ prowlarrRunning: boolean; jackettRunning: boolean }>({
    prowlarrRunning: false,
    jackettRunning: false,
  });
  const [bridgeApp, setBridgeApp] = useState<'prowlarr' | 'jackett'>('prowlarr');
  const [bridgeUrl, setBridgeUrl] = useState('http://localhost:9696');
  const [bridgeKey, setBridgeKey] = useState('');
  const [syncingBridge, setSyncingBridge] = useState(false);

  // Built-in Prowlarr Auto-Downloader & In-App Source Store state
  const [prowlarrStatus, setProwlarrStatus] = useState<ProwlarrStatus | null>(null);
  const [prowlarrCatalog, setProwlarrCatalog] = useState<ProwlarrCatalogEntry[]>([]);
  const [prowlarrCatalogTotal, setProwlarrCatalogTotal] = useState(0);
  const [prowlarrQuery, setProwlarrQuery] = useState('');
  const [prowlarrPrivacy, setProwlarrPrivacy] = useState<'public' | 'all' | 'semi-private' | 'private'>('public');
  const [loadingCatalog, setLoadingCatalog] = useState(false);
  const [busyIndexerDef, setBusyIndexerDef] = useState<string | null>(null);
  const [autoSyncingProwlarr, setAutoSyncingProwlarr] = useState(false);
  const [showManualBridge, setShowManualBridge] = useState(false);

  // Torrent browser search state
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedProviderFilter, setSelectedProviderFilter] = useState<string>('all');
  const [qualityFilter, setQualityFilter] = useState<string>('All');
  const [audioFilter, setAudioFilter] = useState<'all' | 'sub' | 'dub' | 'tagalog' | 'dual'>('all');
  const [seasonFilter, setSeasonFilter] = useState<string>('all');
  const [episodeFilter, setEpisodeFilter] = useState<string>('');
  const [activeTorrentSeasonMap, setActiveTorrentSeasonMap] = useState<Record<string, string>>({});
  const [searching, setSearching] = useState(false);
  const [searchResults, setSearchResults] = useState<TorrentSearchResult[]>([]);
  const [providerErrors, setProviderErrors] = useState<TorrentSearchResponse['providerErrors']>([]);
  const [selectedResultIds, setSelectedResultIds] = useState<Record<string, boolean>>({});
  const [busyResultId, setBusyResultId] = useState<string | null>(null);
  const [batchAdding, setBatchAdding] = useState(false);
  const searchSeqRef = useRef(0);
  const initialSearchDoneRef = useRef(false);

  const base = getApiBaseUrl(serverUrl);

  const fetchTorrents = async () => {
    try {
      const res = await fetch(`${base}/api/torrents`);
      if (res.ok) setTorrents(await res.json());
    } catch {
      // ignore transient poll errors
    }
  };

  const fetchProviders = async () => {
    try {
      const [provRes, bridgeRes] = await Promise.all([
        fetch(`${base}/api/providers`),
        fetch(`${base}/api/providers/bridge-status`),
      ]);
      if (provRes.ok) setProviders(await provRes.json());
      if (bridgeRes.ok) setBridgeStatus(await bridgeRes.json());
    } catch {
      // ignore
    }
  };

  const fetchProwlarrStatus = async () => {
    if (!isLocalHost) return;
    try {
      const res = await fetch(`${base}/api/prowlarr/status`, { cache: 'no-store' });
      if (res.ok) {
        const data: ProwlarrStatus = await res.json();
        setProwlarrStatus(data);
      }
    } catch {
      // ignore
    }
  };

  const fetchProwlarrCatalog = async (q = prowlarrQuery, privacy = prowlarrPrivacy) => {
    if (!isLocalHost) return;
    setLoadingCatalog(true);
    try {
      const qs = new URLSearchParams({ privacy });
      if (q.trim()) qs.set('q', q.trim());
      const res = await fetch(`${base}/api/prowlarr/catalog?${qs.toString()}`, { cache: 'no-store' });
      if (res.ok) {
        const data = (await res.json()) as {
          items: ProwlarrCatalogEntry[];
          installedCount: number;
          totalCount: number;
        };
        setProwlarrCatalog(data.items ?? []);
        setProwlarrCatalogTotal(data.totalCount ?? 0);
      }
    } catch {
      // ignore
    } finally {
      setLoadingCatalog(false);
    }
  };

  const handleInstallProwlarrApp = async () => {
    setError(null);
    try {
      const res = await fetch(`${base}/api/prowlarr/install`, { method: 'POST' });
      if (res.ok) {
        setProwlarrStatus(await res.json());
      }
    } catch {
      setError('Could not start automatic Prowlarr download.');
    }
  };

  const handleAutoSyncProwlarr = async () => {
    setAutoSyncingProwlarr(true);
    setError(null);
    try {
      const res = await fetch(`${base}/api/prowlarr/sync`, { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || 'Could not sync Prowlarr sources.');
        return;
      }
      if (Array.isArray(data.providers)) setProviders(data.providers);
      flashStatus(`Synced ${data.syncedCount ?? 0} Prowlarr source(s) into WLauncher!`);
    } catch {
      setError('Could not reach local Prowlarr engine.');
    } finally {
      setAutoSyncingProwlarr(false);
    }
  };

  const handleInstallProwlarrIndexer = async (entry: ProwlarrCatalogEntry) => {
    setBusyIndexerDef(entry.definitionName);
    setError(null);
    try {
      const res = await fetch(`${base}/api/prowlarr/install-indexer`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ definitionName: entry.definitionName }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || `Failed to install ${entry.name}.`);
        return;
      }
      if (Array.isArray(data.providers)) setProviders(data.providers);
      flashStatus(`Installed & activated "${entry.name}" from Prowlarr!`);
      await Promise.all([fetchProwlarrStatus(), fetchProwlarrCatalog(prowlarrQuery, prowlarrPrivacy)]);
    } catch {
      setError(`Could not install ${entry.name}.`);
    } finally {
      setBusyIndexerDef(null);
    }
  };

  const handleRemoveProwlarrIndexer = async (entry: ProwlarrCatalogEntry) => {
    if (!entry.installedId) return;
    setBusyIndexerDef(entry.definitionName);
    setError(null);
    try {
      const res = await fetch(`${base}/api/prowlarr/indexer/${entry.installedId}`, { method: 'DELETE' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || `Failed to remove ${entry.name}.`);
        return;
      }
      if (Array.isArray(data.providers)) setProviders(data.providers);
      flashStatus(`Removed "${entry.name}" from Prowlarr.`);
      await Promise.all([fetchProwlarrStatus(), fetchProwlarrCatalog(prowlarrQuery, prowlarrPrivacy)]);
    } catch {
      setError(`Could not remove ${entry.name}.`);
    } finally {
      setBusyIndexerDef(null);
    }
  };

  const handleSyncBridge = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!bridgeKey.trim()) return;
    setSyncingBridge(true);
    setError(null);
    try {
      const res = await fetch(`${base}/api/providers/sync-bridge`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          app: bridgeApp,
          url: bridgeUrl.trim(),
          apiKey: bridgeKey.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || `Failed to sync from ${bridgeApp}.`);
        return;
      }
      setProviders(data.providers ?? []);
      flashStatus(
        `Synced & activated ${data.syncedCount} indexer(s) from ${bridgeApp === 'prowlarr' ? 'Prowlarr' : 'Jackett'}!`
      );
    } catch {
      setError(`Could not reach ${bridgeApp}. Make sure it is running locally.`);
    } finally {
      setSyncingBridge(false);
    }
  };

  const runSearch = async (q: string, provId = selectedProviderFilter) => {
    if (!isLocalHost) {
      setSearchResults([]);
      setProviderErrors([]);
      return;
    }
    const seq = ++searchSeqRef.current;
    setSearching(true);
    setError(null);
    setSelectedResultIds({});
    try {
      const qs = new URLSearchParams();
      if (q.trim()) qs.set('q', q.trim());
      if (provId && provId !== 'all') qs.set('providerId', provId);
      const res = await fetch(`${base}/api/torrents/search?${qs.toString()}`);
      const data = (await res.json().catch(() => ({}))) as Partial<TorrentSearchResponse> & { error?: string };
      if (seq !== searchSeqRef.current) return;
      if (!res.ok) {
        setError(data.error || 'Failed to search torrent providers.');
        setSearchResults([]);
        setProviderErrors([]);
        return;
      }
      setSearchResults(data.results ?? []);
      setProviderErrors(data.providerErrors ?? []);
    } catch {
      if (seq !== searchSeqRef.current) return;
      setError('Failed to search torrent providers.');
    } finally {
      if (seq === searchSeqRef.current) {
        setSearching(false);
      }
    }
  };

  useEffect(() => {
    void fetchProviders();
    void fetchTorrents();
    if (isLocalHost) {
      void fetchProwlarrStatus();
    }
  }, [serverUrl, isLocalHost]);

  // Poll Prowlarr status while downloading / extracting / starting
  useEffect(() => {
    if (!isLocalHost || subTab !== 'sources') return;
    void fetchProwlarrStatus();
    if (
      prowlarrStatus &&
      (prowlarrStatus.state === 'downloading' ||
        prowlarrStatus.state === 'extracting' ||
        prowlarrStatus.state === 'starting')
    ) {
      const timer = window.setInterval(() => void fetchProwlarrStatus(), 1500);
      return () => window.clearInterval(timer);
    }
  }, [isLocalHost, subTab, prowlarrStatus?.state]);

  // Load Prowlarr source catalog whenever Sources tab is open and Prowlarr is ready
  useEffect(() => {
    if (!isLocalHost || subTab !== 'sources' || prowlarrStatus?.state !== 'ready') return;
    const t = window.setTimeout(() => {
      void fetchProwlarrCatalog(prowlarrQuery, prowlarrPrivacy);
    }, 180);
    return () => window.clearTimeout(t);
  }, [isLocalHost, subTab, prowlarrStatus?.state, prowlarrQuery, prowlarrPrivacy]);

  // Reset provider dropdown if the selected provider gets disabled or deleted
  useEffect(() => {
    if (
      selectedProviderFilter !== 'all' &&
      providers.length > 0 &&
      !providers.some((p) => p.id === selectedProviderFilter && p.enabled)
    ) {
      setSelectedProviderFilter('all');
    }
  }, [providers, selectedProviderFilter]);

  // Performance: only poll torrent progress when viewing Active Streamer or when a torrent is actively downloading
  const hasActiveDownloads = torrents.some((t) => t.progress < 1 && !t.paused);
  useEffect(() => {
    if (subTab !== 'active' && !hasActiveDownloads) return;
    const interval = window.setInterval(() => void fetchTorrents(), 2500);
    return () => window.clearInterval(interval);
  }, [serverUrl, subTab, hasActiveDownloads]);

  // Auto-populate and search when user jumps here from Discover / Watchlist / Player
  useEffect(() => {
    const hasContext = Boolean(
      (contextTitle && contextTitle.trim()) ||
        contextSeason ||
        contextEpisode ||
        (contextAudioFilter && contextAudioFilter !== 'all')
    );
    if (hasContext) {
      initialSearchDoneRef.current = true;
      const nextAudio = contextAudioFilter ?? 'all';
      const baseTitle = (contextTitle ?? '').trim();
      const dubSuffix =
        baseTitle && nextAudio === 'tagalog'
          ? ' Tagalog'
          : baseTitle && nextAudio === 'dub'
            ? ' Dub'
            : '';
      const seSuffix =
        contextSeason && contextEpisode
          ? ` S${String(contextSeason).padStart(2, '0')}E${String(contextEpisode).padStart(2, '0')}`
          : contextSeason
            ? ` S${String(contextSeason).padStart(2, '0')}`
            : '';
      const fullQuery = `${baseTitle}${seSuffix}${dubSuffix}`.trim();
      setSearchQuery(fullQuery);
      setAudioFilter(nextAudio);
      setSeasonFilter(contextSeason ? String(contextSeason) : 'all');
      setEpisodeFilter(contextEpisode ? String(contextEpisode) : '');
      setSubTab(isLocalHost ? 'browser' : 'active');
      if (isLocalHost) {
        void runSearch(fullQuery, selectedProviderFilter);
      }
      onClearContextTitle?.();
    } else if (!initialSearchDoneRef.current && isLocalHost) {
      initialSearchDoneRef.current = true;
      void runSearch('', 'all');
    }
  }, [contextTitle, contextSeason, contextEpisode, contextAudioFilter, isLocalHost]);

  // Parse season/episode metadata for every search result
  const enrichedResults = useMemo(() => {
    return searchResults.map((r) => {
      const parsed = parseEpisodeMeta(r.title);
      return {
        ...r,
        season: r.season ?? parsed.season,
        episode: r.episode ?? parsed.episode,
        episodeEnd: r.episodeEnd ?? parsed.episodeEnd,
        isBatch: parsed.isBatch,
        seBadge: formatSeasonEpisode({
          season: r.season ?? parsed.season,
          episode: r.episode ?? parsed.episode,
          episodeEnd: r.episodeEnd ?? parsed.episodeEnd,
          isBatch: parsed.isBatch,
        }),
      };
    });
  }, [searchResults]);

  // Extract sorted unique seasons & episodes present in current search results
  const availableSeasons = useMemo(() => {
    const set = new Set<number>();
    enrichedResults.forEach((r) => {
      if (r.season !== undefined) set.add(r.season);
    });
    return Array.from(set).sort((a, b) => a - b);
  }, [enrichedResults]);

  const availableEpisodes = useMemo(() => {
    const set = new Set<number>();
    const targetSeason = seasonFilter !== 'all' ? Number(seasonFilter) : null;
    enrichedResults.forEach((r) => {
      if (targetSeason !== null && r.season !== undefined && r.season !== targetSeason) return;
      if (r.episode !== undefined) {
        if (r.episodeEnd !== undefined && r.episodeEnd - r.episode <= 30) {
          for (let e = r.episode; e <= r.episodeEnd; e++) set.add(e);
        } else {
          set.add(r.episode);
        }
      }
    });
    return Array.from(set).sort((a, b) => a - b);
  }, [enrichedResults, seasonFilter]);

  const filteredResults = useMemo(() => {
    const targetSeason = seasonFilter !== 'all' ? Number(seasonFilter) : null;
    const targetEp = episodeFilter.trim() && /^\d+$/.test(episodeFilter.trim()) ? Number(episodeFilter.trim()) : null;

    return enrichedResults.filter((r) => {
      if (qualityFilter !== 'All' && r.quality !== qualityFilter) return false;
      if (audioFilter === 'sub' && !(r.audioTag === 'sub' || r.audioTag === 'dual')) return false;
      if (audioFilter === 'dub' && !(r.audioTag === 'dub' || r.audioTag === 'dual')) return false;
      if (audioFilter === 'tagalog' && r.audioTag !== 'tagalog') return false;
      if (audioFilter === 'dual' && r.audioTag !== 'dual') return false;
      if (targetSeason !== null) {
        if (r.season !== targetSeason) return false;
      }
      if (targetEp !== null) {
        if (r.episode === undefined) return false;
        if (r.episodeEnd !== undefined) {
          if (targetEp < r.episode || targetEp > r.episodeEnd) return false;
        } else if (r.episode !== targetEp) {
          return false;
        }
      }
      return true;
    });
  }, [enrichedResults, qualityFilter, audioFilter, seasonFilter, episodeFilter]);

  const handleSearchWithSeasonEp = (seasonVal = seasonFilter, epVal = episodeFilter) => {
    const baseClean = searchQuery
      .replace(/\bS\d{1,2}\s*E\d{1,4}\b/gi, '')
      .replace(/\bS\d{1,2}\b/gi, '')
      .replace(/\bSeason\s*\d{1,2}\b/gi, '')
      .replace(/\b(?:EP|Episode)\s*\d{1,4}\b/gi, '')
      .replace(/\s+/g, ' ')
      .trim();
    const sNum = seasonVal !== 'all' && /^\d+$/.test(seasonVal) ? Number(seasonVal) : null;
    const eNum = epVal.trim() && /^\d+$/.test(epVal.trim()) ? Number(epVal.trim()) : null;

    let tag = '';
    if (sNum !== null && eNum !== null) {
      tag = `S${String(sNum).padStart(2, '0')}E${String(eNum).padStart(2, '0')}`;
    } else if (sNum !== null) {
      tag = `S${String(sNum).padStart(2, '0')}`;
    } else if (eNum !== null) {
      tag = `E${String(eNum).padStart(2, '0')}`;
    }
    const nextQ = `${baseClean} ${tag}`.trim();
    if (!nextQ) return;
    setSearchQuery(nextQ);
    void runSearch(nextQ, selectedProviderFilter);
  };

  const selectedResults = useMemo(
    () => filteredResults.filter((r) => selectedResultIds[r.id]),
    [filteredResults, selectedResultIds]
  );

  const activeProviderCount = providers.filter((p) => p.enabled).length;

  const flashStatus = (msg: string) => {
    setStatusMessage(msg);
    setTimeout(() => setStatusMessage((cur) => (cur === msg ? null : cur)), 4000);
  };

  const handleAddMagnet = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!magnetInput.trim()) return;
    setAdding(true);
    setError(null);
    try {
      const res = await fetch(`${base}/api/torrents/add`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ magnet: magnetInput.trim() }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Failed to add magnet link.');
      } else {
        setMagnetInput('');
        flashStatus(`Added "${data.name}" to Active Streamer!`);
        void fetchTorrents();
      }
    } catch {
      setError('Failed to connect to localhost torrent engine.');
    } finally {
      setAdding(false);
    }
  };

  const handleUploadTorrentFile = async (file: File) => {
    setAdding(true);
    setError(null);
    try {
      const form = new FormData();
      form.append('file', file);
      const res = await fetch(`${base}/api/torrents/add`, { method: 'POST', body: form });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) setError(data.error || 'Failed to add .torrent file.');
      else {
        flashStatus(`Added "${data.name}"!`);
        void fetchTorrents();
      }
    } catch {
      setError('Failed to upload .torrent file to host server.');
    } finally {
      setAdding(false);
    }
  };

  const handleAddSingleFromBrowser = async (item: TorrentSearchResult, autoStream: boolean) => {
    if (!isLocalHost) {
      setError('Only the localhost host can activate/add torrents.');
      return;
    }
    setBusyResultId(item.id);
    setError(null);
    try {
      const res = await fetch(`${base}/api/torrents/add`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ magnet: item.magnetOrUrl }),
      });
      const torrent: TorrentInfo = await res.json();
      if (!res.ok) {
        setError((torrent as unknown as { error?: string }).error || 'Could not add torrent.');
        return;
      }
      await fetchTorrents();

      if (autoStream) {
        const videoFiles = torrent.files.filter((f) => f.isVideo);
        if (videoFiles.length === 1) {
          await handleStreamFile(torrent.infoHash, videoFiles[0].index, 'play');
          return;
        }
        if (videoFiles.length > 1) {
          flashStatus(
            `Loaded ${videoFiles.length} episodes from "${torrent.name}" — pick any Season & Episode below!`
          );
          setSubTab('active');
          return;
        }
        flashStatus(`Added "${torrent.name}" — open Active Streamer once peers return the episode list.`);
        setSubTab('active');
      } else {
        flashStatus(`Activated "${torrent.name}" in Active Streamer!`);
      }
    } catch {
      setError('Failed to add torrent from browser.');
    } finally {
      setBusyResultId(null);
    }
  };

  const handleBatchAdd = async (targets: TorrentSearchResult[]) => {
    if (!isLocalHost || targets.length === 0) return;
    setBatchAdding(true);
    setError(null);
    try {
      const res = await fetch(`${base}/api/torrents/add-batch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sources: targets.map((t) => t.magnetOrUrl) }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Batch add failed.');
        return;
      }
      setSelectedResultIds({});
      await fetchTorrents();
      flashStatus(
        `Activated ${data.added?.length ?? 0} torrent(s) in Active Streamer${
          data.failed?.length ? ` (${data.failed.length} failed)` : ''
        }.`
      );
      setSubTab('active');
    } catch {
      setError('Failed to batch-add torrents.');
    } finally {
      setBatchAdding(false);
    }
  };

  const handleStreamFile = async (infoHash: string, fileIndex: number, mode: 'play' | 'queue') => {
    const key = `${infoHash}:${fileIndex}`;
    setBusyFileKey(key);
    try {
      const res = await fetch(`${base}/api/torrents/${infoHash}/media`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileIndex, addedBy: userName }),
      });
      const media = await res.json();
      if (!res.ok) {
        setError(media.error || 'Failed to prepare torrent stream.');
        return;
      }
      if (mode === 'play') onPlayMediaInRoom(media);
      else {
        onAddMediaToQueue(media);
        flashStatus(`Added "${media.title}" to Room Queue.`);
      }
    } finally {
      setBusyFileKey(null);
    }
  };

  const handleRemoveTorrent = async (infoHash: string, deleteFiles: boolean) => {
    try {
      const res = await fetch(`${base}/api/torrents/${infoHash}?deleteFiles=${deleteFiles ? '1' : '0'}`, {
        method: 'DELETE',
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(data.error || 'Could not remove torrent.');
      }
    } catch {
      setError('Could not reach host server to remove torrent.');
    }
    void fetchTorrents();
  };

  const handleToggleProvider = async (id: string, enabled: boolean) => {
    try {
      const res = await fetch(`${base}/api/providers/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(data.error || 'Could not toggle provider.');
      }
    } catch {
      setError('Could not reach host server.');
    }
    void fetchProviders();
  };

  const handleToggleAllProviders = async (enabled: boolean) => {
    try {
      const res = await fetch(`${base}/api/providers/toggle-all`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(data.error || 'Could not update providers.');
      }
    } catch {
      setError('Could not reach host server.');
    }
    void fetchProviders();
  };

  const handleAddProvider = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newProvName.trim() || !newProvUrl.trim()) return;
    setSavingProv(true);
    setError(null);
    try {
      const res = await fetch(`${base}/api/providers`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: newProvName.trim(),
          type: newProvType,
          url: newProvUrl.trim(),
          apiKey: newProvKey.trim() || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || 'Failed to add provider.');
        return;
      }
      setNewProvName('');
      setNewProvUrl('');
      setNewProvKey('');
      flashStatus(`Activated source "${data.name}"!`);
      void fetchProviders();
    } catch {
      setError('Could not reach host server to add provider.');
    } finally {
      setSavingProv(false);
    }
  };

  const handleDeleteProvider = async (id: string) => {
    try {
      const res = await fetch(`${base}/api/providers/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(data.error || 'Could not delete provider.');
      }
    } catch {
      setError('Could not reach host server.');
    }
    void fetchProviders();
  };

  return (
    <div className="h-full w-full overflow-y-auto wl-bg-ambient p-4 lg:p-6 space-y-5 wl-animate-page">
      {/* Header + Sub-Tab Navigation */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-white flex items-center gap-2">
            <Magnet className="w-5 h-5 wl-accent-text" />
            Torrent Browser &amp; Magnet Streamer
          </h2>
          <p className="text-xs text-slate-400">
            Browse activated torrent sources, batch-add torrents, and stream sequentially to your room
          </p>
        </div>

        <div className="flex items-center gap-1 wl-bg-panel p-1 rounded-xl border self-start">
          <button
            type="button"
            onClick={() => setSubTab('browser')}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer ${
              subTab === 'browser' ? 'wl-btn-accent' : 'text-slate-400 hover:bg-white/5 hover:text-white'
            }`}
          >
            <Search className="w-3.5 h-3.5" />
            Torrent Browser
          </button>
          <button
            type="button"
            onClick={() => setSubTab('active')}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer ${
              subTab === 'active' ? 'wl-btn-accent' : 'text-slate-400 hover:bg-white/5 hover:text-white'
            }`}
          >
            <Download className="w-3.5 h-3.5" />
            Active Streamer
            {torrents.length > 0 && (
              <span className="px-1.5 py-0.2 rounded-full bg-black/25 text-current text-[10px]">
                {torrents.length}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setSubTab('sources')}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer ${
              subTab === 'sources' ? 'wl-btn-accent' : 'text-slate-400 hover:bg-white/5 hover:text-white'
            }`}
          >
            <Server className="w-3.5 h-3.5" />
            Sources ({activeProviderCount})
          </button>
        </div>
      </div>

      {/* Feedback Banners */}
      {statusMessage && (
        <div className="px-3.5 py-2 rounded-xl bg-emerald-500/15 border border-emerald-500/35 text-xs text-emerald-200 flex items-center gap-2">
          <Check className="w-4 h-4 shrink-0" />
          {statusMessage}
        </div>
      )}
      {error && (
        <div className="px-3.5 py-2 rounded-xl bg-rose-500/15 border border-rose-500/35 text-xs text-rose-200">
          {error}
        </div>
      )}

      {/* ==================== TAB 1: TORRENT BROWSER ==================== */}
      {subTab === 'browser' && (
        <div className="space-y-4 wl-animate-page">
          {/* Search & Filters Bar */}
          <div className="p-4 rounded-2xl wl-bg-panel border space-y-3 shadow-lg">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void runSearch(searchQuery, selectedProviderFilter);
              }}
              className="flex flex-col sm:flex-row gap-2"
            >
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search torrents across activated sources (e.g. Anime Title 1080p, Tagalog Dub)..."
                  className="w-full wl-bg-input border focus:border-white/30 rounded-xl pl-9 pr-3 py-2.5 text-xs text-white outline-none transition"
                />
              </div>

              <select
                value={selectedProviderFilter}
                onChange={(e) => {
                  setSelectedProviderFilter(e.target.value);
                  void runSearch(searchQuery, e.target.value);
                }}
                className="wl-bg-input border rounded-xl px-3 py-2.5 text-xs text-slate-200 outline-none cursor-pointer"
              >
                <option value="all" className="bg-[#111113]">All Active Sources ({activeProviderCount})</option>
                {providers
                  .filter((p) => p.enabled)
                  .map((p) => (
                    <option key={p.id} value={p.id} className="bg-[#111113]">
                      {p.name}
                    </option>
                  ))}
              </select>

              <button
                type="submit"
                disabled={searching}
                className="px-4 py-2.5 rounded-xl wl-btn-accent text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer shrink-0"
              >
                {searching ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
                Search
              </button>
            </form>

            {/* Season & Episode Picker Row */}
            <div className="flex items-center gap-2 flex-wrap pt-1 border-t border-white/5">
              <span className="text-[11px] font-semibold text-zinc-400">Season &amp; Ep:</span>
              <select
                value={seasonFilter}
                onChange={(e) => setSeasonFilter(e.target.value)}
                className="wl-bg-input border rounded-lg px-2.5 py-1 text-[11px] text-zinc-100 outline-none cursor-pointer"
                title="Filter or search by Season"
              >
                <option value="all" className="bg-[#111113]">All Seasons</option>
                {Array.from(new Set([...availableSeasons, 1, 2, 3, 4, 5, 6]))
                  .sort((a, b) => a - b)
                  .map((s) => (
                    <option key={s} value={String(s)} className="bg-[#111113]">
                      Season {s} {availableSeasons.includes(s) ? '✓' : ''}
                    </option>
                  ))}
              </select>

              <div className="flex items-center wl-bg-input border rounded-lg overflow-hidden px-1 gap-0.5">
                <span className="text-[10px] font-semibold text-zinc-400 px-1">EP</span>
                <button
                  type="button"
                  onClick={() => {
                    const cur = Number(episodeFilter) || 1;
                    setEpisodeFilter(String(Math.max(1, cur - 1)));
                  }}
                  className="w-5 h-5 rounded bg-white/8 hover:bg-white/15 text-zinc-200 text-[11px] font-bold flex items-center justify-center cursor-pointer"
                  aria-label="Previous episode"
                >
                  −
                </button>
                <input
                  type="number"
                  min={1}
                  max={2000}
                  value={episodeFilter}
                  onChange={(e) => setEpisodeFilter(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleSearchWithSeasonEp();
                    }
                  }}
                  placeholder="Any"
                  className="w-10 bg-transparent py-1 text-center text-[11px] text-white outline-none font-mono"
                />
                <button
                  type="button"
                  onClick={() => {
                    const cur = Number(episodeFilter) || 0;
                    setEpisodeFilter(String(Math.min(2000, cur + 1)));
                  }}
                  className="w-5 h-5 rounded bg-white/8 hover:bg-white/15 text-zinc-200 text-[11px] font-bold flex items-center justify-center cursor-pointer"
                  aria-label="Next episode"
                >
                  +
                </button>
              </div>

              {(seasonFilter !== 'all' || episodeFilter.trim() !== '') && (
                <>
                  <button
                    type="button"
                    onClick={() => handleSearchWithSeasonEp()}
                    className="px-2.5 py-1 rounded-lg wl-btn-accent text-[11px] font-semibold cursor-pointer flex items-center gap-1"
                    title="Query torrent sources directly for this Season & Episode"
                  >
                    <Search className="w-3 h-3" />
                    Search{' '}
                    {seasonFilter !== 'all' ? `S${String(Number(seasonFilter)).padStart(2, '0')}` : ''}
                    {episodeFilter.trim() ? `E${String(Number(episodeFilter)).padStart(2, '0')}` : ''}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setSeasonFilter('all');
                      setEpisodeFilter('');
                    }}
                    className="px-2 py-1 rounded-lg bg-white/5 hover:bg-white/10 text-[11px] text-zinc-300 cursor-pointer"
                  >
                    Reset
                  </button>
                </>
              )}

              {/* Quick clickable episode pills extracted from current results (compact horizontal strip) */}
              {availableEpisodes.length > 0 && (
                <div className="flex items-center gap-1 overflow-x-auto max-w-full pb-0.5 flex-1 min-w-0">
                  <button
                    type="button"
                    onClick={() => setEpisodeFilter('')}
                    className={`px-2 py-0.5 rounded-md text-[10px] font-semibold border transition cursor-pointer shrink-0 ${
                      episodeFilter === ''
                        ? 'wl-btn-accent border-transparent'
                        : 'bg-white/5 border-white/10 text-zinc-300 hover:bg-white/10 hover:text-white'
                    }`}
                  >
                    All ({availableEpisodes.length} eps)
                  </button>
                  {availableEpisodes.slice(0, 30).map((ep) => {
                    const active = episodeFilter === String(ep);
                    return (
                      <button
                        key={ep}
                        type="button"
                        onClick={() => setEpisodeFilter(active ? '' : String(ep))}
                        className={`px-2 py-0.5 rounded-md text-[10px] font-mono font-semibold border transition cursor-pointer shrink-0 ${
                          active
                            ? 'wl-btn-accent border-transparent'
                            : 'bg-white/5 border-white/10 text-zinc-300 hover:bg-white/15 hover:text-white'
                        }`}
                      >
                        EP {String(ep).padStart(2, '0')}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Quality + English Sub / Eng Dub / Tagalog Dub / Dual Filters + Multi-Select Batch Controls */}
            <div className="flex items-center justify-between gap-2 flex-wrap pt-1 border-t border-white/5">
              <div className="flex items-center gap-1.5 flex-wrap">
                {['All', '4K', '1080p', '720p', 'Batch'].map((q) => (
                  <button
                    key={q}
                    type="button"
                    onClick={() => setQualityFilter(q)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-medium border transition cursor-pointer ${
                      qualityFilter === q
                        ? 'wl-pill-active'
                        : 'wl-bg-input text-zinc-400 hover:bg-white/5 hover:text-white'
                    }`}
                  >
                    {q}
                  </button>
                ))}

                <div className="w-px h-4 bg-white/15 mx-0.5" />

                {[
                  { id: 'all', label: 'All Audio' },
                  { id: 'sub', label: 'Eng Sub' },
                  { id: 'dub', label: 'Eng Dub' },
                  { id: 'tagalog', label: 'Tagalog Dub' },
                  { id: 'dual', label: 'Dual (Sub+Dub)' },
                ].map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setAudioFilter(opt.id as 'all' | 'sub' | 'dub' | 'tagalog' | 'dual')}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition cursor-pointer ${
                      audioFilter === opt.id
                        ? 'wl-btn-accent border-transparent'
                        : 'wl-bg-input text-zinc-300 hover:bg-white/5 hover:text-white'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}

                {audioFilter !== 'all' && searchQuery.trim() && (
                  <button
                    type="button"
                    onClick={() => {
                      const suffix =
                        audioFilter === 'dual'
                          ? 'Dual Audio'
                          : audioFilter === 'tagalog'
                            ? 'Tagalog Dub'
                            : audioFilter === 'dub'
                              ? 'Dub'
                              : 'Sub';
                      const baseQ = searchQuery
                        .replace(/\b(dual audio|tagalog dub|filipino dub|tagalog|english dub|english sub|dub|sub)\b/gi, '')
                        .replace(/\s+/g, ' ')
                        .trim();
                      const nextQ = `${baseQ} ${suffix}`.trim();
                      setSearchQuery(nextQ);
                      void runSearch(nextQ, selectedProviderFilter);
                    }}
                    className="px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-[10px] font-semibold text-zinc-100 transition cursor-pointer"
                    title="Re-run search appending Dub/Sub/Tagalog Dub/Dual Audio keyword"
                  >
                    + Re-search with{' '}
                    {audioFilter === 'dual'
                      ? 'Dual Audio'
                      : audioFilter === 'tagalog'
                        ? 'Tagalog Dub'
                        : audioFilter === 'dub'
                          ? 'Dub'
                          : 'Sub'}
                  </button>
                )}

                {contextTitle && onClearContextTitle && (
                  <button
                    type="button"
                    onClick={onClearContextTitle}
                    className="text-[11px] text-zinc-300 hover:text-white px-2 py-1 cursor-pointer"
                  >
                    Clear &ldquo;{contextTitle}&rdquo; ×
                  </button>
                )}
              </div>

              {isLocalHost && filteredResults.length > 0 && (
                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    type="button"
                    onClick={() => {
                      const allSelected =
                        filteredResults.length > 0 &&
                        filteredResults.every((r) => selectedResultIds[r.id]);
                      if (allSelected) {
                        setSelectedResultIds({});
                      } else {
                        const next: Record<string, boolean> = {};
                        filteredResults.forEach((r) => {
                          next[r.id] = true;
                        });
                        setSelectedResultIds(next);
                      }
                    }}
                    className="px-2.5 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-[11px] text-slate-200 flex items-center gap-1 cursor-pointer"
                  >
                    <CheckSquare className="w-3.5 h-3.5 text-violet-400" />
                    {filteredResults.every((r) => selectedResultIds[r.id]) ? 'Unselect All' : 'Select All'}
                  </button>

                  {selectedResults.length > 0 ? (
                    <button
                      type="button"
                      disabled={batchAdding}
                      onClick={() => void handleBatchAdd(selectedResults)}
                      className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-[11px] font-semibold text-white flex items-center gap-1.5 cursor-pointer"
                    >
                      {batchAdding ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
                      Add Selected ({selectedResults.length})
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={batchAdding}
                      onClick={() => void handleBatchAdd(filteredResults.slice(0, 10))}
                      className="px-3 py-1.5 rounded-lg bg-white/8 hover:bg-white/15 border border-white/12 disabled:opacity-50 text-[11px] font-semibold text-slate-100 flex items-center gap-1.5 transition cursor-pointer"
                      title="Activate & add top results into your torrent streamer"
                    >
                      {batchAdding ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5 wl-accent-text" />}
                      Add All ({Math.min(10, filteredResults.length)})
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>

          {providerErrors.length > 0 && (
            <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-[11px] text-amber-200 space-y-1">
              {providerErrors.map((pe) => (
                <p key={pe.providerId}>
                  <strong>{pe.providerName}:</strong> {pe.error}
                </p>
              ))}
            </div>
          )}

          {/* Results List */}
          {!isLocalHost ? (
            <div className="py-14 text-center rounded-2xl border border-dashed border-white/10 bg-[#10131e]/60 space-y-3">
              <Server className="w-8 h-8 text-slate-600 mx-auto" />
              <p className="text-sm font-semibold text-slate-200">Host-Only Torrent Browser</p>
              <p className="text-xs text-slate-400 max-w-md mx-auto">
                Only the host PC can search torrent indexers and add magnets. Open <strong>Active Streamer</strong> to watch or queue episodes already loaded by the host.
              </p>
              <button
                type="button"
                onClick={() => setSubTab('active')}
                className="px-4 py-2 rounded-xl wl-btn-accent text-xs font-semibold cursor-pointer"
              >
                Open Active Streamer
              </button>
            </div>
          ) : searching ? (
            <div className="py-16 flex flex-col items-center justify-center gap-2 text-slate-400">
              <Loader2 className="w-7 h-7 animate-spin text-cyan-400" />
              <span className="text-xs">Searching {activeProviderCount} active torrent source(s)...</span>
            </div>
          ) : activeProviderCount === 0 ? (
            <div className="py-14 text-center rounded-2xl border border-dashed border-white/10 bg-[#10131e]/60 space-y-3">
              <Server className="w-8 h-8 text-slate-600 mx-auto" />
              <p className="text-sm font-semibold text-slate-200">No Torrent Sources Activated</p>
              <p className="text-xs text-slate-400">
                Sync your local Prowlarr / Jackett indexers or add a Torznab / RSS feed in the Sources tab.
              </p>
              <button
                type="button"
                onClick={() => setSubTab('sources')}
                className="px-4 py-2 rounded-xl wl-btn-accent text-xs font-semibold cursor-pointer"
              >
                Open Sources Manager
              </button>
            </div>
          ) : filteredResults.length === 0 ? (
            <div className="py-14 text-center rounded-2xl border border-dashed border-white/10 bg-[#10131e]/60 space-y-2">
              <Search className="w-8 h-8 text-slate-600 mx-auto" />
              <p className="text-sm font-semibold text-slate-300">No matching torrents found</p>
              <p className="text-xs text-slate-500 max-w-md mx-auto">
                Try a broader keyword, switch quality filter to All, or connect a Jackett / Prowlarr Torznab or RSS indexer in the <strong>Sources</strong> tab.
              </p>
            </div>
          ) : (
            <div className="rounded-2xl wl-bg-panel border divide-y divide-white/5 overflow-hidden shadow-lg">
              {filteredResults.map((item) => {
                const checked = Boolean(selectedResultIds[item.id]);
                const busy = busyResultId === item.id;
                return (
                  <div
                    key={item.id}
                    className={`wl-content-auto px-4 py-3 flex items-center justify-between gap-3 transition-colors duration-150 ${
                      checked ? 'bg-white/[0.08]' : 'hover:bg-white/[0.035]'
                    }`}
                  >
                    <div className="flex items-start gap-3 min-w-0 flex-1">
                      {isLocalHost && (
                        <button
                          type="button"
                          onClick={() =>
                            setSelectedResultIds((prev) => ({ ...prev, [item.id]: !prev[item.id] }))
                          }
                          className="mt-0.5 text-slate-400 hover:text-white cursor-pointer shrink-0 transition"
                          aria-label="Select torrent"
                        >
                          {checked ? (
                            <CheckSquare className="w-4 h-4 wl-accent-text" />
                          ) : (
                            <Square className="w-4 h-4" />
                          )}
                        </button>
                      )}

                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          {item.seBadge && (
                            <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded bg-white text-[#09090b] shrink-0">
                              {item.seBadge}
                            </span>
                          )}
                          <p className="text-xs font-semibold text-slate-100 break-words">{item.title}</p>
                          {item.quality && item.quality !== 'Other' && (
                            <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-white/10 text-zinc-200 border border-white/15">
                              {item.quality}
                            </span>
                          )}
                          {item.audioTag === 'tagalog' && (
                            <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300 border border-sky-500/35">
                              TAGALOG DUB
                            </span>
                          )}
                          {item.audioTag === 'dual' && (
                            <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/35">
                              DUAL (SUB+DUB)
                            </span>
                          )}
                          {item.audioTag === 'dub' && (
                            <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/35">
                              ENG DUB
                            </span>
                          )}
                          {item.audioTag === 'sub' && (
                            <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-white/10 text-zinc-200 border border-white/20">
                              ENG SUB
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-3 mt-1 text-[11px] text-slate-400 flex-wrap">
                          <span className="wl-accent-text font-medium">{item.providerName}</span>
                          <span>Size: {formatBytes(item.sizeBytes)}</span>
                          {item.seeders !== undefined && (
                            <span className="text-emerald-400 font-medium">▲ {item.seeders} seeds</span>
                          )}
                          {item.infoUrl && /^https?:\/\//i.test(item.infoUrl) && (
                            <a
                              href={item.infoUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-slate-400 hover:text-white inline-flex items-center gap-0.5 transition"
                            >
                              Info <ExternalLink className="w-2.5 h-2.5" />
                            </a>
                          )}
                        </div>
                      </div>
                    </div>

                    {isLocalHost && (
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleAddSingleFromBrowser(item, true)}
                          className="px-3 py-1.5 rounded-lg wl-btn-accent disabled:opacity-50 text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                        >
                          {busy ? <Loader2 className="w-3 h-3 animate-spin" /> : <Play className="w-3 h-3 fill-current" />}
                          Stream
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleAddSingleFromBrowser(item, false)}
                          className="px-2.5 py-1.5 rounded-lg bg-white/5 hover:bg-white/15 border border-white/10 disabled:opacity-50 text-[11px] text-slate-200 flex items-center gap-1 transition cursor-pointer"
                          title="Add to Active Streamer list"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          Add
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ==================== TAB 2: ACTIVE STREAMER ==================== */}
      {subTab === 'active' && (
        <div className="space-y-5 wl-animate-page">
          {/* Manual Magnet / .torrent Box */}
          <div className="p-4 rounded-2xl wl-bg-panel border space-y-3">
            {isLocalHost ? (
              <form onSubmit={handleAddMagnet} className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  value={magnetInput}
                  onChange={(e) => setMagnetInput(e.target.value)}
                  placeholder="Paste magnet:?xt=urn:btih:... or direct .torrent URL"
                  className="flex-1 wl-bg-input border focus:border-white/30 rounded-xl px-3.5 py-2.5 text-xs text-white font-mono outline-none transition"
                />
                <button
                  type="submit"
                  disabled={adding || !magnetInput.trim()}
                  className="px-4 py-2.5 rounded-xl wl-btn-accent disabled:opacity-45 text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer shrink-0"
                >
                  {adding ? <Loader2 className="w-4 h-4 animate-spin" /> : <Magnet className="w-4 h-4" />}
                  {adding ? 'Connecting...' : 'Add Magnet'}
                </button>
                <label className="px-3.5 py-2.5 rounded-xl bg-white/10 hover:bg-white/15 text-xs font-medium text-slate-200 flex items-center justify-center gap-1.5 cursor-pointer shrink-0">
                  <Upload className="w-3.5 h-3.5" />
                  .torrent
                  <input
                    type="file"
                    accept=".torrent"
                    disabled={adding}
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void handleUploadTorrentFile(f);
                      e.currentTarget.value = '';
                    }}
                  />
                </label>
              </form>
            ) : (
              <p className="text-xs text-slate-400">
                Only the localhost host can add or remove torrents. Pick any ready episode below to watch together.
              </p>
            )}
          </div>

          {torrents.length === 0 ? (
            <div className="py-14 text-center rounded-2xl border border-dashed border-white/10 bg-[#10131e]/50 space-y-2">
              <Download className="w-8 h-8 text-slate-600 mx-auto" />
              <p className="text-sm font-semibold text-slate-300">No Active Torrents Yet</p>
              <p className="text-xs text-slate-500">
                Add torrents from the <strong>Torrent Browser</strong> tab or paste a magnet link above.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {torrents.map((t) => {
                const pct = Math.round((t.progress || 0) * 100);
                const videoFiles = t.files
                  .filter((f) => f.isVideo)
                  .map((f) => {
                    const meta = parseEpisodeMeta(f.path || f.name);
                    return {
                      ...f,
                      season: meta.season,
                      episode: meta.episode,
                      seBadge: formatSeasonEpisode(meta),
                    };
                  })
                  .sort((a, b) => {
                    const sa = a.season ?? 0;
                    const sb = b.season ?? 0;
                    if (sa !== sb) return sa - sb;
                    const ea = a.episode ?? 99999;
                    const eb = b.episode ?? 99999;
                    if (ea !== eb) return ea - eb;
                    return a.name.localeCompare(b.name, undefined, { numeric: true });
                  });
                const subFiles = t.files.filter((f) => f.isSubtitle);
                const torrentSeasons = Array.from(
                  new Set(videoFiles.map((f) => f.season).filter((s): s is number => s !== undefined))
                ).sort((a, b) => a - b);
                const selectedSeason = activeTorrentSeasonMap[t.infoHash] ?? 'all';
                const visibleVideos =
                  selectedSeason === 'all'
                    ? videoFiles
                    : videoFiles.filter((f) => String(f.season) === selectedSeason);

                return (
                  <div
                    key={t.infoHash}
                    className="rounded-2xl bg-[#121521] border border-white/10 overflow-hidden"
                  >
                    <div className="p-4 border-b border-white/10 space-y-3">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <h3 className="text-sm font-bold text-white truncate">{t.name}</h3>
                          <div className="flex items-center gap-3 mt-1 text-[11px] text-slate-400 flex-wrap">
                            <span className="flex items-center gap-1 text-emerald-400 font-medium">
                              <ArrowDown className="w-3 h-3" />
                              {formatBytes(t.downloadSpeed)}/s
                            </span>
                            <span className="flex items-center gap-1 text-cyan-400">
                              <ArrowUp className="w-3 h-3" />
                              {formatBytes(t.uploadSpeed)}/s
                            </span>
                            <span className="flex items-center gap-1">
                              <Users className="w-3 h-3" />
                              {t.numPeers} peers
                            </span>
                            <span>
                              {formatBytes(t.downloaded)} / {formatBytes(t.length)} ({pct}%)
                            </span>
                            {videoFiles.length > 1 && (
                              <span className="text-zinc-200 font-semibold">
                                {videoFiles.length} episodes
                              </span>
                            )}
                          </div>
                        </div>

                        {isLocalHost && (
                          <div className="flex items-center gap-1.5 shrink-0">
                            {visibleVideos.length > 1 && (
                              <button
                                type="button"
                                disabled={queueingAllHash === t.infoHash}
                                onClick={async () => {
                                  if (queueingAllHash) return;
                                  setQueueingAllHash(t.infoHash);
                                  try {
                                    for (const vf of visibleVideos) {
                                      await handleStreamFile(t.infoHash, vf.index, 'queue');
                                    }
                                  } finally {
                                    setQueueingAllHash(null);
                                  }
                                }}
                                className="px-2.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 disabled:opacity-50 text-[11px] font-semibold text-white flex items-center gap-1 cursor-pointer"
                                title="Queue all episodes in this season"
                              >
                                {queueingAllHash === t.infoHash ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                ) : (
                                  <ListPlus className="w-3.5 h-3.5" />
                                )}
                                {queueingAllHash === t.infoHash ? 'Queueing...' : `Queue All (${visibleVideos.length})`}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => void handleRemoveTorrent(t.infoHash, false)}
                              className="px-2.5 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-[11px] text-slate-300 cursor-pointer"
                            >
                              Stop
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleRemoveTorrent(t.infoHash, true)}
                              className="p-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/30 text-rose-300 cursor-pointer"
                              title="Remove torrent and delete downloaded files"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        )}
                      </div>

                      <div className="h-1.5 w-full rounded-full bg-white/10 overflow-hidden">
                        <div
                          className="h-full transition-all duration-500 rounded-full"
                          style={{ width: `${Math.max(2, pct)}%`, backgroundColor: 'var(--wl-accent)' }}
                        />
                      </div>

                      {/* Season Tabs + Quick Episode Jump Strip for Multi-Episode / Season Packs */}
                      {videoFiles.length > 1 && (
                        <div className="space-y-2 pt-1">
                          {torrentSeasons.length > 1 && (
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <button
                                type="button"
                                onClick={() =>
                                  setActiveTorrentSeasonMap((m) => ({ ...m, [t.infoHash]: 'all' }))
                                }
                                className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border cursor-pointer ${
                                  selectedSeason === 'all'
                                    ? 'wl-btn-accent border-transparent'
                                    : 'bg-white/5 border-white/10 text-zinc-300 hover:text-white'
                                }`}
                              >
                                All Seasons ({videoFiles.length})
                              </button>
                              {torrentSeasons.map((s) => (
                                <button
                                  key={s}
                                  type="button"
                                  onClick={() =>
                                    setActiveTorrentSeasonMap((m) => ({ ...m, [t.infoHash]: String(s) }))
                                  }
                                  className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border cursor-pointer ${
                                    selectedSeason === String(s)
                                      ? 'wl-btn-accent border-transparent'
                                      : 'bg-white/5 border-white/10 text-zinc-300 hover:text-white'
                                  }`}
                                >
                                  Season {s}
                                </button>
                              ))}
                            </div>
                          )}

                          <div className="flex items-center gap-1.5 flex-wrap">
                            {visibleVideos.map((f, idx) => {
                              const mediaId = `torrent-${t.infoHash.slice(0, 10)}-${f.index}`;
                              const isCurrent = currentMediaId === mediaId;
                              const isBusy = busyFileKey === `${t.infoHash}:${f.index}`;
                              const epLabel =
                                f.episode !== undefined
                                  ? `EP ${String(f.episode).padStart(2, '0')}`
                                  : `#${idx + 1}`;
                              return (
                                <button
                                  key={f.index}
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void handleStreamFile(t.infoHash, f.index, 'play')}
                                  title={f.name}
                                  className={`px-2.5 py-1 rounded-lg text-[11px] font-mono font-bold border transition cursor-pointer ${
                                    isCurrent
                                      ? 'wl-btn-accent border-transparent'
                                      : 'bg-white/5 border-white/10 text-zinc-200 hover:bg-white/15'
                                  }`}
                                >
                                  {isBusy ? '…' : epLabel}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>

                    <div className="divide-y divide-white/5 max-h-80 overflow-y-auto bg-[#0d1019]">
                      {!t.ready ? (
                        <div className="p-4 flex items-center gap-2 text-xs text-slate-400">
                          <Loader2 className="w-4 h-4 animate-spin text-cyan-400" />
                          Fetching torrent metadata from peers...
                        </div>
                      ) : visibleVideos.length === 0 ? (
                        <div className="p-4 text-xs text-slate-500">No playable video files found in this torrent.</div>
                      ) : (
                        visibleVideos.map((f) => {
                          const filePct = Math.round((f.progress || 0) * 100);
                          const isBusy = busyFileKey === `${t.infoHash}:${f.index}`;
                          const mediaId = `torrent-${t.infoHash.slice(0, 10)}-${f.index}`;
                          const isCurrent = currentMediaId === mediaId;
                          return (
                            <div
                              key={f.index}
                              className={`px-4 py-2.5 flex items-center justify-between gap-3 transition ${
                                isCurrent ? 'bg-white/[0.08]' : 'hover:bg-white/[0.03]'
                              }`}
                            >
                              <div className="flex items-center gap-2.5 min-w-0">
                                <Film className="w-4 h-4 text-zinc-400 shrink-0" />
                                <div className="min-w-0">
                                  <div className="flex items-center gap-2 flex-wrap">
                                    {f.seBadge && (
                                      <span className="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded bg-white text-[#09090b] shrink-0">
                                        {f.seBadge}
                                      </span>
                                    )}
                                    {isCurrent && (
                                      <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/35 shrink-0">
                                        Playing
                                      </span>
                                    )}
                                    <p className="text-xs font-medium text-slate-100 truncate">{f.name}</p>
                                  </div>
                                  <p className="text-[10px] text-slate-400 mt-0.5">
                                    {formatBytes(f.length)} · {filePct}% cached
                                  </p>
                                </div>
                              </div>

                              <div className="flex items-center gap-1.5 shrink-0">
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void handleStreamFile(t.infoHash, f.index, 'play')}
                                  className="px-3 py-1.5 rounded-lg wl-btn-accent disabled:opacity-50 text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
                                >
                                  <Play className="w-3 h-3 fill-current" />
                                  {isCurrent ? 'Restart' : 'Watch'}
                                </button>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void handleStreamFile(t.infoHash, f.index, 'queue')}
                                  className="p-1.5 rounded-lg bg-white/5 hover:bg-white/15 text-slate-300 cursor-pointer"
                                  title="Add episode to room queue"
                                >
                                  <ListPlus className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </div>
                          );
                        })
                      )}
                      {subFiles.length > 0 && (
                        <div className="px-4 py-2 text-[11px] text-cyan-300/80 flex items-center gap-1.5 bg-cyan-500/5">
                          <Subtitles className="w-3.5 h-3.5" />
                          {subFiles.length} subtitle {subFiles.length === 1 ? 'file' : 'files'} auto-attached
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ==================== TAB 3: MANAGE SOURCES (TORZNAB / RSS) ==================== */}
      {subTab === 'sources' && (
        <div className="space-y-5">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div>
              <h3 className="text-sm font-bold text-white">Torrent Browser Sources</h3>
              <p className="text-xs text-slate-400">
                Activate or deactivate sources, or connect your own Prowlarr / Jackett (Torznab) and RSS torrent feeds
              </p>
            </div>
            {isLocalHost && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleToggleAllProviders(true)}
                  className="px-3 py-1.5 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/35 border border-emerald-500/40 text-xs font-semibold text-emerald-300 flex items-center gap-1.5 cursor-pointer"
                >
                  <Power className="w-3.5 h-3.5" />
                  Activate All
                </button>
                <button
                  type="button"
                  onClick={() => void handleToggleAllProviders(false)}
                  className="px-3 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-xs text-slate-300 cursor-pointer"
                >
                  Disable All
                </button>
              </div>
            )}
          </div>

          {/* Built-In Prowlarr Auto-Installer & In-App Source Store (Browse & Install 600+ Indexers!) */}
          {isLocalHost && (
            <div className="p-5 rounded-2xl wl-bg-panel border space-y-4 shadow-lg">
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <div>
                  <h4 className="text-sm font-bold text-white flex items-center gap-2">
                    <Server className="w-4 h-4 wl-accent-text" />
                    Prowlarr Built-In Source Store
                  </h4>
                  <p className="text-[11px] text-slate-400 mt-0.5">
                    {prowlarrStatus?.message ||
                      'Automatically downloads & runs Prowlarr in the background so you can browse and install torrent sources right inside WLauncher.'}
                  </p>
                </div>

                <div className="flex items-center gap-2 flex-wrap">
                  {prowlarrStatus?.state === 'ready' ? (
                    <>
                      <span className="text-[10px] font-bold px-2.5 py-1 rounded-full bg-emerald-500/15 border border-emerald-500/35 text-emerald-300">
                        Prowlarr Ready · {prowlarrStatus.installedCount} installed
                      </span>
                      <button
                        type="button"
                        disabled={autoSyncingProwlarr}
                        onClick={() => void handleAutoSyncProwlarr()}
                        className="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/18 border border-white/12 text-xs font-semibold text-white flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${autoSyncingProwlarr ? 'animate-spin' : ''}`} />
                        {autoSyncingProwlarr ? 'Syncing...' : 'Sync All'}
                      </button>
                    </>
                  ) : prowlarrStatus?.state === 'downloading' ||
                    prowlarrStatus?.state === 'extracting' ||
                    prowlarrStatus?.state === 'starting' ? (
                    <span className="text-[11px] font-bold px-3 py-1 rounded-full bg-amber-500/15 border border-amber-500/35 text-amber-300 flex items-center gap-1.5">
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      {prowlarrStatus.state === 'downloading'
                        ? `Downloading ${prowlarrStatus.progress}%`
                        : prowlarrStatus.state === 'extracting'
                          ? 'Extracting...'
                          : 'Starting Prowlarr...'}
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void handleInstallProwlarrApp()}
                      className="px-3.5 py-1.5 rounded-lg wl-btn-accent text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      Download &amp; Start Prowlarr
                    </button>
                  )}
                </div>
              </div>

              {(prowlarrStatus?.state === 'downloading' ||
                prowlarrStatus?.state === 'extracting' ||
                prowlarrStatus?.state === 'starting') && (
                <div className="space-y-1.5">
                  <div className="h-2 w-full rounded-full bg-white/10 overflow-hidden">
                    <div
                      className="h-full rounded-full transition-all duration-300"
                      style={{
                        width: `${Math.max(4, prowlarrStatus.progress || 10)}%`,
                        backgroundColor: 'var(--wl-accent)',
                      }}
                    />
                  </div>
                </div>
              )}

              {prowlarrStatus?.state === 'ready' && (
                <div className="space-y-3 pt-2 border-t border-white/10">
                  <div className="flex flex-col sm:flex-row gap-2">
                    <div className="relative flex-1">
                      <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={prowlarrQuery}
                        onChange={(e) => setProwlarrQuery(e.target.value)}
                        placeholder="Browse Prowlarr sources (e.g. Nyaa, AnimeTosho, 1337x, YTS, EZTV, TorrentGalaxy)..."
                        className="w-full wl-bg-input border focus:border-white/30 rounded-xl pl-9 pr-3 py-2 text-xs text-white outline-none"
                      />
                    </div>
                    <div className="flex items-center gap-1 flex-wrap">
                      {[
                        { id: 'public', label: 'Public' },
                        { id: 'all', label: 'All' },
                        { id: 'semi-private', label: 'Semi-Private' },
                        { id: 'private', label: 'Private' },
                      ].map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() =>
                            setProwlarrPrivacy(opt.id as 'public' | 'all' | 'semi-private' | 'private')
                          }
                          className={`px-2.5 py-1.5 rounded-lg text-[11px] font-semibold border cursor-pointer transition ${
                            prowlarrPrivacy === opt.id
                              ? 'wl-btn-accent border-transparent'
                              : 'wl-bg-input text-slate-300 hover:text-white'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="rounded-xl wl-bg-input border divide-y divide-white/5 max-h-80 overflow-y-auto">
                    {loadingCatalog && prowlarrCatalog.length === 0 ? (
                      <div className="p-6 flex items-center justify-center gap-2 text-xs text-slate-400">
                        <Loader2 className="w-4 h-4 animate-spin wl-accent-text" />
                        Loading Prowlarr source catalog...
                      </div>
                    ) : prowlarrCatalog.length === 0 ? (
                      <div className="p-6 text-center text-xs text-slate-500">
                        No Prowlarr sources matched &ldquo;{prowlarrQuery}&rdquo;.
                      </div>
                    ) : (
                      prowlarrCatalog.map((entry) => {
                        const isInstalled = Boolean(entry.installedId);
                        const isBusy = busyIndexerDef === entry.definitionName;
                        return (
                          <div
                            key={entry.definitionName}
                            className="px-3.5 py-2.5 flex items-center justify-between gap-3 hover:bg-white/[0.03] transition"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="text-xs font-bold text-white">{entry.name}</span>
                                <span
                                  className={`text-[10px] uppercase font-semibold px-1.5 py-0.5 rounded ${
                                    entry.privacy === 'public'
                                      ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                                      : 'bg-white/10 text-slate-300'
                                  }`}
                                >
                                  {entry.privacy}
                                </span>
                                {entry.language && (
                                  <span className="text-[10px] text-slate-400 font-mono">
                                    {entry.language}
                                  </span>
                                )}
                              </div>
                              {entry.description && (
                                <p className="text-[11px] text-slate-400 truncate mt-0.5">
                                  {entry.description}
                                </p>
                              )}
                            </div>

                            <div className="flex items-center gap-1.5 shrink-0">
                              {isInstalled ? (
                                <>
                                  <span className="px-2.5 py-1 rounded-lg bg-emerald-500/15 border border-emerald-500/35 text-[11px] font-bold text-emerald-300 flex items-center gap-1">
                                    <Check className="w-3 h-3" />
                                    Installed
                                  </span>
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => void handleRemoveProwlarrIndexer(entry)}
                                    className="p-1.5 rounded-lg hover:bg-rose-500/20 text-slate-400 hover:text-rose-300 cursor-pointer disabled:opacity-50"
                                    title={`Uninstall ${entry.name} from Prowlarr`}
                                  >
                                    {isBusy ? (
                                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                    ) : (
                                      <Trash2 className="w-3.5 h-3.5" />
                                    )}
                                  </button>
                                </>
                              ) : (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void handleInstallProwlarrIndexer(entry)}
                                  className="px-3 py-1 rounded-lg wl-btn-accent disabled:opacity-50 text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                                >
                                  {isBusy ? (
                                    <Loader2 className="w-3 h-3 animate-spin" />
                                  ) : (
                                    <Plus className="w-3.5 h-3.5" />
                                  )}
                                  Install
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>

                  <div className="flex items-center justify-between text-[11px] text-slate-500">
                    <span>
                      Showing {prowlarrCatalog.length} of {prowlarrCatalogTotal} Prowlarr torrent sources
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowManualBridge((v) => !v)}
                      className="text-slate-400 hover:text-white underline cursor-pointer"
                    >
                      {showManualBridge ? 'Hide Jackett / Manual API Key Sync' : 'Using Jackett or Custom API Key?'}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Optional Manual Prowlarr / Jackett API Key Bridge */}
          {isLocalHost && (showManualBridge || prowlarrStatus?.state !== 'ready') && (
            <form
              onSubmit={handleSyncBridge}
              className="p-5 rounded-2xl bg-[#121521] border border-white/10 space-y-3"
            >
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div>
                  <h4 className="text-xs font-bold text-white flex items-center gap-1.5">
                    <RefreshCw className="w-4 h-4 text-cyan-400" />
                    Sync All Indexers from Prowlarr or Jackett
                  </h4>
                  <p className="text-[11px] text-slate-400 mt-0.5">
                    Connect your local Prowlarr or Jackett instance to import and activate all configured indexers in one click.
                  </p>
                </div>
                <div className="flex items-center gap-2 text-[10px]">
                  <span
                    className={`px-2 py-0.5 rounded-full border ${
                      bridgeStatus.prowlarrRunning
                        ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                        : 'bg-white/5 border-white/10 text-slate-400'
                    }`}
                  >
                    Prowlarr: {bridgeStatus.prowlarrRunning ? 'Running (:9696)' : 'Not Running'}
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded-full border ${
                      bridgeStatus.jackettRunning
                        ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                        : 'bg-white/5 border-white/10 text-slate-400'
                    }`}
                  >
                    Jackett: {bridgeStatus.jackettRunning ? 'Running (:9117)' : 'Not Running'}
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                <select
                  value={bridgeApp}
                  onChange={(e) => {
                    const next = e.target.value as 'prowlarr' | 'jackett';
                    setBridgeApp(next);
                    setBridgeUrl(next === 'prowlarr' ? 'http://localhost:9696' : 'http://localhost:9117');
                  }}
                  className="sm:col-span-3 bg-[#0b0d14] border border-white/10 rounded-xl px-3 py-2 text-xs text-slate-200 outline-none cursor-pointer"
                >
                  <option value="prowlarr">Prowlarr (:9696)</option>
                  <option value="jackett">Jackett (:9117)</option>
                </select>
                <input
                  type="url"
                  value={bridgeUrl}
                  onChange={(e) => setBridgeUrl(e.target.value)}
                  placeholder="http://localhost:9696"
                  className="sm:col-span-4 bg-[#0b0d14] border border-white/10 focus:border-cyan-500 rounded-xl px-3 py-2 text-xs text-white font-mono outline-none"
                />
                <input
                  type="password"
                  value={bridgeKey}
                  onChange={(e) => setBridgeKey(e.target.value)}
                  placeholder="API Key"
                  className="sm:col-span-3 bg-[#0b0d14] border border-white/10 focus:border-cyan-500 rounded-xl px-3 py-2 text-xs text-white outline-none"
                />
                <button
                  type="submit"
                  disabled={syncingBridge || !bridgeKey.trim()}
                  className="sm:col-span-2 px-3 py-2 rounded-xl wl-btn-accent disabled:opacity-45 text-xs font-bold cursor-pointer"
                >
                  {syncingBridge ? 'Syncing...' : 'Sync All'}
                </button>
              </div>

              {!bridgeStatus.prowlarrRunning && !bridgeStatus.jackettRunning && (
                <p className="text-[11px] text-slate-400">
                  Not installed yet? Run <code className="text-cyan-300">install-prowlarr.bat</code> in the WLauncher folder (or{' '}
                  <code className="text-cyan-300">winget install TeamProwlarr.Prowlarr</code> /{' '}
                  <code className="text-cyan-300">winget install Jackett.Jackett</code>), then open{' '}
                  <a href="http://localhost:9696" target="_blank" rel="noreferrer" className="text-violet-300 underline">
                    localhost:9696
                  </a>{' '}
                  to grab your API key.
                </p>
              )}
            </form>
          )}

          {/* Configured Providers List */}
          <div className="rounded-2xl bg-[#121521] border border-white/10 divide-y divide-white/5">
            {providers.map((p) => (
              <div key={p.id} className="p-4 flex items-center justify-between gap-3">
                <div className="flex items-start gap-3 min-w-0">
                  <div
                    className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                      p.enabled ? 'bg-violet-600/25 text-violet-300' : 'bg-white/5 text-slate-500'
                    }`}
                  >
                    {p.type === 'rss' ? <Rss className="w-4 h-4" /> : <Server className="w-4 h-4" />}
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-xs font-bold text-white">{p.name}</span>
                      <span className="text-[10px] uppercase font-semibold px-1.5 py-0.5 rounded bg-white/10 text-slate-300">
                        {p.type}
                      </span>
                      {p.builtIn && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-cyan-500/15 text-cyan-300">
                          Built-in
                        </span>
                      )}
                    </div>
                    {p.description && <p className="text-[11px] text-slate-400 mt-0.5">{p.description}</p>}
                    {p.url && <p className="text-[10px] font-mono text-slate-500 truncate mt-0.5">{p.url}</p>}
                  </div>
                </div>

                {isLocalHost && (
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => void handleToggleProvider(p.id, !p.enabled)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                        p.enabled
                          ? 'bg-emerald-600/25 border border-emerald-500/40 text-emerald-300 hover:bg-emerald-600/35'
                          : 'bg-white/5 border border-white/10 text-slate-400 hover:text-white'
                      }`}
                    >
                      {p.enabled ? 'Active' : 'Inactive'}
                    </button>
                    {!p.builtIn && (
                      <button
                        type="button"
                        onClick={() => void handleDeleteProvider(p.id)}
                        className="p-1.5 rounded-lg hover:bg-rose-500/20 text-slate-400 hover:text-rose-300 cursor-pointer"
                        title="Remove provider"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>

          {/* Add New Torznab / RSS Provider Form */}
          {isLocalHost && (
            <form
              onSubmit={handleAddProvider}
              className="p-5 rounded-2xl bg-[#121521] border border-white/10 space-y-3"
            >
              <h4 className="text-xs font-bold text-white flex items-center gap-1.5">
                <Plus className="w-4 h-4 text-violet-400" />
                Add Custom Source (Jackett / Prowlarr Torznab or RSS Feed)
              </h4>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <input
                  type="text"
                  value={newProvName}
                  onChange={(e) => setNewProvName(e.target.value)}
                  placeholder="Source Name (e.g. My Prowlarr)"
                  className="bg-[#0b0d14] border border-white/10 focus:border-violet-500 rounded-xl px-3 py-2 text-xs text-white outline-none"
                />
                <select
                  value={newProvType}
                  onChange={(e) => setNewProvType(e.target.value as 'torznab' | 'rss')}
                  className="bg-[#0b0d14] border border-white/10 rounded-xl px-3 py-2 text-xs text-slate-200 outline-none cursor-pointer"
                >
                  <option value="torznab">Torznab API (Jackett / Prowlarr)</option>
                  <option value="rss">RSS / Atom Torrent Feed</option>
                </select>
                <input
                  type="password"
                  value={newProvKey}
                  onChange={(e) => setNewProvKey(e.target.value)}
                  placeholder="API Key (optional, for Torznab)"
                  className="bg-[#0b0d14] border border-white/10 focus:border-violet-500 rounded-xl px-3 py-2 text-xs text-white outline-none"
                />
              </div>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="url"
                  value={newProvUrl}
                  onChange={(e) => setNewProvUrl(e.target.value)}
                  placeholder={
                    newProvType === 'torznab'
                      ? 'http://localhost:9117/api/v2.0/indexers/all/results/torznab/'
                      : 'https://example.com/rss?q={query}  (optional {query} placeholder)'
                  }
                  className="flex-1 bg-[#0b0d14] border border-white/10 focus:border-violet-500 rounded-xl px-3 py-2 text-xs text-white font-mono outline-none"
                />
                <button
                  type="submit"
                  disabled={savingProv || !newProvName.trim() || !newProvUrl.trim()}
                  className="px-4 py-2 rounded-xl bg-violet-600 hover:bg-violet-500 disabled:opacity-45 text-xs font-semibold text-white cursor-pointer shrink-0"
                >
                  {savingProv ? 'Adding...' : 'Add & Activate'}
                </button>
              </div>
            </form>
          )}
        </div>
      )}
    </div>
  );
}
