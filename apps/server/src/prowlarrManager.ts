import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { promisify } from 'node:util';
import type { ProwlarrCatalogEntry, ProwlarrStatus } from '@wlauncher/shared';

const execFileAsync = promisify(execFile);

const PROWLARR_URL = 'http://127.0.0.1:9696';
const PROWLARR_RELEASES_API = 'https://api.github.com/repos/Prowlarr/Prowlarr/releases/latest';

interface ProwlarrSchemaItem {
  definitionName?: string;
  name?: string;
  description?: string;
  language?: string;
  protocol?: string;
  privacy?: string;
  infoLink?: string;
  enable?: boolean;
  appProfileId?: number;
  priority?: number;
  redirect?: boolean;
  [key: string]: unknown;
}

interface ProwlarrInstalledIndexer {
  id: number;
  definitionName?: string;
  name: string;
  enable?: boolean;
  protocol?: string;
  privacy?: string;
}

export class ProwlarrManager {
  private readonly portableDir: string;
  private readonly portableDataDir: string;
  private proc: ChildProcess | null = null;
  private state: ProwlarrStatus['state'] = 'not-installed';
  private progress = 0;
  private message: string | undefined;
  private installingPromise: Promise<void> | null = null;
  private schemaCache: { at: number; items: ProwlarrSchemaItem[] } | null = null;

  constructor(dataDir: string) {
    this.portableDir = path.join(dataDir, 'prowlarr');
    this.portableDataDir = path.join(dataDir, 'prowlarr-data');
  }

  private findExecutable(): { exePath: string; isPortable: boolean } | null {
    const portableCandidates = [
      path.join(this.portableDir, 'Prowlarr.exe'),
      path.join(this.portableDir, 'Prowlarr', 'Prowlarr.exe'),
    ];
    for (const p of portableCandidates) {
      if (fs.existsSync(p)) return { exePath: p, isPortable: true };
    }
    if (process.platform === 'win32') {
      const systemCandidates = [
        'C:\\ProgramData\\Prowlarr\\bin\\Prowlarr.exe',
        'C:\\Program Files\\Prowlarr\\Prowlarr.exe',
      ];
      for (const p of systemCandidates) {
        if (fs.existsSync(p)) return { exePath: p, isPortable: false };
      }
    }
    return null;
  }

  private readApiKeyFromDisk(): string | null {
    const candidates: string[] = [];
    if (process.platform === 'win32') {
      // Check system Prowlarr config first if system Prowlarr is running/installed, plus portable data dir
      candidates.push(
        path.join(this.portableDataDir, 'config.xml'),
        'C:\\ProgramData\\Prowlarr\\config.xml',
        path.join(process.env.LOCALAPPDATA || '', 'Prowlarr', 'config.xml')
      );
    } else {
      candidates.push(
        path.join(this.portableDataDir, 'config.xml'),
        path.join(os.homedir(), '.config', 'Prowlarr', 'config.xml')
      );
    }

    for (const cfgPath of candidates) {
      if (!cfgPath || !fs.existsSync(cfgPath)) continue;
      try {
        const xml = fs.readFileSync(cfgPath, 'utf-8');
        const m = xml.match(/<ApiKey>([^<]+)<\/ApiKey>/i);
        if (m?.[1]?.trim()) return m[1].trim();
      } catch {
        // try next candidate
      }
    }
    return null;
  }

  async isListening(): Promise<boolean> {
    try {
      const res = await fetch(`${PROWLARR_URL}/ping`, { signal: AbortSignal.timeout(1500) });
      return res.ok;
    } catch {
      try {
        const res = await fetch(PROWLARR_URL, { signal: AbortSignal.timeout(1500) });
        return res.status < 500;
      } catch {
        return false;
      }
    }
  }

  getApiKey(): string | null {
    return this.readApiKeyFromDisk();
  }

  getUrl(): string {
    return PROWLARR_URL;
  }

