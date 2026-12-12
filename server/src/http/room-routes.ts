import type { Express, Request } from 'express';
import type { SessionManager, SessionPayload } from '../auth/session';
import type { Account, AccountStore } from '../auth/account-store';
import { sessionFromRequest } from '../auth/http-session';
import { roomRegistry } from '../realtime/room-registry';

function roomActor(
  req: Request,
  session: SessionPayload,
  accounts?: AccountStore,
): { id: string; name: string; avatar: string | null } | null {
  if (!session.accountId) {
    return { id: session.userId, name: session.globalName || session.username, avatar: session.avatar };
  }
  if (!accounts) return null;
  const account: Account | undefined = accounts.getAccount(session.accountId);
  if (!account) return null;
  const profileId = String(req.get('x-profile-id') || session.profileId || '').trim();
  const profile = account.profiles.find((p) => p.id === profileId);
  if (!profile) return null;
  return {
    id: `${account.id}:${profile.id}`,
    name: profile.name,
    avatar: profile.avatar,
  };
}

/**
 * Room management endpoints for watch parties
 */
export function registerRoomRoutes(app: Express, sessions: SessionManager, accounts?: AccountStore) {
  
  /**
   * POST /api/rooms/create
   * Create a new watch party room
   */
  app.post('/api/rooms/create', async (req, res) => {
    const session = sessionFromRequest(req, sessions);
    if (!session) {
      return res.status(401).json({ error: 'unauthorized' });
    }

    try {
      const user = roomActor(req, session, accounts);
      if (!user) return res.status(428).json({ error: 'profile_required' });
      const { mediaId, title, isPublic = true } = req.body;

      if (!mediaId || !title) {
        return res.status(400).json({ error: 'missing_required_fields' });
      }

      const room = roomRegistry.createRoom({
        hostId: user.id,
        hostName: user.name,
        title,
        mediaId,
        isPublic,
      });

      return res.json({
        room: {
          id: room.id,
          inviteCode: room.inviteCode,
          inviteUrl: `/#/watch/${room.mediaId}?room=${room.id}`,
        },
      });
    } catch (error) {
      console.error('[Room] Create failed:', error);
      return res.status(401).json({ error: 'unauthorized' });
    }
  });

  /**
   * GET /api/rooms/discover
   * Discover public rooms. Must be registered BEFORE /api/rooms/:roomId,
   * otherwise Express treats "discover" as a room id.
   */
  app.get('/api/rooms/discover', async (req, res) => {
    const session = sessionFromRequest(req, sessions);
    if (!session) {
      return res.status(401).json({ error: 'unauthorized' });
    }

    try {
      const publicRooms = roomRegistry.listPublicRooms().map((r) => ({
        id: r.id,
        hostName: r.hostName,
        title: r.title,
        mediaId: r.mediaId,
        createdAt: r.createdAt,
        inviteCode: r.inviteCode,
      }));

      return res.json({ rooms: publicRooms });
    } catch (error) {
      console.error('[Room] Discover failed:', error);
      return res.status(401).json({ error: 'unauthorized' });
    }
  });

  /**
   * GET /api/rooms/:roomId
   * Get room details
   */
  app.get('/api/rooms/:roomId', async (req, res) => {
    const { roomId } = req.params;
    const room = roomRegistry.getRoom(roomId);

    if (!room) {
      return res.status(404).json({ error: 'room_not_found' });
    }

    return res.json({
      room: {
        id: room.id,
        hostId: room.hostId,
        hostName: room.hostName,
        title: room.title,
        mediaId: room.mediaId,
        isPublic: room.isPublic,
        inviteCode: room.inviteCode,
        started: !!room.started,
      },
    });
  });

  /**
   * GET /api/rooms/invite/:code
   * Resolve an invite code to room details
   */
  app.get('/api/rooms/invite/:code', async (req, res) => {
    const { code } = req.params;
    const room = roomRegistry.resolveInvite(code);

    if (!room) {
      return res.status(404).json({ error: 'invite_not_found' });
    }

    return res.json({
      room: {
        id: room.id,
        hostId: room.hostId,
        hostName: room.hostName,
        title: room.title,
        mediaId: room.mediaId,
        inviteCode: room.inviteCode,
      },
    });
  });

  /**
   * POST /api/rooms/:roomId/close
   * Close a room (host only)
   */
  app.post('/api/rooms/:roomId/close', async (req, res) => {
    const session = sessionFromRequest(req, sessions);
    if (!session) {
      return res.status(401).json({ error: 'unauthorized' });
    }

    try {
      const user = roomActor(req, session, accounts);
      if (!user) return res.status(428).json({ error: 'profile_required' });
      const { roomId } = req.params;
      const room = roomRegistry.getRoom(roomId);

      if (!room) {
        return res.status(404).json({ error: 'room_not_found' });
      }

      if (room.hostId !== user.id) {
        return res.status(403).json({ error: 'not_host' });
      }

      roomRegistry.closeRoom(roomId);
      return res.json({ success: true });
    } catch (error) {
      console.error('[Room] Close failed:', error);
      return res.status(401).json({ error: 'unauthorized' });
    }
  });

  /**
   * POST /api/rooms/:roomId/transfer
   * Transfer host to another user
   */
  app.post('/api/rooms/:roomId/transfer', async (req, res) => {
    const session = sessionFromRequest(req, sessions);
    if (!session) {
      return res.status(401).json({ error: 'unauthorized' });
    }

    try {
      const user = roomActor(req, session, accounts);
      if (!user) return res.status(428).json({ error: 'profile_required' });
      const { roomId } = req.params;
      const { newHostId, newHostName } = req.body;

      if (!newHostId) {
        return res.status(400).json({ error: 'missing_new_host_id' });
      }

      const room = roomRegistry.getRoom(roomId);
      if (!room) {
        return res.status(404).json({ error: 'room_not_found' });
      }

      if (room.hostId !== user.id) {
        return res.status(403).json({ error: 'not_host' });
      }

      roomRegistry.transferHost(roomId, newHostId, newHostName);
      return res.json({ success: true });
    } catch (error) {
      console.error('[Room] Transfer failed:', error);
      return res.status(401).json({ error: 'unauthorized' });
    }
  });
}
