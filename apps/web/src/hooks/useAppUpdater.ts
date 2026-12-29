import { useCallback, useEffect, useRef, useState } from 'react';

declare const __APP_VERSION__: string;
declare const __APP_COMMIT__: string;
declare const __APP_BUILD_TIME__: string;

const GITHUB_REPO = 'Kuranayami/WLauncher';

export interface AppUpdateInfo {
  version: string;
  tagName: string;
  commit: string;
  downloadUrl: string;
  assetName: string;
  sizeMB: string;
  updatedAt: string;
  releaseUrl: string;
}

export type UpdateStatus =
  | 'idle'
  | 'checking'
  | 'available'
  | 'up-to-date'
  | 'downloading'
  | 'installing'
  | 'error';

interface TauriCore {
  core?: {
    invoke: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
  };
}

function isTauriApp(): boolean {
  const w = window as unknown as { __TAURI__?: unknown; __TAURI_INTERNALS__?: unknown };
  return Boolean(w.__TAURI__ || w.__TAURI_INTERNALS__);
}

function isCapacitorAndroid(): boolean {
  const w = window as unknown as {
    Capacitor?: { isNativePlatform?: () => boolean; getPlatform?: () => string };
  };
  try {
    return Boolean(w.Capacitor?.isNativePlatform?.() || w.Capacitor?.getPlatform?.() === 'android');
  } catch {
    return false;
  }
}

export function getAppBuildMeta() {
  return {
    version: typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.1.0',
    commit: typeof __APP_COMMIT__ !== 'undefined' ? __APP_COMMIT__ : 'dev',
    buildTime: typeof __APP_BUILD_TIME__ !== 'undefined' ? __APP_BUILD_TIME__ : '',
  };
}

function getLocalDesktopApiOrigin(): string {
  try {
    const u = new URL(window.location.href);
    if (u.hostname === '127.0.0.1' || u.hostname === 'localhost') {
      return u.origin;
    }
  } catch {
    // ignore
  }
  return 'http://127.0.0.1:4000';
}

async function openExternalUrlSafely(url: string): Promise<void> {
  const w = window as unknown as { __TAURI__?: TauriCore };
  // 1. In Tauri desktop, window.open('_blank') is silently blocked by WebView2 -> use permitted shell plugin!
  if (w.__TAURI__?.core?.invoke) {
    try {
      await w.__TAURI__.core.invoke('plugin:shell|open', { path: url });
      return;
    } catch {
      // fall through
    }
  }
  // 2. Android / standard browser direct download trigger (never silently blocked by popup blocker)
  const a = document.createElement('a');
  a.href = url;
  a.rel = 'noopener noreferrer';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  window.setTimeout(() => a.remove(), 500);
}

// Shared module-level cache so DesktopTitlebar & JoinScreen share one check
let cachedResult: { checkedAt: number; status: UpdateStatus; info: AppUpdateInfo | null } | null = null;
let inflightCheck: Promise<{ status: UpdateStatus; info: AppUpdateInfo | null; error?: string }> | null = null;

async function fetchLatestUpdate(): Promise<{
  status: UpdateStatus;
  info: AppUpdateInfo | null;
  error?: string;
}> {
  const isDesktop = isTauriApp();
  const isAndroid = isCapacitorAndroid();
  if (!isDesktop && !isAndroid) {
    return { status: 'idle', info: null };
  }

  const meta = getAppBuildMeta();

  try {
    const relRes = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/releases/latest`, {
      headers: { Accept: 'application/vnd.github+json' },
      cache: 'no-store',
    });
    if (!relRes.ok) {
      return { status: 'error', info: null, error: 'Could not reach GitHub Releases.' };
    }
    const release = (await relRes.json()) as {
      tag_name?: string;
      html_url?: string;
      assets?: Array<{
        name: string;
        browser_download_url: string;
        size: number;
        updated_at: string;
      }>;
    };

    const tagName = release.tag_name || 'v0.1.0';
    const assets = release.assets || [];
    const targetAsset = isDesktop
      ? assets.find((a) => a.name.endsWith('-setup.exe')) || assets.find((a) => a.name.endsWith('.exe'))
      : assets.find((a) => a.name.endsWith('.apk'));

    if (!targetAsset) {
      return { status: 'up-to-date', info: null };
    }

    // Fetch exact commit SHA for this release tag so even v0.1.0 updates are detected with zero false positives
    let latestCommit = '';
    let commitTimeMs = 0;
    try {
      const commitRes = await fetch(
        `https://api.github.com/repos/${GITHUB_REPO}/commits/${encodeURIComponent(tagName)}`,
        { headers: { Accept: 'application/vnd.github+json' }, cache: 'no-store' }
      );
      if (commitRes.ok) {
        const commitData = (await commitRes.json()) as {
          sha?: string;
          commit?: { committer?: { date?: string } };
        };
        latestCommit = (commitData.sha || '').slice(0, 7);
        commitTimeMs = commitData.commit?.committer?.date
          ? new Date(commitData.commit.committer.date).getTime()
          : 0;
      }
    } catch {
      // fallback to tag/timestamp check below
    }

    const assetTimeMs = new Date(targetAsset.updated_at).getTime();
    const buildTimeMs = meta.buildTime ? new Date(meta.buildTime).getTime() : 0;
    const latestVersion = tagName.replace(/^v/i, '');

    let hasUpdate = false;
    if (latestCommit && meta.commit && meta.commit !== 'dev') {
      const assetReadyForCommit = !commitTimeMs || assetTimeMs >= commitTimeMs - 120_000;
      hasUpdate = latestCommit !== meta.commit && assetReadyForCommit;
    } else if (latestVersion !== meta.version) {
      hasUpdate = true;
    } else if (buildTimeMs && assetTimeMs > buildTimeMs + 15 * 60_000) {
      hasUpdate = true;
    }

    if (!hasUpdate) {
      return { status: 'up-to-date', info: null };
    }

    const info: AppUpdateInfo = {
      version: latestVersion,
      tagName,
      commit: latestCommit || tagName,
      downloadUrl: targetAsset.browser_download_url,
      assetName: targetAsset.name,
      sizeMB: (targetAsset.size / (1024 * 1024)).toFixed(1),
      updatedAt: targetAsset.updated_at,
      releaseUrl: release.html_url || `https://github.com/${GITHUB_REPO}/releases/latest`,
    };
    return { status: 'available', info };
  } catch {
    return { status: 'error', info: null, error: 'Update check failed.' };
  }
}

