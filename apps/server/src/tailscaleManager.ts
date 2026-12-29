import fs from 'node:fs';
import os from 'node:os';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import type { TailscaleStatus } from '@wlauncher/shared';

const execFileAsync = promisify(execFile);

const TAILSCALE_ADMIN_MACHINES_URL = 'https://login.tailscale.com/admin/machines';
const TAILSCALE_DOWNLOAD_WIN_URL = 'https://tailscale.com/download/windows';

function getTailscaleIpv4FromInterfaces(): string | null {
  const interfaces = os.networkInterfaces();
  for (const list of Object.values(interfaces)) {
    if (!list) continue;
    for (const iface of list) {
      if (
        iface.family === 'IPv4' &&
        !iface.internal &&
        /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(iface.address)
      ) {
        return iface.address;
      }
    }
  }
  return null;
}

export class TailscaleManager {
  private readonly port: number;
  private cachedBin: string | null = null;
  private lastBinCheckMs = 0;
  private installing = false;
  private installMessage: string | undefined;
  private installError: string | undefined;
  private pendingAuthUrl: string | null = null;

  constructor(port: number) {
    this.port = port;
  }

  private async findBinary(force = false): Promise<string | null> {
    if (!force && this.cachedBin) {
      if (this.cachedBin === 'tailscale' || fs.existsSync(this.cachedBin)) {
        return this.cachedBin;
      }
    }
    if (!force && !this.cachedBin && Date.now() - this.lastBinCheckMs < 15_000) {
      return null;
    }
    this.lastBinCheckMs = Date.now();

    const candidates =
      process.platform === 'win32'
        ? [
            'C:\\Program Files\\Tailscale\\tailscale.exe',
            'C:\\Program Files (x86)\\Tailscale\\tailscale.exe',
            'C:\\Program Files\\Tailscale IPN\\tailscale.exe',
            'tailscale',
          ]
        : ['tailscale', '/usr/bin/tailscale', '/usr/local/bin/tailscale'];

    for (const bin of candidates) {
      if (bin !== 'tailscale' && !fs.existsSync(bin)) continue;
      try {
        await execFileAsync(bin, ['version'], { timeout: 3000, windowsHide: true });
        this.cachedBin = bin;
        return bin;
      } catch {
        // try next candidate
      }
    }
    this.cachedBin = null;
    return null;
  }

  async getStatus(forceBinCheck = false): Promise<TailscaleStatus> {
    const ifaceIp = getTailscaleIpv4FromInterfaces();

    if (this.installing) {
      return {
        installed: false,
        running: false,
        loggedIn: false,
        state: 'installing',
        ip: ifaceIp,
        dnsName: null,
        directUrl: ifaceIp ? `http://${ifaceIp}:${this.port}` : null,
        authUrl: null,
        shareAdminUrl: TAILSCALE_ADMIN_MACHINES_URL,
        message: this.installMessage || 'Installing Tailscale... (click Yes if Windows asks for permission)',
      };
    }

    const bin = await this.findBinary(forceBinCheck);
    if (!bin) {
      return {
        installed: false,
        running: Boolean(ifaceIp),
        loggedIn: Boolean(ifaceIp),
        state: ifaceIp ? 'connected' : this.installError ? 'error' : 'not-installed',
        ip: ifaceIp,
        dnsName: null,
        directUrl: ifaceIp ? `http://${ifaceIp}:${this.port}` : null,
        authUrl: null,
        shareAdminUrl: TAILSCALE_ADMIN_MACHINES_URL,
        message: this.installError,
      };
    }

    try {
      const { stdout } = await execFileAsync(bin, ['status', '--json'], {
        timeout: 4500,
        windowsHide: true,
        maxBuffer: 2 * 1024 * 1024,
      });
      const parsed = JSON.parse(stdout || '{}') as {
        BackendState?: string;
        AuthURL?: string;
        Self?: { TailscaleIPs?: string[]; DNSName?: string };
      };

      const backend = parsed.BackendState || '';
      const selfIps = Array.isArray(parsed.Self?.TailscaleIPs) ? parsed.Self!.TailscaleIPs : [];
      const ipv4 =
        selfIps.find((x) => /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(x)) || ifaceIp || null;
      const dnsName = parsed.Self?.DNSName ? parsed.Self.DNSName.replace(/\.$/, '') : null;
      const authUrl = parsed.AuthURL || this.pendingAuthUrl || null;

      if (backend === 'Running' && ipv4) {
        this.pendingAuthUrl = null;
        this.installError = undefined;
        return {
          installed: true,
          running: true,
          loggedIn: true,
          state: 'connected',
          ip: ipv4,
          dnsName,
          directUrl: `http://${ipv4}:${this.port}`,
          authUrl: null,
          shareAdminUrl: TAILSCALE_ADMIN_MACHINES_URL,
          message: 'Tailscale connected — direct P2P link ready.',
        };
      }

      if (backend === 'NeedsLogin' || backend === 'NoState') {
        return {
          installed: true,
          running: true,
          loggedIn: false,
          state: 'needs-login',
          ip: null,
          dnsName,
          directUrl: null,
          authUrl,
          shareAdminUrl: TAILSCALE_ADMIN_MACHINES_URL,
          message: authUrl
            ? 'Finish signing in to Tailscale in your browser...'
            : 'Tailscale is installed — click Sign In to connect your PC.',
        };
      }

      return {
        installed: true,
        running: backend === 'Starting',
        loggedIn: false,
        state: 'stopped',
        ip: ipv4,
        dnsName,
        directUrl: ipv4 ? `http://${ipv4}:${this.port}` : null,
        authUrl,
        shareAdminUrl: TAILSCALE_ADMIN_MACHINES_URL,
        message: 'Tailscale is installed but not connected yet.',
      };
    } catch {
      // Service may not be running yet even though Tailscale is installed
      if (ifaceIp) {
        return {
          installed: true,
          running: true,
          loggedIn: true,
          state: 'connected',
          ip: ifaceIp,
          dnsName: null,
          directUrl: `http://${ifaceIp}:${this.port}`,
          authUrl: null,
          shareAdminUrl: TAILSCALE_ADMIN_MACHINES_URL,
          message: 'Tailscale connected — direct P2P link ready.',
        };
      }
      return {
        installed: true,
        running: false,
        loggedIn: false,
        state: 'stopped',
        ip: null,
        dnsName: null,
        directUrl: null,
        authUrl: this.pendingAuthUrl,
        shareAdminUrl: TAILSCALE_ADMIN_MACHINES_URL,
        message: 'Tailscale service is starting or paused — click Connect to launch it.',
      };
    }
  }

