import { useEffect, useMemo, useRef, useState } from 'react';
import type HlsType from 'hls.js';
import {
  Activity,
  Captions,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  FastForward,
  Film,
  HardDriveDownload,
  Keyboard,
  Languages,
  ListVideo,
  Loader2,
  Maximize,
  Minimize,
  PanelLeftClose,
  PanelLeftOpen,
  Pause,
  PictureInPicture2,
  Play,
  Plus,
  Rewind,
  RotateCcw,
  Search,
  SkipForward,
  Sparkles,
  Upload,
  Users,
  Volume2,
  VolumeX,
  X,
  Zap,
} from 'lucide-react';
import {
  calculateDriftCorrection,
  computeExpectedPositionSec,
  formatSeasonEpisode,
  formatTimeSec,
  parseEpisodeMeta,
  type AudioTrack,
  type MediaItem,
  type PlaybackCommand,
  type PlaybackState,
  type RoomMember,
  type SubtitleTrack,
  type TorrentInfo,
} from '@wlauncher/shared';
import type { FloatingReaction } from '../hooks/useRoom';
import { getApiBaseUrl, resolveMediaUrl } from '../lib/socket';
import { publishVideoTime } from '../lib/videoClock';

// Lazy-load hls.js on demand so initial page load drops by ~600 KB (-187 KB gzip)!
let cachedHlsCtor: typeof HlsType | null = null;
async function loadHlsCtor(): Promise<typeof HlsType> {
  if (cachedHlsCtor) return cachedHlsCtor;
  const mod = await import('hls.js');
  cachedHlsCtor = mod.default;
  return cachedHlsCtor;
}

interface EngineStatsSnapshot {
  uptimeSec: number;
  memoryMB: number;
  heapMB: number;
  hls: {
    activeSessions: number;
    activeWorkers: number;
    ramCacheMB: number;
    ramCacheLimitMB: number;
    cachedSegments: number;
    ramHits: number;
    diskHits: number;
    cacheHitRatePct: number;
  };
  torrents: { count: number; activeDownloadKBps: number };
  totalMembers: number;
}

const QUICK_REACTIONS = ['🔥', '😂', '😭', '😱', '❤️', '👏', '💀'];
const MAX_RAM_PRELOAD_BYTES = 600 * 1024 * 1024; // 600 MB safe browser RAM preload cap

interface SyncedPlayerProps {
  serverUrl: string;
  media: MediaItem | null;
  members: RoomMember[];
  queueCount: number;
  playback: PlaybackState;
  clockOffsetMs: number;
  canControl: boolean;
  someoneSpeaking: boolean;
  voiceDucking: boolean;
  ffmpegAvailable: boolean;
  reactions: FloatingReaction[];
  onCommand: (cmd: Omit<PlaybackCommand, 'roomId'>) => void;
  onBufferingChange: (isBuffering: boolean, bufferProgress?: number, readyToPlay?: boolean) => void;
  onOpenMediaPicker: () => void;
  onSwitchMedia?: (media: MediaItem) => void;
  onBrowseEpisode?: (showTitle: string, season?: number, episode?: number) => void;
  userName?: string;
  onNextInQueue: (expectedMediaId?: string) => void;
  onAddSubtitle: (sub: SubtitleTrack) => void;
  onSendReaction: (emoji: string) => void;
  cinemaFocus?: boolean;
  onToggleCinemaFocus?: () => void;
  seekTriggerSec?: { seq: number; sec: number } | null;
  onSeekTriggerConsumed?: () => void;
}

