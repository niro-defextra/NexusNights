import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Identity } from '../src/auth/identity';
import { Room } from '../src/realtime/room';

const host: Identity = {
  id: 'discord-host',
  name: 'Host',
  avatar: null,
  guest: false,
  privileged: false,
};

function selectRoom(id: string, mediaId: string) {
  const room = new Room(id, 0, {
    mediaExists: () => true,
    durationOf: () => undefined,
  });
  room.join(host, 'socket-1', 0);
  const result = room.apply(
    host.id,
    { type: 'select', mediaId, position: 0 },
    1000,
  );
  return { room, result };
}

test('selecting media in a Discord room marks it started for web joiners', () => {
  const { room, result } = selectRoom('dc-123456789012345678', 'streaming-movie-550');

  assert.deepEqual(result, { ok: true, changed: true });
  assert.equal(room.state.mediaId, 'streaming-movie-550');
  assert.equal(room.state.playing, true);
  assert.equal(room.started, true);
});

test('selecting media in a web-created room starts playback too', () => {
  const { room, result } = selectRoom('room-web-1234567890abcdef', 'streaming-movie-550');

  assert.deepEqual(result, { ok: true, changed: true });
  assert.equal(room.state.mediaId, 'streaming-movie-550');
  assert.equal(room.state.playing, true);
  assert.equal(room.started, true);
});
