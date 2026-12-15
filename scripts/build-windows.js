const { execSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const rootDir = path.resolve(__dirname, '..');
const desktopDir = path.join(rootDir, 'desktop');
const resourcesEngineDir = path.join(desktopDir, 'src-tauri', 'resources', 'engine');
const tauriConf = JSON.parse(
  fs.readFileSync(path.join(desktopDir, 'src-tauri', 'tauri.conf.json'), 'utf8'),
);
const appVersion = tauriConf.version;

function copyDirFiltered(src, dst, opts = {}) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (opts.skipMaps && entry.isFile() && entry.name.endsWith('.map')) continue;
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      copyDirFiltered(s, d, opts);
    } else if (entry.isFile()) {
      fs.copyFileSync(s, d);
    }
  }
}

function readDotEnvKeys(envPath) {
  const keys = {};
  if (!fs.existsSync(envPath)) return keys;
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const k = trimmed.slice(0, eq).trim();
    let v = trimmed.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    keys[k] = v;
  }
  return keys;
}

console.log('===> 1. Building Solo Desktop Web UI (client/dist)...');
execSync('npm run build -w client', {
  cwd: rootDir,
  stdio: 'inherit',
  env: {
    ...process.env,
    VITE_DESKTOP_STANDALONE: 'true',
  },
});

// Never embed web download artifacts (Setup.exe / .apk / .wgt) inside the desktop app binary itself
fs.rmSync(path.join(rootDir, 'client', 'dist', 'downloads'), { recursive: true, force: true });

console.log('\n===> 2. Building Local Standalone Engine (server/dist)...');
execSync('npm run build -w server', {
  cwd: rootDir,
  stdio: 'inherit',
});

console.log('\n===> 3. Staging self-contained engine resources...');
fs.rmSync(resourcesEngineDir, { recursive: true, force: true });
fs.mkdirSync(resourcesEngineDir, { recursive: true });

copyDirFiltered(path.join(rootDir, 'server', 'dist'), path.join(resourcesEngineDir, 'dist'), {
  skipMaps: true,
});

// Bundle Node runtime so installed .exe works on machines without global Node.js
fs.copyFileSync(process.execPath, path.join(resourcesEngineDir, 'node.exe'));

// Install only runtime dependencies needed by desktop-engine.js (excluding socket.io)
const serverPkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'server', 'package.json'), 'utf8'));
const engineDeps = { ...serverPkg.dependencies };
delete engineDeps['socket.io'];
if (!engineDeps.ws) engineDeps.ws = '^8.18.0';
const rootPlaywrightPkg = path.join(rootDir, 'node_modules', 'playwright', 'package.json');
if (fs.existsSync(rootPlaywrightPkg)) {
  engineDeps.playwright = JSON.parse(fs.readFileSync(rootPlaywrightPkg, 'utf8')).version;
}

fs.writeFileSync(
  path.join(resourcesEngineDir, 'package.json'),
  JSON.stringify(
    {
      name: 'nexusnights-local-engine',
      version: appVersion,
      private: true,
      main: 'dist/desktop-engine.js',
      dependencies: engineDeps,
    },
    null,
    2,
  ),
);

console.log('     Installing engine production dependencies...');
execSync('npm install --omit=dev --no-audit --no-fund', {
  cwd: resourcesEngineDir,
  stdio: 'inherit',
});

// Stage matching Playwright Chromium headless shell so stream sniffers work out-of-the-box
const browsersJsonPath = path.join(resourcesEngineDir, 'node_modules', 'playwright-core', 'browsers.json');
const localMsPlaywright = path.join(os.homedir(), 'AppData', 'Local', 'ms-playwright');
if (fs.existsSync(browsersJsonPath) && fs.existsSync(localMsPlaywright)) {
  try {
    const browsersJson = JSON.parse(fs.readFileSync(browsersJsonPath, 'utf8'));
    const headlessEntry = (browsersJson.browsers || []).find((b) => b.name === 'chromium-headless-shell');
    const winlddEntry = (browsersJson.browsers || []).find((b) => b.name === 'winldd');
    const targetBrowsersDir = path.join(resourcesEngineDir, 'ms-playwright');

    if (headlessEntry?.revision) {
      const folderName = `chromium_headless_shell-${headlessEntry.revision}`;
      const srcBrowser = path.join(localMsPlaywright, folderName);
      if (fs.existsSync(srcBrowser)) {
        console.log(`     Bundling Playwright ${folderName}...`);
        copyDirFiltered(srcBrowser, path.join(targetBrowsersDir, folderName));
        if (winlddEntry?.revision) {
          const lddFolder = `winldd-${winlddEntry.revision}`;
          const srcLdd = path.join(localMsPlaywright, lddFolder);
          if (fs.existsSync(srcLdd)) {
            copyDirFiltered(srcLdd, path.join(targetBrowsersDir, lddFolder));
          }
        }
      }
    }
  } catch (err) {
    console.warn('     Warning: could not copy Playwright browser:', err.message);
  }
}