  async install(): Promise<TailscaleStatus> {
    if (process.platform !== 'win32') {
      return {
        ...(await this.getStatus()),
        state: 'error',
        message: '1-click install is supported on Windows 11. Install Tailscale from tailscale.com/download.',
      };
    }

    const existing = await this.findBinary(true);
    if (existing) {
      return this.connect();
    }

    if (this.installing) {
      return this.getStatus();
    }

    // Verify winget exists before spawning
    try {
      await execFileAsync('winget', ['--version'], { timeout: 4000, windowsHide: true });
    } catch {
      this.installError = `Windows Package Manager (winget) was not found. Download Tailscale manually from ${TAILSCALE_DOWNLOAD_WIN_URL}`;
      return this.getStatus();
    }

    this.installing = true;
    this.installError = undefined;
    this.installMessage = 'Installing Tailscale via winget... (click Yes on the Windows prompt)';

    const child = spawn(
      'winget',
      [
        'install',
        '--id',
        'Tailscale.Tailscale',
        '-e',
        '--accept-source-agreements',
        '--accept-package-agreements',
      ],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
    );

    let stderrBuf = '';
    child.stderr?.on('data', (d: Buffer) => {
      stderrBuf = (stderrBuf + d.toString('utf-8')).slice(-1024);
    });

    child.on('exit', (code) => {
      this.installing = false;
      this.cachedBin = null;
      this.lastBinCheckMs = 0;
      if (code === 0) {
        this.installMessage = 'Tailscale installed! Starting sign-in...';
        this.installError = undefined;
        // Automatically launch Tailscale & open sign-in right after install finishes
        setTimeout(() => {
          void this.connect();
        }, 1200);
      } else {
        this.installError =
          stderrBuf.trim() ||
          `Tailscale installation did not finish (exit ${code ?? 'unknown'}). You can retry or download from tailscale.com/download.`;
      }
    });

    child.on('error', (err) => {
      this.installing = false;
      this.installError = `Could not start Tailscale installer: ${err.message}`;
    });

    return this.getStatus();
  }

  async connect(): Promise<TailscaleStatus> {
    const bin = await this.findBinary(true);
    if (!bin) {
      return this.getStatus(true);
    }

    // Ensure the Windows Tailscale service & tray app are running
    if (process.platform === 'win32') {
      try {
        await execFileAsync('sc', ['start', 'Tailscale'], { timeout: 3000, windowsHide: true });
      } catch {
        // already running or needs elevation; tailscale-ipn.exe handles user-session startup
      }
      const guiCandidates = [
        'C:\\Program Files\\Tailscale\\tailscale-ipn.exe',
        'C:\\Program Files (x86)\\Tailscale\\tailscale-ipn.exe',
      ];
      for (const gui of guiCandidates) {
        if (fs.existsSync(gui)) {
          try {
            const p = spawn(gui, [], { detached: true, stdio: 'ignore', windowsHide: true });
            p.unref();
          } catch {
            // ignore
          }
          break;
        }
      }
    }

    const before = await this.getStatus();
    if (before.state === 'connected') {
      return before;
    }

    // Trigger `tailscale up` and capture the browser login URL if sign-in is required
    return new Promise<TailscaleStatus>((resolve) => {
      let settled = false;
      const child = spawn(bin, ['up'], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      const done = async () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(await this.getStatus());
      };

      let buf = '';
      const onChunk = (chunk: Buffer) => {
        buf = (buf + chunk.toString('utf-8')).slice(-4096);
        const match = buf.match(/https:\/\/login\.tailscale\.com\/[^\s]+/i);
        if (match) {
          this.pendingAuthUrl = match[0];
          void done();
        }
      };

      child.stdout?.on('data', onChunk);
      child.stderr?.on('data', onChunk);
      child.on('exit', () => {
        void done();
      });
      child.on('error', () => {
        void done();
      });

      // Don't block the HTTP request while user clicks "Continue with Google" in browser
      const timer = setTimeout(() => {
        void done();
      }, 6000);
    });
  }
}
