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
  private provider: 'cloudflared' | 'custom' | 'none' = 'none';
  private lastError: string | undefined;
  private readonly port: number;
  private cloudflaredPath: string | null;

  constructor(port: number) {
    this.port = port;
    this.cloudflaredPath = findCloudflaredBinary();
  }

  isCloudflaredAvailable(): boolean {
    if (!this.cloudflaredPath) {
      this.cloudflaredPath = findCloudflaredBinary();
    }
    return Boolean(this.cloudflaredPath);
  }

  async getStatus(): Promise<TunnelStatus> {
    const localUrl = `http://localhost:${this.port}`;
    const lanUrls = getLanIpv4Addresses().map((ip) => `http://${ip}:${this.port}`);
    const shareTarget = this.publicUrl || lanUrls[0] || localUrl;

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
      qrDataUrl,
    };
  }

  async startCloudflared(): Promise<TunnelStatus> {
    this.lastError = undefined;
    if (this.proc && this.publicUrl) {
      return this.getStatus();
    }

    if (!this.isCloudflaredAvailable() || !this.cloudflaredPath) {
      this.lastError =
        'cloudflared is not installed on this PC. Install it with: winget install Cloudflare.cloudflared (then click Start again), or paste any ngrok/Tailscale Funnel URL below.';
      return this.getStatus();
    }

    this.stop();

    return new Promise((resolve) => {
      // Use --protocol http2 so residential/mobile ISPs that throttle/block UDP QUIC (7844) connect reliably!
      const child = spawn(
        this.cloudflaredPath!,
        ['tunnel', '--url', `http://127.0.0.1:${this.port}`, '--protocol', 'http2', '--no-autoupdate'],
        { windowsHide: true }
      );
      this.proc = child;
      this.provider = 'cloudflared';

      let settled = false;
      let registeredTimer: ReturnType<typeof setTimeout> | null = null;
      const finish = async () => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        if (registeredTimer) clearTimeout(registeredTimer);
        resolve(await this.getStatus());
      };

      const timeout = setTimeout(() => {
        if (!this.publicUrl) {
          this.lastError = 'Timed out waiting for Cloudflare Quick Tunnel URL. Check your internet connection and retry.';
        }
        void finish();
      }, 25000);

      const handleChunk = (chunk: Buffer) => {
        const text = chunk.toString('utf-8');
        const match = text.match(/https:\/\/[a-zA-Z0-9-]+\.trycloudflare\.com/);
        if (match && !this.publicUrl) {
          this.publicUrl = match[0];
          this.lastError = undefined;
          // Wait briefly for Cloudflare edge registration before returning the shareable link
          if (!registeredTimer) {
            registeredTimer = setTimeout(() => {
              void finish();
            }, 4500);
          }
        }
        if (this.publicUrl && /Registered tunnel connection/i.test(text)) {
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
        }
        void finish();
      });

      child.on('error', (err) => {
        this.lastError = err.message;
        this.proc = null;
        this.publicUrl = null;
        this.provider = 'none';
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
      return this.getStatus();
    }
    this.publicUrl = trimmed;
    this.provider = 'custom';
    this.lastError = undefined;
    return this.getStatus();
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
    this.publicUrl = null;
    this.provider = 'none';
  }
}