export function SyncedPlayer({
  serverUrl,
  media,
  members,
  queueCount,
  playback,
  clockOffsetMs,
  canControl,
  someoneSpeaking,
  voiceDucking,
  ffmpegAvailable,
  reactions,
  onCommand,
  onBufferingChange,
  onOpenMediaPicker,
  onSwitchMedia,
  onBrowseEpisode,
  userName = 'Host',
  onNextInQueue,
  onAddSubtitle,
  onSendReaction,
  cinemaFocus = false,
  onToggleCinemaFocus,
  seekTriggerSec,
  onSeekTriggerConsumed,
}: SyncedPlayerProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hlsRef = useRef<HlsType | null>(null);
  const hlsResumeSecRef = useRef<number>(0);
  const subInputRef = useRef<HTMLInputElement | null>(null);
  const isApplyingSyncRef = useRef(false);
  const blobUrlRef = useRef<string | null>(null);
  const preloadAbortRef = useRef<AbortController | null>(null);
  const lastReportedPctRef = useRef<number>(-1);
  const clockOffsetRef = useRef<number>(clockOffsetMs);
  clockOffsetRef.current = clockOffsetMs;
  const playbackStatusRef = useRef(playback.status);
  playbackStatusRef.current = playback.status;

  // Zero-loop real-time sync tracking refs
  const measuredLeadSecRef = useRef<number>(2.5);
  const streamRequestedAtRef = useRef<number>(0);
  const lastAutoStreamSeekAtRef = useRef<number>(0);
  const lastPlaybackUpdatedAtRef = useRef<number>(0);
  const lastProgressRef = useRef<{ time: number; atMs: number }>({ time: 0, atMs: Date.now() });
  const waitingTimerRef = useRef<number | null>(null);
  const isLocallyBufferingRef = useRef(false);

  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [bufferedPct, setBufferedPct] = useState(0);
  const [streamStartOffset, setStreamStartOffset] = useState(0);
  const [scrubSec, setScrubSec] = useState<number | null>(null);
  const [isSeekingStream, setIsSeekingStream] = useState(false);
  const [probedMeta, setProbedMeta] = useState<{
    durationSec?: number;
    audioTracks?: AudioTrack[];
    subtitles?: SubtitleTrack[];
  } | null>(null);
  const [hlsTelemetry, setHlsTelemetry] = useState<{ height: number; bufferAheadSec: number }>({
    height: 1080,
    bufferAheadSec: 0,
  });
  const [showStatsHud, setShowStatsHud] = useState(false);
  const [showShortcutsHud, setShowShortcutsHud] = useState(false);
  const [engineStats, setEngineStats] = useState<EngineStatsSnapshot | null>(null);
  const [droppedFrames, setDroppedFrames] = useState(0);
  const [volume, setVolume] = useState(0.85);
  const [muted, setMuted] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [activeSubId, setActiveSubId] = useState<string>('off');
  const [selectedAudioIndex, setSelectedAudioIndex] = useState<number | null>(null);
  const [streamMode, setStreamMode] = useState<
    'default' | 'remux' | 'transcode-1080-high' | 'transcode-1080' | 'transcode-720' | 'transcode-480'
  >('default');
  const [syncBadge, setSyncBadge] = useState<{ label: string; ok: boolean }>({ label: 'In Sync', ok: true });
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const [showControls, setShowControls] = useState(true);
  const hideTimerRef = useRef<number | null>(null);

  // In-player Season & Episode Switcher state
  const [epDrawerOpen, setEpDrawerOpen] = useState(false);
  const [activeTorrentForMedia, setActiveTorrentForMedia] = useState<TorrentInfo | null>(null);
  const [drawerSeasonTab, setDrawerSeasonTab] = useState<string>('all');
  const [pickerShow, setPickerShow] = useState('');
  const [pickerSeason, setPickerSeason] = useState<number>(1);
  const [pickerEpisode, setPickerEpisode] = useState<number>(1);
  const [switchingEpKey, setSwitchingEpKey] = useState<string | null>(null);

  const currentEpMeta = useMemo(() => (media ? parseEpisodeMeta(media.title) : null), [media?.title]);
  const currentSeBadge = useMemo(
    () => (currentEpMeta ? formatSeasonEpisode(currentEpMeta) : null),
    [currentEpMeta]
  );

  // Sync episode picker defaults whenever media changes
  useEffect(() => {
    setEpDrawerOpen(false);
    setDrawerSeasonTab('all');
    if (currentEpMeta) {
      setPickerShow(currentEpMeta.cleanShowName);
      setPickerSeason(currentEpMeta.season ?? 1);
      setPickerEpisode(currentEpMeta.episode ?? 1);
    }
  }, [media?.id, currentEpMeta?.cleanShowName, currentEpMeta?.season, currentEpMeta?.episode]);

  // Load sibling episodes from the active torrent when episode drawer opens or torrent media loads
  useEffect(() => {
    if (!media || media.sourceType !== 'torrent') {
      setActiveTorrentForMedia(null);
      return;
    }
    const m = media.streamUrl.match(/\/api\/torrents\/([^/]+)\/files\/(\d+)\/stream/);
    if (!m) return;
    const [, infoHash] = m;
    let cancelled = false;
    const base = getApiBaseUrl(serverUrl);
    fetch(`${base}/api/torrents`)
      .then((r) => (r.ok ? r.json() : []))
      .then((list: TorrentInfo[]) => {
        if (cancelled) return;
        const found = list.find((t) => t.infoHash.toLowerCase() === infoHash.toLowerCase()) || null;
        setActiveTorrentForMedia(found);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [media?.id, media?.sourceType, media?.streamUrl, epDrawerOpen, serverUrl]);

  const siblingEpisodes = useMemo(() => {
    if (!activeTorrentForMedia) return [];
    return activeTorrentForMedia.files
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
  }, [activeTorrentForMedia]);

  const siblingSeasons = useMemo(() => {
    return Array.from(
      new Set(siblingEpisodes.map((e) => e.season).filter((s): s is number => s !== undefined))
    ).sort((a, b) => a - b);
  }, [siblingEpisodes]);

  const handlePlaySiblingFile = async (infoHash: string, fileIndex: number) => {
    if (!onSwitchMedia) return;
    const key = `${infoHash}:${fileIndex}`;
    setSwitchingEpKey(key);
    try {
      const base = getApiBaseUrl(serverUrl);
      const res = await fetch(`${base}/api/torrents/${infoHash}/media`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileIndex, addedBy: userName }),
      });
      if (!res.ok) return;
      const nextMedia: MediaItem = await res.json();
      onSwitchMedia(nextMedia);
      setEpDrawerOpen(false);
    } finally {
      setSwitchingEpKey(null);
    }
  };

  const handleJumpSeasonEpisode = (targetSeason: number, targetEpisode: number) => {
    const safeSeason = Math.max(1, targetSeason);
    const safeEp = Math.max(1, targetEpisode);
    // First check if this exact episode is already in the active batch torrent!
    if (activeTorrentForMedia && siblingEpisodes.length > 1) {
      const match = siblingEpisodes.find(
        (f) => f.episode === safeEp && (f.season === undefined || f.season === safeSeason)
      );
      if (match) {
        void handlePlaySiblingFile(activeTorrentForMedia.infoHash, match.index);
        return;
      }
    }
    // Otherwise open Torrent Browser pre-filled & searching that exact Show + Season + Episode!
    if (onBrowseEpisode) {
      const title = pickerShow.trim() || currentEpMeta?.cleanShowName || media?.title || '';
      onBrowseEpisode(title, safeSeason, safeEp);
      setEpDrawerOpen(false);
    }
  };

  // Fast Smart Buffer is default (1-3s start, zero double-download!).
  // Optional 100% RAM Cache can be toggled on without competing with <video> bandwidth.
  const [zeroLagEnabled, setZeroLagEnabled] = useState(false);
  const [preloadedBlobUrl, setPreloadedBlobUrl] = useState<string | null>(null);
  const [preloadState, setPreloadState] = useState<{
    status: 'idle' | 'loading' | 'ready' | 'streaming-only';
    pct: number;
    loadedMB: number;
    totalMB: number;
    speedMBs: number;
  }>({ status: 'idle', pct: 0, loadedMB: 0, totalMB: 0, speedMBs: 0 });
  const [dismissedPreloadOverlay, setDismissedPreloadOverlay] = useState(false);

  const isMobileDevice = useMemo(
    () => typeof navigator !== 'undefined' && /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent),
    []
  );

  // Detect if viewer is on a separate device/network from the host PC (Tailscale, Serveo, Cloudflare, LAN, Android).
  // Non-local viewers intentionally sit ~2.5s behind the host so they always maintain a smooth buffer cushion
  // while keeping their own video, voice, and music 100% in lip-sync!
  const isNonLocalViewer = useMemo(() => {
    try {
      const target = getApiBaseUrl(serverUrl) || window.location.origin;
      const host = new URL(target).hostname.toLowerCase();
      return host !== 'localhost' && host !== '127.0.0.1' && host !== '[::1]';
    } catch {
      return false;
    }
  }, [serverUrl]);

  // Smooth buffer cushion (seconds behind host) for non-local viewers so playback never starves its buffer
  const syncDelaySec = isNonLocalViewer ? 2.5 : 0;

  // Detect if connected through an external public internet tunnel (Serveo / Cloudflare / lhr.life / ngrok)
  // rather than localhost, home LAN Wi-Fi, or direct P2P Tailscale (100.64.0.0/10 / *.ts.net)
  const isRemoteTunnel = useMemo(() => {
    try {
      const target = getApiBaseUrl(serverUrl) || window.location.origin;
      const host = new URL(target).hostname.toLowerCase();
      const tailscaleMatch = host.match(/^100\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/);
      const isTailscaleIp =
        Boolean(tailscaleMatch) && Number(tailscaleMatch![1]) >= 64 && Number(tailscaleMatch![1]) <= 127;
      if (
        host === 'localhost' ||
        host === '127.0.0.1' ||
        host === '[::1]' ||
        host.endsWith('.ts.net') ||
        isTailscaleIp ||
        /^10\./.test(host) ||
        /^192\.168\./.test(host) ||
        /^172\.(1[6-9]|2\d|3[01])\./.test(host)
      ) {
        return false;
      }
      return true;
    } catch {
      return false;
    }
  }, [serverUrl]);

  // Reset per-video state when media changes — and immediately jump to live room time for late-joiners!
  useEffect(() => {
    setStreamMode('default');
    setSelectedAudioIndex(null);
    setScrubSec(null);
    setProbedMeta(null);
    setDuration(media?.durationSec ?? 0);
    setAutoplayBlocked(false);
    setDismissedPreloadOverlay(false);
    setBufferedPct(0);
    publishVideoTime(0);
    isLocallyBufferingRef.current = false;
    lastReportedPctRef.current = -1;
    lastProgressRef.current = { time: 0, atMs: Date.now() };
    lastPlaybackUpdatedAtRef.current = playback.updatedAtMs;

    const willUseServerSeek =
      Boolean(media) &&
      (media!.sourceType === 'local' || media!.sourceType === 'torrent') &&
      (isRemoteTunnel || media!.streamUrl.includes('mode=remux') || media!.streamUrl.includes('mode=transcode'));

    // Only apply room playback position if it actually belongs to this media item (never jump new episodes to old timestamp!)
    const playbackMatchesMedia = Boolean(media && (!playback.mediaId || playback.mediaId === media.id));
    const expectedAtJoin = playbackMatchesMedia
      ? computeExpectedPositionSec(playback, Date.now(), clockOffsetRef.current)
      : 0;
    const targetAtJoin = Math.max(0, expectedAtJoin - (playback.status === 'playing' ? syncDelaySec : 0));
    hlsResumeSecRef.current = targetAtJoin > 1 ? targetAtJoin : 0;
    if (!ffmpegAvailable && willUseServerSeek && Number.isFinite(targetAtJoin) && targetAtJoin > 3) {
      const lead = playback.status === 'playing' ? Math.min(2, measuredLeadSecRef.current) : 0;
      const startSec = Math.max(0, Math.floor(targetAtJoin + lead));
      setStreamStartOffset(startSec);
      setCurrentTime(startSec);
      setIsSeekingStream(true);
      streamRequestedAtRef.current = Date.now();
      lastAutoStreamSeekAtRef.current = Date.now();
    } else {
      setStreamStartOffset(0);
      setCurrentTime(Math.max(0, targetAtJoin || 0));
      setIsSeekingStream(false);
      streamRequestedAtRef.current = Date.now();
    }

    if (media && media.subtitles.length > 0) {
      setActiveSubId(media.subtitles[0].id);
    } else {
      setActiveSubId('off');
    }
  }, [media?.id]);

  // Background probe for torrent duration & real audio track names if not yet available at open
  useEffect(() => {
    if (!media || media.sourceType !== 'torrent' || media.durationSec) return;
    const m = media.streamUrl.match(/\/api\/torrents\/([^/]+)\/files\/(\d+)\/stream/);
    if (!m) return;
    const [, infoHash, fileIndex] = m;
    let cancelled = false;
    const timers: number[] = [];

    const fetchMeta = async () => {
      try {
        const base = getApiBaseUrl(serverUrl);
        const res = await fetch(`${base}/api/torrents/${infoHash}/files/${fileIndex}/meta`);
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as {
          durationSec?: number;
          audioTracks?: AudioTrack[];
          subtitles?: SubtitleTrack[];
        };
        if (cancelled) return;
        if (data.durationSec || data.audioTracks?.length || data.subtitles?.length) {
          setProbedMeta((prev) => ({
            durationSec: data.durationSec || prev?.durationSec,
            audioTracks: data.audioTracks?.length ? data.audioTracks : prev?.audioTracks,
            subtitles: data.subtitles?.length ? data.subtitles : prev?.subtitles,
          }));
        }
        return Boolean(data.durationSec);
      } catch {
        return false;
      }
    };

    void (async () => {
      const ok1 = await fetchMeta();
      if (ok1 || cancelled) return;
      timers.push(
        window.setTimeout(async () => {
          const ok2 = await fetchMeta();
          if (ok2 || cancelled) return;
          timers.push(
            window.setTimeout(() => {
              void fetchMeta();
            }, 6000)
          );
        }, 3000)
      );
    })();

    return () => {
      cancelled = true;
      timers.forEach((t) => window.clearTimeout(t));
    };
  }, [media?.id, media?.durationSec, media?.sourceType, media?.streamUrl, serverUrl]);

  // Shared Multi-Tier ABR VOD HLS playlist URL (used for BOTH Host & Friends by default whenever FFmpeg is available!):
  // - Default 'default' mode loads master.m3u8 (ABR ladder: 1080p High 4.5M / 1080p Crisp 2.4M / 720p Smooth 1.3M)
  //   so Localhost/LAN/Tailscale BOTH lock onto identical 1080p High (CRF 19), while public tunnels auto-adapt seamlessly!
  const hlsPlaylistUrl = useMemo(() => {
    if (!media || !ffmpegAvailable || streamMode === 'remux') return '';
    if (media.sourceType !== 'local' && media.sourceType !== 'torrent') return '';

    const params = new URLSearchParams();
    if (selectedAudioIndex !== null) {
      params.set('audio', String(selectedAudioIndex));
    }

    const useMasterAbr = streamMode === 'default';
    if (!useMasterAbr) {
      const q =
        streamMode === 'transcode-480'
          ? '480'
          : streamMode === 'transcode-720'
            ? '720'
            : streamMode === 'transcode-1080'
              ? '1080'
              : '1080-high';
      params.set('quality', q);
    }
    const qs = params.toString();
    const manifestName = useMasterAbr ? 'master.m3u8' : 'index.m3u8';

    if (media.sourceType === 'torrent') {
      const m = media.streamUrl.match(/\/api\/torrents\/([^/]+)\/files\/(\d+)\/stream/);
      if (!m) return '';
      return resolveMediaUrl(
        `/api/hls/torrent/${m[1]}/${m[2]}/${manifestName}${qs ? `?${qs}` : ''}`,
        serverUrl
      );
    }
    const m = media.streamUrl.match(/\/api\/media\/([^/]+)\/stream/);
    if (!m) return '';
    return resolveMediaUrl(`/api/hls/local/${m[1]}/${manifestName}${qs ? `?${qs}` : ''}`, serverUrl);
  }, [media?.id, media?.sourceType, media?.streamUrl, ffmpegAvailable, streamMode, selectedAudioIndex, serverUrl]);

  const isHlsStream = Boolean(hlsPlaylistUrl) && typeof window !== 'undefined';

  // On Android/mobile OR remote public tunnels (when NOT using HLS), fallback stream uses transcode
  const effectiveAutoUsesTranscode =
    !isHlsStream &&
    (isMobileDevice || isRemoteTunnel) &&
    ffmpegAvailable &&
    streamMode === 'default' &&
    Boolean(media) &&
    (media!.sourceType === 'local' || media!.sourceType === 'torrent') &&
    (isRemoteTunnel ||
      selectedAudioIndex !== null ||
      media!.streamUrl.includes('mode=remux') ||
      media!.streamUrl.includes('mode=transcode'));

  const isServerSeekStream =
    !isHlsStream &&
    Boolean(media) &&
    (media!.sourceType === 'local' || media!.sourceType === 'torrent') &&
    (streamMode === 'remux' ||
      streamMode === 'transcode-1080-high' ||
      streamMode === 'transcode-1080' ||
      streamMode === 'transcode-720' ||
      streamMode === 'transcode-480' ||
      effectiveAutoUsesTranscode ||
      selectedAudioIndex !== null ||
      media!.streamUrl.includes('mode=remux') ||
      media!.streamUrl.includes('mode=transcode'));

  const effectiveOffset = isServerSeekStream ? streamStartOffset : 0;
  const totalDuration = Math.max(probedMeta?.durationSec || 0, media?.durationSec || 0, duration || 0);

  const getRealCurrentTime = () => effectiveOffset + (videoRef.current?.currentTime ?? 0);

  // Compute network stream URL (supports mode=remux|transcode, quality=1080|720|480, audio=<idx> for Sub/Dub, and start=<sec>)
  const networkStreamUrl = (() => {
    if (!media) return '';
    let url = media.streamUrl;
    if (media.sourceType === 'local' || media.sourceType === 'torrent') {
      const [basePath, existingQs] = url.split('?');
      const params = new URLSearchParams(existingQs || '');
      if (streamMode === 'transcode-1080-high') {
        params.set('mode', 'transcode');
        params.set('quality', '1080-high');
      } else if (streamMode === 'transcode-1080') {
        params.set('mode', 'transcode');
        params.set('quality', '1080');
      } else if (streamMode === 'transcode-720') {
        params.set('mode', 'transcode');
        params.set('quality', '720');
      } else if (streamMode === 'transcode-480') {
        params.set('mode', 'transcode');
        params.set('quality', '480');
      } else if (streamMode === 'remux') {
        params.set('mode', 'remux');
        params.set('force', '1');
      } else if (effectiveAutoUsesTranscode) {
        params.set('mode', 'transcode');
        params.set('quality', '1080');
      }
      if (selectedAudioIndex !== null) {
        params.set('audio', String(selectedAudioIndex));
        if (!params.has('mode')) params.set('mode', isMobileDevice || isRemoteTunnel ? 'transcode' : 'remux');
      }
      if (isServerSeekStream && streamStartOffset > 0) {
        params.set('start', String(Math.floor(streamStartOffset)));
      }
      const qs = params.toString();
      url = qs ? `${basePath}?${qs}` : basePath;
    }
    return resolveMediaUrl(url, serverUrl);
  })();

  // Zero-Lag Full Preload Effect: fetches entire video into browser RAM Blob so playback & seeking have 0ms lag!
  useEffect(() => {
    if (preloadAbortRef.current) {
      preloadAbortRef.current.abort();
      preloadAbortRef.current = null;
    }
    if (blobUrlRef.current) {
      URL.revokeObjectURL(blobUrlRef.current);
      blobUrlRef.current = null;
    }
    setPreloadedBlobUrl(null);

    if (!media || !networkStreamUrl || !zeroLagEnabled) {
      setPreloadState({ status: 'idle', pct: 0, loadedMB: 0, totalMB: 0, speedMBs: 0 });
      return;
    }

    // Live FFmpeg remux/transcode or HLS streams manage their own deep streaming buffer
    if (isHlsStream || networkStreamUrl.includes('mode=remux') || networkStreamUrl.includes('mode=transcode')) {
      setPreloadState({ status: 'streaming-only', pct: 0, loadedMB: 0, totalMB: 0, speedMBs: 0 });
      return;
    }

    const controller = new AbortController();
    preloadAbortRef.current = controller;

    const runPreload = async () => {
      let headerTimedOut = false;
      let headerTimer: number | null = null;
      try {
        setPreloadState({ status: 'loading', pct: 0, loadedMB: 0, totalMB: 0, speedMBs: 0 });
        onBufferingChange(true, undefined, false);

        headerTimer = window.setTimeout(() => {
          headerTimedOut = true;
          controller.abort();
        }, 8000);
        const res = await fetch(networkStreamUrl, { signal: controller.signal });
        window.clearTimeout(headerTimer);
        headerTimer = null;
        if (!res.ok || !res.body) {
          setPreloadState({ status: 'streaming-only', pct: 0, loadedMB: 0, totalMB: 0, speedMBs: 0 });
          onBufferingChange(false, undefined, true);
          return;
        }

        const totalBytes = Number(res.headers.get('content-length') || 0);
        if (!totalBytes || totalBytes > MAX_RAM_PRELOAD_BYTES) {
          // Very large file (>600MB) or chunked stream: cancel RAM blob preload and let native progressive buffer handle it
          controller.abort();
          setPreloadState({ status: 'streaming-only', pct: 0, loadedMB: 0, totalMB: 0, speedMBs: 0 });
          onBufferingChange(false, 10, true);
          return;
        }

        const reader = res.body.getReader();
        const chunks: Uint8Array[] = [];
        let loadedBytes = 0;
        const startedAt = performance.now();
        let lastUiUpdate = 0;

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            chunks.push(value);
            loadedBytes += value.byteLength;
            const now = performance.now();
            if (now - lastUiUpdate > 160 || loadedBytes === totalBytes) {
              lastUiUpdate = now;
              const pct = Math.min(100, Math.round((loadedBytes / totalBytes) * 100));
              const elapsedSec = Math.max(0.05, (now - startedAt) / 1000);
              const speedMBs = loadedBytes / (1024 * 1024) / elapsedSec;
              setPreloadState({
                status: 'loading',
                pct,
                loadedMB: Number((loadedBytes / (1024 * 1024)).toFixed(1)),
                totalMB: Number((totalBytes / (1024 * 1024)).toFixed(1)),
                speedMBs: Number(speedMBs.toFixed(1)),
              });
              setBufferedPct(pct);
              if (Math.abs(pct - lastReportedPctRef.current) >= 10) {
                lastReportedPctRef.current = pct;
                onBufferingChange(pct < 100, pct, pct >= 100);
              }
            }
          }
        }

        if (controller.signal.aborted) return;

        const mime = res.headers.get('content-type') || media.mimeType || 'video/mp4';
        const blob = new Blob(chunks as BlobPart[], { type: mime });
        const objectUrl = URL.createObjectURL(blob);
        blobUrlRef.current = objectUrl;
        setPreloadedBlobUrl(objectUrl);
        setBufferedPct(100);
        setPreloadState({
          status: 'ready',
          pct: 100,
          loadedMB: Number((totalBytes / (1024 * 1024)).toFixed(1)),
          totalMB: Number((totalBytes / (1024 * 1024)).toFixed(1)),
          speedMBs: 0,
        });
        onBufferingChange(false, 100, true);
      } catch (err) {
        if (headerTimer !== null) window.clearTimeout(headerTimer);
        if ((err as Error).name === 'AbortError' && !headerTimedOut) return;
        // Fallback smoothly to normal streaming (e.g. if remote CORS blocks fetch or header timed out)
        setPreloadState({ status: 'streaming-only', pct: 0, loadedMB: 0, totalMB: 0, speedMBs: 0 });
        onBufferingChange(false, 0, true);
      }
    };

    void runPreload();

    return () => {
      controller.abort();
      if (blobUrlRef.current) {
        URL.revokeObjectURL(blobUrlRef.current);
        blobUrlRef.current = null;
      }
    };
  }, [media?.id, networkStreamUrl, zeroLagEnabled]);

  // Prevent double-downloading! While optional 100% RAM cache is fetching, don't compete with <video>
  const effectiveVideoSrc = isHlsStream
    ? ''
    : zeroLagEnabled
      ? preloadState.status === 'loading'
        ? ''
        : preloadedBlobUrl || networkStreamUrl
      : networkStreamUrl;

  // Attach lazy-loaded hls.js for shared high-quality VOD HLS playback (60-180s buffer, auto-retry, native seeking!)
  useEffect(() => {
    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }
    const video = videoRef.current;
    if (!video || !isHlsStream || !hlsPlaylistUrl || !media) return;

    let cancelled = false;
    let retryTimer: number | null = null;
    let safariMetaHandler: (() => void) | null = null;
    let networkErrorRetries = 0;
    let mediaErrorRetries = 0;

    const playbackMatchesMedia = !playback.mediaId || playback.mediaId === media.id;
    const initialStart =
      hlsResumeSecRef.current > 1
        ? hlsResumeSecRef.current
        : playbackMatchesMedia
          ? Math.max(
              0,
              computeExpectedPositionSec(playback, Date.now(), clockOffsetRef.current) -
                (playback.status === 'playing' ? syncDelaySec : 0)
            )
          : 0;
    hlsResumeSecRef.current = 0;

    void loadHlsCtor().then((Hls) => {
      if (cancelled || !videoRef.current) return;
      const vid = videoRef.current;

      if (Hls.isSupported()) {
        // NOTE: hls.js sorts master.m3u8 levels ASCENDING by height/bitrate:
        //   0 = 720p Smooth (1.3 Mbps), 1 = 1080p Crisp (2.4 Mbps), 2 = 1080p High (4.5 Mbps CRF 19)
        // On Localhost / LAN / Tailscale: start directly at level 2 (1080p High) for identical BluRay quality!
        // On Serveo / Cloudflare public tunnels: start at level 1 (1080p Crisp) and ABR-adapt smoothly!
        const hls = new Hls({
          enableWorker: true,
          lowLatencyMode: false,
          startPosition: initialStart > 1 ? initialStart : -1,
          startLevel: streamMode === 'default' ? (isRemoteTunnel ? 1 : 2) : -1,
          abrEwmaDefaultEstimate: isRemoteTunnel ? 2_800_000 : 25_000_000,
          abrBandWidthFactor: 0.85,
          abrBandWidthUpFactor: 0.7,
          maxBufferLength: 60,
          maxMaxBufferLength: 180,
          backBufferLength: 45,
          maxBufferHole: 1.5,
          highBufferWatchdogPeriod: 2,
          nudgeMaxRetry: 12,
          fragLoadingTimeOut: 35000,
          fragLoadingMaxRetry: 15,
          fragLoadingRetryDelay: 300,
          manifestLoadingTimeOut: 15000,
          manifestLoadingMaxRetry: 6,
          levelLoadingMaxRetry: 6,
        });
        hlsRef.current = hls;
        hls.loadSource(hlsPlaylistUrl);
        hls.attachMedia(vid);

        hls.on(Hls.Events.MANIFEST_PARSED, (_evt, data) => {
          networkErrorRetries = 0;
          mediaErrorRetries = 0;
          setIsSeekingStream(false);
          const lvlIdx = hls.startLevel >= 0 ? Math.min(data.levels.length - 1, hls.startLevel) : data.levels.length - 1;
          const startLvl = data.levels[Math.max(0, lvlIdx)];
          if (startLvl?.height) {
            setHlsTelemetry((prev) => ({ ...prev, height: startLvl.height }));
          }
          if (playbackStatusRef.current === 'playing') {
            vid.play().then(() => setAutoplayBlocked(false)).catch(() => setAutoplayBlocked(true));
          } else {
            isLocallyBufferingRef.current = false;
            onBufferingChange(false, undefined, true);
          }
        });

        hls.on(Hls.Events.LEVEL_SWITCHED, (_evt, data) => {
          const lvl = hls.levels[data.level];
          if (lvl?.height) {
            setHlsTelemetry((prev) => ({ ...prev, height: lvl.height }));
          }
        });

        hls.on(Hls.Events.ERROR, (_evt, data) => {
          if (!data.fatal || cancelled) return;
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR && networkErrorRetries < 4) {
            networkErrorRetries += 1;
            const delayMs = 1000 * networkErrorRetries;
            if (retryTimer !== null) window.clearTimeout(retryTimer);
            retryTimer = window.setTimeout(() => {
              if (!cancelled && hlsRef.current === hls) {
                hls.startLoad();
              }
            }, delayMs);
          } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaErrorRetries < 3) {
            mediaErrorRetries += 1;
            if (retryTimer !== null) window.clearTimeout(retryTimer);
            retryTimer = window.setTimeout(() => {
              if (!cancelled && hlsRef.current === hls) {
                hls.recoverMediaError();
              }
            }, 800);
          } else {
            setSyncBadge({ label: 'Stream error — hit Re-sync', ok: false });
          }
        });
        return;
      }

      // Safari / iOS native HLS fallback
      if (vid.canPlayType('application/vnd.apple.mpegurl')) {
        vid.src = hlsPlaylistUrl;
        if (initialStart > 1) {
          safariMetaHandler = () => {
            try {
              vid.currentTime = initialStart;
            } catch {
              // ignore
            }
            if (safariMetaHandler) {
              vid.removeEventListener('loadedmetadata', safariMetaHandler);
              safariMetaHandler = null;
            }
          };
          vid.addEventListener('loadedmetadata', safariMetaHandler);
        }
      }
    });

    return () => {
      cancelled = true;
      if (retryTimer !== null) {
        window.clearTimeout(retryTimer);
        retryTimer = null;
      }
      if (safariMetaHandler && videoRef.current) {
        videoRef.current.removeEventListener('loadedmetadata', safariMetaHandler);
        safariMetaHandler = null;
      }
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
    };
  }, [hlsPlaylistUrl, isHlsStream, media?.id, isRemoteTunnel, streamMode]);

  // Poll /api/engine/stats ONLY when user opens the "Stats for Nerds" HUD (0 overhead when closed!)
  useEffect(() => {
    if (!showStatsHud) return;
    let active = true;
    const poll = async () => {
      try {
        const v = videoRef.current;
        if (v && typeof v.getVideoPlaybackQuality === 'function') {
          setDroppedFrames(v.getVideoPlaybackQuality().droppedVideoFrames || 0);
        }
        const base = getApiBaseUrl(serverUrl);
        const res = await fetch(`${base}/api/engine/stats`, { cache: 'no-store' });
        if (res.ok && active) {
          setEngineStats((await res.json()) as EngineStatsSnapshot);
        }
      } catch {
        // ignore transient network errors
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 2000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [showStatsHud, serverUrl]);

  // Apply volume & voice ducking
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const duckFactor = voiceDucking && someoneSpeaking ? 0.35 : 1;
    video.volume = Math.max(0, Math.min(1, volume * duckFactor));
    video.muted = muted;
  }, [volume, muted, voiceDucking, someoneSpeaking]);

  const allSubtitles = useMemo(() => {
    const base = media?.subtitles ?? [];
    const extra = probedMeta?.subtitles ?? [];
    if (!extra.length) return base;
    const seen = new Set(base.map((s) => s.id));
    return [...base, ...extra.filter((s) => !seen.has(s.id))];
  }, [media?.subtitles, probedMeta?.subtitles]);

  // Clean up dangling timers & reset shared clock on unmount
  useEffect(() => {
    return () => {
      if (waitingTimerRef.current !== null) {
        window.clearTimeout(waitingTimerRef.current);
        waitingTimerRef.current = null;
      }
      if (hideTimerRef.current !== null) {
        window.clearTimeout(hideTimerRef.current);
        hideTimerRef.current = null;
      }
      publishVideoTime(0);
    };
  }, []);

  // Manage active HTML5 text track (re-runs after seek/remount so subtitles never vanish!)
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const tracks = video.textTracks;
    for (let i = 0; i < tracks.length; i++) {
      const t = tracks[i];
      t.mode = t.id === activeSubId ? 'showing' : 'disabled';
    }
  }, [activeSubId, allSubtitles, effectiveOffset, effectiveVideoSrc, isHlsStream, media?.id]);

  // External seek requests (e.g. clicking a timestamp in chat)
  useEffect(() => {
    if (!seekTriggerSec || !canControl || !media) return;
    onCommand({ action: 'seek', positionSec: seekTriggerSec.sec });
    onSeekTriggerConsumed?.();
  }, [seekTriggerSec?.seq]);

  const isLocalTimeBuffered = (video: HTMLVideoElement, localTarget: number): boolean => {
    if (localTarget < 0 || video.buffered.length === 0) return false;
    for (let i = 0; i < video.buffered.length; i++) {
      if (localTarget >= video.buffered.start(i) - 0.5 && localTarget <= video.buffered.end(i) + 1.5) {
        return true;
      }
    }
    return false;
  };

  const triggerServerStreamJump = (expectedSec: number, isPlaying: boolean, markAutoCooldown: boolean) => {
    const delayedTarget = Math.max(0, expectedSec - (isPlaying ? syncDelaySec : 0));
    const lead = isPlaying ? Math.min(2, measuredLeadSecRef.current) : 0;
    const rawTarget = Math.max(0, Math.floor(delayedTarget + lead));
    const clamped = totalDuration > 0 ? Math.min(Math.max(0, Math.floor(totalDuration - 2)), rawTarget) : rawTarget;
    streamRequestedAtRef.current = Date.now();
    if (markAutoCooldown) {
      lastAutoStreamSeekAtRef.current = Date.now();
    }
    setIsSeekingStream(true);
    setStreamStartOffset(clamped);
    setCurrentTime(clamped);
  };

  // Authoritative sync effect whenever server playback state updates or src swaps
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !media) return;
    // Ignore stale playback events belonging to a previous episode during rapid media swaps
    if (playback.mediaId && playback.mediaId !== media.id) return;

    const isExplicitRoomUpdate = playback.updatedAtMs !== lastPlaybackUpdatedAtRef.current;
    lastPlaybackUpdatedAtRef.current = playback.updatedAtMs;

    const expected = computeExpectedPositionSec(playback, Date.now(), clockOffsetRef.current);
    const targetPos = Math.max(0, expected - (playback.status === 'playing' ? syncDelaySec : 0));
    isApplyingSyncRef.current = true;

    if (Number.isFinite(targetPos)) {
      if (isServerSeekStream) {
        const realCurrent = streamStartOffset + video.currentTime;
        const drift = Math.abs(realCurrent - targetPos);
        const localTarget = targetPos - streamStartOffset;

        if (video.readyState >= 1 && isLocalTimeBuffered(video, localTarget)) {
          if (drift > (isNonLocalViewer ? 2.0 : 0.75)) {
            try {
              video.currentTime = Math.max(0, localTarget);
            } catch {
              // ignore
            }
          }
        } else if (isExplicitRoomUpdate) {
          // Explicit room Seek/Play/Pause event:
          // - Don't kill/restart FFmpeg unless target is > 6s away (keeps warm buffer intact on Pause/Resume!)
          const jumpThreshold = 6;
          const deltaFromStream = Math.abs(targetPos - realCurrent);
          if (deltaFromStream > jumpThreshold) {
            triggerServerStreamJump(expected, playback.status === 'playing', true);
            isApplyingSyncRef.current = false;
            return;
          }
        }
      } else if (isHlsStream) {
        const drift = Math.abs(video.currentTime - targetPos);
        if (video.readyState >= 1 && (isExplicitRoomUpdate ? drift > 1.5 : drift > 4.0)) {
          try {
            video.currentTime = targetPos;
          } catch {
            // ignore
          }
        }
      } else {
        const drift = Math.abs(video.currentTime - targetPos);
        if (drift > (isNonLocalViewer ? 1.5 : 0.45)) {
          try {
            video.currentTime = targetPos;
          } catch {
            // video metadata not loaded yet
          }
        }
      }
    }

    video.playbackRate = playback.playbackRate || 1;

    if (playback.status === 'playing') {
      // Skip premature play() when HLS hasn't attached or RAM preload is still fetching
      const hasAttachedSource = isHlsStream ? video.readyState >= 1 : Boolean(effectiveVideoSrc);
      if (hasAttachedSource) {
        const p = video.play();
        if (p) {
          p.then(() => setAutoplayBlocked(false)).catch(() => setAutoplayBlocked(true));
        }
      }
    } else {
      video.pause();
    }

    const timer = window.setTimeout(() => {
      isApplyingSyncRef.current = false;
    }, 300);

    return () => window.clearTimeout(timer);
  }, [playback, media?.id, effectiveVideoSrc, isServerSeekStream, isHlsStream, isNonLocalViewer, syncDelaySec]);

  // Zero-loop continuous sync & stall-recovery monitor while playing
  useEffect(() => {
    if (!media || playback.status !== 'playing') {
      setSyncBadge({ label: playback.status === 'paused' ? 'Paused' : 'Ready', ok: true });
      return;
    }

    lastProgressRef.current = {
      time: videoRef.current?.currentTime ?? 0,
      atMs: Date.now(),
    };

    const interval = window.setInterval(() => {
      const video = videoRef.current;
      if (!video) return;

      const now = Date.now();
      const expected = computeExpectedPositionSec(playback, now, clockOffsetRef.current);
      const targetPos = Math.max(0, expected - syncDelaySec);
      const baseRate = playback.playbackRate || 1;

      // 1. Recover if OS/network paused the video unexpectedly while room is playing
      if (video.paused && !autoplayBlocked && video.readyState >= 2) {
        video.play().catch(() => setAutoplayBlocked(true));
      }

      // 2. Track forward playback progress for slow-internet stall watchdog
      if (Math.abs(video.currentTime - lastProgressRef.current.time) > 0.15) {
        lastProgressRef.current = { time: video.currentTime, atMs: now };
      }

      const stalledSec = (now - lastProgressRef.current.atMs) / 1000;
      const sinceLastAutoJumpSec = (now - lastAutoStreamSeekAtRef.current) / 1000;

      // Only reconnect if stream genuinely froze for > 22s AND cooldown (30s) passed — never kill a healthy buffer!
      if (isServerSeekStream && stalledSec > 22 && sinceLastAutoJumpSec >= 30) {
        lastProgressRef.current = { time: 0, atMs: now };
        setSyncBadge({ label: 'Reconnecting…', ok: false });
        triggerServerStreamJump(expected, true, true);
        return;
      }

      if (video.readyState < 2) {
        setSyncBadge({ label: 'Buffering…', ok: true });
        return;
      }

      const bufferedEnd = video.buffered.length > 0 ? video.buffered.end(video.buffered.length - 1) : 0;
      const bufferedAhead = Math.max(0, bufferedEnd - video.currentTime);
      const realTime = (isServerSeekStream ? streamStartOffset : 0) + video.currentTime;
      const driftSec = realTime - targetPos; // negative = behind smooth target, positive = ahead
      const absDrift = Math.abs(driftSec);
      const ms = Math.round(absDrift * 1000);

      if (isServerSeekStream) {
        // Server-side FFmpeg stream: NEVER drain buffer or restart in a loop!
        const localTarget = targetPos - streamStartOffset;
        const comfortZoneSec = isNonLocalViewer ? 2.0 : 0.35;
        const maxRateWindowSec = isMobileDevice ? 12 : 18;

        if (absDrift > 2.5 && isLocalTimeBuffered(video, localTarget)) {
          isApplyingSyncRef.current = true;
          try {
            video.currentTime = Math.max(0, localTarget);
          } catch {
            // ignore
          }
          video.playbackRate = baseRate;
          setSyncBadge({ label: isNonLocalViewer ? 'In Sync (Smooth)' : 'Synced', ok: true });
          window.setTimeout(() => {
            isApplyingSyncRef.current = false;
          }, 250);
          return;
        }

        if (absDrift <= comfortZoneSec) {
          if (video.playbackRate !== baseRate) video.playbackRate = baseRate;
          setSyncBadge({
            label: isNonLocalViewer ? 'In Sync (Smooth)' : `In Sync ±${ms}ms`,
            ok: true,
          });
        } else if (absDrift <= maxRateWindowSec) {
          // CRITICAL: Never speed up if bufferedAhead < 5s — speeding up on a thin buffer causes instant buffering!
          if (driftSec < 0 && bufferedAhead < 5) {
            if (video.playbackRate !== baseRate) video.playbackRate = baseRate;
            setSyncBadge({ label: 'Smooth Buffer', ok: true });
            return;
          }
          // Gentle, buffer-safe speed nudge (max 1.08x — never 1.25x!)
          let factor = 1;
          if (driftSec < 0) {
            factor = absDrift > 5 ? 1.08 : 1.04;
          } else {
            factor = absDrift > 5 ? 0.92 : 0.96;
          }
          const nextRate = Math.max(0.5, Math.min(2, Number((baseRate * factor).toFixed(2))));
          if (video.playbackRate !== nextRate) video.playbackRate = nextRate;
          setSyncBadge({
            label: driftSec < 0 ? `Smoothing (${absDrift.toFixed(1)}s)` : `Syncing (${absDrift.toFixed(1)}s)`,
            ok: true,
          });
        } else if (sinceLastAutoJumpSec >= 30) {
          // > 12s (mobile) or > 18s (desktop) away -> one clean jump straight to smooth target!
          setSyncBadge({ label: 'Syncing to live…', ok: false });
          triggerServerStreamJump(expected, true, true);
        } else {
          // Inside cooldown window -> hold 1.00x if buffer is thin, else gently glide toward room clock
          const factor = driftSec < 0 ? (bufferedAhead < 5 ? 1 : 1.06) : 0.94;
          const nextRate = Math.max(0.5, Math.min(2, Number((baseRate * factor).toFixed(2))));
          if (video.playbackRate !== nextRate) video.playbackRate = nextRate;
          setSyncBadge({ label: `Smoothing (${absDrift.toFixed(1)}s)`, ok: true });
        }
        return;
      }

      // Shared VOD HLS stream: ultra-smooth 60s buffer, NEVER interrupts playback with micro-jumps!
      if (isHlsStream) {
        const comfortSec = isNonLocalViewer ? 2.0 : 0.4;
        if (absDrift <= comfortSec) {
          if (video.playbackRate !== baseRate) video.playbackRate = baseRate;
          setSyncBadge({
            label: isNonLocalViewer ? 'In Sync (Smooth)' : `In Sync ±${ms}ms`,
            ok: true,
          });
          return;
        }
        // If target is already inside our 60s HLS buffer and drift > 4s -> instant 0ms seek!
        if (absDrift > 4 && isLocalTimeBuffered(video, targetPos)) {
          isApplyingSyncRef.current = true;
          try {
            video.currentTime = targetPos;
          } catch {
            // ignore
          }
          video.playbackRate = baseRate;
          setSyncBadge({ label: isNonLocalViewer ? 'In Sync (Smooth)' : 'Synced', ok: true });
          window.setTimeout(() => {
            isApplyingSyncRef.current = false;
          }, 250);
          return;
        }
        // Within 15s: gentle buffer-safe speed glide ONLY when we have >= 5s buffered ahead
        if (absDrift <= 15) {
          if (driftSec < 0 && bufferedAhead < 5) {
            if (video.playbackRate !== baseRate) video.playbackRate = baseRate;
            setSyncBadge({ label: 'Smooth Buffer', ok: true });
          } else {
            const factor = driftSec < 0 ? (absDrift > 5 ? 1.06 : 1.03) : absDrift > 5 ? 0.94 : 0.97;
            const nextRate = Math.max(0.5, Math.min(2, Number((baseRate * factor).toFixed(2))));
            if (video.playbackRate !== nextRate) video.playbackRate = nextRate;
            setSyncBadge({ label: `Smoothing (${absDrift.toFixed(1)}s)`, ok: true });
          }
          return;
        }
        // Only hard-seek if truly > 15s off AND cooldown (15s) passed
        if (sinceLastAutoJumpSec >= 15) {
          lastAutoStreamSeekAtRef.current = now;
          isApplyingSyncRef.current = true;
          try {
            video.currentTime = targetPos;
          } catch {
            // ignore
          }
          video.playbackRate = baseRate;
          setSyncBadge({ label: 'Synced', ok: true });
          window.setTimeout(() => {
            isApplyingSyncRef.current = false;
          }, 250);
        }
        return;
      }

      // Direct HTTP Byte-Range stream (native MP4/WebM): buffer-safe sync
      if (isNonLocalViewer && absDrift <= 1.8) {
        if (video.playbackRate !== baseRate) video.playbackRate = baseRate;
        setSyncBadge({ label: 'In Sync (Smooth)', ok: true });
        return;
      }
      const correction = calculateDriftCorrection(realTime, targetPos, baseRate);
      if (correction.action === 'none') {
        if (video.playbackRate !== baseRate) video.playbackRate = baseRate;
        setSyncBadge({ label: isNonLocalViewer ? 'In Sync (Smooth)' : `In Sync ±${ms}ms`, ok: true });
      } else if (correction.action === 'rate') {
        if (driftSec < 0 && bufferedAhead < 5) {
          if (video.playbackRate !== baseRate) video.playbackRate = baseRate;
          setSyncBadge({ label: 'Smooth Buffer', ok: true });
        } else {
          const gentleRate =
            driftSec < 0 ? Math.min(correction.suggestedRate, baseRate * 1.06) : Math.max(correction.suggestedRate, baseRate * 0.94);
          video.playbackRate = Number(gentleRate.toFixed(2));
          setSyncBadge({ label: `Smoothing (${ms}ms)`, ok: true });
        }
      } else {
        isApplyingSyncRef.current = true;
        try {
          video.currentTime = correction.targetPositionSec;
        } catch {
          // ignore
        }
        video.playbackRate = baseRate;
        setSyncBadge({ label: 'Re-synced', ok: false });
        window.setTimeout(() => {
          isApplyingSyncRef.current = false;
        }, 250);
      }
    }, 1500);

    return () => window.clearInterval(interval);
  }, [
    media,
    playback,
    isServerSeekStream,
    isHlsStream,
    isNonLocalViewer,
    syncDelaySec,
    isMobileDevice,
    streamStartOffset,
    autoplayBlocked,
    totalDuration,
  ]);

  // Watchdog: browsers stop firing onProgress when paused once their pause buffer fills,
  // so periodically check readyState/buffered while locally buffering to guarantee we NEVER get stuck!
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (!isLocallyBufferingRef.current) return;
      const v = videoRef.current;
      if (!v) return;
      const end = v.buffered.length > 0 ? v.buffered.end(v.buffered.length - 1) : 0;
      const ahead = end - v.currentTime;
    if (isHlsStream) {
      const roundedAhead = Math.max(0, Math.round(ahead));
      setHlsTelemetry((prev) =>
        prev.bufferAheadSec === roundedAhead && (!v.videoHeight || prev.height === v.videoHeight)
          ? prev
          : { height: v.videoHeight || prev.height, bufferAheadSec: roundedAhead }
      );
    }
      if (v.readyState >= 3 || ahead >= 2.5 || (playbackStatusRef.current === 'paused' && v.readyState >= 2)) {
        isLocallyBufferingRef.current = false;
        onBufferingChange(false, undefined, true);
      }
    }, 1200);
    return () => window.clearInterval(timer);
  }, [onBufferingChange]);

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  // Full power-user keyboard shortcuts using a single stable listener
  const keyActionsRef = useRef({
    togglePlay: () => {},
    seekBy: (_d: number) => {},
    toggleFullscreen: () => {},
    togglePip: () => {},
    toggleCinema: () => {},
    toggleMute: () => {},
    stepVolume: (_delta: number) => {},
    toggleSubtitles: () => {},
    toggleStats: () => {},
    toggleShortcuts: () => {},
    hasMedia: false,
  });

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === '?') {
        e.preventDefault();
        keyActionsRef.current.toggleShortcuts();
        return;
      }
      if (!keyActionsRef.current.hasMedia) return;
      const k = e.key.toLowerCase();
      if (e.code === 'Space') {
        e.preventDefault();
        keyActionsRef.current.togglePlay();
      } else if (e.code === 'ArrowRight') {
        e.preventDefault();
        keyActionsRef.current.seekBy(5);
      } else if (e.code === 'ArrowLeft') {
        e.preventDefault();
        keyActionsRef.current.seekBy(-5);
      } else if (e.code === 'ArrowUp') {
        e.preventDefault();
        keyActionsRef.current.stepVolume(0.1);
      } else if (e.code === 'ArrowDown') {
        e.preventDefault();
        keyActionsRef.current.stepVolume(-0.1);
      } else if (k === 'l') {
        keyActionsRef.current.seekBy(10);
      } else if (k === 'j') {
        keyActionsRef.current.seekBy(-10);
      } else if (k === 's') {
        keyActionsRef.current.seekBy(85);
      } else if (k === 'm') {
        keyActionsRef.current.toggleMute();
      } else if (k === 'f') {
        keyActionsRef.current.toggleFullscreen();
      } else if (k === 'p') {
        keyActionsRef.current.togglePip();
      } else if (k === 't') {
        keyActionsRef.current.toggleCinema();
      } else if (k === 'i') {
        keyActionsRef.current.toggleStats();
      } else if (k === 'c') {
        keyActionsRef.current.toggleSubtitles();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const bumpControls = () => {
    setShowControls(true);
    if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    hideTimerRef.current = window.setTimeout(() => {
      if (playback.status === 'playing') setShowControls(false);
    }, 3000);
  };

  const togglePlay = () => {
    if (!media) return;
    if (autoplayBlocked && videoRef.current) {
      videoRef.current.play().then(() => setAutoplayBlocked(false)).catch(() => {});
      return;
    }
    if (!canControl) return;
    const pos = videoRef.current ? getRealCurrentTime() : playback.positionSec;
    onCommand({
      action: playback.status === 'playing' ? 'pause' : 'play',
      positionSec: pos,
    });
  };

  const seekBy = (deltaSec: number) => {
    if (!canControl || !media) return;
    const base = videoRef.current ? getRealCurrentTime() : currentTime;
    const rawTarget = Math.max(0, base + deltaSec);
    const next = totalDuration > 0 ? Math.min(totalDuration, rawTarget) : rawTarget;
    setCurrentTime(next);
    onCommand({ action: 'seek', positionSec: next });
  };

  const commitSeek = (targetSec: number) => {
    if (!canControl || !media) return;
    const clamped = Math.max(0, totalDuration > 0 ? Math.min(totalDuration, targetSec) : targetSec);
    setScrubSec(null);
    setCurrentTime(clamped);
    onCommand({ action: 'seek', positionSec: clamped });
  };

  const handleSeekBarChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!canControl || !media) return;
    setScrubSec(Number(e.target.value));
  };

  const toggleFullscreen = () => {
    if (!containerRef.current) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen();
    } else {
      void containerRef.current.requestFullscreen();
    }
  };

  const togglePip = () => {
    const v = videoRef.current as (HTMLVideoElement & { requestPictureInPicture?: () => Promise<unknown> }) | null;
    if (!v || !document.pictureInPictureEnabled) return;
    if (document.pictureInPictureElement) {
      void document.exitPictureInPicture().catch(() => {});
    } else {
      void v.requestPictureInPicture?.().catch(() => {});
    }
  };

  keyActionsRef.current = {
    togglePlay,
    seekBy,
    toggleFullscreen,
    togglePip,
    toggleCinema: () => onToggleCinemaFocus?.(),
    toggleMute: () => setMuted((m) => !m),
    stepVolume: (delta: number) => {
      setMuted(false);
      setVolume((v) => Math.max(0, Math.min(1, Number((v + delta).toFixed(2)))));
    },
    toggleSubtitles: () => {
      if (activeSubId !== 'off') setActiveSubId('off');
      else if (allSubtitles.length > 0) setActiveSubId(allSubtitles[0].id);
    },
    toggleStats: () => setShowStatsHud((s) => !s),
    toggleShortcuts: () => setShowShortcutsHud((s) => !s),
    hasMedia: Boolean(media),
  };

  const handleUploadSubtitle = async (file: File) => {
    const form = new FormData();
    form.append('file', file);
    const base = getApiBaseUrl(serverUrl);
    const res = await fetch(`${base}/api/subtitles/upload`, { method: 'POST', body: form });
    if (!res.ok) return;
    const sub: SubtitleTrack = await res.json();
    onAddSubtitle(sub);
    setActiveSubId(sub.id);
  };

  const updateNativeBuffer = (v: HTMLVideoElement) => {
    if (preloadState.status === 'ready') {
      setBufferedPct(100);
      if (isLocallyBufferingRef.current) {
        isLocallyBufferingRef.current = false;
        onBufferingChange(false, 100, true);
      }
      return;
    }
    if (v.buffered.length === 0) return;
    const end = v.buffered.end(v.buffered.length - 1);
    const denom = totalDuration || (Number.isFinite(v.duration) ? v.duration : 0);
    const realEnd = effectiveOffset + end;
    const pct = denom && Number.isFinite(denom) ? Math.min(100, Math.round((realEnd / denom) * 100)) : bufferedPct;
    if (denom && Number.isFinite(denom)) {
      setBufferedPct(pct);
    }
    const ahead = end - v.currentTime;
    if (isHlsStream) {
      const roundedAhead = Math.max(0, Math.round(ahead));
      setHlsTelemetry((prev) =>
        prev.bufferAheadSec === roundedAhead && (!v.videoHeight || prev.height === v.videoHeight)
          ? prev
          : { height: v.videoHeight || prev.height, bufferAheadSec: roundedAhead }
      );
    }

    // Crucial fix: clear stuck "Buffering..." even while room is PAUSED (e.g. Auto-Pause when a friend buffers)
    // as soon as the browser buffers 3.5+ seconds ahead or reaches HAVE_FUTURE_DATA!
    if (isLocallyBufferingRef.current && (v.readyState >= 3 || ahead >= 3.5)) {
      isLocallyBufferingRef.current = false;
      lastReportedPctRef.current = pct;
      onBufferingChange(false, pct, true);
      return;
    }

    if (preloadState.status === 'streaming-only' && Math.abs(pct - lastReportedPctRef.current) >= 15) {
      lastReportedPctRef.current = pct;
      const stillStarved = playbackStatusRef.current === 'playing' && ahead < 2 && v.readyState < 3;
      isLocallyBufferingRef.current = stillStarved;
      onBufferingChange(stillStarved, pct, ahead >= 4 || pct >= 95);
    }
  };

  const audioTracks = probedMeta?.audioTracks?.length ? probedMeta.audioTracks : media?.audioTracks ?? [];
  const subAudioTrack = audioTracks.find((a) => a.kind === 'sub');
  const dubAudioTrack = audioTracks.find((a) => a.kind === 'dub');
  const tagalogAudioTrack = audioTracks.find((a) => a.kind === 'tagalog');
  const effectiveAudioIndex =
    selectedAudioIndex ?? audioTracks.find((a) => a.isDefault)?.index ?? audioTracks[0]?.index ?? null;

  const handleSelectAudioTrack = (trackIndex: number, kind?: 'sub' | 'dub' | 'tagalog' | 'other') => {
    const resumeSec = Math.max(0, Math.floor(getRealCurrentTime()));
    if (isHlsStream) {
      hlsResumeSecRef.current = resumeSec;
    } else if (resumeSec > 1) {
      setStreamStartOffset(resumeSec);
      setIsSeekingStream(true);
    }
    setSelectedAudioIndex(trackIndex);
    if (kind === 'sub' && allSubtitles.length > 0) {
      setActiveSubId(allSubtitles[0].id);
    } else if (kind === 'dub' || kind === 'tagalog') {
      setActiveSubId('off');
    }
  };

  const handleChangeStreamMode = (
    nextMode: 'default' | 'remux' | 'transcode-1080-high' | 'transcode-1080' | 'transcode-720' | 'transcode-480'
  ) => {
    const resumeSec = Math.max(0, Math.floor(getRealCurrentTime()));
    if (nextMode !== 'remux' && ffmpegAvailable) {
      hlsResumeSecRef.current = resumeSec;
      setStreamStartOffset(0);
      setIsSeekingStream(false);
    } else if (nextMode === 'remux' && resumeSec > 1) {
      setStreamStartOffset(resumeSec);
      setIsSeekingStream(true);
    }
    setStreamMode(nextMode);
  };

  const resolveSubtitleUrl = (rawUrl: string): string => {
    let url = rawUrl;
    if (effectiveOffset > 0 && url.startsWith('/api/')) {
      const sep = url.includes('?') ? '&' : '?';
      url = `${url}${sep}offset=${Math.floor(effectiveOffset)}`;
    }
    return resolveMediaUrl(url, serverUrl);
  };

  const readyMembersCount = members.filter((m) => m.readyToPlay).length;
  const displayTime = scrubSec ?? currentTime;
  const sliderMax = totalDuration > 0 ? totalDuration : Math.max(displayTime + 30, 100);
  const playedPct = sliderMax > 0 ? Math.min(100, (displayTime / sliderMax) * 100) : 0;
  const showPreloadCard =
    Boolean(media) &&
    preloadState.status === 'loading' &&
    playback.status === 'paused' &&
    !dismissedPreloadOverlay;

  return (
    <div
      ref={containerRef}
      onMouseMove={bumpControls}
      onMouseLeave={() => {
        if (playback.status === 'playing') setShowControls(false);
      }}
      className="relative w-full h-full bg-[#04050a] flex flex-col justify-center overflow-hidden select-none group"
    >
      {media ? (
        <>
          <video
            ref={videoRef}
            key={isHlsStream ? `hls-${media.id}` : effectiveVideoSrc}
            src={isHlsStream ? undefined : effectiveVideoSrc}
            preload="auto"
            crossOrigin="anonymous"
            playsInline
            onClick={() => {
              // On touch phones, tapping the video toggles controls cleanly without accidentally pausing the whole room
              if (window.innerWidth < 640) {
                setShowControls((prev) => {
                  const next = !prev;
                  if (next) bumpControls();
                  return next;
                });
                return;
              }
              togglePlay();
            }}
            onLoadedMetadata={(e) => {
              const v = e.currentTarget;
              setIsSeekingStream(false);
              if (Number.isFinite(v.duration) && v.duration > 0) {
                setDuration((prev) => (isServerSeekStream ? Math.max(prev, effectiveOffset + v.duration) : v.duration));
              }
              // Re-apply active subtitle track immediately after metadata loads / track remounts
              for (let i = 0; i < v.textTracks.length; i++) {
                v.textTracks[i].mode = v.textTracks[i].id === activeSubId ? 'showing' : 'disabled';
              }
              if (!isServerSeekStream && (!playback.mediaId || playback.mediaId === media.id)) {
                const expected = computeExpectedPositionSec(playback, Date.now(), clockOffsetRef.current);
                const target = Math.max(0, expected - (playback.status === 'playing' ? syncDelaySec : 0));
                if (target > 0.5 && Number.isFinite(target) && Math.abs(v.currentTime - target) > 1.5) {
                  try {
                    v.currentTime = target;
                  } catch {
                    // ignore
                  }
                }
              }
              if (playback.status === 'playing') {
                v.play().catch(() => setAutoplayBlocked(true));
              } else {
                isLocallyBufferingRef.current = false;
                onBufferingChange(false, undefined, true);
              }
            }}
            onDurationChange={(e) => {
              const v = e.currentTarget;
              if (Number.isFinite(v.duration) && v.duration > 0) {
                setDuration((prev) => (isServerSeekStream ? Math.max(prev, effectiveOffset + v.duration) : v.duration));
              }
            }}
            onProgress={(e) => updateNativeBuffer(e.currentTarget)}
            onTimeUpdate={(e) => {
              const realTime = effectiveOffset + e.currentTarget.currentTime;
              setCurrentTime(realTime);
              publishVideoTime(realTime);
              updateNativeBuffer(e.currentTarget);
            }}
            onWaiting={(e) => {
              const v = e.currentTarget;
              if (waitingTimerRef.current) window.clearTimeout(waitingTimerRef.current);
              waitingTimerRef.current = window.setTimeout(() => {
                // Only report buffering if the room is actually playing AND the video is genuinely starved for 3.5s
                if (playbackStatusRef.current !== 'playing') return;
                const end = v.buffered.length > 0 ? v.buffered.end(v.buffered.length - 1) : 0;
                const ahead = end - v.currentTime;
    if (isHlsStream) {
      const roundedAhead = Math.max(0, Math.round(ahead));
      setHlsTelemetry((prev) =>
        prev.bufferAheadSec === roundedAhead && (!v.videoHeight || prev.height === v.videoHeight)
          ? prev
          : { height: v.videoHeight || prev.height, bufferAheadSec: roundedAhead }
      );
    }
                if (v.readyState >= 3 && ahead >= 1.5) return;
                isLocallyBufferingRef.current = true;
                onBufferingChange(true);
              }, 3500);
            }}
            onPause={() => {
              if (waitingTimerRef.current) {
                window.clearTimeout(waitingTimerRef.current);
                waitingTimerRef.current = null;
              }
              const v = videoRef.current;
              if (isLocallyBufferingRef.current && v && v.readyState >= 3) {
                isLocallyBufferingRef.current = false;
                onBufferingChange(false, undefined, true);
              }
            }}
            onPlaying={(e) => {
              if (playbackStatusRef.current !== 'playing') {
                e.currentTarget.pause();
                return;
              }
              if (waitingTimerRef.current) {
                window.clearTimeout(waitingTimerRef.current);
                waitingTimerRef.current = null;
              }
              if (streamRequestedAtRef.current > 0) {
                const startupSec = (Date.now() - streamRequestedAtRef.current) / 1000;
                if (startupSec >= 0.4 && startupSec <= 8) {
                  const clamped = Math.max(1.2, Math.min(4.5, startupSec + 0.5));
                  measuredLeadSecRef.current = Number((measuredLeadSecRef.current * 0.6 + clamped * 0.4).toFixed(2));
                }
                streamRequestedAtRef.current = 0;
              }
              lastProgressRef.current = { time: videoRef.current?.currentTime ?? 0, atMs: Date.now() };
              isLocallyBufferingRef.current = false;
              setIsSeekingStream(false);
              onBufferingChange(false, undefined, true);
            }}
            onCanPlay={() => {
              if (waitingTimerRef.current) {
                window.clearTimeout(waitingTimerRef.current);
                waitingTimerRef.current = null;
              }
              isLocallyBufferingRef.current = false;
              setIsSeekingStream(false);
              onBufferingChange(false, undefined, true);
            }}
            onCanPlayThrough={() => {
              if (waitingTimerRef.current) {
                window.clearTimeout(waitingTimerRef.current);
                waitingTimerRef.current = null;
              }
              isLocallyBufferingRef.current = false;
              setIsSeekingStream(false);
              onBufferingChange(false, undefined, true);
            }}
            onSeeked={() => {
              const v = videoRef.current;
              if (v && v.readyState >= 3 && isLocallyBufferingRef.current) {
                isLocallyBufferingRef.current = false;
                onBufferingChange(false, undefined, true);
              }
            }}
            onError={() => {
              // Auto-recover if a live FFmpeg stream drops on mobile/slow internet (respecting cooldown)
              const now = Date.now();
              if (
                isServerSeekStream &&
                playback.status === 'playing' &&
                now - lastAutoStreamSeekAtRef.current >= 10000
              ) {
                const expected = computeExpectedPositionSec(playback, now, clockOffsetRef.current);
                window.setTimeout(() => {
                  triggerServerStreamJump(expected, true, true);
                }, 1500);
              }
            }}
            onEnded={() => {
              if (canControl && queueCount > 0) {
                onNextInQueue(media.id);
              }
            }}
            className="w-full h-full object-contain cursor-pointer"
          >
            {allSubtitles.map((sub) => (
              <track
                key={`${sub.id}-${effectiveOffset}`}
                id={sub.id}
                kind="subtitles"
                label={sub.label}
                src={resolveSubtitleUrl(sub.url)}
                default={sub.id === activeSubId}
              />
            ))}
          </video>

          {/* Subtle center indicator while server-side FFmpeg jumps to a new timestamp */}
          {isSeekingStream && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center z-10">
              <div className="px-4 py-2 rounded-xl bg-black/80 border border-white/15 backdrop-blur flex items-center gap-2 text-xs font-semibold text-white shadow-xl">
                <Loader2 className="w-4 h-4 animate-spin text-zinc-200" />
                <span>Jumping to {formatTimeSec(effectiveOffset)}…</span>
              </div>
            </div>
          )}

          {/* Top Cinema Glass HUD (responsive 2-row stack on phones, single-row on desktop — zero overlap!) */}
          <div
            className={`absolute top-0 inset-x-0 px-2.5 sm:px-4 py-2 sm:py-3 bg-black/75 backdrop-blur-md border-b border-white/10 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1.5 sm:gap-3 transition-opacity duration-200 ${
              showControls || playback.status === 'paused' ? 'opacity-100' : 'opacity-0 pointer-events-none'
            }`}
          >
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
                {currentSeBadge && (
                  <button
                    type="button"
                    onClick={() => setEpDrawerOpen((v) => !v)}
                    title="Switch Season or Episode"
                    className="text-[10px] font-mono font-bold px-1.5 sm:px-2 py-0.5 rounded-md bg-white text-[#09090b] shrink-0 cursor-pointer hover:opacity-90"
                  >
                    {currentSeBadge}
                  </button>
                )}
                <h2 className="text-xs sm:text-sm font-bold text-white truncate min-w-0 flex-1 drop-shadow">
                  {currentEpMeta?.cleanShowName || media.title}
                </h2>
                <span
                  className={`text-[10px] px-2 py-0.5 rounded-full font-semibold border shrink-0 backdrop-blur ${
                    syncBadge.ok
                      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                      : 'bg-amber-500/15 text-amber-300 border-amber-500/35'
                  }`}
                >
                  {syncBadge.label}
                </span>

                {isHlsStream && (
                  <button
                    type="button"
                    onClick={() => setShowStatsHud((v) => !v)}
                    title="Click (or press I) to toggle live Engine & Buffer Stats"
                    className={`hidden sm:inline-flex text-[10px] font-mono px-2 py-0.5 rounded-full font-semibold border items-center gap-1 shrink-0 cursor-pointer transition hover:bg-white/15 ${
                      hlsTelemetry.bufferAheadSec >= 12
                        ? 'bg-emerald-500/15 text-emerald-200 border-emerald-500/35'
                        : hlsTelemetry.bufferAheadSec >= 4
                          ? 'bg-amber-500/15 text-amber-200 border-amber-500/35'
                          : 'bg-white/10 text-zinc-200 border-white/15'
                    }`}
                  >
                    <Activity className="w-3 h-3" />
                    {hlsTelemetry.height || 1080}p · {hlsTelemetry.bufferAheadSec}s buf
                  </button>
                )}

                {!isHlsStream && preloadState.status === 'ready' && (
                  <span className="hidden sm:inline-flex text-[10px] px-2 py-0.5 rounded-full font-semibold bg-cyan-500/20 text-cyan-200 border border-cyan-400/40 items-center gap-1 shrink-0">
                    <Zap className="w-3 h-3" />
                    100% Preloaded
                  </span>
                )}

                {!isHlsStream && preloadState.status === 'loading' && (
                  <span className="text-[10px] px-2 py-0.5 rounded-full font-semibold bg-violet-500/25 text-violet-200 border border-violet-400/40 flex items-center gap-1 shrink-0">
                    <Loader2 className="w-3 h-3 animate-spin" />
                    {preloadState.pct}%
                  </span>
                )}

                {members.length > 1 && (
                  <span className="hidden sm:inline-flex text-[10px] px-2 py-0.5 rounded-full font-medium bg-black/50 text-slate-200 border border-white/15 items-center gap-1 shrink-0">
                    <Users className="w-3 h-3 text-emerald-400" />
                    Ready {readyMembersCount}/{members.length}
                  </span>
                )}
              </div>
              {media.subtitle && <p className="hidden sm:block text-[11px] text-slate-300/75 truncate">{media.subtitle}</p>}
            </div>

            <div className="flex items-center gap-1.5 sm:gap-2 overflow-x-auto max-w-full shrink-0 pb-0.5 sm:pb-0">
              {/* Instant SUB / DUB / TAG Toggle when multi-audio is available */}
              {((subAudioTrack && dubAudioTrack) || tagalogAudioTrack) && (
                <div className="flex items-center bg-black/75 border border-white/15 rounded-lg p-0.5 backdrop-blur shrink-0">
                  {subAudioTrack && (
                    <button
                      type="button"
                      onClick={() => handleSelectAudioTrack(subAudioTrack.index, 'sub')}
                      className={`px-2 py-0.5 rounded-md text-[10px] font-bold transition cursor-pointer ${
                        effectiveAudioIndex === subAudioTrack.index
                          ? 'wl-btn-accent'
                          : 'text-zinc-300 hover:text-white'
                      }`}
                      title="Japanese Audio + Subtitles"
                    >
                      SUB
                    </button>
                  )}
                  {dubAudioTrack && (
                    <button
                      type="button"
                      onClick={() => handleSelectAudioTrack(dubAudioTrack.index, 'dub')}
                      className={`px-2 py-0.5 rounded-md text-[10px] font-bold transition cursor-pointer ${
                        effectiveAudioIndex === dubAudioTrack.index
                          ? 'wl-btn-accent'
                          : 'text-zinc-300 hover:text-white'
                      }`}
                      title="English Dubbed Audio"
                    >
                      DUB
                    </button>
                  )}
                  {tagalogAudioTrack && (
                    <button
                      type="button"
                      onClick={() => handleSelectAudioTrack(tagalogAudioTrack.index, 'tagalog')}
                      className={`px-2 py-0.5 rounded-md text-[10px] font-bold transition cursor-pointer ${
                        effectiveAudioIndex === tagalogAudioTrack.index
                          ? 'wl-btn-accent'
                          : 'text-zinc-300 hover:text-white'
                      }`}
                      title="Tagalog Dubbed Audio"
                    >
                      TAG
                    </button>
                  )}
                </div>
              )}

              {canControl && (onBrowseEpisode || siblingEpisodes.length > 1) && (
                <button
                  type="button"
                  onClick={() => setEpDrawerOpen((v) => !v)}
                  className={`px-2 sm:px-2.5 py-1 rounded-lg border text-[11px] sm:text-xs font-medium flex items-center gap-1 backdrop-blur cursor-pointer transition shrink-0 ${
                    epDrawerOpen
                      ? 'wl-btn-accent border-transparent'
                      : 'bg-white/12 hover:bg-white/20 border-white/10 text-white'
                  }`}
                  title="Pick or Switch Season & Episode"
                >
                  <ListVideo className="w-3.5 h-3.5" />
                  <span>Eps</span>
                </button>
              )}

              {!isHlsStream && (
                <button
                  type="button"
                  onClick={() => setZeroLagEnabled((v) => !v)}
                  title="Optional 100% RAM Cache: downloads full episode into memory for zero-lag seeking (Fast Stream is on by default)"
                  className={`px-2 sm:px-2.5 py-1 rounded-lg text-[11px] font-semibold flex items-center gap-1 border backdrop-blur transition cursor-pointer shrink-0 ${
                    zeroLagEnabled
                      ? 'wl-pill-active'
                      : 'bg-black/55 border-white/15 text-zinc-400 hover:text-white'
                  }`}
                >
                  <HardDriveDownload className="w-3.5 h-3.5" />
                  <span className="hidden lg:inline">{zeroLagEnabled ? 'RAM Cache' : 'Fast Stream'}</span>
                </button>
              )}

              {(media.sourceType === 'local' || media.sourceType === 'torrent') && ffmpegAvailable && (
                <select
                  value={streamMode}
                  onChange={(e) =>
                    handleChangeStreamMode(
                      e.target.value as
                        | 'default'
                        | 'remux'
                        | 'transcode-1080-high'
                        | 'transcode-1080'
                        | 'transcode-720'
                        | 'transcode-480'
                    )
                  }
                  title="Stream quality & adaptive engine mode"
                  className="bg-black/70 border border-white/15 text-[11px] text-slate-200 rounded-lg px-2 py-1 outline-none cursor-pointer backdrop-blur shrink-0 max-w-36 sm:max-w-none"
                >
                  <option value="default">Auto (1080p ABR)</option>
                  <option value="transcode-1080-high">1080p High (Max)</option>
                  <option value="transcode-1080">1080p Crisp</option>
                  <option value="transcode-720">720p Smooth</option>
                  <option value="transcode-480">480p Data Saver</option>
                  <option value="remux">Original (Direct Remux)</option>
                </select>
              )}

              <button
                type="button"
                onClick={onOpenMediaPicker}
                className="px-2 sm:px-2.5 py-1 rounded-lg bg-white/12 hover:bg-white/20 border border-white/10 text-[11px] sm:text-xs font-medium text-white flex items-center gap-1 backdrop-blur cursor-pointer shrink-0"
              >
                <Film className="w-3.5 h-3.5" />
                <span>Change</span>
              </button>
            </div>
          </div>

          {/* Live "Stats for Nerds" Engine Overlay (toggle via I key or clicking the 1080p · Xs buf pill) */}
          {showStatsHud && (
            <div
              onClick={(e) => e.stopPropagation()}
              className="absolute top-14 left-3 z-20 w-72 rounded-xl bg-black/85 border border-white/15 backdrop-blur-md p-3 text-[11px] font-mono text-zinc-200 shadow-2xl space-y-1.5"
            >
              <div className="flex items-center justify-between border-b border-white/10 pb-1.5 mb-1">
                <span className="font-bold text-white flex items-center gap-1.5">
                  <Activity className="w-3.5 h-3.5 text-emerald-400" />
                  WLauncher Engine Stats
                </span>
                <button
                  type="button"
                  onClick={() => setShowStatsHud(false)}
                  className="text-zinc-400 hover:text-white cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="flex justify-between"><span className="text-zinc-400">Engine</span><span>{isHlsStream ? 'Shared ABR HLS' : 'Direct Stream'}</span></div>
              <div className="flex justify-between"><span className="text-zinc-400">Resolution</span><span>{videoRef.current?.videoWidth || 1920}×{videoRef.current?.videoHeight || hlsTelemetry.height || 1080}</span></div>
              <div className="flex justify-between"><span className="text-zinc-400">Buffer Ahead</span><span className="text-emerald-300">{hlsTelemetry.bufferAheadSec}s</span></div>
              <div className="flex justify-between"><span className="text-zinc-400">Dropped Frames</span><span>{droppedFrames}</span></div>
              <div className="flex justify-between"><span className="text-zinc-400">Sync State</span><span>{syncBadge.label}</span></div>
              {engineStats && (
                <>
                  <div className="border-t border-white/10 my-1" />
                  <div className="flex justify-between"><span className="text-zinc-400">Server RAM Cache</span><span className="text-emerald-300">{engineStats.hls.ramCacheMB}/{engineStats.hls.ramCacheLimitMB} MB ({engineStats.hls.cacheHitRatePct}% hit)</span></div>
                  <div className="flex justify-between"><span className="text-zinc-400">FFmpeg Workers</span><span>{engineStats.hls.activeWorkers} active · {engineStats.hls.cachedSegments} segs</span></div>
                  <div className="flex justify-between"><span className="text-zinc-400">Host Process RAM</span><span>{engineStats.memoryMB} MB</span></div>
                </>
              )}
            </div>
          )}

          {/* Keyboard Shortcuts Cheat Sheet (? key) */}
          {showShortcutsHud && (
            <div
              onClick={(e) => e.stopPropagation()}
              className="absolute top-14 right-3 z-20 w-72 rounded-xl bg-black/90 border border-white/15 backdrop-blur-md p-3.5 text-xs text-zinc-200 shadow-2xl space-y-2"
            >
              <div className="flex items-center justify-between border-b border-white/10 pb-1.5">
                <span className="font-bold text-white flex items-center gap-1.5">
                  <Keyboard className="w-3.5 h-3.5 text-zinc-300" />
                  Keyboard Shortcuts
                </span>
                <button
                  type="button"
                  onClick={() => setShowShortcutsHud(false)}
                  className="text-zinc-400 hover:text-white cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="grid grid-cols-2 gap-y-1.5 text-[11px]">
                <span className="text-zinc-400">Space</span><span className="text-right">Play / Pause</span>
                <span className="text-zinc-400">← / →</span><span className="text-right">Seek ±5s</span>
                <span className="text-zinc-400">J / L</span><span className="text-right">Seek ±10s</span>
                <span className="text-zinc-400">S</span><span className="text-right">Skip OP (+85s)</span>
                <span className="text-zinc-400">↑ / ↓ / M</span><span className="text-right">Volume / Mute</span>
                <span className="text-zinc-400">C</span><span className="text-right">Toggle Subtitles</span>
                <span className="text-zinc-400">T</span><span className="text-right">Cinema Focus Mode</span>
                <span className="text-zinc-400">P</span><span className="text-right">Picture-in-Picture</span>
                <span className="text-zinc-400">F</span><span className="text-right">Fullscreen</span>
                <span className="text-zinc-400">I / ?</span><span className="text-right">Stats / Shortcuts</span>
              </div>
            </div>
          )}

          {/* In-Player Season & Episode Switcher Panel */}
          {epDrawerOpen && (
            <div
              onClick={(e) => e.stopPropagation()}
              className="wl-animate-modal absolute top-14 right-4 z-20 w-[min(92vw,390px)] max-h-[75%] overflow-y-auto rounded-2xl bg-[#111113]/95 border border-white/15 shadow-2xl backdrop-blur-xl p-4 space-y-3.5"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <h3 className="text-xs font-bold text-white flex items-center gap-1.5">
                    <ListVideo className="w-3.5 h-3.5 text-zinc-300" />
                    Season &amp; Episode Switcher
                  </h3>
                  <p className="text-[11px] text-zinc-400 truncate">
                    {currentEpMeta?.cleanShowName || media.title}
                    {currentSeBadge ? ` · ${currentSeBadge}` : ''}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setEpDrawerOpen(false)}
                  className="p-1 rounded-lg hover:bg-white/10 text-zinc-400 hover:text-white cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Quick Prev / Next Episode Buttons */}
              {currentEpMeta?.episode !== undefined && (
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={currentEpMeta.episode <= 1}
                    onClick={() =>
                      handleJumpSeasonEpisode(currentEpMeta.season ?? 1, currentEpMeta.episode! - 1)
                    }
                    className="px-3 py-2 rounded-xl bg-white/8 hover:bg-white/15 disabled:opacity-35 border border-white/10 text-xs font-semibold text-white flex items-center justify-center gap-1 cursor-pointer"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                    Prev (EP {String(Math.max(1, currentEpMeta.episode - 1)).padStart(2, '0')})
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      handleJumpSeasonEpisode(currentEpMeta.season ?? 1, currentEpMeta.episode! + 1)
                    }
                    className="px-3 py-2 rounded-xl wl-btn-accent text-xs font-bold flex items-center justify-center gap-1 cursor-pointer"
                  >
                    Next (EP {String(currentEpMeta.episode + 1).padStart(2, '0')})
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {/* Batch / Season Pack Episodes inside Active Torrent */}
              {activeTorrentForMedia && siblingEpisodes.length > 1 && (
                <div className="space-y-2 pt-2 border-t border-white/10">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold text-zinc-300">
                      Episodes in This Torrent ({siblingEpisodes.length})
                    </span>
                  </div>

                  {siblingSeasons.length > 1 && (
                    <div className="flex items-center gap-1 flex-wrap">
                      <button
                        type="button"
                        onClick={() => setDrawerSeasonTab('all')}
                        className={`px-2 py-0.5 rounded-md text-[10px] font-semibold border cursor-pointer ${
                          drawerSeasonTab === 'all'
                            ? 'wl-btn-accent border-transparent'
                            : 'bg-white/5 border-white/10 text-zinc-300'
                        }`}
                      >
                        All
                      </button>
                      {siblingSeasons.map((s) => (
                        <button
                          key={s}
                          type="button"
                          onClick={() => setDrawerSeasonTab(String(s))}
                          className={`px-2 py-0.5 rounded-md text-[10px] font-semibold border cursor-pointer ${
                            drawerSeasonTab === String(s)
                              ? 'wl-btn-accent border-transparent'
                              : 'bg-white/5 border-white/10 text-zinc-300'
                          }`}
                        >
                          S{String(s).padStart(2, '0')}
                        </button>
                      ))}
                    </div>
                  )}

                  <div className="grid grid-cols-4 gap-1.5 max-h-44 overflow-y-auto pr-1">
                    {siblingEpisodes
                      .filter((f) => drawerSeasonTab === 'all' || String(f.season) === drawerSeasonTab)
                      .map((f, idx) => {
                        const targetId = `torrent-${activeTorrentForMedia.infoHash.slice(0, 10)}-${f.index}`;
                        const isCur = media.id === targetId;
                        const isBusy = switchingEpKey === `${activeTorrentForMedia.infoHash}:${f.index}`;
                        const label =
                          f.episode !== undefined
                            ? `EP ${String(f.episode).padStart(2, '0')}`
                            : `#${idx + 1}`;
                        return (
                          <button
                            key={f.index}
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handlePlaySiblingFile(activeTorrentForMedia.infoHash, f.index)}
                            title={f.name}
                            className={`px-2 py-1.5 rounded-lg text-[11px] font-mono font-bold border transition cursor-pointer ${
                              isCur
                                ? 'wl-btn-accent border-transparent'
                                : 'bg-white/5 border-white/10 text-zinc-200 hover:bg-white/15'
                            }`}
                          >
                            {isBusy ? '…' : label}
                          </button>
                        );
                      })}
                  </div>
                </div>
              )}

              {/* Pick Any Season & Episode in Torrent Browser */}
              {onBrowseEpisode && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    handleJumpSeasonEpisode(pickerSeason, pickerEpisode);
                  }}
                  className="space-y-2.5 pt-2 border-t border-white/10"
                >
                  <span className="text-[11px] font-semibold text-zinc-300 block">
                    Pick Any Season &amp; Episode
                  </span>
                  <input
                    type="text"
                    value={pickerShow}
                    onChange={(e) => setPickerShow(e.target.value)}
                    placeholder="Anime or TV show name..."
                    className="w-full bg-[#09090b] border border-white/15 rounded-lg px-2.5 py-1.5 text-xs text-white outline-none focus:border-white/40"
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <div className="flex items-center justify-between gap-1 bg-[#09090b] border border-white/15 rounded-xl px-2.5 py-1.5">
                      <span className="text-[11px] font-medium text-zinc-400">Season</span>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => setPickerSeason((s) => Math.max(1, s - 1))}
                          className="w-6 h-6 rounded-md bg-white/8 hover:bg-white/15 border border-white/10 text-zinc-200 text-xs font-bold flex items-center justify-center cursor-pointer transition"
                          aria-label="Decrease season"
                        >
                          −
                        </button>
                        <input
                          type="number"
                          min={1}
                          max={50}
                          value={pickerSeason}
                          onChange={(e) => setPickerSeason(Math.max(1, Number(e.target.value) || 1))}
                          className="w-8 bg-transparent text-center font-mono text-xs font-bold text-white outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => setPickerSeason((s) => Math.min(50, s + 1))}
                          className="w-6 h-6 rounded-md bg-white/8 hover:bg-white/15 border border-white/10 text-zinc-200 text-xs font-bold flex items-center justify-center cursor-pointer transition"
                          aria-label="Increase season"
                        >
                          +
                        </button>
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-1 bg-[#09090b] border border-white/15 rounded-xl px-2.5 py-1.5">
                      <span className="text-[11px] font-medium text-zinc-400">Episode</span>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => setPickerEpisode((ep) => Math.max(1, ep - 1))}
                          className="w-6 h-6 rounded-md bg-white/8 hover:bg-white/15 border border-white/10 text-zinc-200 text-xs font-bold flex items-center justify-center cursor-pointer transition"
                          aria-label="Decrease episode"
                        >
                          −
                        </button>
                        <input
                          type="number"
                          min={1}
                          max={2000}
                          value={pickerEpisode}
                          onChange={(e) => setPickerEpisode(Math.max(1, Number(e.target.value) || 1))}
                          className="w-9 bg-transparent text-center font-mono text-xs font-bold text-white outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => setPickerEpisode((ep) => Math.min(2000, ep + 1))}
                          className="w-6 h-6 rounded-md bg-white/8 hover:bg-white/15 border border-white/10 text-zinc-200 text-xs font-bold flex items-center justify-center cursor-pointer transition"
                          aria-label="Increase episode"
                        >
                          +
                        </button>
                      </div>
                    </div>
                  </div>
                  <button
                    type="submit"
                    className="w-full py-2 rounded-xl wl-btn-accent text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Search className="w-3.5 h-3.5" />
                    Find S{String(pickerSeason).padStart(2, '0')}E{String(pickerEpisode).padStart(2, '0')} in Torrents
                  </button>
                </form>
              )}
            </div>
          )}

          {/* Zero-Lag Preload Progress Overlay (before hitting Play so there's zero lag!) */}
          {showPreloadCard && (
            <div className="absolute inset-0 bg-black/65 backdrop-blur-sm flex items-center justify-center p-4 z-10">
              <div className="w-full max-w-md rounded-2xl bg-[#111524]/95 border border-violet-500/35 p-5 shadow-2xl space-y-4">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl wl-bg-elevated border border-white/15 flex items-center justify-center shrink-0">
                    <HardDriveDownload className="w-5 h-5 wl-accent-text animate-pulse" />
                  </div>
                  <div className="min-w-0">
                    <h3 className="text-sm font-bold text-white">Preloading Video for Zero-Lag Watch</h3>
                    <p className="text-[11px] text-slate-400 truncate">{media.title}</p>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-bold wl-accent-text">{preloadState.pct}%</span>
                    <span className="text-[11px] text-slate-400 font-mono">
                      {preloadState.loadedMB} / {preloadState.totalMB || '?'} MB
                      {preloadState.speedMBs > 0 ? ` · ${preloadState.speedMBs} MB/s` : ''}
                    </span>
                  </div>
                  <div className="h-2.5 w-full rounded-full bg-white/10 overflow-hidden">
                    <div
                      className="h-full rounded-full transition-all duration-200"
                      style={{ width: `${Math.max(4, preloadState.pct)}%`, backgroundColor: 'var(--wl-accent)' }}
                    />
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 pt-1">
                  <span className="text-[11px] text-slate-400">
                    Once 100%, seeking &amp; watching have 0 buffering screens.
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      if (preloadAbortRef.current) {
                        preloadAbortRef.current.abort();
                        preloadAbortRef.current = null;
                      }
                      setZeroLagEnabled(false);
                      setDismissedPreloadOverlay(true);
                      if (canControl) {
                        onCommand({ action: 'play', positionSec: playback.positionSec });
                      }
                    }}
                    className="px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/20 text-xs font-semibold text-white shrink-0 cursor-pointer"
                  >
                    Play Now
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Ready-to-Start Banner when 100% preloaded & still paused at 0:00 */}
          {preloadState.status === 'ready' && playback.status === 'paused' && currentTime < 1 && !autoplayBlocked && (
            <button
              type="button"
              onClick={togglePlay}
              disabled={!canControl}
              className="wl-animate-modal absolute inset-0 m-auto w-fit h-fit px-6 py-3.5 rounded-2xl wl-btn-accent disabled:opacity-70 font-bold text-sm shadow-2xl flex items-center gap-2.5 backdrop-blur cursor-pointer"
            >
              <CheckCircle2 className="w-5 h-5" />
              <span>100% Preloaded — Start Watching Together</span>
            </button>
          )}

          {/* Click-to-unmute / resume overlay when browser blocks autoplay (hidden while seeking) */}
          {autoplayBlocked && !isSeekingStream && (
            <button
              type="button"
              onClick={togglePlay}
              className="wl-animate-modal absolute inset-0 m-auto w-fit h-fit z-20 px-6 py-3.5 rounded-2xl wl-btn-accent font-bold text-sm shadow-2xl flex items-center gap-2.5 cursor-pointer"
            >
              <Play className="w-5 h-5 fill-current" />
              Click to Sync &amp; Resume Playback
            </button>
          )}

          {/* Floating Emoji Reactions */}
          <div className="pointer-events-none absolute inset-x-0 bottom-20 h-44 overflow-hidden">
            {reactions.map((r) => (
              <div
                key={r.id}
                style={{ left: `${r.leftPct}%` }}
                className="absolute bottom-0 flex flex-col items-center animate-float-reaction"
              >
                <span className="text-3xl drop-shadow-[0_4px_12px_rgba(0,0,0,0.8)]">{r.emoji}</span>
                <span className="text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-black/70 text-slate-200 mt-0.5">
                  {r.senderName}
                </span>
              </div>
            ))}
          </div>

          {/* Bottom Cinema Controls */}
          <div
            className={`absolute bottom-0 inset-x-0 px-2.5 sm:px-4 py-2.5 sm:py-3 bg-black/80 backdrop-blur-md border-t border-white/10 transition-opacity duration-200 ${
              showControls || playback.status === 'paused' ? 'opacity-100' : 'opacity-0 pointer-events-none'
            }`}
          >
            {/* Dual-Layer Buffered + Played Progress Bar */}
            <div className="flex items-center gap-2 sm:gap-3 mb-2">
              <span className="text-[11px] font-mono text-slate-200 w-10 sm:w-12 text-right shrink-0">
                {formatTimeSec(displayTime)}
              </span>
              <div className="relative flex-1 h-4 flex items-center">
                <div className="w-full h-1.5 rounded-full bg-white/15 overflow-hidden">
                  {/* Buffered progress bar */}
                  <div
                    className="h-full bg-white/30 transition-all duration-300"
                    style={{ width: `${bufferedPct}%` }}
                  />
                </div>
                {/* Played progress fill (solid theme color) */}
                <div
                  className="pointer-events-none absolute left-0 h-1.5 rounded-full"
                  style={{
                    width: `${playedPct}%`,
                    backgroundColor: 'var(--wl-accent)',
                  }}
                />
                <input
                  type="range"
                  min={0}
                  max={sliderMax}
                  step={1}
                  value={Math.min(displayTime, sliderMax)}
                  disabled={!canControl}
                  onChange={handleSeekBarChange}
                  onPointerUp={(e) => commitSeek(Number(e.currentTarget.value))}
                  onPointerCancel={() => setScrubSec(null)}
                  onBlur={() => {
                    if (scrubSec !== null) commitSeek(scrubSec);
                  }}
                  onKeyUp={(e) => commitSeek(Number(e.currentTarget.value))}
                  className="absolute inset-0 w-full opacity-0 cursor-pointer disabled:cursor-not-allowed"
                />
              </div>
              <span className="text-[11px] font-mono text-slate-400 w-12">
                {totalDuration > 0 ? formatTimeSec(totalDuration) : '--:--'}
              </span>
            </div>

            {/* Buttons Row */}
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={togglePlay}
                  disabled={!canControl && !autoplayBlocked}
                  className="p-2 rounded-xl wl-btn-accent disabled:opacity-40 cursor-pointer"
                  title={playback.status === 'playing' ? 'Pause (Space)' : 'Play (Space)'}
                >
                  {playback.status === 'playing' ? (
                    <Pause className="w-4 h-4 fill-current" />
                  ) : (
                    <Play className="w-4 h-4 fill-current" />
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => seekBy(-10)}
                  disabled={!canControl}
                  className="p-1.5 rounded-lg hover:bg-white/10 disabled:opacity-40 text-slate-200 cursor-pointer"
                  title="Back 10s"
                >
                  <Rewind className="w-4 h-4" />
                </button>

                <button
                  type="button"
                  onClick={() => seekBy(10)}
                  disabled={!canControl}
                  className="p-1.5 rounded-lg hover:bg-white/10 disabled:opacity-40 text-slate-200 cursor-pointer"
                  title="Forward 10s"
                >
                  <FastForward className="w-4 h-4" />
                </button>

                <button
                  type="button"
                  onClick={() => seekBy(30)}
                  disabled={!canControl}
                  className="px-1.5 py-1 rounded-lg hover:bg-white/10 disabled:opacity-40 text-[11px] font-mono font-bold text-zinc-200 cursor-pointer"
                  title="Forward 30s"
                >
                  +30s
                </button>

                <button
                  type="button"
                  onClick={() => seekBy(85)}
                  disabled={!canControl}
                  className="hidden sm:inline-flex px-1.5 py-1 rounded-lg hover:bg-white/10 disabled:opacity-40 text-[11px] font-mono font-bold text-zinc-200 cursor-pointer"
                  title="Skip Anime Opening (+85s · Shortcut: S)"
                >
                  +85s OP
                </button>

                {queueCount > 0 && canControl && (
                  <button
                    type="button"
                    onClick={() => onNextInQueue(media.id)}
                    className="p-1.5 rounded-lg hover:bg-white/10 text-cyan-300 cursor-pointer"
                    title="Next in queue"
                  >
                    <SkipForward className="w-4 h-4" />
                  </button>
                )}

                <div className="hidden sm:flex items-center gap-1.5 ml-1">
                  <button
                    type="button"
                    onClick={() => setMuted((m) => !m)}
                    className="p-1.5 rounded-lg hover:bg-white/10 text-slate-200 cursor-pointer"
                  >
                    {muted || volume === 0 ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
                  </button>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={muted ? 0 : volume}
                    onChange={(e) => {
                      setVolume(Number(e.target.value));
                      setMuted(false);
                    }}
                    className="w-16 sm:w-20 w-slider cursor-pointer"
                  />
                  {voiceDucking && someoneSpeaking && (
                    <span className="text-[10px] text-emerald-300 bg-emerald-500/15 px-1.5 py-0.5 rounded">
                      Ducking
                    </span>
                  )}
                </div>
              </div>

              {/* Quick Reactions */}
              <div className="hidden md:flex items-center gap-1 bg-black/55 backdrop-blur px-2.5 py-1 rounded-full border border-white/10">
                {QUICK_REACTIONS.map((emoji) => (
                  <button
                    key={emoji}
                    type="button"
                    onClick={() => onSendReaction(emoji)}
                    className="hover:scale-125 transition text-sm px-1 cursor-pointer"
                    title={`React ${emoji}`}
                  >
                    {emoji}
                  </button>
                ))}
              </div>

              {/* Right Controls: Audio (Sub/Dub), Subtitles, Speed, Re-sync, Fullscreen */}
              <div className="flex items-center gap-1 sm:gap-1.5 flex-wrap justify-end">
                {audioTracks.length > 1 && (
                  <div className="flex items-center bg-white/10 backdrop-blur rounded-lg overflow-hidden border border-white/10">
                    <Languages className="w-3.5 h-3.5 text-zinc-300 ml-1.5 shrink-0" />
                    <select
                      value={effectiveAudioIndex ?? ''}
                      onChange={(e) => {
                        const idx = Number(e.target.value);
                        const track = audioTracks.find((a) => a.index === idx);
                        handleSelectAudioTrack(idx, track?.kind);
                      }}
                      title="Select Audio Track (Sub / Dub)"
                      className="bg-transparent text-[11px] text-zinc-100 px-1.5 py-1 outline-none cursor-pointer max-w-[105px] sm:max-w-36"
                    >
                      {audioTracks.map((a) => (
                        <option key={a.index} value={a.index} className="bg-[#111113]">
                          {a.label}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <input
                  ref={subInputRef}
                  type="file"
                  accept=".vtt,.srt,.ass,.ssa"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void handleUploadSubtitle(file);
                    e.currentTarget.value = '';
                  }}
                />
                <div className="flex items-center bg-white/10 backdrop-blur rounded-lg overflow-hidden border border-white/10">
                  <Captions className="w-3.5 h-3.5 text-slate-300 ml-1.5 shrink-0" />
                  <select
                    value={activeSubId}
                    onChange={(e) => setActiveSubId(e.target.value)}
                    className="bg-transparent text-[11px] text-slate-200 px-1.5 py-1 outline-none cursor-pointer max-w-[88px] sm:max-w-28"
                  >
                    <option value="off" className="bg-[#111524]">Subs: Off</option>
                    {allSubtitles.map((s) => (
                      <option key={s.id} value={s.id} className="bg-[#111524]">
                        {s.label}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => subInputRef.current?.click()}
                    title="Upload .srt, .vtt, or .ass subtitle file"
                    className="px-1.5 py-1 hover:bg-white/15 text-slate-300 border-l border-white/10 cursor-pointer"
                  >
                    <Upload className="w-3 h-3" />
                  </button>
                </div>

                {canControl && (
                  <select
                    value={playback.playbackRate}
                    onChange={(e) =>
                      onCommand({
                        action: 'rate',
                        positionSec: videoRef.current ? getRealCurrentTime() : playback.positionSec,
                        playbackRate: Number(e.target.value),
                      })
                    }
                    className="bg-white/10 backdrop-blur border border-white/10 text-[11px] text-slate-200 rounded-lg px-1.5 sm:px-2 py-1 outline-none cursor-pointer"
                  >
                    {[0.5, 0.75, 1, 1.25, 1.5, 2].map((r) => (
                      <option key={r} value={r} className="bg-[#111524]">
                        {r}x
                      </option>
                    ))}
                  </select>
                )}

                <button
                  type="button"
                  onClick={() => {
                    const expected = computeExpectedPositionSec(playback, Date.now(), clockOffsetRef.current);
                    const target = Math.max(0, expected - (playback.status === 'playing' ? syncDelaySec : 0));
                    if (isServerSeekStream) {
                      triggerServerStreamJump(expected, playback.status === 'playing', true);
                    } else if (videoRef.current) {
                      videoRef.current.currentTime = target;
                    }
                  }}
                  className="p-1.5 rounded-lg hover:bg-white/10 text-slate-300 cursor-pointer"
                  title="Force re-sync to room clock"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                </button>

                <button
                  type="button"
                  onClick={() => setShowShortcutsHud((v) => !v)}
                  className={`hidden md:inline-flex p-1.5 rounded-lg cursor-pointer transition ${
                    showShortcutsHud ? 'bg-white/20 text-white' : 'hover:bg-white/10 text-slate-300'
                  }`}
                  title="Keyboard Shortcuts (?)"
                >
                  <Keyboard className="w-3.5 h-3.5" />
                </button>

                <button
                  type="button"
                  onClick={togglePip}
                  className="hidden sm:inline-flex p-1.5 rounded-lg hover:bg-white/10 text-slate-300 cursor-pointer"
                  title="Picture-in-Picture (P)"
                >
                  <PictureInPicture2 className="w-3.5 h-3.5" />
                </button>

                {onToggleCinemaFocus && (
                  <button
                    type="button"
                    onClick={onToggleCinemaFocus}
                    className={`hidden md:inline-flex p-1.5 rounded-lg cursor-pointer transition ${
                      cinemaFocus ? 'wl-btn-accent' : 'hover:bg-white/10 text-slate-300'
                    }`}
                    title={cinemaFocus ? 'Exit Cinema Focus Mode (T)' : 'Cinema Focus Mode — hide sidebars (T)'}
                  >
                    {cinemaFocus ? <PanelLeftOpen className="w-3.5 h-3.5" /> : <PanelLeftClose className="w-3.5 h-3.5" />}
                  </button>
                )}

                <button
                  type="button"
                  onClick={toggleFullscreen}
                  className="p-1.5 rounded-lg hover:bg-white/10 text-slate-200 cursor-pointer"
                  title="Fullscreen (F)"
                >
                  {isFullscreen ? <Minimize className="w-4 h-4" /> : <Maximize className="w-4 h-4" />}
                </button>
              </div>
            </div>
          </div>
        </>
      ) : (
        /* Empty Cinema Stage */
        <div className="flex flex-col items-center justify-center text-center p-8 max-w-md mx-auto">
          <div className="w-18 h-18 rounded-2xl wl-bg-elevated border flex items-center justify-center mb-5 shadow-2xl">
            <Sparkles className="w-8 h-8 text-zinc-200" />
          </div>
          <h3 className="text-xl font-extrabold text-white mb-2 tracking-tight">Ready for Watch Night</h3>
          <p className="text-xs text-zinc-400 leading-relaxed mb-6">
            Pick an anime episode or movie from your PC, paste a stream link, or stream from your Torrent Browser. WLauncher preloads the video before watching so there&apos;s zero mid-watch lag.
          </p>
          <button
            type="button"
            onClick={onOpenMediaPicker}
            className="px-6 py-3 rounded-xl wl-btn-accent text-sm font-bold flex items-center gap-2 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            Choose Anime or Movie
          </button>
          <p className="text-[11px] text-zinc-500 mt-4 flex items-center gap-1.5">
            <Zap className="w-3.5 h-3.5 text-zinc-300" />
            Friends stream directly from your localhost server—zero extra downloads
          </p>
        </div>
      )}
    </div>
  );
}
