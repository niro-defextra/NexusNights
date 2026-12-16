import type { Identity } from '../auth/identity';
import type { Cmd } from './schemas';

export type ControlMode = 'host' | 'selected' | 'everyone';

export interface Member extends Identity {
  joinedAt: number;
  /** true from "select" until this client reports its player is ready */
  awaitingLoad: boolean;
  /** player stalled mid-playback (network) */
  stalled: boolean;
  bufferingSince: number;
  sockets: Set<string>;
}

export interface PlaybackState {
  mediaId: string | null;
  /** seconds at server time `at` */
  position: number;
  playing: boolean;
  /** playing is paused for everyone because somebody is loading/buffering */
  hold: boolean;
  at: number;
  version: number;
  /** Current subtitle track ID (null = off) */
  subtitleId: string | null;
  /** Current audio track index */
  audioTrack: number;
  /** Playback speed rate */
  playbackRate: number;
}

export interface ChatMsg { id: string; userId: string; name: string; avatar: string | null; text: string; at: number }

export interface QueueItem {
  id: string;
  mediaId: string;
  title: string;
  kind: 'movie' | 'series';
  posterUrl?: string | null;
  addedBy: string;
  addedByName: string;
  addedAt: number;
}

export interface PublicMember { id: string; name: string; avatar: string | null; guest: boolean; isHost: boolean; canControl: boolean; buffering: boolean }
export interface PublicRoom {
  id: string; hostId: string | null; mode: ControlMode; controllers: string[]; pending: string[];
  members: PublicMember[]; state: PlaybackState; started: boolean; streamUrl?: string | null;
  queue: QueueItem[]; autoPlayNext: boolean;
}

export type CmdResult =
  | { ok: true; changed: boolean }
  | { ok: false; code: 'forbidden' | 'no_media' | 'unknown_media' };

export interface RoomDeps {
  mediaExists: (id: string) => boolean;
  durationOf: (id: string) => number | undefined;
}

const STUCK_MS = 8_000;
export const MAX_MEMBERS = 50;
export const MAX_QUEUE_ITEMS = 30;

/**
 * Pure, socket-free state machine for one watch room (= one Discord activity instance).
 * The server is authoritative: clients only *request* changes; everybody (including the
 * requester) applies the state the server broadcasts. `now` is always passed in → testable.
 */
export class Room {
  hostId: string | null = null;
  mode: ControlMode = 'host';
  controllers = new Set<string>();
  pending = new Set<string>();
  members = new Map<string, Member>();
  chat: ChatMsg[] = [];
  queue: QueueItem[] = [];
  autoPlayNext = true;
  state: PlaybackState;
  started = false;
  streamUrl: string | null = null;
  private lastSelectAt = 0;

  constructor(
    readonly id: string,
    now: number,
    private deps: RoomDeps,
    public designatedHostId: string | null = null,
  ) {
    this.hostId = designatedHostId;
    this.state = { 
      mediaId: null, 
      position: 0, 
      playing: false, 
      hold: false, 
      at: now, 
      version: 0,
      subtitleId: null,
      audioTrack: 0,
      playbackRate: 1,
    };
  }

  // ── membership ──────────────────────────────────────────────────────────
  join(user: Identity, socketId: string, now: number): Member | null {
    let m = this.members.get(user.id);
    if (!m) {
      if (this.members.size >= MAX_MEMBERS) return null;
      m = { ...user, joinedAt: now, awaitingLoad: false, stalled: false, bufferingSince: 0, sockets: new Set() };
      this.members.set(user.id, m);
    } else {
      m.name = user.name; m.avatar = user.avatar; m.privileged = user.privileged;
    }
    m.sockets.add(socketId);
    if (this.designatedHostId) {
      this.hostId = this.designatedHostId;
    } else if (!this.hostId || !this.members.has(this.hostId)) {
      this.hostId = user.id;
    }
    return m;
  }