  async getStatus(): Promise<ProwlarrStatus> {
    if (this.state === 'downloading' || this.state === 'extracting') {
      return {
        installed: false,
        running: false,
        state: this.state,
        progress: this.progress,
        hasApiKey: false,
        installedCount: 0,
        url: PROWLARR_URL,
        message: this.message,
      };
    }

    const found = this.findExecutable();
    const running = await this.isListening();
    const apiKey = this.readApiKeyFromDisk();

    if (running && apiKey) {
      let installedCount = 0;
      try {
        const res = await fetch(`${PROWLARR_URL}/api/v1/indexer`, {
          headers: { 'X-Api-Key': apiKey },
          signal: AbortSignal.timeout(3000),
        });
        if (res.ok) {
          const list = (await res.json()) as ProwlarrInstalledIndexer[];
          installedCount = Array.isArray(list) ? list.filter((i) => i.protocol === 'torrent').length : 0;
        }
      } catch {
        // ignore transient count error
      }
      this.state = 'ready';
      this.progress = 100;
      return {
        installed: true,
        running: true,
        state: 'ready',
        progress: 100,
        hasApiKey: true,
        installedCount,
        url: PROWLARR_URL,
        message: `Prowlarr connected (${installedCount} torrent source${installedCount === 1 ? '' : 's'} installed).`,
      };
    }

    if (running && !apiKey) {
      return {
        installed: true,
        running: true,
        state: 'starting',
        progress: 95,
        hasApiKey: false,
        installedCount: 0,
        url: PROWLARR_URL,
        message: 'Prowlarr is running on :9696 — waiting for config.xml API key...',
      };
    }

    if (found) {
      return {
        installed: true,
        running: false,
        state: this.state === 'starting' ? 'starting' : this.state === 'error' ? 'error' : 'starting',
        progress: this.state === 'starting' ? 90 : 0,
        hasApiKey: Boolean(apiKey),
        installedCount: 0,
        url: PROWLARR_URL,
        message: this.message || 'Prowlarr is installed — starting background service...',
      };
    }

    return {
      installed: false,
      running: false,
      state: this.state === 'error' ? 'error' : 'not-installed',
      progress: 0,
      hasApiKey: false,
      installedCount: 0,
      url: PROWLARR_URL,
      message: this.message || 'Prowlarr is not installed yet — click Install to set up automatically.',
    };
  }

  private async startInstalledProcess(): Promise<boolean> {
    if (await this.isListening()) return true;
    const found = this.findExecutable();
    if (!found) return false;

    this.state = 'starting';
    this.progress = 92;
    this.message = 'Starting Prowlarr background engine...';

    // If system-installed on Windows, try starting the Windows service first
    if (!found.isPortable && process.platform === 'win32') {
      try {
        await execFileAsync('sc', ['start', 'Prowlarr'], { timeout: 3000, windowsHide: true });
      } catch {
        // fall through to direct executable launch
      }
    }

    if (!(await this.isListening())) {
      const args = found.isPortable
        ? ['-nobrowser', `-data=${this.portableDataDir}`]
        : ['/nobrowser'];
      if (found.isPortable) {
        fs.mkdirSync(this.portableDataDir, { recursive: true });
      }
      try {
        const child = spawn(found.exePath, args, {
          windowsHide: true,
          stdio: 'ignore',
        });
        this.proc = child;
        child.on('exit', () => {
          if (this.proc === child) this.proc = null;
        });
        child.on('error', () => {
          if (this.proc === child) this.proc = null;
        });
      } catch (err) {
        this.state = 'error';
        this.message = `Could not start Prowlarr: ${(err as Error).message}`;
        return false;
      }
    }

    // Wait up to 25 seconds for Prowlarr HTTP server + config.xml API key to become ready
    for (let i = 0; i < 50; i++) {
      if ((await this.isListening()) && this.readApiKeyFromDisk()) {
        this.state = 'ready';
        this.progress = 100;
        this.message = 'Prowlarr is ready!';
        return true;
      }
      await new Promise((r) => setTimeout(r, 500));
    }

    return await this.isListening();
  }

