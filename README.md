<div align="center">

<img src="./docs/assets/logo.png" alt="WLauncher Logo" width="84" height="84" />

# WLauncher

**Watch Anime & Movies Together. Host Locally, Invite Anywhere.**

<p>
  <a href="./CHANGELOG.md"><img src="https://img.shields.io/badge/VERSION-v1.0.0-0ea5e9?style=for-the-badge&logo=github" alt="Version v1.0.0" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/LICENSE-MIT-22c55e?style=for-the-badge" alt="MIT License" /></a>
  <img src="https://img.shields.io/badge/PLATFORMS-WEB%20%7C%20WIN11%20%7C%20ANDROID-8b5cf6?style=for-the-badge" alt="Platforms" />
  <img src="https://img.shields.io/badge/PRS-WELCOME-10b981?style=for-the-badge" alt="PRs Welcome" />
</p>

<p>
  <img src="https://img.shields.io/badge/TypeScript-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/React_19-20232A?style=flat-square&logo=react&logoColor=61DAFB" alt="React 19" />
  <img src="https://img.shields.io/badge/Tauri_v2-FFC131?style=flat-square&logo=tauri&logoColor=black" alt="Tauri v2" />
  <img src="https://img.shields.io/badge/Capacitor_Android-119EFF?style=flat-square&logo=capacitor&logoColor=white" alt="Capacitor" />
  <img src="https://img.shields.io/badge/Fastify-000000?style=flat-square&logo=fastify&logoColor=white" alt="Fastify" />
  <img src="https://img.shields.io/badge/Socket.IO-010101?style=flat-square&logo=socketdotio&logoColor=white" alt="Socket.IO" />
  <img src="https://img.shields.io/badge/WebRTC-333333?style=flat-square&logo=webrtc&logoColor=white" alt="WebRTC" />
  <img src="https://img.shields.io/badge/FFmpeg-007808?style=flat-square&logo=ffmpeg&logoColor=white" alt="FFmpeg" />
</p>

🎬 Your self-hosted **Discord + Seanime** watch-together theater. Stream local PC videos or sequential torrents in frame-accurate sync with **video calls, voice ducking, and live chat** — zero cloud server bills.

