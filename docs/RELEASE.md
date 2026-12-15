# NexusNights Release Guide

This document covers producing, signing, verifying, and publishing a NexusNights
release. One command stamps every platform, builds the artifacts, and writes the
Tauri updater manifest plus checksums.

## One-time setup

### Desktop updater signing key

The updater signs update packages with a Minisign key that is **separate from
Windows Authenticode**. Generate it once and keep the private key outside the
repository:

```powershell
npx --prefix desktop tauri signer generate `
  -w "$env:USERPROFILE\.tauri\nexusnights.key" `
  -p "<strong-password>" --ci
```

Store the public key in `desktop/src-tauri/tauri.conf.json` under
`plugins.updater.pubkey`. The endpoint is:

```text
https://nexusunights.tech/downloads/latest.json
```

`scripts/build-windows.js` reads the private key from
`TAURI_SIGNING_PRIVATE_KEY` (a path or literal key) and the password from
`TAURI_SIGNING_PRIVATE_KEY_PASSWORD`. When those variables are not set it
falls back to:

```text
%USERPROFILE%\.tauri\nexusnights.key
%USERPROFILE%\.tauri\nexusnights.key.password
```

Never commit the private key or its password.

### Platform toolchains

| Target | Requirements |
|---|---|
| Windows | Rust toolchain, Tauri CLI, NSIS (installed automatically by Tauri) |
| Android | JDK 21, Android SDK, release keystore at `android/nexusnight-release.jks` |
| Samsung TV | Tizen Studio Web CLI, certificate profile `NexusNight-TV` |

## Build a release

```powershell
node scripts/release.js 1.3.0 --notes "What changed in this release"
```

The version must be plain semver (`major.minor.patch`). Useful flags:

| Flag | Effect |
|---|---|
| `--skip-windows` | Do not rebuild the desktop installer |
| `--skip-android` | Do not rebuild the APK |
| `--skip-tv` | Do not rebuild the WGT |
| `--no-build` | Stamp versions only, leave artifacts untouched |
| `--notes-file <path>` | Read release notes from a file |

### What gets stamped

The release script updates the version in:

- `package.json`, `client/package.json`, `server/package.json`, `desktop/package.json`
- root and desktop `package-lock.json`
- `desktop/src-tauri/tauri.conf.json`
- `desktop/src-tauri/Cargo.toml`
- `android/app/build.gradle` (`versionCode` becomes `major*10000 + minor*100 + patch`)
- `NexusNightsTv/config.xml`

### What gets built

1. **Windows**: `scripts/build-windows.js` builds the web client and local
   engine, then produces a signed NSIS installer and Tauri updater artifacts.
2. **Android**: `scripts/build-android.js` rebuilds the web client, removes
   `client/dist/downloads` so installers are never shipped inside the APK,
   syncs Capacitor, and builds the signed release APK.
3. **Samsung TV**: `NexusNightsTv/build.ps1` builds and signs the WGT with the
   `NexusNight-TV` certificate profile.

### Published files

Everything is published to `client/public/downloads`:

| File | Purpose |
|---|---|
| `NexusNight-Setup.exe` | Stable Windows installer link |
| `NexusNight-Setup-<version>.exe` | Versioned installer and signed updater payload |
| `NexusNight.apk` | Stable Android link |
| `NexusNight-<version>.apk` | Versioned Android archive |
| `NexusNightTV.wgt` | Stable Samsung TV link |
| `NexusNightTV-<version>.wgt` | Versioned TV archive |
| `latest.json` | Tauri updater manifest (signature + installer URL) |
| `SHA256SUMS.txt` | Checksums for published artifacts |
| `release.json` | Machine-readable release summary |

## Publish

The release script ends by rebuilding `client/dist` with the published
downloads included, so the web build is ready to deploy directly. You can also
upload `client/public/downloads` separately with the site deployment. The
updater endpoint must resolve exactly to:

```text
https://nexusunights.tech/downloads/latest.json
```

Serve `latest.json` with a short cache lifetime (or `no-cache`) so update checks
see a new release promptly. All artifact URLs in the manifest are absolute and
must remain reachable over HTTPS.

### Large binaries over SFTP

The managed host rejects deploy archives over 100 MB, and the Windows installer
is ~158 MB. The server serves `client/dist` directly, so publish large files
over SFTP into `client/dist/downloads`; they go live immediately without a
restart:

```powershell
$env:SFTP_HOST='<host>'; $env:SFTP_PORT='<port>'
$env:SFTP_USER='<user>'; $env:SFTP_PASS='<password>'
npm run publish:sftp
```

Files whose remote size already matches are skipped, so reruns are cheap.
Credentials stay in the environment and are never committed. End a build with
`node scripts/release.js <version> --upload` to publish in the same run.

Keep `.exe` files out of deploy archives and retain only the current and
previous versioned installers on the host so the disk quota is not exhausted.
Client-only changes are served as soon as they land; server code changes still
need a process restart from the hosting panel.

Verify after uploading:

```powershell
curl.exe -I https://nexusunights.tech/downloads/NexusNight-Setup-<version>.exe
curl.exe https://nexusunights.tech/downloads/latest.json
```

## Verify before announcing

1. Open `latest.json` and confirm the version, notes, signature, and updater
   URL.
2. Verify each artifact against `SHA256SUMS.txt`:

   ```powershell
   Get-FileHash .\client\public\downloads\NexusNight-Setup.exe -Algorithm SHA256
   ```

3. Install the previous release on a Windows machine and use
   **Settings → Software Updates → Check for Updates**. Confirm the download
   progresses and the app relaunches on the new version.
4. On the new build, open **Settings → Troubleshooting → Export Diagnostics**
   and confirm the bundle contains engine/libmpv logs, provider health, and
   runtime metadata.
5. Install the APK and WGT on their target devices.

### Windows SmartScreen

The updater signature proves an update came from this project, but it is not a
Windows Authenticode certificate. Without a code-signing certificate, Windows
may still show a SmartScreen warning on first install. Until a certificate is
available, publish the SHA-256 checksums and keep the installer download on the
official domain.

## Diagnostics and provider health

### Diagnostics bundle

```text
GET /api/desktop/diagnostics
```

Returns a plain-text attachment with runtime metadata, provider health, and the
tails of `engine.log` and `mpv.log`. The desktop Settings page exposes this as
**Export Diagnostics**.

### Playback feedback

Native playback outcomes are reported to the existing provider-health routes:

```text
POST /api/playback/report-success
POST /api/playback/report-failure
```

`Player.tsx` reports `providerId` when libmpv or the browser player succeeds or
fails, so a provider that resolves URLs but cannot actually play (for example a
broken Aether stream) enters cooldown from real playback feedback instead of
resolution results alone.

## Rollback

Keep the previous versioned installer and the previous `latest.json` copy. To
roll back, restore the prior `latest.json` and artifact files at the same URLs;
clients that already installed the newer build will only move back if the
manifest advertises a higher version, so a true rollback needs a new patch
release rather than lowering the version.
