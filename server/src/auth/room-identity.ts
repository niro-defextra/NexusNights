import { cleanName, type Identity } from './identity';
import type { AccountStore } from './account-store';
import { parseCookies, SESSION_COOKIE } from './http-session';
import type { SessionManager } from './session';
import type { Room } from '../realtime/room';

export const ROOM_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
export const GUEST_ID_RE = /^g-[a-f0-9]{12}$/;

export interface ResolveRoomIdentityInput {
  accessToken?: string;
  cookieHeader?: string;
  profileId?: string;
  guest?: { id: string; name?: string };
  allowGuest: boolean;
  sessions: SessionManager;
  accounts?: AccountStore;
}

/**
 * Resolve a Socket.IO or WebSocket caller's room Identity from a bearer/query
 * token or httpOnly session cookie, falling back to guest only when allowed.
 */
export function resolveRoomIdentity(input: ResolveRoomIdentityInput): Identity {
  const cookieToken = parseCookies(input.cookieHeader)[SESSION_COOKIE];
  const rawToken =
    input.accessToken && input.accessToken !== 'profile-session' && !GUEST_ID_RE.test(input.accessToken)
      ? input.accessToken
      : undefined;
  const jwtToken = rawToken || cookieToken;

  if (jwtToken) {
    const payload = input.sessions.verifyToken(jwtToken);
    if (payload.accountId) {
      if (!input.accounts) throw new Error('unauthorized');
      const account = input.accounts.getAccount(payload.accountId);
      if (!account) throw new Error('unauthorized');
      const requestedProfileId = String(input.profileId || payload.profileId || '').trim();
      const profile = account.profiles.find((p) => p.id === requestedProfileId);
      if (!profile) throw new Error('profile_required');
      return {
        id: `${account.id}:${profile.id}`,
        name: cleanName(profile.name),
        avatar: profile.avatar,
        guest: false,
        privileged: false,
      };
    }

    return {
      id: payload.userId,
      name: payload.globalName || payload.username,
      avatar: payload.avatar,
      guest: false,
      privileged: !!payload.privileged,
    };
  }

  const guestId = input.guest?.id || (input.accessToken && GUEST_ID_RE.test(input.accessToken) ? input.accessToken : '');
  if (guestId && GUEST_ID_RE.test(guestId)) {
    if (!input.allowGuest) throw new Error('guest_not_allowed');
    return {
      id: guestId,
      name: cleanName(input.guest?.name || `Guest-${guestId.slice(2, 6)}`),
      avatar: null,
      guest: true,
      privileged: false,
    };
  }

  throw new Error('no_credentials');
}

export type StreamUpgradeAuthResult =
  | { ok: true; roomId: string; user: Identity }
  | { ok: false; status: 400 | 401 | 403 | 404; error: string };

/**
 * Authorize a WebSocket screen-share upgrade for `/ws/stream/:roomId`.
 * Requires a valid room ID, an existing active room, authenticated identity,
 * and current `canControl` permission in that room.
 */
export function authorizeStreamUpgrade(params: {
  roomId: string;
  token?: string;
  profileId?: string;
  cookieHeader?: string;
  allowGuest: boolean;
  sessions: SessionManager;
  accounts?: AccountStore;
  rooms: Map<string, Room>;
}): StreamUpgradeAuthResult {
  if (!params.roomId || !ROOM_ID_RE.test(params.roomId)) {
    return { ok: false, status: 400, error: 'invalid_room' };
  }

  const room = params.rooms.get(params.roomId);
  if (!room) {
    return { ok: false, status: 404, error: 'room_not_found' };
  }

  let user: Identity;
  try {
    user = resolveRoomIdentity({
      accessToken: params.token,
      profileId: params.profileId,
      cookieHeader: params.cookieHeader,
      allowGuest: params.allowGuest,
      sessions: params.sessions,
      accounts: params.accounts,
    });
  } catch {
    return { ok: false, status: 401, error: 'unauthorized' };
  }

  if (!room.members.has(user.id) || !room.canControl(user.id)) {
    return { ok: false, status: 403, error: 'forbidden' };
  }

  return { ok: true, roomId: params.roomId, user };
}
