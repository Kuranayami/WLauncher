import { useCallback, useEffect, useState } from 'react';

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
      // Only advertise update once GitHub Actions has finished uploading the asset for that commit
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
  const [error, setError] = useState<string | null>(null);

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
    setError(null);

    if (isTauriApp()) {
      setStatus('downloading');
      const w = window as unknown as { __TAURI__?: TauriCore };
      try {
        if (w.__TAURI__?.core?.invoke) {
          await w.__TAURI__.core.invoke('download_and_install_update', {
            url: updateInfo.downloadUrl,
          });
          // App will exit and launch the in-place installer automatically
          return;
        }
      } catch (err) {
        const msg = typeof err === 'string' ? err : (err as Error)?.message || '';
        // If running an older .exe binary without the Rust command, open direct installer download
        if (msg.toLowerCase().includes('not found') || msg.toLowerCase().includes('unknown')) {
          window.open(updateInfo.downloadUrl, '_blank', 'noopener,noreferrer');
          setStatus('available');
          return;
        }
        setError(msg || 'Could not download update.');
        setStatus('available');
        return;
      }
    }

    // Android APK (or fallback): open direct asset URL to download & install in-place
    window.open(updateInfo.downloadUrl, '_blank', 'noopener,noreferrer');
  }, [updateInfo]);

  return {
    isNative,
    isDesktop: isTauriApp(),
    isAndroid: isCapacitorAndroid(),
    status,
    updateInfo,
    error,
    buildMeta: getAppBuildMeta(),
    checkForUpdates,
    installUpdate,
  };
}
