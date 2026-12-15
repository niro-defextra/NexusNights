/**
 * NexusNights release orchestrator.
 *
 * Stamps one version across every workspace/client, builds the requested
 * artifacts, publishes them to client/public/downloads, and generates the
 * Tauri updater manifest + SHA-256 checksums.
 *
 * Usage:
 *   node scripts/release.js 1.1.0 --notes "Release notes"
 *   node scripts/release.js 1.1.0 --skip-android --skip-tv
 *   node scripts/release.js 1.1.0 --no-build
 *   node scripts/release.js 1.1.0 --upload   (publishes over SFTP, needs SFTP_* env)
 */
const { execSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const rootDir = path.resolve(__dirname, '..');
const downloadsDir = path.join(rootDir, 'client', 'public', 'downloads');
const args = process.argv.slice(2);
const flags = new Set(args.filter((arg) => arg.startsWith('--')));
const positional = args.filter((arg) => !arg.startsWith('--'));
const version = positional[0];

function argValue(name) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : null;
}

function fail(message) {
  console.error(`\n[release] ERROR: ${message}`);
  process.exit(1);
}

if (!version || !/^\d+\.\d+\.\d+$/.test(version)) {
  fail('Provide a semver version, e.g. node scripts/release.js 1.1.0');
}

const notes =
  argValue('--notes') ||
  (argValue('--notes-file') ? fs.readFileSync(path.resolve(argValue('--notes-file')), 'utf8').trim() : '') ||
  `NexusNights ${version}`;

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function writeJson(file, data) {
  fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
  console.log(`  version ${version} -> ${path.relative(rootDir, file)}`);
}

function stampPackageJson(relPath) {
  const file = path.join(rootDir, relPath);
  if (!fs.existsSync(file)) return;
  const data = readJson(file);
  data.version = version;
  writeJson(file, data);
}