[⬇️ Downloads](#-downloads) · [✨ What's New](#-whats-new) · [🚀 Quick Start](#-quick-start) · [🧠 How It Works](#-how-it-works) · [🤝 Contributing](./CONTRIBUTING.md)

</div>

---

## ✨ What's New

- **[v0.1.0 — Cross-Platform Host Edition](./CHANGELOG.md)**: Frameless Windows 11 desktop app (Tauri v2), Android Capacitor APK + QR scanner, 5 dark cinema themes, Zero-Lag Full Preloader, infinite-scroll AniList & Cinemeta Discover, and 1-click Cloudflare HTTPS invite links.

[All releases →](../../releases) · [Changelog](./CHANGELOG.md)

---

## 💡 Why WLauncher?

Watching anime or movies with friends shouldn't require paying for cloud servers, screensharing at blurry bitrates, or forcing everyone to download the same files. **WLauncher** runs right on your PC (`localhost`) and lets 2–6 friends connect straight to you from **any Web browser, Windows 11 app, or Android phone**.

- 🎬 **Host Locally, Share One HTTPS Link** — Click **Share Link → Start Public Link** (Serveo HTTPS or Cloudflare Quick Tunnel) to generate a public website URL and scannable **QR code** so friends on any Wi-Fi or mobile data join directly in Chrome/Safari with camera & mic working out of the box.
- 📞 **Built-in Discord-Style Video & Voice Calls** — Direct peer-to-peer WebRTC mesh for 2–6 friends with custom profile pictures, glowing speaking rings, camera/mic/screen share, deafen, per-user volume sliders, Theater strip + Call Grid modes, and automatic **Voice Ducking**.
- ⚡ **Adaptive Tunnel Streaming & Real-Time Sync** — Local & LAN viewers get full-quality original remux, while remote public-tunnel and Android viewers automatically get smooth bandwidth-capped 720p/480p zero-B-frame CFR streams for zero buffering and locked A/V lip-sync.
- 🧭 **Seanime-Style Discover (Zero API Keys)** — Infinite-scroll **Trending Anime, Airing Now, Tagalog Dub, English Dub, Anime Movies, Top Rated** (AniList + source-verified dubs) plus **Movies & TV Series** (Cinemeta + optional TMDB), paired with a persistent **Shared Watchlist**.
- 🧲 **Local Files + Sequential Torrent Engine** — Stream `.mp4`/`.mkv` straight from your PC (with automatic `.ass`/`.srt`, embedded MKV subtitles, Sub/Eng Dub/Tagalog Dub track switching, and season/episode switcher) or stream sequentially from magnets, `.torrent` files, Torznab/RSS feeds, and 1-click **Prowlarr / Jackett** sync.
- 🎨 **Flat Dark Cinema Themes & Custom Avatars** — Switch live between **Monochrome Noir** and 5 dark flat themes (zero gradients), with custom uploaded profile pictures and automatic session persistence on reload.

---

## 📱 One Room, Every Platform

Every platform connects to the **exact same watch room, synced playback clock, live chat, and WebRTC call**.

| Platform | Package / Format | Best For |
| :--- | :--- | :--- |
| **Windows 11 Desktop** | `WLauncher_x64-setup.exe` / `.msi` (Tauri v2) | Hosting rooms with frameless custom titlebar, silent background server auto-start, and Windows 11 System Tray. |
| **Web Browser** | `http://localhost:4000` or Cloudflare HTTPS link | Friends on PC, Mac, or mobile — click the host's link and watch immediately with zero installation. |
| **Android Mobile** | `WLauncher-android.apk` (Capacitor) & Chrome PWA | Scanning the host's QR code to join on Android with mobile bottom nav, slide-over chat/rooms, and Picture-in-Picture. |

---

## 🧠 How It Works

<div align="center">
  <img src="./docs/assets/architecture.svg" alt="WLauncher Architecture Diagram" width="100%" />
</div>

Your **Host PC** serves the UI, media streams (via HTTP `206` Range or FFmpeg remux/720p cap), authoritative sync clock, and live chat on a single port (`:4000`), exposed via a 1-click Cloudflare Quick Tunnel. Meanwhile, the **2–6 friend WebRTC video & voice calls** connect directly peer-to-peer so webcams don't bottleneck your host upload speed.

---

## ⬇️ Downloads

Pre-built installers are published automatically on the **[GitHub Releases](../../releases)** page whenever a `v*` tag is pushed:

- **Windows 11:** Download `WLauncher_1.0.0_x64-setup.exe` (or `.msi`)
- **Android:** Download `WLauncher-android.apk` (enable *Install from unknown sources* on Android) — or open any host link in Chrome and tap **Add to Home Screen**
- **Web / Self-Host from Source:** Follow the Quick Start below

---

## 🚀 Quick Start

### 1. Run Locally (Web + Host Server)

**Prerequisites:** [Node.js 22+](https://nodejs.org/) (optional: [FFmpeg](https://ffmpeg.org/) for MKV remux/embedded subs, and `cloudflared` for 1-click public links).

```bash
git clone https://github.com/Kuranayami/WLauncher.git
cd WLauncher
npm install
npm run build
npm run start
```

Open **http://localhost:4000** in your browser *(or double-click `start-wlauncher.bat` on Windows 11)*.

### 2. Invite Friends Over the Internet

Install Cloudflare's free Quick Tunnel CLI once on Windows 11:

```powershell
winget install Cloudflare.cloudflared
```

Inside WLauncher, click **Share Link → Start Cloudflare Link** and send the generated `https://*.trycloudflare.com/?room=...` link (or display the QR code for Android friends).

### 3. Build Desktop & Android Locally

<details>
<summary><strong>Windows 11 Installer (.exe / .msi) & Android APK Build Commands</strong></summary>

#### Windows 11 (Tauri v2)
```powershell
# 1. Install Rust once (MSVC & WebView2 are used natively on Windows 11)
.\setup-phase3-rust.bat

# 2. Build the NSIS .exe and MSI installers
.\build-windows-app.bat
```

#### Android (Capacitor)
```powershell
# 1. Sync latest web build into apps/mobile/android
npm run sync:mobile

# 2. Build APK via Gradle (or open apps/mobile/android in Android Studio)
.\build-android-apk.bat
```

</details>

---

## 📸 Screenshots

> Tip: Drop screenshots of your Theater, Discover Hub, Video Call Grid, and Dark Themes into `docs/assets/` and link them below!

<details>
<summary><strong>More Screenshots (5 Dark Cinema Themes &amp; Mobile View)</strong></summary>

- **Obsidian Violet** · **AMOLED Midnight** · **Sakura Neon** · **Crimson Theater** · **Emerald Synth**
- **Android Portrait &amp; Landscape Mode** with slide-over chat &amp; QR scanner

</details>

---

## 📄 License

Licensed under the **[MIT License](./LICENSE)**. See [SECURITY.md](./SECURITY.md) and [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md) for project policies.