  /**
   * Automatically ensures Prowlarr is downloaded, extracted, and running on Windows 11.
   * Safe to call on startup (runs asynchronously in the background without blocking WLauncher).
   */
  ensureReadyInBackground(onReady?: (apiKey: string) => void): Promise<void> {
    if (this.installingPromise) return this.installingPromise;

    this.installingPromise = (async () => {
      try {
        if (await this.isListening()) {
          const key = this.readApiKeyFromDisk();
          if (key) {
            this.state = 'ready';
            this.progress = 100;
            onReady?.(key);
          }
          return;
        }

        const existing = this.findExecutable();
        if (existing) {
          const ok = await this.startInstalledProcess();
          const key = this.readApiKeyFromDisk();
          if (ok && key) onReady?.(key);
          return;
        }

        if (process.platform !== 'win32') {
          this.state = 'not-installed';
          return;
        }

        // Download official portable Prowlarr Windows x64 zip from GitHub Releases (no UAC/admin needed!)
        this.state = 'downloading';
        this.progress = 2;
        this.message = 'Fetching latest Prowlarr release from GitHub...';

        const relRes = await fetch(PROWLARR_RELEASES_API, {
          headers: {
            Accept: 'application/vnd.github+json',
            'User-Agent': 'WLauncher/1.0.0',
          },
          signal: AbortSignal.timeout(15_000),
        });
        if (!relRes.ok) {
          throw new Error(`GitHub API error (HTTP ${relRes.status})`);
        }
        const release = (await relRes.json()) as {
          assets?: Array<{ name: string; browser_download_url: string; size: number }>;
        };
        const asset = (release.assets || []).find((a) => /windows-core-x64\.zip$/i.test(a.name));
        if (!asset?.browser_download_url) {
          throw new Error('Could not find Prowlarr Windows x64 portable package.');
        }

        const tmpZip = path.join(os.tmpdir(), `wlauncher-prowlarr-${Date.now()}.zip`);
        let outStream: fs.WriteStream | null = null;
        try {
          const dlRes = await fetch(asset.browser_download_url, {
            redirect: 'follow',
            headers: { 'User-Agent': 'WLauncher/0.1.0' },
            signal: AbortSignal.timeout(300_000),
          });
          if (!dlRes.ok || !dlRes.body) {
            throw new Error(`Download failed (HTTP ${dlRes.status})`);
          }
          const totalBytes = Number(dlRes.headers.get('content-length') || asset.size || 0);
          const totalMB = totalBytes > 0 ? (totalBytes / (1024 * 1024)).toFixed(0) : '?';
          let received = 0;

          outStream = fs.createWriteStream(tmpZip);
          let writeErr: Error | null = null;
          outStream.on('error', (e) => {
            writeErr = e;
          });
          const reader = dlRes.body.getReader();
          while (true) {
            if (writeErr) throw writeErr;
            const { done, value } = await reader.read();
            if (done) break;
            if (value) {
              const ok = outStream.write(Buffer.from(value));
              if (!ok) {
                await new Promise<void>((resolve, reject) => {
                  outStream!.once('drain', resolve);
                  outStream!.once('error', reject);
                });
              }
              received += value.byteLength;
              if (totalBytes > 0) {
                const pct = Math.min(82, Math.max(3, Math.round((received / totalBytes) * 82)));
                this.progress = pct;
                this.message = `Downloading Prowlarr ${Math.round((received / totalBytes) * 100)}% (${(received / (1024 * 1024)).toFixed(1)} / ${totalMB} MB)...`;
              }
            }
          }
          await new Promise<void>((resolve, reject) => {
            if (writeErr) return reject(writeErr);
            outStream!.on('finish', resolve);
            outStream!.on('error', reject);
            outStream!.end();
          });
          outStream = null;

          // Extract portable Prowlarr into DATA_DIR/prowlarr
          this.state = 'extracting';
          this.progress = 85;
          this.message = 'Extracting Prowlarr...';
          fs.mkdirSync(this.portableDir, { recursive: true });
          await execFileAsync(
            'powershell.exe',
            [
              '-NoProfile',
              '-NonInteractive',
              '-ExecutionPolicy',
              'Bypass',
              '-Command',
              'param($Zip, $Dest) Expand-Archive -LiteralPath $Zip -DestinationPath $Dest -Force',
              tmpZip,
              this.portableDir,
            ],
            { timeout: 120_000, windowsHide: true }
          );
        } finally {
          if (outStream) {
            try { outStream.destroy(); } catch {}
          }
          try { fs.rmSync(tmpZip, { force: true }); } catch {}
        }

        const started = await this.startInstalledProcess();
        const key = this.readApiKeyFromDisk();
        if (started && key) {
          onReady?.(key);
        }
      } catch (err) {
        this.state = 'error';
        this.message = `Auto-install Prowlarr failed: ${(err as Error).message}`;
      } finally {
        this.installingPromise = null;
      }
    })();

    return this.installingPromise;
  }

