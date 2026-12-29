import dns from 'node:dns';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import QRCode from 'qrcode';
import type { TunnelStatus } from '@wlauncher/shared';

function findCloudflaredBinary(): string | null {
  const candidates = [
    'cloudflared',
    'C:\\Program Files (x86)\\cloudflared\\cloudflared.exe',
    'C:\\Program Files\\cloudflared\\cloudflared.exe',
    path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WinGet', 'Links', 'cloudflared.exe'),
  ];

  for (const candidate of candidates) {
    if (!candidate) continue;
    if (candidate !== 'cloudflared' && !fs.existsSync(candidate)) continue;
    const res = spawnSync(candidate, ['--version'], { stdio: 'ignore', windowsHide: true });
    if (res.status === 0) return candidate;
  }
  return null;
}

function getLanIpv4Addresses(): string[] {
  const interfaces = os.networkInterfaces();
  const ips: string[] = [];
  for (const list of Object.values(interfaces)) {
    if (!list) continue;
    for (const iface of list) {
      if (iface.family === 'IPv4' && !iface.internal) {
        ips.push(iface.address);
      }
    }
  }
  return ips;
}

export class TunnelManager {
  private proc: ChildProcess | null = null;
  private publicUrl: string | null = null;
  private provider: 'cloudflared' | 'serveo' | 'localhost-run' | 'custom' | 'none' = 'none';
  private lastError: string | undefined;
  private dnsWarning: string | undefined;
  private readonly port: number;
  private cloudflaredPath: string | null;
  private lastCloudflaredCheckMs = 0;
  private stoppedByUser = false;
  private keepaliveTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempts = 0;

  constructor(port: number) {
    this.port = port;
    this.cloudflaredPath = findCloudflaredBinary();
    this.lastCloudflaredCheckMs = Date.now();
  }