export function useAppUpdater() {
  const isNative = isTauriApp() || isCapacitorAndroid();
  const [status, setStatus] = useState<UpdateStatus>(() => cachedResult?.status ?? 'idle');
  const [updateInfo, setUpdateInfo] = useState<AppUpdateInfo | null>(() => cachedResult?.info ?? null);
  const [progress, setProgress] = useState<number>(0);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pollTimerRef = useRef<number | null>(null);

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  useEffect(() => () => stopPolling(), [stopPolling]);

  const checkForUpdates = useCallback(
    async (force = false) => {
      if (!isNative) return;
      if (!force && cachedResult && Date.now() - cachedResult.checkedAt < 5 * 60_000) {
        setStatus(cachedResult.status);
        setUpdateInfo(cachedResult.info);
        return;
      }

      setStatus('checking');
      setError(null);

      if (!inflightCheck || force) {
        inflightCheck = fetchLatestUpdate();
      }
      const res = await inflightCheck;
      inflightCheck = null;

      if (res.status !== 'error') {
        cachedResult = { checkedAt: Date.now(), status: res.status, info: res.info };
      }
      setStatus(res.status);
      setUpdateInfo(res.info);
      setError(res.error ?? null);
    },
    [isNative]
  );

  useEffect(() => {
    if (!isNative) return;
    const timer = window.setTimeout(() => {
      void checkForUpdates(false);
    }, 1800);
    return () => window.clearTimeout(timer);
  }, [isNative, checkForUpdates]);

  const installUpdate = useCallback(async () => {
    if (!updateInfo) return;
    stopPolling();
    setError(null);
    setProgress(1);
    setStatusMessage('Starting download...');

    if (isTauriApp()) {
      setStatus('downloading');
      const localOrigin = getLocalDesktopApiOrigin();

      // TIER 1: Localhost WLauncher server updater (works on ALL desktop binaries, shows real live % progress,
      // runs silent NSIS in-place upgrade & auto-relaunches WLauncher!)
      try {
        const res = await fetch(`${localOrigin}/api/app/install-update`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: updateInfo.downloadUrl }),
        });

        if (res.ok) {
          let consecutiveNetErrs = 0;
          pollTimerRef.current = window.setInterval(async () => {
            try {
              const pr = await fetch(`${localOrigin}/api/app/update-progress`, { cache: 'no-store' });
              if (!pr.ok) return;
              consecutiveNetErrs = 0;
              const data = (await pr.json()) as {
                status: 'idle' | 'downloading' | 'installing' | 'error';
                progress: number;
                message?: string;
              };
              setProgress(data.progress || 0);
              if (data.message) setStatusMessage(data.message);
              if (data.status === 'installing') {
                setStatus('installing');
              } else if (data.status === 'error') {
                stopPolling();
                setError(data.message || 'Update download failed.');
                setStatusMessage(null);
                setStatus('available');
              }
            } catch {
              consecutiveNetErrs += 1;
              // Once Node exits right as the silent installer runs, show "Restarting..." cleanly
              if (consecutiveNetErrs >= 2) {
                setStatus('installing');
                setProgress(100);
                setStatusMessage('Installing update & restarting WLauncher...');
              }
            }
          }, 250);
          return;
        }
      } catch {
        // Fall through to Tier 2 (Tauri Rust IPC)
      }

      // TIER 2: Native Tauri Rust IPC updater
      const w = window as unknown as { __TAURI__?: TauriCore };
      if (w.__TAURI__?.core?.invoke) {
        try {
          setStatusMessage('Downloading installer...');
          await w.__TAURI__.core.invoke('download_and_install_update', {
            url: updateInfo.downloadUrl,
          });
          setStatus('installing');
          setProgress(100);
          setStatusMessage('Installing update & restarting...');
          return;
        } catch {
          // Fall through to Tier 3 (system browser download via permitted shell:open)
        }
      }

      // TIER 3: Permitted Tauri shell:open -> downloads installer directly in Windows default browser
      setStatusMessage('Opening installer download...');
      await openExternalUrlSafely(updateInfo.downloadUrl);
      setStatus('available');
      setStatusMessage(null);
      return;
    }

    // Android APK: download directly in system download manager to install in-place
    setStatus('downloading');
    setStatusMessage('Downloading latest APK...');
    await openExternalUrlSafely(updateInfo.downloadUrl);
    window.setTimeout(() => {
      setStatus('available');
      setStatusMessage(null);
    }, 2500);
  }, [updateInfo, stopPolling]);

  return {
    isNative,
    isDesktop: isTauriApp(),
    isAndroid: isCapacitorAndroid(),
    status,
    progress,
    statusMessage,
    updateInfo,
    error,
    buildMeta: getAppBuildMeta(),
    checkForUpdates,
    installUpdate,
  };
}
