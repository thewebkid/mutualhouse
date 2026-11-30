import { buildDef, buildInstanceFromDef } from '../lib/model-util.js';

/** Peer-to-peer mesh ceiling: 3 humans means 2 outbound encodes each. Larger calls need an SFU (Phase 2). */
export const MAX_CALL_PARTICIPANTS = 3;

/**
 * Deterministic Perfect Negotiation role for one pair of peers. Both sides compute the same answer
 * from the two ids alone, so exactly one of them is `polite` without any server round trip.
 */
export function isPoliteTowards(selfId, peerId) {
  return String(selfId) > String(peerId);
}

/**
 * Ephemeral browser-native WebRTC call session (`DTLS-SRTP`) inside a Room. Up to
 * `MAX_CALL_PARTICIPANTS` humans share a peer-to-peer mesh. AI inhabitants never hold seats or
 * receive audio/video tracks.
 */
export class CallSession {
  static props = [
    'id',
    'roomId',
    'status',
    'participants',
    'startedAt',
    'endedAt',
  ];

  isCallSession = true;
  room = null;
  status = 'idle'; // idle | ringing | active | ended
  // [{ inhabitantId, participantSessionId, joinedAt, lastHeartbeatAt, audioEnabled, videoEnabled,
  //    screenSharing, cameraStreamId, screenStreamId }]
  participants = [];

  constructor(def = {}, room = null) {
    this.room = room;
    buildInstanceFromDef(this, def);
    this.status = def.status ?? 'idle';
    this.participants = Array.isArray(def.participants)
      ? def.participants.map((p) => ({ ...p }))
      : [];
  }

  static create(def = {}, room = null) {
    if (!def) return null;
    return new CallSession(typeof def === 'string' ? JSON.parse(def) : def, room);
  }

  get isActive() {
    return this.status === 'ringing' || this.status === 'active';
  }

  get isFull() {
    return this.participants.length >= MAX_CALL_PARTICIPANTS;
  }

  /** The participant who is presenting a screen right now, if anyone (first to share wins). */
  get activeScreenSharer() {
    return this.participants.find((p) => p.screenSharing) ?? null;
  }

  participantFor(inhabitantId) {
    return this.participants.find((p) => p.inhabitantId === inhabitantId) ?? null;
  }

  peersOf(inhabitantId) {
    return this.participants.filter((p) => p.inhabitantId !== inhabitantId);
  }

  /** Perfect Negotiation role for `inhabitantId` towards one specific peer. */
  isPoliteFor(inhabitantId, peerId = null) {
    const other = peerId
      ? this.participantFor(peerId)
      : this.peersOf(inhabitantId)[0] ?? null;
    if (!other) return false;
    return isPoliteTowards(inhabitantId, other.inhabitantId);
  }

  get def() {
    return buildDef(this);
  }
}