  private clearTimers(): void {
    if (this.keepaliveTimer) {
      clearInterval(this.keepaliveTimer);
      this.keepaliveTimer = null;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private startHttpKeepalive(url: string): void {
    if (this.keepaliveTimer) clearInterval(this.keepaliveTimer);
    // Keep free SSH reverse tunnels (Serveo / localhost.run) active through 2+ hour movies
    this.keepaliveTimer = setInterval(() => {
      if (this.publicUrl !== url || this.stoppedByUser) return;
      fetch(`${url}/api/info`, {
        method: 'GET',
        signal: AbortSignal.timeout(8000),
      }).catch(() => {});
    }, 45_000);
  }

  private scheduleAutoReconnect(kind: 'cloudflared' | 'serveo' | 'localhost-run'): void {
    if (this.stoppedByUser || this.reconnectAttempts >= 15) return;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectAttempts += 1;
    const delayMs = Math.min(10_000, 1500 * this.reconnectAttempts);
    this.lastError = `Public tunnel dropped — automatically reconnecting (${this.reconnectAttempts}/15)...`;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.stoppedByUser || this.proc) return;
      if (kind === 'cloudflared') {
        void this.startCloudflared();
      } else if (kind === 'serveo') {
        void this.startReliableBackup();
      } else {
        void this.startLocalhostRun();
      }
    }, delayMs);
  }

  isCloudflaredAvailable(): boolean {
    if (!this.cloudflaredPath && Date.now() - this.lastCloudflaredCheckMs > 60_000) {
      this.lastCloudflaredCheckMs = Date.now();
      this.cloudflaredPath = findCloudflaredBinary();
    }
    return Boolean(this.cloudflaredPath);
  }

  async getStatus(roomId?: string): Promise<TunnelStatus> {
    const localUrl = `http://localhost:${this.port}`;
    const lanUrls = getLanIpv4Addresses().map((ip) => `http://${ip}:${this.port}`);
    const shareBase = this.publicUrl || lanUrls[0] || localUrl;
    const shareTarget = roomId ? `${shareBase}/?room=${encodeURIComponent(roomId)}` : shareBase;

    let qrDataUrl: string | undefined;
    try {
      qrDataUrl = await QRCode.toDataURL(shareTarget, {
        width: 240,
        margin: 1,
        color: { dark: '#f8fafc', light: '#11131a' },
      });
    } catch {
      qrDataUrl = undefined;
    }

    return {
      localUrl,
      lanUrls,
      publicUrl: this.publicUrl,
      provider: this.provider,
      running: Boolean(this.proc) || this.provider === 'custom',
      cloudflaredInstalled: this.isCloudflaredAvailable(),
      error: this.lastError,
      dnsWarning: this.dnsWarning,
      qrDataUrl,
    };
  }

  private async verifyIpv4Dns(urlStr: string): Promise<boolean> {
    try {
      const host = new URL(urlStr).hostname;
      await dns.promises.lookup(host, { family: 4 });
      return true;
    } catch {
      return false;
    }
  }

  async startCloudflared(): Promise<TunnelStatus> {
    this.lastError = undefined;
    if (this.proc && this.publicUrl && this.provider === 'cloudflared') {
      return this.getStatus();
    }

    if (!this.isCloudflaredAvailable() || !this.cloudflaredPath) {
      this.lastError =
        'cloudflared is not installed on this PC. Install it with: winget install Cloudflare.cloudflared (then click Start again), or paste any ngrok/Tailscale Funnel URL below.';
      return this.getStatus();
    }

    this.stop();
    this.stoppedByUser = false;

    return new Promise((resolve) => {
      // Use --protocol http2 so residential/mobile ISPs that throttle/block UDP QUIC (7844) connect reliably!
      const child = spawn(
        this.cloudflaredPath!,
        ['tunnel', '--url', `http://127.0.0.1:${this.port}`, '--protocol', 'http2', '--no-autoupdate'],
        { windowsHide: true }
      );
      this.proc = child;
      this.provider = 'cloudflared';
      let everHadUrl = false;

      let settled = false;
      let registeredTimer: ReturnType<typeof setTimeout> | null = null;
      const finish = async () => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        if (registeredTimer) clearTimeout(registeredTimer);
        if (this.publicUrl) {
          const okV4 = await this.verifyIpv4Dns(this.publicUrl);
          if (!okV4) {
            this.dnsWarning =
              'Your ISP DNS did not return an IPv4 address for this trycloudflare.com link. Friends on other Wi-Fi or mobile data may fail to load it — click "Public Link (Serveo)" instead for instant universal access.';
          } else {
            this.dnsWarning = undefined;
          }
        }
        resolve(await this.getStatus());
      };

      const timeout = setTimeout(() => {
        if (!this.publicUrl) {
          this.lastError = 'Timed out waiting for Cloudflare Quick Tunnel URL. Check your internet connection and retry.';
          if (this.proc === child) {
            this.stop();
          } else {
            try { child.kill(); } catch {}
          }
        }
        void finish();
      }, 25000);

      let outputBuf = '';
      const handleChunk = (chunk: Buffer) => {
        const text = chunk.toString('utf-8');
        outputBuf = (outputBuf + text).slice(-4096);
        const match = outputBuf.match(/https:\/\/[a-zA-Z0-9-]+\.trycloudflare\.com/);
        if (match && !this.publicUrl) {
          this.publicUrl = match[0];
          everHadUrl = true;
          this.reconnectAttempts = 0;
          this.lastError = undefined;
          // Wait briefly for Cloudflare edge registration before returning the shareable link
          if (!registeredTimer) {
            registeredTimer = setTimeout(() => {
              void finish();
            }, 4500);
          }
        }
        if (this.publicUrl && /Registered tunnel connection/i.test(outputBuf)) {
          void finish();
        }
      };

      child.stdout?.on('data', handleChunk);
      child.stderr?.on('data', handleChunk);

      child.on('exit', (code) => {
        if (this.proc === child) {
          this.proc = null;
          if (!this.publicUrl) {
            this.lastError = `cloudflared exited with code ${code ?? 'unknown'}.`;
          }
          this.publicUrl = null;
          this.provider = 'none';
          if (everHadUrl && !this.stoppedByUser) {
            this.scheduleAutoReconnect('cloudflared');
          }
        }
        void finish();
      });

      child.on('error', (err) => {
        if (this.proc === child) {
          this.lastError = err.message;
          this.proc = null;
          this.publicUrl = null;
          this.provider = 'none';
        }
        void finish();
      });
    });
  }

  async startServeo(): Promise<TunnelStatus> {
    this.lastError = undefined;
    this.dnsWarning = undefined;
    if (this.proc && this.publicUrl && this.provider === 'serveo') {
      return this.getStatus();
    }

    this.stop();
    this.stoppedByUser = false;

    return new Promise((resolve) => {
      const nullHostFile = process.platform === 'win32' ? 'NUL' : '/dev/null';
      const child = spawn(
        'ssh',
        [
          '-T',
          '-o',
          'StrictHostKeyChecking=no',
          '-o',
          `UserKnownHostsFile=${nullHostFile}`,
          '-o',
          'ConnectTimeout=10',
          '-o',
          'ServerAliveInterval=15',
          '-o',
          'ServerAliveCountMax=6',
          '-o',
          'TCPKeepAlive=yes',
          '-o',
          'ExitOnForwardFailure=yes',
          '-R',
          `80:127.0.0.1:${this.port}`,
          'serveo.net',
        ],
        { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
      );
      this.proc = child;
      this.provider = 'serveo';
      let everHadUrl = false;

      let settled = false;
      const finish = async () => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        resolve(await this.getStatus());
      };

      const timeout = setTimeout(() => {
        if (!this.publicUrl) {
          this.lastError = 'Timed out connecting to Serveo public tunnel.';
          if (this.proc === child) {
            this.stop();
          } else {
            try { child.kill(); } catch {}
          }
        }
        void finish();
      }, 16000);

      let outputBuf = '';
      const handleChunk = (chunk: Buffer) => {
        outputBuf = (outputBuf + chunk.toString('utf-8')).slice(-4096);
        const match = outputBuf.match(/https:\/\/[a-zA-Z0-9.-]+\.(?:serveousercontent\.com|serveo\.net)/);
        if (match && !this.publicUrl) {
          this.publicUrl = match[0];
          everHadUrl = true;
          this.reconnectAttempts = 0;
          this.lastError = undefined;
          this.dnsWarning = undefined;
          this.startHttpKeepalive(match[0]);
          void finish();
        }
      };

      child.stdout?.on('data', handleChunk);
      child.stderr?.on('data', handleChunk);

      child.on('exit', (code) => {
        if (this.proc === child) {
          this.proc = null;
          if (this.keepaliveTimer) {
            clearInterval(this.keepaliveTimer);
            this.keepaliveTimer = null;
          }
          if (!this.publicUrl) {
            this.lastError = `Serveo tunnel exited with code ${code ?? 'unknown'}.`;
          }
          this.publicUrl = null;
          this.provider = 'none';
          if (everHadUrl && !this.stoppedByUser) {
            this.scheduleAutoReconnect('serveo');
          }
        }
        void finish();
      });

      child.on('error', (err) => {
        if (this.proc === child) {
          this.lastError = `Serveo tunnel unavailable: ${err.message}`;
          this.proc = null;
          this.publicUrl = null;
          this.provider = 'none';
        }
        void finish();
      });
    });
  }

  async startReliableBackup(): Promise<TunnelStatus> {
    const serveoStatus = await this.startServeo();
    if (serveoStatus.publicUrl) {
      return serveoStatus;
    }
    return this.startLocalhostRun();
  }

  async startLocalhostRun(): Promise<TunnelStatus> {
    this.lastError = undefined;
    this.dnsWarning = undefined;
    if (this.proc && this.publicUrl && this.provider === 'localhost-run') {
      return this.getStatus();
    }

    this.stop();
    this.stoppedByUser = false;

    return new Promise((resolve) => {
      const nullHostFile = process.platform === 'win32' ? 'NUL' : '/dev/null';
      const child = spawn(
        'ssh',
        [
          '-T',
          '-o',
          'StrictHostKeyChecking=no',
          '-o',
          `UserKnownHostsFile=${nullHostFile}`,
          '-o',
          'ConnectTimeout=10',
          '-o',
          'ServerAliveInterval=15',
          '-o',
          'ServerAliveCountMax=6',
          '-o',
          'TCPKeepAlive=yes',
          '-R',
          `80:127.0.0.1:${this.port}`,
          'nokey@localhost.run',
        ],
        { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
      );
      this.proc = child;
      this.provider = 'localhost-run';
      let everHadUrl = false;

      let settled = false;
      const finish = async () => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        resolve(await this.getStatus());
      };

      const timeout = setTimeout(() => {
        if (!this.publicUrl) {
          this.lastError = 'Timed out connecting to localhost.run SSH tunnel.';
          if (this.proc === child) {
            this.stop();
          } else {
            try { child.kill(); } catch {}
          }
        }
        void finish();
      }, 20000);

      let outputBuf = '';
      const handleChunk = (chunk: Buffer) => {
        outputBuf = (outputBuf + chunk.toString('utf-8')).slice(-4096);
        const match = outputBuf.match(/https:\/\/[a-zA-Z0-9.-]+\.lhr\.life/);
        if (match && !this.publicUrl) {
          this.publicUrl = match[0];
          everHadUrl = true;
          this.reconnectAttempts = 0;
          this.lastError = undefined;
          this.dnsWarning = undefined;
          this.startHttpKeepalive(match[0]);
          void finish();
        }
      };

      child.stdout?.on('data', handleChunk);
      child.stderr?.on('data', handleChunk);

      child.on('exit', (code) => {
        if (this.proc === child) {
          this.proc = null;
          if (this.keepaliveTimer) {
            clearInterval(this.keepaliveTimer);
            this.keepaliveTimer = null;
          }
          if (!this.publicUrl) {
            this.lastError = `Backup tunnel (ssh) exited with code ${code ?? 'unknown'}.`;
          }
          this.publicUrl = null;
          this.provider = 'none';
          if (everHadUrl && !this.stoppedByUser) {
            this.scheduleAutoReconnect('localhost-run');
          }
        }
        void finish();
      });

      child.on('error', (err) => {
        if (this.proc === child) {
          this.lastError = `SSH backup tunnel unavailable: ${err.message}`;
          this.proc = null;
          this.publicUrl = null;
          this.provider = 'none';
        }
        void finish();
      });
    });
  }

  async setCustomUrl(url: string | null): Promise<TunnelStatus> {
    this.stop();
    const trimmed = url?.trim() ?? '';
    if (!trimmed) {
      this.publicUrl = null;
      this.provider = 'none';
      this.lastError = undefined;
      this.dnsWarning = undefined;
      return this.getStatus();
    }
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error('Only http:// or https:// URLs are allowed.');
      }
      this.publicUrl = parsed.origin;
      this.provider = 'custom';
      this.lastError = undefined;
      this.dnsWarning = undefined;
    } catch {
      this.publicUrl = null;
      this.provider = 'none';
      this.lastError = 'Invalid custom URL. Enter a valid http:// or https:// link (e.g. http://100.x.y.z:4000).';
    }
    return this.getStatus();
  }

  stop(): void {
    this.stoppedByUser = true;
    this.reconnectAttempts = 0;
    this.clearTimers();
    if (this.proc) {
      try {
        this.proc.kill();
      } catch {
        // ignore
      }
      this.proc = null;
    }
    this.publicUrl = null;
    this.provider = 'none';
    this.dnsWarning = undefined;
  }
}
