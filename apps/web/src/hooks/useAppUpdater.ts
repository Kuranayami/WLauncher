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

// Shared module-level reactive store so DesktopTitlebar & JoinScreen stay 100% in sync
interface SharedUpdaterState {
  status: UpdateStatus;
  updateInfo: AppUpdateInfo | null;
  progress: number;
  statusMessage: string | null;
  error: string | null;
  checkedAt: number;
}

const sharedState: SharedUpdaterState = {
  status: 'idle',
  updateInfo: null,
  progress: 0,
  statusMessage: null,
  error: null,
  checkedAt: 0,
};

const stateSubscribers = new Set<() => void>();
let checkSeq = 0;
let inflightCheck: Promise<{ status: UpdateStatus; info: AppUpdateInfo | null; error?: string }> | null = null;
let activePollTimer: number | null = null;

function patchSharedState(patch: Partial<SharedUpdaterState>) {
  Object.assign(sharedState, patch);
  for (const fn of stateSubscribers) {
    fn();
  }
}

function stopSharedPolling() {
  if (activePollTimer !== null) {
    window.clearTimeout(activePollTimer);
    activePollTimer = null;
  }
}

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
      const releaseIsNewerThanBuild = !buildTimeMs || !commitTimeMs || commitTimeMs > buildTimeMs - 60_000;
      hasUpdate = latestCommit !== meta.commit && assetReadyForCommit && releaseIsNewerThanBuild;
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
  const [, forceTick] = useState(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    const listener = () => {
      if (mountedRef.current) forceTick((n) => n + 1);
    };
    stateSubscribers.add(listener);
    return () => {
      mountedRef.current = false;
      stateSubscribers.delete(listener);
    };
  }, []);

  const checkForUpdates = useCallback(
    async (force = false) => {
      if (!isNative) return;
      if (sharedState.status === 'downloading' || sharedState.status === 'installing') return;
      if (!force && sharedState.checkedAt > 0 && Date.now() - sharedState.checkedAt < 5 * 60_000) {
        return;
      }

      const seq = ++checkSeq;
      patchSharedState({ status: 'checking', error: null });

      if (!inflightCheck || force) {
        inflightCheck = fetchLatestUpdate();
      }
      const res = await inflightCheck;
      if (seq !== checkSeq) return;
      inflightCheck = null;

      patchSharedState({
        checkedAt: res.status !== 'error' ? Date.now() : sharedState.checkedAt,
        status: res.status,
        updateInfo: res.info,
        error: res.error ?? null,
      });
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
    const info = sharedState.updateInfo;
    if (!info) return;
    if (sharedState.status === 'downloading' || sharedState.status === 'installing') return;

    stopSharedPolling();
    patchSharedState({
      error: null,
      progress: 1,
      statusMessage: 'Starting download...',
    });

    if (isTauriApp()) {
      patchSharedState({ status: 'downloading' });
      const localOrigin = getLocalDesktopApiOrigin();

      // TIER 1: Localhost WLauncher server updater (works on ALL desktop binaries, shows real live % progress,
      // runs silent NSIS in-place upgrade & auto-relaunches WLauncher!)
      try {
        const res = await fetch(`${localOrigin}/api/app/install-update`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: info.downloadUrl }),
        });

        if (res.ok) {
          let consecutiveNetErrs = 0;
          const pollOnce = async () => {
            try {
              const pr = await fetch(`${localOrigin}/api/app/update-progress`, { cache: 'no-store' });
              if (!pr.ok) {
                activePollTimer = window.setTimeout(pollOnce, 400);
                return;
              }
              consecutiveNetErrs = 0;
              const data = (await pr.json()) as {
                status: 'idle' | 'downloading' | 'installing' | 'error';
                progress: number;
                message?: string;
              };
              if (data.status === 'idle') {
                stopSharedPolling();
                patchSharedState({ status: 'available', statusMessage: null, progress: 0 });
                return;
              }
              if (data.status === 'error') {
                stopSharedPolling();
                patchSharedState({
                  error: data.message || 'Update download failed.',
                  statusMessage: null,
                  status: 'available',
                  progress: 0,
                });
                return;
              }
              patchSharedState({
                progress: data.progress || 0,
                statusMessage: data.message || sharedState.statusMessage,
                status: data.status === 'installing' ? 'installing' : 'downloading',
              });
              activePollTimer = window.setTimeout(pollOnce, 300);
            } catch {
              consecutiveNetErrs += 1;
              // Once Node exits right as the silent installer runs, show "Restarting..." and stop polling
              if (consecutiveNetErrs >= 2) {
                stopSharedPolling();
                patchSharedState({
                  status: 'installing',
                  progress: 100,
                  statusMessage: 'Installing update & restarting WLauncher...',
                });
                return;
              }
              activePollTimer = window.setTimeout(pollOnce, 400);
            }
          };
          activePollTimer = window.setTimeout(pollOnce, 250);
          return;
        }
      } catch {
        // Fall through to Tier 2 (Tauri Rust IPC)
      }

      // TIER 2: Native Tauri Rust IPC updater
      const w = window as unknown as { __TAURI__?: TauriCore };
      if (w.__TAURI__?.core?.invoke) {
        try {
          patchSharedState({ statusMessage: 'Downloading installer...' });
          await w.__TAURI__.core.invoke('download_and_install_update', {
            url: info.downloadUrl,
          });
          patchSharedState({
            status: 'installing',
            progress: 100,
            statusMessage: 'Installing update & restarting...',
          });
          return;
        } catch {
          // Fall through to Tier 3 (system browser download via permitted shell:open)
        }
      }

      // TIER 3: Permitted Tauri shell:open -> downloads installer directly in Windows default browser
      patchSharedState({ statusMessage: 'Opening installer download...' });
      await openExternalUrlSafely(info.downloadUrl);
      patchSharedState({ status: 'available', statusMessage: null });
      return;
    }

    // Android APK: download directly in system download manager to install in-place
    patchSharedState({ status: 'downloading', statusMessage: 'Downloading latest APK...' });
    await openExternalUrlSafely(info.downloadUrl);
    window.setTimeout(() => {
      patchSharedState({ status: 'available', statusMessage: null });
    }, 2500);
  }, []);

  return {
    isNative,
    isDesktop: isTauriApp(),
    isAndroid: isCapacitorAndroid(),
    status: sharedState.status,
    progress: sharedState.progress,
    statusMessage: sharedState.statusMessage,
    updateInfo: sharedState.updateInfo,
    error: sharedState.error,
    buildMeta: getAppBuildMeta(),
    checkForUpdates,
    installUpdate,
  };
}