function stampCargoToml() {
  const file = path.join(rootDir, 'desktop', 'src-tauri', 'Cargo.toml');
  if (!fs.existsSync(file)) return;
  const text = fs.readFileSync(file, 'utf8');
  const next = text.replace(/(\[package\][\s\S]*?\nversion\s*=\s*")[^"]+(")/, `$1${version}$2`);
  if (next !== text) {
    fs.writeFileSync(file, next);
    console.log(`  version ${version} -> desktop/src-tauri/Cargo.toml`);
  }
}

function stampAndroid() {
  const file = path.join(rootDir, 'android', 'app', 'build.gradle');
  if (!fs.existsSync(file)) return;
  const [major, minor, patch] = version.split('.').map(Number);
  const versionCode = major * 10000 + minor * 100 + patch;
  let text = fs.readFileSync(file, 'utf8');
  text = text.replace(/versionCode\s+\d+/, `versionCode ${versionCode}`);
  text = text.replace(/versionName\s+"[^"]*"/, `versionName "${version}"`);
  fs.writeFileSync(file, text);
  console.log(`  version ${version} (code ${versionCode}) -> android/app/build.gradle`);
}

function stampTv() {
  const file = path.join(rootDir, 'NexusNightsTv', 'config.xml');
  if (!fs.existsSync(file)) return;
  const text = fs.readFileSync(file, 'utf8');
  const next = text.replace(/(<widget\b[^>]*\bversion=")[^"]+(")/, `$1${version}$2`);
  fs.writeFileSync(file, next);
  console.log(`  version ${version} -> NexusNightsTv/config.xml`);

  // The TV About screen reads its version from js/config.js.
  const jsConfig = path.join(rootDir, 'NexusNightsTv', 'js', 'config.js');
  if (!fs.existsSync(jsConfig)) return;
  const js = fs.readFileSync(jsConfig, 'utf8');
  const nextJs = js.replace(/(\bapp:\s*\{[\s\S]*?\bversion\s*:\s*')[^']+(')/, `$1${version}$2`);
  if (nextJs !== js) {
    fs.writeFileSync(jsConfig, nextJs);
    console.log(`  version ${version} -> NexusNightsTv/js/config.js`);
  }
}

function stampLockfile(relPath) {
  const file = path.join(rootDir, relPath);
  if (!fs.existsSync(file)) return;
  const data = readJson(file);
  data.version = version;
  if (data.packages?.['']) data.packages[''].version = version;
  for (const workspace of ['client', 'server']) {
    if (data.packages?.[workspace]) data.packages[workspace].version = version;
  }
  writeJson(file, data);
}

function stampVersions() {
  console.log('\n===> Stamping release version');
  stampPackageJson('package.json');
  stampPackageJson('client/package.json');
  stampPackageJson('server/package.json');
  stampPackageJson('desktop/package.json');
  stampLockfile('package-lock.json');
  stampLockfile('desktop/package-lock.json');
  const tauriConf = path.join(rootDir, 'desktop', 'src-tauri', 'tauri.conf.json');
  if (fs.existsSync(tauriConf)) {
    const data = readJson(tauriConf);
    data.version = version;
    writeJson(tauriConf, data);
  }
  stampCargoToml();
  stampAndroid();
  stampTv();
}

function run(command, options = {}) {
  console.log(`\n[release] $ ${command}`);
  execSync(command, { cwd: rootDir, stdio: 'inherit', ...options });
}

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function newest(dir, pattern) {
  if (!fs.existsSync(dir)) return null;
  return fs
    .readdirSync(dir)
    .filter((name) => pattern.test(name))
    .map((name) => {
      const file = path.join(dir, name);
      return { file, name, mtime: fs.statSync(file).mtimeMs };
    })
    .sort((a, b) => b.mtime - a.mtime)[0]?.file ?? null;
}

function publish(file, stableName, versionedName) {
  if (!file || !fs.existsSync(file)) {
    console.warn(`[release] missing artifact: ${file || stableName || versionedName}`);
    return [];
  }
  fs.mkdirSync(downloadsDir, { recursive: true });
  const outputs = [];
  if (stableName) {
    const stable = path.join(downloadsDir, stableName);
    fs.copyFileSync(file, stable);
    outputs.push(stable);
  }
  if (versionedName) {
    const versioned = path.join(downloadsDir, versionedName);
    fs.copyFileSync(file, versioned);
    outputs.push(versioned);
  }
  for (const output of outputs) {
    console.log(`[release] published ${path.basename(output)} (${(fs.statSync(output).size / 1024 / 1024).toFixed(1)} MB)`);
  }
  return outputs;
}

const built = { windows: null, android: null, tv: null };
const published = [];

stampVersions();

if (!flags.has('--no-build')) {
  if (!flags.has('--skip-windows')) {
    console.log('\n===> Building Windows desktop installer');
    run('node scripts/build-windows.js');
    const nsisDir = path.join(rootDir, 'desktop', 'src-tauri', 'target', 'release', 'bundle', 'nsis');
    // Prefer the installer produced by this run; never publish a stale bundle.
    const setup =
      newest(nsisDir, new RegExp(`_${version}_.*-setup\\.exe$`, 'i')) ||
      newest(nsisDir, /-setup\.exe$/i) ||
      newest(nsisDir, /\.exe$/i);
    if (!setup) fail(`Windows installer not found in ${nsisDir}`);
    const updaterZip = newest(nsisDir, /\.nsis\.zip$/i);
    const setupOutputs = publish(setup, 'NexusNight-Setup.exe', `NexusNight-Setup-${version}.exe`);
    // Tauri signs the NSIS installer directly on current releases; older
    // bundlers emit a .nsis.zip payload instead. Support both shapes.
    const updaterOutputs = updaterZip ? publish(updaterZip, null, path.basename(updaterZip)) : [];
    const updaterFile = updaterOutputs[0] || setupOutputs[setupOutputs.length - 1];
    const signature = updaterZip
      ? (fs.existsSync(`${updaterZip}.sig`) ? `${updaterZip}.sig` : newest(nsisDir, /\.nsis\.zip\.sig$/i))
      : (fs.existsSync(`${setup}.sig`) ? `${setup}.sig` : newest(nsisDir, /-setup\.exe\.sig$/i) || newest(nsisDir, /\.exe\.sig$/i));
    built.windows = {
      setup: setupOutputs,
      updater: updaterOutputs,
      updaterFile,
      signature,
    };
  }

  if (!flags.has('--skip-android')) {
    console.log('\n===> Building Android release APK');
    run('node scripts/build-android.js');
    const apk = path.join(rootDir, 'NexusNight.apk');
    built.android = publish(apk, 'NexusNight.apk', `NexusNight-${version}.apk`);
  }

  if (!flags.has('--skip-tv')) {
    console.log('\n===> Building Samsung TV WGT');
    const profile = process.env.TIZEN_CERT_PROFILE || 'NexusNight-TV';
    run(
      `powershell -NoProfile -ExecutionPolicy Bypass -File "${path.join(rootDir, 'NexusNightsTv', 'build.ps1')}" -CertificateProfile "${profile}"`,
    );
    const wgt = path.join(rootDir, 'dist', 'NexusNightTV.wgt');
    built.tv = publish(wgt, 'NexusNightTV.wgt', `NexusNightTV-${version}.wgt`);
  }
} else {
  console.log('\n===> --no-build: versions stamped only; artifacts untouched');
}

if (built.windows?.setup) published.push(...built.windows.setup);
if (built.windows?.updater) published.push(...built.windows.updater);
if (built.android) published.push(...built.android);
if (built.tv) published.push(...built.tv);

// Updater manifest: Tauri expects platforms["windows-x86_64"] with the
// signature from the .sig file and a URL to the signed payload. Current Tauri
// releases sign the NSIS installer directly; older ones ship a .nsis.zip.
if (built.windows?.updaterFile && built.windows?.signature) {
  const updaterName = path.basename(built.windows.updaterFile);
  const signature = fs.readFileSync(built.windows.signature, 'utf8').trim();
  const manifest = {
    version,
    notes,
    pub_date: new Date().toISOString(),
    platforms: {
      'windows-x86_64': {
        signature,
        url: `https://nexusunights.tech/downloads/${updaterName}`,
      },
    },
  };
  fs.writeFileSync(path.join(downloadsDir, 'latest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`[release] wrote latest.json (${updaterName})`);
} else if (!flags.has('--no-build') && !flags.has('--skip-windows')) {
  console.warn('[release] no signed updater artifact; latest.json was not written');
}

if (published.length) {
  const sums = published
    .map((file) => `${sha256(file)}  ${path.basename(file)}`)
    .sort();
  fs.writeFileSync(path.join(downloadsDir, 'SHA256SUMS.txt'), `${sums.join('\n')}\n`);
  console.log('[release] wrote SHA256SUMS.txt');
}

const summary = {
  version,
  generatedAt: new Date().toISOString(),
  notes,
  artifacts: published.map((file) => ({
    name: path.basename(file),
    bytes: fs.statSync(file).size,
    sha256: sha256(file),
  })),
};
fs.writeFileSync(path.join(downloadsDir, 'release.json'), `${JSON.stringify(summary, null, 2)}\n`);

// Leave a deployable web build behind, including the binaries and manifests
// that were just published. Desktop builds strip this folder before bundling,
// so the installer never embeds its own download page.
if (!flags.has('--no-build')) {
  console.log('\n===> Building deployable web client with downloads');
  run('npm run build -w client');
}

if (flags.has('--upload')) {
  console.log('\n===> Publishing artifacts over SFTP');
  run('node scripts/publish-sftp.js');
}

console.log('\n======================================================');
console.log(`Release ${version} ready`);
for (const artifact of summary.artifacts) {
  console.log(`  ${artifact.name}  ${(artifact.bytes / 1024 / 1024).toFixed(1)} MB  ${artifact.sha256.slice(0, 12)}`);
}
const latestPath = path.join(downloadsDir, 'latest.json');
if (fs.existsSync(latestPath)) console.log(`  ${latestPath}`);
console.log('======================================================\n');
