# Security Policy

## Localhost Host Protection Model

WLauncher is built as a **self-hosted, localhost-first** watch-together application designed to be safely shared with friends over Cloudflare Quick Tunnels or LAN:

- **Strict Loopback + Anti-CSRF + Anti-DNS-Rebinding Host Guard:** All privileged host routes (`/api/host/*`, `/api/media/upload`, `/api/tunnel/start|stop|custom`, `/api/providers` mutations, `/api/torrents/add|add-batch|DELETE`, and watchlist writes) verify:
  1. Direct loopback client IP (`127.0.0.1` / `::1`)
  2. Absence of reverse-proxy/tunnel headers (`CF-Connecting-IP`, `CF-Ray`, `CF-Visitor`, `X-Forwarded-For`, `X-Forwarded-Host`, `X-Real-IP`, `Forwarded`, `Via`, `True-Client-IP`)
  3. Loopback `Host` header (`localhost`, `127.0.0.1`, `[::1]`) to prevent DNS rebinding
  4. Loopback/Tauri `Origin` header and non-`cross-site` `Sec-Fetch-Site` to block cross-tab browser CSRF
- **Zero Host Path Leakage:** Local Windows paths (`filePath`, `downloadDir`) and internal indexer URLs are stripped/redacted from all responses sent to remote visitors and room broadcasts.
- **Upload & URL Validation:** Video uploads are host-only with strict video extension allowlists; subtitle uploads are capped at 5 MB and restricted to `.vtt`, `.srt`, `.ass`, and `.ssa`; media/subtitle/external links reject `javascript:`, `file:`, and `data:` URL schemes.
- **Room & WebRTC Isolation:** All Socket.IO room commands and WebRTC signaling (`webrtc:offer`, `webrtc:answer`, `webrtc:ice`) verify that sender and recipient belong to the exact same room.
- **HTTP Security Headers:** All responses include `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, and `Referrer-Policy: no-referrer`.

## Reporting a Vulnerability

If you discover a security vulnerability, please **do not** open a public issue. Instead, use GitHub's **Security Advisories** ("Report a vulnerability") tab on this repository with steps to reproduce so we can patch it promptly.