// Stage default bootstrap keys (metadata/subtitles only — never server secrets)
const envKeys = readDotEnvKeys(path.join(rootDir, '.env'));
const defaultBootstrap = {};
if (envKeys.TMDB_API_KEY) defaultBootstrap.tmdbApiKey = envKeys.TMDB_API_KEY;
if (envKeys.OPENSUBTITLES_API_KEY) defaultBootstrap.opensubtitlesApiKey = envKeys.OPENSUBTITLES_API_KEY;
if (envKeys.SUBDL_API_KEY) defaultBootstrap.subdlApiKey = envKeys.SUBDL_API_KEY;
fs.writeFileSync(
  path.join(resourcesEngineDir, 'default-bootstrap.json'),
  JSON.stringify(defaultBootstrap, null, 2),
);

console.log('\n===> 4. Ensuring desktop Tauri CLI dependencies...');
if (!fs.existsSync(path.join(desktopDir, 'node_modules'))) {
  execSync('npm install', { cwd: desktopDir, stdio: 'inherit' });
}

console.log('\n===> 5. Building Windows NSIS Installer via Tauri v2 (Rust)...');
// Updater artifacts are signed with the key kept outside the repository.
const signingKey = process.env.TAURI_SIGNING_PRIVATE_KEY
  || path.join(os.homedir(), '.tauri', 'nexusnights.key');
const signingPasswordFile = path.join(os.homedir(), '.tauri', 'nexusnights.key.password');
const buildEnv = { ...process.env };
if (process.env.TAURI_SIGNING_PRIVATE_KEY || fs.existsSync(signingKey)) {
  buildEnv.TAURI_SIGNING_PRIVATE_KEY = signingKey;
  if (!process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD && fs.existsSync(signingPasswordFile)) {
    buildEnv.TAURI_SIGNING_PRIVATE_KEY_PASSWORD = fs.readFileSync(signingPasswordFile, 'utf8').trim();
  }
} else {
  console.warn('     Warning: updater signing key not found; updater artifacts will be missing.');
}
execSync('npm run build', { cwd: desktopDir, stdio: 'inherit', env: buildEnv });

const nsisDir = path.join(desktopDir, 'src-tauri', 'target', 'release', 'bundle', 'nsis');
if (fs.existsSync(nsisDir)) {
  const setups = fs
    .readdirSync(nsisDir)
    .filter((f) => f.toLowerCase().endsWith('-setup.exe'))
    .map((name) => ({ name, mtime: fs.statSync(path.join(nsisDir, name)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);
  // Prefer this version's installer; old bundles can linger in the folder.
  const current = setups.find((entry) => entry.name.includes(`_${appVersion}_`));
  const exe = (current || setups[0])?.name;
  if (exe) {
    const src = path.join(nsisDir, exe);
    const out = path.join(rootDir, 'client', 'public', 'downloads', 'NexusNight-Setup.exe');
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.copyFileSync(src, out);
    const sizeMb = (fs.statSync(out).size / (1024 * 1024)).toFixed(2);
    console.log('\n======================================================');
    console.log('✅ Windows Desktop Installer Build Successful!');
    console.log(`📦 Source: ${exe}`);
    console.log(`📦 Output: ${out}`);
    console.log(`📊 Size: ${sizeMb} MB`);
    console.log('======================================================\n');
  } else {
    console.warn(`\nWarning: no NSIS installer found in ${nsisDir}`);
  }
}
