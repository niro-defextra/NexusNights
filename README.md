<div align="center">

<img src="banner2.png" alt="NexusNights Banner" width="100%" />

# NEXUSNIGHTS

**Your Ultimate Multi-Platform Cinematic Streaming & Watch-Together Experience**

[![Version](https://img.shields.io/badge/version-1.3.0-red.svg?style=flat-square)](package.json)
[![React](https://img.shields.io/badge/React-18.3-61DAFB?style=flat-square&logo=react)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178C6?style=flat-square&logo=typescript)](https://www.typescriptlang.org/)
[![Node.js](https://img.shields.io/badge/Node.js-20+-339933?style=flat-square&logo=node.js)](https://nodejs.org/)
[![Socket.IO](https://img.shields.io/badge/Socket.IO-4.8-010101?style=flat-square&logo=socket.io)](https://socket.io/)
[![TailwindCSS](https://img.shields.io/badge/TailwindCSS-v4-06B6D4?style=flat-square&logo=tailwindcss)](https://tailwindcss.com/)
[![Android](https://img.shields.io/badge/Android-APK-3DDC84?style=flat-square&logo=android)](android/)
[![Samsung Tizen](https://img.shields.io/badge/Samsung_Tizen-TV_WGT-1283EE?style=flat-square)](NexusNightsTv/)
[![License](https://img.shields.io/badge/license-MIT-green.svg?style=flat-square)](LICENSE)

<p align="center">
  <b>Watch • Stream • Enjoy</b><br>
  Browse a limitless catalog powered by TMDB, stream Hollywood & Arabic cinema in 100% native HLS, watch live sports, or host synchronized Watch-Together rooms inside Discord or the browser.
</p>

[✨ Key Features](#-key-features) •
[📱 Cross-Platform](#-cross-platform-ecosystem) •
[⚡ Quick Start](#-quick-start) •
[⚙️ Configuration](#-configuration) •
[🏗️ Architecture](#️-architecture) •
[📺 TV & Mobile](#-mobile--smart-tv-apps)

---

</div>

## 🌟 Highlights

* **🎬 100% Native Player (No Embeds / No Iframes):** Custom HTML5 + HLS.js streaming engine with full controls, dynamic resolution selector (`Auto`, `1080p`, `720p`, `360p`), custom subtitles, and seamless audio synchronization.
* **👥 Synchronized Watch Together:** Real-time room synchronization via Socket.IO with authoritative server state, latency drift compensation, live chat, interactive emoji reactions, and host permissions.
* **🎭 Accounts & Two Profiles:** Discord or Google sign-in on web and Android, with two completely separate profiles per account — own watch history, watch later list and streaming order. Windows and TV keep local, account-free profiles.
* **🌍 Full Bilingual Experience (Arabic & English):** Flawless RTL / LTR layout switching, Arabic subtitles from SubDL & OpenSubtitles, and localized TMDB metadata.
* **⚽ Live Sports Streaming:** Direct HLS live channels (beIN Sports, Sky Sports) with automated server-side token management and failover.
* **📺 Multi-Platform:** Run as a Web Application, Windows Desktop App, Discord Activity, native Android App (APK), or on Samsung Tizen Smart TVs (WGT).

---

## ✨ Key Features

### 🎥 Native Player & Advanced Streaming Engine
* **Direct Stream Resolution:** Headless stealth sniffers extract direct `.m3u8` streams from providers (Aether, VixSrc, Vidrift, ArabMedia / Movizland, Dizibal) in seconds.
* **Hotlink & CORS Reverse Proxy:** Proxies HLS master playlists and video segments securely while preserving upstream tokens and bypassing browser cross-origin blocks.
* **Quality Switcher:** Switch between `1080p Full HD`, `720p HD`, `360p SD`, or `Auto` bandwidth-adaptive playback.
* **Smart Failover:** Instant failover watchdog automatically switches to healthy alternative mirrors upon upstream stalls or network errors.
* **Intro & Credits Skip:** Community timestamps (IntroDB) allow single-click skipping of recaps, intros, and ending credits.

### 🎭 Accounts & Profiles
* **Sign in with Discord or Google:** Required on the website and Android app. Windows desktop and Smart TV remain account-free.
* **Two Profiles per Account:** Choose who is watching on every launch, then add a second profile whenever you need it.
* **Truly Separate Tastes:** Watch history, watch later, preferred streaming providers, name, avatar and bio are scoped to the active profile.
* **Language That Fits:** First visits start in Arabic across Arab countries and in English elsewhere, using the visitor's country. Change it anytime from settings.
* **Local Profiles on Desktop & TV:** The same profile picker without an account, stored on the device.

### 👥 Watch Together (Discord Activity & Web)
* **Authoritative Clock:** The server controls playhead time, media state, and playback speed; client clocks automatically nudge to eliminate drift.
* **Host Handover & Controls:** Configurable room permission modes (`Host Only`, `Host + Selected`, `Open to Everyone`).
* **In-Player Chat & Reactions:** Transparent full-screen overlay chat and emoji bursts.
* **Late-Joiner Synchronization:** New members automatically snap to the current playhead without interrupting the room.

### 🌐 Subtitles & Metadata Enrichment
* **Multi-Provider Subtitles:** Automatic search and download from OpenSubtitles, SubDL, and Wyzie Subs in 75+ languages.
* **TMDB Catalog:** Infinite scrolling, trending movies & series, genres, top-rated lists, cast details, and backdrop artwork.
* **Personalized Progress:** "Continue Watching" syncs watch time and completion percentage across devices.

---

## 📱 Cross-Platform Ecosystem

| Platform | Technology | Status | Download / Access |
|---|---|---|---|
| **Web Browser** | React 18, Vite 6, Tailwind CSS v4 | ✅ Production | Available via HTTP server |
| **Windows Desktop** | Tauri v2, Rust | ✅ Standalone build | [NexusNight-Setup.exe](client/public/downloads/) |
| **Discord Activity** | Discord Embedded App SDK | ✅ Production | Runs inside Discord voice channels |
| **Android App** | Capacitor 6, Android SDK 34 | ✅ Signed Release | [NexusNight.apk](client/public/downloads/) |
| **Samsung Smart TV** | Tizen 5.0+ Web App (Strict ES5) | ✅ Signed WGT | [NexusNightTV.wgt](client/public/downloads/) |

---

## ⚡ Quick Start

### Prerequisites
* **Node.js 20+** and **npm**
* **FFmpeg** & **FFprobe** installed and accessible in system `PATH`
* **TMDB API Key** (Get free access from [TheMovieDb](https://www.themoviedb.org/settings/api))

### 1. Clone & Install
```bash
git clone https://github.com/your-username/NexusNight.git
cd NexusNight
npm install
```

### 2. Configure Environment
Create your root `.env` from the provided example:
```bash
# Windows
copy .env.example .env

# Linux / macOS
cp .env.example .env
```
Open `.env` and fill in your keys:
```env
PORT=3001
TMDB_API_KEY=your_tmdb_api_key_or_v4_token
JWT_SECRET=your_super_secret_jwt_key
ALLOW_GUEST=true
STREAMING_PROVIDERS_ENABLED=true
# Website/Android sign-in
DISCORD_CLIENT_ID=your_discord_client_id
DISCORD_CLIENT_SECRET=your_discord_client_secret
GOOGLE_CLIENT_ID=your_google_client_id
GOOGLE_CLIENT_SECRET=your_google_client_secret
PUBLIC_URL=http://localhost:5173
```

**OAuth setup**

* **Discord:** In the [Discord Developer Portal](https://discord.com/developers/applications) → OAuth2, add `http://localhost:3001/api/auth/discord/callback` (and your production callback) as a redirect. Sign-in requests the `identify` and `email` scopes.
* **Google:** Create a **Web application** OAuth client in the [Google Cloud Console](https://console.cloud.google.com/apis/credentials) and add `http://localhost:3001/api/auth/google/callback` as an authorized redirect URI.
* Set `PUBLIC_URL` to the **website** origin (`http://localhost:5173` in development, your domain in production) — sign-in redirects return there.
* The Android app completes sign-in through the `nexusnight://auth/callback` deep link. Production builds should register the HTTPS callback URLs with both providers.

Accounts, profiles and avatars are stored under `data/` (`accounts.json`, `avatars/`).

**Language detection**

The first time a browser opens the app without a saved language, the client asks `GET /api/locale` for the visitor's country. The server prefers CDN headers (`CF-IPCountry`, `X-Vercel-IP-Country`, or similar), then falls back to a cached `api.country.is` lookup for public IPs. Arab countries start in Arabic; everywhere else starts in English. A saved choice in Profile & settings (or Windows Desktop Settings) always wins, and the detected language is only kept for the browser session.

### 3. Launch Development Server
```bash
# Start backend (:3001) and frontend (:5173) concurrently
npm run dev
```

* **Web UI:** `http://localhost:5173`
* **Backend API:** `http://localhost:3001`
* **TV App Dev Server:** `cd NexusNightsTv && npm start` (runs on `:8080`)
* **Status UI (development):** `http://status.localhost:5173`

### Public status website

The production client build includes a separate `status.html` entry. Create a `status` CNAME pointing to the app's public hostname and preserve the incoming `Host` header through any reverse proxy. The server serves the status site and its public status feed only when the raw request host begins with `status.`; requests to `/status.html` or `/api/status` on the main app host return 404. No main-app navigation link is added.

### Releases & desktop updates

One command stamps every platform and builds the release artifacts:

```bash
node scripts/release.js 1.3.0 --notes "What changed"
```

The Windows build produces a signed NSIS installer that doubles as the Tauri
updater payload, then publishes `latest.json` and `SHA256SUMS.txt` alongside the APK and WGT in
`client/public/downloads`. Installed desktop apps check
`https://nexusunights.tech/downloads/latest.json`, show an in-app update banner,
and install signed updates in place from **Settings → Software Updates**.
**Settings → Troubleshooting → Export Diagnostics** produces a support bundle
with engine/libmpv logs and provider health. See [docs/RELEASE.md](docs/RELEASE.md)
for signing-key setup, artifact names, publishing, and verification.

Windows SmartScreen still requires an Authenticode certificate; until one is
available, verify downloads with the published SHA-256 checksums.

---

## ⚙️ Configuration

The application uses a **single unified `.env` file** located at the repository root:

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3001` | Backend HTTP & Socket.IO server port |
| `TMDB_API_KEY` | *(Required)* | TMDB API v3 key or v4 Bearer token for metadata |
| `ALLOW_GUEST` | `true` | Allows guest access in Discord watch-together rooms (not website sign-in) |
| `DISCORD_CLIENT_ID` | *(Optional)* | Discord Application ID for Discord Activity mode |
| `DISCORD_CLIENT_SECRET` | *(Optional)* | Discord OAuth2 Client Secret |
| `DISCORD_REDIRECT_URI` | `http://localhost:3001/api/auth/discord/callback` | OAuth2 callback endpoint |
| `GOOGLE_CLIENT_ID` | *(Optional)* | Google OAuth2 client ID for website/Android sign-in |
| `GOOGLE_CLIENT_SECRET` | *(Optional)* | Google OAuth2 client secret |
| `GOOGLE_REDIRECT_URI` | `http://localhost:3001/api/auth/google/callback` | Google OAuth2 callback endpoint |
| `PUBLIC_URL` | *(Auto)* | Public website origin used after sign-in (e.g. `https://yourdomain.com`) |
| `ADMIN_TOKEN` | *(Auto-generated)* | Token protecting admin endpoints and cache resets |
| `MEDIA_PATH` | `./media` | Local media storage folder |
| `DATA_PATH` | `./data` | Cache directory for subtitles, thumbnails, and state |
| `STREAMING_PROVIDERS_ENABLED`| `true` | Enables multi-source remote streaming & sniffers |
| `OPENSUBTITLES_API_KEY` | *(Optional)* | Higher rate limits for subtitle downloads |

---

## 🏗️ Architecture

```
NexusNight/
├── client/                     # Web & Discord Activity Client (React 18 + Vite)
│   ├── src/
│   │   ├── components/         # TopBar, BottomNav, Row, GlobalCard, etc.
│   │   ├── pages/              # Home, Watch, Sports, Downloads, Details
│   │   ├── player/             # NexusPlayer HTML5/HLS engine, Subtitles, Menu
│   │   ├── room/               # Realtime Watch Together lobby & sync
│   │   └── i18n.tsx            # Arabic / English localization
│   └── public/downloads/       # Distribution binaries (Windows installer, APK & TV WGT)
│
├── server/                     # Backend API & Streaming Orchestrator (Node.js)
│   ├── src/
│   │   ├── http/               # Express REST routes & API proxies
│   │   ├── realtime/           # Socket.IO Watch Together rooms hub
│   │   ├── streaming/          # Stream resolver, sniffers, proxies & sports
│   │   │   ├── adapters/       # Aether, VixSrc, Vidrift, ArabMedia adapters
│   │   │   ├── stream-proxy.ts # HLS manifest & segment CORS reverse proxy
│   │   │   └── stream-resolver.ts # Playwright stealth stream sniffers
│   │   └── subtitles/          # OpenSubtitles, SubDL, and Wyzie integration
│   └── scripts/                # Media seeding & server utilities
│
├── android/                    # Android Native Application (Capacitor 6)
│   ├── app/src/main/           # Android Manifest, Java main activity, res assets
│   └── build.gradle            # Gradle build configuration
│
├── NexusNightsTv/              # Samsung Tizen Smart TV Application
│   ├── js/                     # Spatial focus manager, D-Pad nav, TV player (ES5)
│   ├── css/                    # TV 10-foot UI styling (720p / 1080p / 4K)
│   ├── config.xml              # Tizen packaging manifest
│   ├── server.cjs              # TV local development & API proxy server
│   └── build.ps1               # Automated build & signing script (Samsung CLI)
│
├── scripts/                    # Release orchestrator, platform builds, icon tools
└── .env.example                # Canonical environment template
```

---

## 📺 Mobile & Smart TV Apps

### Android (APK)
Build a production-ready signed APK using the included build tool:
```bash
npm run build:android
```
The output APK is placed in `android/app/build/outputs/apk/release/`, copied to
`NexusNight.apk` at the repository root, and published as
`client/public/downloads/NexusNight.apk` by the release script.

### Samsung Smart TV (Tizen WGT)
The TV client is built with a custom spatial navigation engine designed for remote controls (D-Pad navigation) adhering to Samsung TV 10-foot guidelines:
```powershell
# From project root
cd NexusNightsTv
powershell -ExecutionPolicy Bypass -File build.ps1 -CertificateProfile "NexusNight-TV"
```
To install directly to a connected Samsung TV via Tizen SDB:
```powershell
powershell -ExecutionPolicy Bypass -File build.ps1 -CertificateProfile "NexusNight-TV" -Install
```

---

## 🔒 Security & Performance

* **Zero Leaked Credentials:** Keystores, `.p12` certificates, and `.env` secrets are strictly ignored by `.gitignore`.
* **Safe Proxies:** Media requests are routed through strict reverse proxies with custom user agents and referer headers, preventing hotlinking restrictions while shielding clients.
* **Zod Schema Validation:** All socket payloads, API parameters, and environment keys are strictly validated before execution.
* **Auto Cache Eviction:** Stream tokens that expire upstream are automatically evicted from server memory to prevent playback freezes.

---

## 📜 Disclaimer

NexusNights is built for personal, educational, and home-media usage. It does not host or store copyrighted videos on its servers. Users are responsible for complying with the terms of service of any third-party APIs or content sources utilized.

---

<div align="center">
  <sub>Crafted with passion for cinema & seamless streaming.</sub>
</div>