  /** @returns true when the member has no connections left. */
  dropSocket(userId: string, socketId: string): boolean {
    const m = this.members.get(userId);
    if (!m) return false;
    m.sockets.delete(socketId);
    return m.sockets.size === 0;
  }

  removeMember(userId: string, now: number): void {
    this.members.delete(userId);
    this.controllers.delete(userId);
    this.pending.delete(userId);
    if (this.hostId === userId && !this.designatedHostId) {
      const next = [...this.members.values()].sort((a, b) => Number(b.privileged) - Number(a.privileged) || a.joinedAt - b.joinedAt)[0];
      this.hostId = next?.id ?? null;
    }
    this.recomputeHold(now);
  }

  // ── permissions ─────────────────────────────────────────────────────────
  canControl(userId: string): boolean {
    const m = this.members.get(userId);
    if (!m) return false;
    return userId === this.hostId || m.privileged || this.mode === 'everyone' || (this.mode === 'selected' && this.controllers.has(userId));
  }

  requestControl(userId: string): 'already' | 'requested' | 'unknown' {
    if (!this.members.has(userId)) return 'unknown';
    if (this.canControl(userId)) return 'already';
    this.pending.add(userId);
    return 'requested';
  }

  private hostOnly(by: string) { return by === this.hostId; }

  grant(by: string, target: string): boolean {
    if (!this.hostOnly(by) || !this.members.has(target)) return false;
    this.controllers.add(target);
    this.pending.delete(target);
    if (this.mode === 'host') this.mode = 'selected';
    return true;
  }
  deny(by: string, target: string): boolean {
    if (!this.hostOnly(by)) return false;
    return this.pending.delete(target);
  }
  revoke(by: string, target: string): boolean {
    if (!this.hostOnly(by)) return false;
    this.pending.delete(target);
    return this.controllers.delete(target);
  }
  setMode(by: string, mode: ControlMode): boolean {
    if (!this.hostOnly(by)) return false;
    this.mode = mode;
    if (mode === 'everyone') this.pending.clear();
    return true;
  }
  transfer(by: string, target: string): boolean {
    if (!this.hostOnly(by) || !this.members.has(target) || target === by) return false;
    this.hostId = target;
    this.designatedHostId = target;
    this.controllers.delete(target);
    this.pending.delete(target);
    return true;
  }

  // ── playback ────────────────────────────────────────────────────────────
  private clamp(mediaId: string | null, p: number): number {
    const d = mediaId ? this.deps.durationOf(mediaId) : undefined;
    return Math.max(0, d ? Math.min(p, d) : p);
  }

  expected(now: number): number {
    const s = this.state;
    return this.clamp(s.mediaId, s.position + (s.playing && !s.hold ? Math.max(0, (now - s.at) / 1000) : 0));
  }

