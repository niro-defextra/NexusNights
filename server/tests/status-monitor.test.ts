import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { loadConfig } from '../src/config';
import { LibraryService } from '../src/library/service';
import { StatusMonitor } from '../src/status/monitor';
import { providerHealth } from '../src/streaming/provider-health';

async function createFixture(t: TestContext) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'nexus-status-'));
  t.after(async () => fs.rm(root, { recursive: true, force: true }));

  const base = loadConfig({
    NODE_ENV: 'development',
    MEDIA_PATH: root,
    DATA_PATH: root,
    CLIENT_DIST: root,
    STREAMING_PROVIDERS_ENABLED: 'true',
  }, { loadDotenv: false });
  const dataDir = path.join(root, 'data');
  const clientDir = path.join(root, 'client');
  const cfg = {
    ...base,
    dataDir,
    mediaDir: path.join(root, 'media'),
    cacheDir: path.join(dataDir, 'cache'),
    overridesDir: path.join(dataDir, 'overrides'),
    metadataFile: path.join(dataDir, 'metadata.json'),
    indexFile: path.join(dataDir, 'library.json'),
    progressFile: path.join(dataDir, 'progress.json'),
    clientDir,
    isProd: true,
  };
  await fs.mkdir(clientDir, { recursive: true });
  await fs.writeFile(path.join(clientDir, 'index.html'), 'web');
  await fs.writeFile(path.join(clientDir, 'status.html'), 'status');
  return { root, dataDir, clientDir, service: new LibraryService(cfg) };
}

test('monitor persists observed uptime and reports unmonitored services honestly', async (t) => {
  const fixture = await createFixture(t);
  const monitor = await StatusMonitor.create(fixture.service);
  monitor.setRealtimeReady(true);
  await monitor.start();

  const snapshot = monitor.getSnapshot();
  assert.equal(snapshot.historyPersistence, 'available');
  assert.ok(snapshot.monitoringSince);
  assert.equal(snapshot.services.find((service) => service.id === 'web')?.state, 'operational');
  assert.equal(snapshot.services.find((service) => service.id === 'rooms')?.state, 'operational');
  assert.equal(snapshot.services.find((service) => service.id === 'platform-desktop')?.state, 'unknown');
  assert.equal(snapshot.history.web.length, 90);
  assert.equal(snapshot.history.web.at(-1)?.checks, 1);
  await monitor.stop();

  const restarted = await StatusMonitor.create(fixture.service);
  assert.equal(restarted.getSnapshot().historyPersistence, 'available');
  assert.equal(restarted.getSnapshot().incidents.length, 0);
  await restarted.stop();
});

test('monitor opens and resolves incidents as core service state changes', async (t) => {
  const fixture = await createFixture(t);
  const monitor = await StatusMonitor.create(fixture.service);
  monitor.setRealtimeReady(true);
  await monitor.start();

  await fs.rm(path.join(fixture.clientDir, 'status.html'));
  await monitor.refresh();
  const outage = monitor.getSnapshot().incidents[0];
  assert.ok(outage);
  assert.equal(outage.serviceId, 'web');
  assert.equal(outage.impact, 'outage');
  assert.equal(outage.resolvedAt, null);

  await fs.writeFile(path.join(fixture.clientDir, 'status.html'), 'status');
  await monitor.refresh();
  assert.ok(monitor.getSnapshot().incidents[0].resolvedAt);
  await monitor.stop();
});

test('monitor timestamps an outage first seen during startup', async (t) => {
  const fixture = await createFixture(t);
  await fs.rm(path.join(fixture.clientDir, 'status.html'));
  const monitor = await StatusMonitor.create(fixture.service);
  monitor.setRealtimeReady(true);
  await monitor.start();

  const incident = monitor.getSnapshot().incidents.find((item) => item.serviceId === 'web');
  assert.ok(incident);
  assert.equal(incident.impact, 'outage');
  assert.equal(incident.resolvedAt, null);
  await monitor.stop();
});

test('provider uptime records playback attempts observed between samples', async (t) => {
  const fixture = await createFixture(t);
  const monitor = await StatusMonitor.create(fixture.service);
  monitor.setRealtimeReady(true);
  await monitor.start();

  const provider = monitor.getSnapshot().services.find((service) => service.group === 'Streaming providers');
  assert.ok(provider);
  providerHealth.recordSuccess(provider.id.slice('provider-'.length), 'https://example.test/stream');
  await monitor.refresh();

  const today = monitor.getSnapshot().history[provider.id].at(-1);
  assert.equal(today?.attempts, 1);
  assert.equal(today?.successfulAttempts, 1);
  assert.equal(today?.uptimePercent, 100);
  await monitor.stop();
});

test('status reporting remains available when history storage fails', async (t) => {
  const fixture = await createFixture(t);
  await fs.rm(fixture.dataDir, { recursive: true, force: true });
  await fs.writeFile(fixture.dataDir, 'not a directory');
  const monitor = await StatusMonitor.create(fixture.service);

  await monitor.start();
  assert.equal(monitor.getSnapshot().historyPersistence, 'unavailable');
  assert.equal(monitor.getSnapshot().services.find((service) => service.id === 'api')?.state, 'operational');
  await assert.rejects(monitor.stop());
});
