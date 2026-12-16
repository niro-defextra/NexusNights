import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { loadConfig } from '../src/config';
import { SessionManager } from '../src/auth/session';
import { AccountStore } from '../src/auth/account-store';
import { authorizeStreamUpgrade } from '../src/auth/room-identity';
import { Room } from '../src/realtime/room';

function makeConfig(overrides: Record<string, string | undefined> = {}) {
  return loadConfig(
    {
      NODE_ENV: 'test',
      PORT: '3001',
      DATA_PATH: './data',
      MEDIA_PATH: './media',
      JWT_SECRET: 'test-secret-for-unit-tests',
      ...overrides,
    },
    { loadDotenv: false },
  );
}

test('SessionManager rejects default JWT_SECRET in production', () => {
  const prevJwt = process.env.JWT_SECRET;
  delete process.env.JWT_SECRET;
  try {
    const prodCfg = makeConfig({ NODE_ENV: 'production', JWT_SECRET: undefined });
    assert.throws(() => new SessionManager(prodCfg), /JWT_SECRET/);

    const defaultCfg = makeConfig({ NODE_ENV: 'production', JWT_SECRET: 'change-me-in-production' });
    assert.throws(() => new SessionManager(defaultCfg), /JWT_SECRET/);
  } finally {
    if (prevJwt !== undefined) process.env.JWT_SECRET = prevJwt;
  }
});

test('authorizeStreamUpgrade enforces room validity, authentication, and controller role', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'nn-stream-auth-'));
  try {
    const cfg = makeConfig({ DATA_PATH: tmpDir });
    const sessions = new SessionManager(cfg);
    const accounts = new AccountStore(cfg);
    const acc = accounts.createAccount({ displayName: 'Host User', email: 'host@example.test' });
    const hostProfile = acc.profiles[0];
    const viewerAcc = accounts.createAccount({ displayName: 'Viewer User', email: 'viewer@example.test' });
    const viewerProfile = viewerAcc.profiles[0];

    const hostToken = sessions.createAccountToken(acc, hostProfile);
    const viewerToken = sessions.createAccountToken(viewerAcc, viewerProfile);

    const room = new Room('room-alpha', Date.now(), {
      mediaExists: () => true,
      durationOf: () => 120,
    });
    room.join({ id: `${acc.id}:${hostProfile.id}`, name: hostProfile.name, avatar: null, guest: false, privileged: false }, 's1', Date.now());
    room.join({ id: `${viewerAcc.id}:${viewerProfile.id}`, name: viewerProfile.name, avatar: null, guest: false, privileged: false }, 's2', Date.now());

    const rooms = new Map([[room.id, room]]);

    assert.equal(
      authorizeStreamUpgrade({ roomId: '../etc', token: hostToken, allowGuest: false, sessions, accounts, rooms }).status,
      400,
    );
    assert.equal(
      authorizeStreamUpgrade({ roomId: 'missing-room', token: hostToken, allowGuest: false, sessions, accounts, rooms }).status,
      404,
    );
    assert.equal(
      authorizeStreamUpgrade({ roomId: room.id, token: 'profile-session', allowGuest: false, sessions, accounts, rooms }).status,
      401,
    );
    assert.equal(
      authorizeStreamUpgrade({ roomId: room.id, token: viewerToken, profileId: viewerProfile.id, allowGuest: false, sessions, accounts, rooms }).status,
      403,
    );

    const hostAuth = authorizeStreamUpgrade({
      roomId: room.id,
      token: hostToken,
      profileId: hostProfile.id,
      allowGuest: false,
      sessions,
      accounts,
      rooms,
    });
    assert.equal(hostAuth.ok, true);

    // Also works via httpOnly cookie + profileId query param (website flow)
    const cookieAuth = authorizeStreamUpgrade({
      roomId: room.id,
      token: 'profile-session',
      profileId: hostProfile.id,
      cookieHeader: `nn_session=${encodeURIComponent(hostToken)}`,
      allowGuest: false,
      sessions,
      accounts,
      rooms,
    });
    assert.equal(cookieAuth.ok, true);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('Room watch queue enforces control permissions and advances playback cleanly', () => {
  const room = new Room('queue-room', 1000, {
    mediaExists: (id) => id.startsWith('streaming-'),
    durationOf: () => undefined,
  });
  room.join({ id: 'host-1', name: 'Host', avatar: null, guest: false, privileged: false }, 's1', 1000);
  room.join({ id: 'viewer-1', name: 'Viewer', avatar: null, guest: false, privileged: false }, 's2', 1001);

  assert.equal(room.addQueueItem('viewer-1', { id: 'q1', mediaId: 'streaming-movie-1', title: 'Movie 1', kind: 'movie' }, 1002), false);
  assert.equal(room.addQueueItem('host-1', { id: 'q1', mediaId: 'streaming-movie-1', title: 'Movie 1', kind: 'movie' }, 1002), true);
  assert.equal(room.addQueueItem('host-1', { id: 'q1b', mediaId: 'streaming-movie-1', title: 'Movie 1', kind: 'movie' }, 1003), false);
  assert.equal(room.addQueueItem('host-1', { id: 'q2', mediaId: 'streaming-movie-2', title: 'Movie 2', kind: 'movie' }, 1004), true);

  assert.equal(room.moveQueueItem('host-1', 'q2', 0), true);
  assert.equal(room.queue[0].mediaId, 'streaming-movie-2');

  const adv = room.advanceQueue('host-1', 2000);
  assert.deepEqual(adv, { ok: true, changed: true });
  assert.equal(room.state.mediaId, 'streaming-movie-2');
  assert.equal(room.queue.length, 1);
  assert.equal(room.queue[0].mediaId, 'streaming-movie-1');
});

test('AccountStore manages custom profile lists with per-profile isolation and limits', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'nn-lists-'));
  try {
    const cfg = makeConfig({ DATA_PATH: tmpDir });
    const store = new AccountStore(cfg);
    const acc = store.createAccount({ displayName: 'Tester' });
    const p1 = acc.profiles[0].id;

    const list = store.createCustomList(acc.id, p1, 'Weekend Sci-Fi');
    assert.equal(list.name, 'Weekend Sci-Fi');

    store.addCustomListItem(acc.id, p1, list.id, {
      id: 'movie-100',
      kind: 'movie',
      title: 'Dune',
      tmdbId: 438631,
      addedAt: Date.now(),
    });
    assert.equal(store.getCustomLists(acc.id, p1)?.[0].items.length, 1);

    store.renameCustomList(acc.id, p1, list.id, 'Best Sci-Fi');
    assert.equal(store.getCustomLists(acc.id, p1)?.[0].name, 'Best Sci-Fi');

    store.removeCustomListItem(acc.id, p1, list.id, 'movie-100');
    assert.equal(store.getCustomLists(acc.id, p1)?.[0].items.length, 0);

    for (let i = 0; i < 11; i++) store.createCustomList(acc.id, p1, `List ${i}`);
    assert.throws(() => store.createCustomList(acc.id, p1, 'Overflow'), /list_limit/);

    store.deleteCustomList(acc.id, p1, list.id);
    assert.equal(store.getCustomLists(acc.id, p1)?.length, 11);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
