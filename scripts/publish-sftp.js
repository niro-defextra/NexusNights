/**
 * Publish release artifacts to the live host over SFTP.
 *
 * The managed host caps deploy archives at 100 MB, but the Windows installer is
 * ~158 MB. The web server serves `client/dist` directly, so large files can be
 * uploaded to `client/dist/downloads` and are served immediately without a
 * restart or a new deploy archive.
 *
 * Required environment variables:
 *   SFTP_HOST  SFTP_USER  SFTP_PASS
 *
 * Optional:
 *   SFTP_PORT         default 22
 *   SFTP_REMOTE_DIR   default /client/dist/downloads
 *
 * Usage:
 *   node scripts/publish-sftp.js                 # every artifact in client/public/downloads
 *   node scripts/publish-sftp.js path/to/file... # only the named files
 *   node scripts/publish-sftp.js --dry-run       # show what would be uploaded
 *
 * Files already present at the same byte size are skipped, so re-running is
 * cheap. Credentials are read from the environment and never written to disk.
 */
const fs = require('node:fs');
const path = require('node:path');
const SftpClient = require('ssh2-sftp-client');

const rootDir = path.resolve(__dirname, '..');
const downloadsDir = path.join(rootDir, 'client', 'public', 'downloads');
const remoteDir = process.env.SFTP_REMOTE_DIR || '/client/dist/downloads';

const argv = process.argv.slice(2);
const dryRun = argv.includes('--dry-run');
const explicit = argv.filter((arg) => !arg.startsWith('--'));

const host = process.env.SFTP_HOST;
const port = Number(process.env.SFTP_PORT || 22);
const username = process.env.SFTP_USER;
const password = process.env.SFTP_PASS;

const missing = ['SFTP_HOST', 'SFTP_USER', 'SFTP_PASS'].filter((name) => !process.env[name]);
if (!dryRun && missing.length) {
  console.error(`Missing environment variables: ${missing.join(', ')}`);
  console.error('Example (PowerShell):');
  console.error("  $env:SFTP_HOST='host'; $env:SFTP_USER='user'; $env:SFTP_PASS='secret'");
  console.error('  npm run publish:sftp');
  process.exit(1);
}

const files = explicit.length
  ? explicit.map((file) => path.resolve(file))
  : fs
      .readdirSync(downloadsDir)
      .filter((name) => !name.startsWith('.'))
      .map((name) => path.join(downloadsDir, name))
      .sort();

const missingFiles = files.filter((file) => !fs.existsSync(file) || !fs.statSync(file).isFile());
if (missingFiles.length) {
  console.error(`Local files not found:\n  ${missingFiles.join('\n  ')}`);
  process.exit(1);
}

const mb = (bytes) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;
const client = new SftpClient();

async function remoteSize(remote) {
  try {
    return (await client.stat(remote)).size;
  } catch {
    return -1;
  }
}

(async () => {
  if (dryRun) {
    console.log(`DRY RUN -> ${remoteDir}`);
    for (const file of files) {
      console.log(`  ${path.basename(file)}  ${mb(fs.statSync(file).size)}`);
    }
    return;
  }

  await client.connect({ host, port, username, password, readyTimeout: 20000 });
  console.log(`connected to ${host}:${port}; remote dir ${remoteDir}`);

  await client.mkdir(remoteDir, true).catch(() => {});
  let uploaded = 0;
  let skipped = 0;
  let bytes = 0;

  for (const local of files) {
    const name = path.basename(local);
    const remote = `${remoteDir}/${name}`;
    const localSize = fs.statSync(local).size;
    const prior = await remoteSize(remote);

    if (prior === localSize) {
      console.log(`SKIP   ${name} (already ${mb(prior)})`);
      skipped += 1;
      continue;
    }

    console.log(`UPLOAD ${name} (${mb(localSize)}${prior >= 0 ? `, replacing ${mb(prior)}` : ''})`);
    let lastLogged = -10;
    const started = Date.now();
    await client.fastPut(local, remote, {
      step: (transferred, _chunk, total) => {
        const pct = Math.floor((transferred / total) * 100);
        if (pct >= lastLogged + 10) {
          lastLogged = pct;
          const secs = Math.max(1, (Date.now() - started) / 1000);
          console.log(`  ${pct}% ${mb(transferred)} / ${mb(total)} (${mb(transferred / secs)}/s)`);
        }
      },
    });

    const after = await remoteSize(remote);
    if (after !== localSize) {
      throw new Error(`size mismatch after upload: ${name} local=${localSize} remote=${after}`);
    }
    uploaded += 1;
    bytes += localSize;
  }

  console.log(`done: ${uploaded} uploaded (${mb(bytes)}), ${skipped} skipped`);
  const listing = await client.list(remoteDir);
  console.log('--- remote listing ---');
  for (const entry of listing) console.log(`${entry.type}\t${entry.name}\t${entry.size}`);
  await client.end();
})().catch(async (error) => {
  console.error('PUBLISH ERROR:', error.message);
  await client.end().catch(() => {});
  process.exitCode = 1;
});