  apply(userId: string, cmd: Cmd, now: number): CmdResult {
    if (!this.canControl(userId)) return { ok: false, code: 'forbidden' };
    const s = this.state;

    if (cmd.type === 'start') {
      this.started = true;
      this.state = { ...s, playing: true, hold: false, at: now, version: s.version + 1 };
      for (const m of this.members.values()) { m.awaitingLoad = false; }
      return { ok: true, changed: true };
    }

    if (cmd.type === 'stream:start') {
      this.streamUrl = cmd.hlsUrl;
      this.started = true;
      this.state = { ...s, playing: true, hold: false, at: now, version: s.version + 1 };
      for (const m of this.members.values()) { m.awaitingLoad = false; }
      return { ok: true, changed: true };
    }

    if (cmd.type === 'stream:stop') {
      this.streamUrl = null;
      return { ok: true, changed: true };
    }

    if (cmd.type === 'clear' || (cmd.type === 'select' && !cmd.mediaId)) {
      this.state = {
        mediaId: null,
        position: 0,
        playing: false,
        hold: false,
        at: now,
        version: s.version + 1,
        subtitleId: null,
        audioTrack: 0,
        playbackRate: 1,
      };
      this.started = false;
      this.streamUrl = null;
      for (const m of this.members.values()) {
        m.awaitingLoad = false;
        m.stalled = false;
      }
      return { ok: true, changed: true };
    }

    if (cmd.type === 'select') {
      if (!cmd.mediaId || !this.deps.mediaExists(cmd.mediaId)) return { ok: false, code: 'unknown_media' };
      // several controllers' players fire "next episode" at the same moment → apply once
      if (s.mediaId === cmd.mediaId && now - this.lastSelectAt < 3000) return { ok: true, changed: false };
      this.lastSelectAt = now;
            // Choosing a title starts playback in every room type. The waiting room
            // is for the initial lobby before the host has selected anything.
            this.started = true;
            this.state = {
        mediaId: cmd.mediaId, 
        position: this.clamp(cmd.mediaId, cmd.position ?? 0), 
        playing: true, 
        hold: false, 
        at: now, 
        version: s.version + 1,
        subtitleId: null, // Reset for new media
        audioTrack: 0,
        playbackRate: 1,
      };
      for (const m of this.members.values()) {
        if (m.sockets.size > 0) {
          m.awaitingLoad = true;
          m.stalled = false;
          m.bufferingSince = now;
        } else {
          m.awaitingLoad = false;
          m.stalled = false;
        }
      }
      this.recomputeHold(now);
      return { ok: true, changed: true };
    }

    if (!s.mediaId) return { ok: false, code: 'no_media' };
    
    if (cmd.type === 'play' || cmd.type === 'pause' || cmd.type === 'seek') {
      const position = this.clamp(s.mediaId, cmd.position);
      if (cmd.type === 'play') {
        this.started = true;
        this.state = { ...s, position, playing: true, at: now, version: s.version + 1 };
      } else if (cmd.type === 'pause') {
        this.state = { ...s, position, playing: false, hold: false, at: now, version: s.version + 1 };
      } else {
        this.state = { ...s, position, at: now, version: s.version + 1 };
      }
    } else if (cmd.type === 'subtitle') {
      this.state = { ...s, subtitleId: cmd.subtitleId, at: now, version: s.version + 1 };
    } else if (cmd.type === 'audio') {
      this.state = { ...s, audioTrack: cmd.audioTrack, at: now, version: s.version + 1 };
    } else if (cmd.type === 'speed') {
      this.state = { ...s, playbackRate: cmd.playbackRate, at: now, version: s.version + 1 };
    }
    
    this.recomputeHold(now);
    return { ok: true, changed: true };
  }

  /** Called when a player reports loading/stalling. @returns true if the shared state changed. */
  setBuffering(userId: string, kind: 'load' | 'stall', value: boolean, now: number): boolean {
    const m = this.members.get(userId);
    if (!m) return false;
    if (kind === 'load') {
      if (value) return false; // only the server starts a "load" wait (on select); late joiners never hold the room
      m.awaitingLoad = false;
    } else {
      if (value && !m.stalled) m.bufferingSince = now;
      m.stalled = value;
    }
    return this.recomputeHold(now);
  }

  /** Periodic: never let a stuck client freeze the room forever. */
  tick(now: number): boolean {
    for (const m of this.members.values()) {
      if (m.sockets.size === 0) {
        m.awaitingLoad = false;
        m.stalled = false;
      } else if ((m.awaitingLoad || m.stalled) && now - m.bufferingSince > STUCK_MS) {
        m.awaitingLoad = false;
        m.stalled = false;
      }
    }
    return this.recomputeHold(now);
  }

