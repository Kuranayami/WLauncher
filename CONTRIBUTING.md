# Contributing to WLauncher

Thanks for your interest in contributing to **WLauncher**! Contributions of all kinds—bug fixes, UI themes, sync improvements, Windows/Android polish, and documentation—are welcome.

## Development Setup

1. Clone the repository and install dependencies:
   ```bash
   npm install
   ```
2. Build all workspaces (`shared`, `web`, `server`):
   ```bash
   npm run build
   ```
3. Run live-reload development mode (Web UI on `:5173`, Host Server on `:4000`):
   ```bash
   npm run dev
   ```

## Project Layout

- `packages/shared` — Shared TypeScript types, Socket.IO event contracts, and drift-correction sync math.
- `apps/server` — Fastify + Socket.IO localhost host server, HTTP Range + FFmpeg streamer, sequential WebTorrent engine, AniList/Cinemeta/TMDB catalog, Torznab/RSS/Prowlarr/Jackett bridge, and Cloudflare Tunnel manager.
- `apps/web` — React 19 + Tailwind CSS v4 frontend (dark cinema themes, synced player, WebRTC mesh calls, live chat, Discover Hub, Torrent Browser).
- `apps/desktop` — Tauri v2 Windows 11 desktop wrapper with custom frameless titlebar and System Tray.
- `apps/mobile` — Capacitor Android project with WebRTC camera/mic permissions and QR room join.

## Submitting a Pull Request

1. Fork the repository and create a descriptive branch (`feat/my-feature` or `fix/my-bug`).
2. Run `npm run typecheck` and `npm run build` to verify zero TypeScript or bundle errors.
3. Open a Pull Request describing what changed and how you tested it.
