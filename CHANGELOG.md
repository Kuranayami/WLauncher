# Changelog

All notable changes to **WLauncher** are documented in this file.

## [v1.0.0] — Major Streaming Engine, Prowlarr Store & Tailscale Release

### Added
- **Shared Multi-Tier ABR VOD HLS Engine:** Transcodes once per room with a 64 MB RAM LRU segment cache + 2-worker FFmpeg pool so both host and remote friends watch in identical 1080p High quality with 60–180s buffer and instant seeking.
- **Built-In Portable Prowlarr Auto-Downloader & In-App Source Store:** Automatically downloads, extracts, and starts portable Prowlarr on Windows 11 (zero admin prompt) and lets you browse, 1-click install, and uninstall 600+ Prowlarr torrent sources directly inside **Torrents → Sources**.
- **1-Click Tailscale Auto-Setup & Direct P2P Links:** Detects Tailscale status, installs via `winget` / Play Store, opens browser sign-in, displays your permanent `100.x.y.z` link + **Share PC with Friend** shortcut, and adds self-healing keepalives/auto-reconnect for public Serveo/Cloudflare tunnels.
- **1-Click In-App Updater:** Silent in-place Windows 11 `.exe` upgrade with live `%` progress and auto-relaunch, plus direct Android APK download.
- **Theater & Discovery Enhancements:** Cinema Focus Mode (`T`), Picture-in-Picture (`P`), `+85s OP` skip (`S`), Live Engine Stats HUD (`I`), Keyboard Shortcuts (`?`), custom profile picture uploads, Tagalog & English Dub verified Discover tabs, and flat zero-gradient dark UI.

### Fixed
- Full-stack stability, sync, WebRTC, security, Windows process-tree shutdown, and Android edge-to-edge / HTML5 fullscreen fixes.

## [v0.1.0] — Initial Cross-Platform Release

### Added
- **Synchronized Watch Rooms & Drift Correction:** Multi-room Discord-style channels (`#Anime Theater`, `#Movie Lounge`, custom rooms with optional passcodes), authoritative server clock, smooth `playbackRate` catch-up, and host-only control toggle.
- **2–6 Friend P2P WebRTC Video & Voice Calls:** Camera, mic, screen share, deafen, speaking activity rings, per-user volume sliders, Theater strip + Full Call Grid modes, and automatic Voice Ducking.
- **Zero-Lag Full Preloader & Ready Check:** Downloads episodes into browser memory before watching (with live `%`, `MB/s`, and room `Ready X/Y` status) for lag-free playback and instant seeking.
- **Seanime-Style Discover Hub (Zero API Key):** Infinite-scroll Trending Anime, Airing Now, Anime Movies, Top Rated (AniList), plus Hollywood/International Movies & TV Series (Cinemeta + optional TMDB key), and persistent Shared Watchlist.
- **Local PC Streaming + Sequential Torrent Engine:** Host PC folder browser, HTTP `206` Range streaming, FFmpeg Fast Remux (MKV→MP4) & 720p Bandwidth Saver, automatic `.srt`/`.ass` & embedded MKV subtitle extraction, Torrent Browser with Torznab/RSS & 1-click Prowlarr/Jackett sync.
- **1-Click Public HTTPS Share Links & QR Codes:** Built-in Cloudflare Quick Tunnel manager + auto-detected LAN links + scannable QR codes for Android friends.
- **Dark Premium Cinema Redesign & 5 Live Themes:** Obsidian Violet, AMOLED Midnight, Sakura Neon, Crimson Theater, and Emerald Synth.
- **Windows 11 Desktop App (Tauri v2):** Frameless custom gradient titlebar, silent background host server launcher, System Tray, and `.exe` / `.msi` installers.
- **Android App (Capacitor):** Mobile bottom bar, slide-over Rooms & Chat drawers, in-app QR code scanner, Picture-in-Picture support, and WebRTC camera/mic permissions.
