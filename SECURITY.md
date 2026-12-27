# Security Policy

## Localhost Host Model

WLauncher is designed as a **self-hosted, localhost-first** watch-together application:
- Filesystem browsing (`/api/host/browse`), local file registration, host configuration, provider management, and tunnel controls are strictly restricted to loopback (`127.0.0.1` / `::1`) requests without proxy forwarding headers (`CF-Connecting-IP`, `X-Forwarded-For`, `X-Real-IP`).
- Remote friends joining through a public Cloudflare Tunnel or LAN link can only access room state, synced playback streams registered by the host, chat, and WebRTC signaling.
- Room passcodes and host-only playback control toggles are built into the **Share Link** modal.

## Reporting a Vulnerability

If you discover a security vulnerability, please **do not** open a public issue. Instead, use GitHub's **Security Advisories** ("Report a vulnerability") tab on this repository with steps to reproduce so we can patch it promptly.