  private async fetchSchema(apiKey: string): Promise<ProwlarrSchemaItem[]> {
    if (this.schemaCache && Date.now() - this.schemaCache.at < 5 * 60_000) {
      return this.schemaCache.items;
    }
    const res = await fetch(`${PROWLARR_URL}/api/v1/indexer/schema`, {
      headers: { 'X-Api-Key': apiKey },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      throw new Error(`Prowlarr schema API returned HTTP ${res.status}`);
    }
    const items = (await res.json()) as ProwlarrSchemaItem[];
    this.schemaCache = { at: Date.now(), items };
    return items;
  }

  async browseCatalog(query = '', privacyFilter = 'public'): Promise<{
    items: ProwlarrCatalogEntry[];
    installedCount: number;
    totalCount: number;
  }> {
    const apiKey = this.readApiKeyFromDisk();
    if (!apiKey || !(await this.isListening())) {
      throw new Error('Prowlarr is not running yet. Wait a moment or click Install / Start Prowlarr.');
    }

    const [schema, installedRes] = await Promise.all([
      this.fetchSchema(apiKey),
      fetch(`${PROWLARR_URL}/api/v1/indexer`, {
        headers: { 'X-Api-Key': apiKey },
        signal: AbortSignal.timeout(8000),
      }),
    ]);

    const installedList = installedRes.ok
      ? ((await installedRes.json()) as ProwlarrInstalledIndexer[])
      : [];
    const installedByDef = new Map<string, ProwlarrInstalledIndexer>();
    for (const inst of installedList) {
      if (inst.definitionName) {
        installedByDef.set(inst.definitionName.toLowerCase(), inst);
      }
    }

    const q = query.trim().toLowerCase();
    const torrentSchemas = schema.filter((s) => s.protocol === 'torrent' && s.definitionName && s.name);

    const mapped: ProwlarrCatalogEntry[] = [];
    for (const s of torrentSchemas) {
      const def = String(s.definitionName);
      const priv = String(s.privacy || 'public').toLowerCase();
      if (privacyFilter !== 'all' && priv !== privacyFilter) continue;

      const name = String(s.name);
      const desc = String(s.description || '');
      const lang = String(s.language || 'en-US');
      if (q && !name.toLowerCase().includes(q) && !desc.toLowerCase().includes(q) && !def.toLowerCase().includes(q)) {
        continue;
      }

      const existing = installedByDef.get(def.toLowerCase());
      mapped.push({
        definitionName: def,
        name,
        description: desc,
        language: lang,
        privacy: priv,
        infoLink: typeof s.infoLink === 'string' ? s.infoLink : undefined,
        installedId: existing?.id,
        enabled: existing?.enable,
      });
    }

    // Prioritize popular anime/movie indexers and installed ones at the top
    const POPULAR_ORDER = [
      'nyaasi',
      'animetosho',
      'subsplease',
      '1337x',
      'yts',
      'torrentgalaxy',
      'eztv',
      'ext',
      'kickasstorrents-to',
      'limetorrents',
      'thepiratebay',
      'knaben',
      'anidex',
      'tokyo-toshokan',
      'acgrip',
    ];

    mapped.sort((a, b) => {
      if (Boolean(a.installedId) !== Boolean(b.installedId)) {
        return a.installedId ? -1 : 1;
      }
      const ai = POPULAR_ORDER.indexOf(a.definitionName.toLowerCase());
      const bi = POPULAR_ORDER.indexOf(b.definitionName.toLowerCase());
      if (ai !== -1 || bi !== -1) {
        if (ai === -1) return 1;
        if (bi === -1) return -1;
        return ai - bi;
      }
      return a.name.localeCompare(b.name);
    });

    return {
      items: mapped.slice(0, 120),
      installedCount: installedList.filter((i) => i.protocol === 'torrent').length,
      totalCount: mapped.length,
    };
  }

  async installIndexer(definitionName: string): Promise<ProwlarrInstalledIndexer> {
    const apiKey = this.readApiKeyFromDisk();
    if (!apiKey || !(await this.isListening())) {
      throw new Error('Prowlarr is not running yet.');
    }

    const schema = await this.fetchSchema(apiKey);
    const template = schema.find(
      (s) => s.protocol === 'torrent' && s.definitionName?.toLowerCase() === definitionName.toLowerCase()
    );
    if (!template) {
      throw new Error(`Indexer "${definitionName}" was not found in Prowlarr catalog.`);
    }

    // Check if already installed
    const existingRes = await fetch(`${PROWLARR_URL}/api/v1/indexer`, {
      headers: { 'X-Api-Key': apiKey },
      signal: AbortSignal.timeout(8000),
    });
    if (existingRes.ok) {
      const existingList = (await existingRes.json()) as ProwlarrInstalledIndexer[];
      const dup = existingList.find(
        (i) => i.definitionName?.toLowerCase() === definitionName.toLowerCase()
      );
      if (dup) return dup;
    }

    // Lookup default appProfileId
    let appProfileId = 1;
    try {
      const profRes = await fetch(`${PROWLARR_URL}/api/v1/appprofile`, {
        headers: { 'X-Api-Key': apiKey },
        signal: AbortSignal.timeout(5000),
      });
      if (profRes.ok) {
        const profs = (await profRes.json()) as Array<{ id: number }>;
        if (Array.isArray(profs) && profs[0]?.id) appProfileId = profs[0].id;
      }
    } catch {
      // default 1
    }

    const payload: Record<string, unknown> = {
      ...template,
      enable: true,
      appProfileId,
      priority: 25,
      redirect: false,
    };
    delete payload.id;

    // Use forceSave=true so sites with temporary Cloudflare challenges still install cleanly into Prowlarr
    const postRes = await fetch(`${PROWLARR_URL}/api/v1/indexer?forceSave=true`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Api-Key': apiKey,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15_000),
    });
    const text = await postRes.text();
    if (!postRes.ok) {
      throw new Error(`Prowlarr rejected indexer install (HTTP ${postRes.status}): ${text.slice(0, 180)}`);
    }
    return JSON.parse(text) as ProwlarrInstalledIndexer;
  }

  async removeIndexer(indexerId: number): Promise<void> {
    const apiKey = this.readApiKeyFromDisk();
    if (!apiKey || !(await this.isListening())) {
      throw new Error('Prowlarr is not running yet.');
    }
    const res = await fetch(`${PROWLARR_URL}/api/v1/indexer/${indexerId}`, {
      method: 'DELETE',
      headers: { 'X-Api-Key': apiKey },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok && res.status !== 404) {
      throw new Error(`Failed to remove indexer from Prowlarr (HTTP ${res.status}).`);
    }
  }

  stop(): void {
    if (this.proc) {
      try {
        this.proc.kill();
      } catch {
        // ignore
      }
      this.proc = null;
    }
  }
}