  private recomputeHold(now: number): boolean {
    if (this.id.startsWith('dc-')) {
      // In Discord Activities, never freeze the whole room on hold
      if (this.state.hold) {
        this.state = { ...this.state, hold: false, at: now, version: this.state.version + 1 };
        return true;
      }
      return false;
    }
    const any = [...this.members.values()].some((m) => m.sockets.size > 0 && (m.awaitingLoad || m.stalled));
    const s = this.state;
    const should = s.playing && any;
    if (should === s.hold) return false;
    this.state = should
      ? { ...s, position: this.expected(now), hold: true, at: now, version: s.version + 1 }
      : { ...s, hold: false, at: now, version: s.version + 1 };
    return true;
  }

  // ── watch queue ──────────────────────────────────────────────────────────
  addQueueItem(
    userId: string,
    item: { id: string; mediaId: string; title: string; kind: 'movie' | 'series'; posterUrl?: string | null },
    now: number,
  ): boolean {
    if (!this.canControl(userId)) return false;
    if (!item.mediaId || !this.deps.mediaExists(item.mediaId)) return false;
    if (this.queue.length >= MAX_QUEUE_ITEMS) return false;
    if (this.queue.some((q) => q.mediaId === item.mediaId)) return false;
    const m = this.members.get(userId);
    this.queue.push({
      id: item.id,
      mediaId: item.mediaId,
      title: item.title.slice(0, 140) || item.mediaId,
      kind: item.kind,
      posterUrl: item.posterUrl ?? null,
      addedBy: userId,
      addedByName: m?.name || 'Host',
      addedAt: now,
    });
    return true;
  }

  removeQueueItem(userId: string, itemId: string): boolean {
    if (!this.canControl(userId)) return false;
    const before = this.queue.length;
    this.queue = this.queue.filter((q) => q.id !== itemId);
    return this.queue.length !== before;
  }

  moveQueueItem(userId: string, itemId: string, toIndex: number): boolean {
    if (!this.canControl(userId)) return false;
    const from = this.queue.findIndex((q) => q.id === itemId);
    if (from === -1) return false;
    const clamped = Math.max(0, Math.min(this.queue.length - 1, toIndex));
    if (from === clamped) return false;
    const [moved] = this.queue.splice(from, 1);
    this.queue.splice(clamped, 0, moved);
    return true;
  }

  clearQueue(userId: string): boolean {
    if (!this.canControl(userId)) return false;
    if (this.queue.length === 0) return false;
    this.queue = [];
    return true;
  }

  setAutoPlayNext(userId: string, enabled: boolean): boolean {
    if (!this.canControl(userId)) return false;
    if (this.autoPlayNext === enabled) return false;
    this.autoPlayNext = enabled;
    return true;
  }

  advanceQueue(userId: string, now: number): CmdResult {
    if (!this.canControl(userId)) return { ok: false, code: 'forbidden' };
    const next = this.queue.shift();
    if (!next) return { ok: false, code: 'no_media' };
    return this.apply(userId, { type: 'select', mediaId: next.mediaId, position: 0 }, now);
  }

  // ── chat ────────────────────────────────────────────────────────────────
  addChat(m: ChatMsg) {
    this.chat.push(m);
    if (this.chat.length > 50) this.chat.shift();
  }

  waitingFor(): string[] {
    return [...this.members.values()]
      .filter((m) => m.sockets.size > 0 && (m.awaitingLoad || m.stalled))
      .map((m) => m.name);
  }

  publicRoom(): PublicRoom {
    return {
      id: this.id,
      hostId: this.hostId,
      mode: this.mode,
      started: this.started,
      streamUrl: this.streamUrl,
      queue: [...this.queue],
      autoPlayNext: this.autoPlayNext,
      controllers: [...this.controllers],
      pending: [...this.pending],
      members: [...this.members.values()].sort((a, b) => a.joinedAt - b.joinedAt).map((m) => ({
        id: m.id, name: m.name, avatar: m.avatar, guest: m.guest, isHost: m.id === this.hostId,
        canControl: this.canControl(m.id), buffering: m.awaitingLoad || m.stalled,
      })),
      state: this.state,
    };
  }
}
