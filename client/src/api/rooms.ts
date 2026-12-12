import { BASE } from '../api';
import { apiFetch } from '../auth/token';

export interface RoomInfo {
  id: string;
  hostId: string;
  hostName: string;
  title: string;
  mediaId: string;
  isPublic?: boolean;
  createdAt?: number;
}

export interface CreateRoomRequest {
  mediaId: string;
  title: string;
  isPublic?: boolean;
}

export interface CreateRoomResponse {
  room: {
    id: string;
    inviteCode: string;
    inviteUrl: string;
  };
}

/**
 * Room API client. Auth comes from the cookie (web) or bearer token (Android);
 * apiFetch adds both automatically along with the active profile.
 */
export const roomApi = {
  async create(req: CreateRoomRequest): Promise<CreateRoomResponse> {
    const response = await apiFetch(`${BASE}/api/rooms/create`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req),
    });

    if (!response.ok) {
      const error = await response.json().catch(() => ({ error: 'unknown' }));
      throw new Error(error.error || 'Failed to create room');
    }

    return response.json();
  },

  async get(roomId: string): Promise<{ room: RoomInfo }> {
    const response = await apiFetch(`${BASE}/api/rooms/${roomId}`);
    if (!response.ok) {
      throw new Error('Room not found');
    }
    return response.json();
  },

  async resolveInvite(code: string): Promise<{ room: RoomInfo }> {
    const response = await apiFetch(`${BASE}/api/rooms/invite/${code}`);
    if (!response.ok) {
      const error = await response.json().catch(() => ({ error: 'unknown' }));
      if (response.status === 410) throw new Error('Invite expired');
      throw new Error(error.error || 'Invite not found');
    }
    return response.json();
  },

  async close(roomId: string): Promise<void> {
    const response = await apiFetch(`${BASE}/api/rooms/${roomId}/close`, { method: 'POST' });

    if (!response.ok) {
      const error = await response.json().catch(() => ({ error: 'unknown' }));
      throw new Error(error.error || 'Failed to close room');
    }
  },

  async discover(): Promise<{ rooms: RoomInfo[] }> {
    const response = await apiFetch(`${BASE}/api/rooms/discover`);

    if (!response.ok) {
      throw new Error('Failed to discover rooms');
    }

    return response.json();
  },

  async transfer(roomId: string, newHostId: string): Promise<void> {
    const response = await apiFetch(`${BASE}/api/rooms/${roomId}/transfer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ newHostId }),
    });

    if (!response.ok) {
      const error = await response.json().catch(() => ({ error: 'unknown' }));
      throw new Error(error.error || 'Failed to transfer host');
    }
  },
};
