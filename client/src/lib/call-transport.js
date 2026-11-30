import { isPoliteTowards } from '@shared/models/call-session.js';

/**
 * Peer-to-peer call transport for up to three humans (a full mesh: two outbound encodes each).
 *
 * It owns every `RTCPeerConnection`, one per remote participant (a "slot"), and nothing else: no Vue,
 * no API client. The controller (`webrtc-peer.js`) feeds it the server's view of who is in the call and
 * the signals addressed to us, and listens for per-peer changes. A larger call would swap this class for
 * an SFU transport with the same surface; `CallStage.vue` would not change.
 *
 * What it fixes, in the order it bit us in the first real call:
 *  - A peer that refreshes or rejoins gets a new `participantSessionId`. We notice it and rebuild only
 *    that one connection, keeping our own camera and microphone running.
 *  - Every slot runs its negotiation steps one at a time, so a slow ICE gather can never overlap the next
 *    description being applied.
 *  - `onnegotiationneeded` is ignored until the first handshake settles, so adding our tracks cannot
 *    race the explicit first offer.
 *  - A dropped connection gets an ICE restart (and a second try) before we call it failed.
 */

export const MAX_ICE_RESTARTS = 2;
const GATHER_TIMEOUT_MS = 2500;
const DISCONNECT_GRACE_IMPOLITE_MS = 1500;
const DISCONNECT_GRACE_POLITE_MS = 4000;
const CONNECT_TIMEOUT_MS = 20000;
const RESTART_RECHECK_MS = 8000;
/** With three people each of us sends two video streams, so cap each to keep home upload sane */
const THREE_WAY_VIDEO_BITRATE = 1_200_000;

/**
 * Which of a peer's incoming streams is their camera and which is their screen. Pure, so it can be
 * tested without a browser. `streams` is in arrival order; ids come from the sender's heartbeat.
 * Until the sender says which stream is the screen, nothing is treated as one.
 */
export function pickPeerStreams({ streams = [], cameraStreamId = null, screenStreamId = null } = {}) {
  const screen = screenStreamId ? streams.find((s) => s.id === screenStreamId) ?? null : null;
  const rest = streams.filter((s) => s !== screen);
  const camera = (cameraStreamId && rest.find((s) => s.id === cameraStreamId)) || rest[0] || null;
  return { camera, screen };
}

/** Resolves when ICE gathering is complete, or after `timeoutMs`, so one SDP carries every candidate. */
export function waitForIceGathering(pc, timeoutMs = GATHER_TIMEOUT_MS) {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      pc.removeEventListener('icegatheringstatechange', check);
      resolve();
    };
    const check = () => {
      if (pc.iceGatheringState === 'complete') done();
    };
    const timer = setTimeout(done, timeoutMs);
    pc.addEventListener('icegatheringstatechange', check);
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class P2PCallTransport {
  /**
   * @param {object} opts
   * @param {string} opts.selfId                       our inhabitant id
   * @param {string} opts.selfSessionId                our `participantSessionId` for this join
   * @param {RTCIceServer[]} opts.iceServers
   * @param {MediaStream|null} opts.localCameraStream  mic + camera; never replaced during a call
   * @param {(payload: object) => Promise<any>} opts.sendSignal
   * @param {(peerId: string, patch: object) => void} opts.onPeerChange  `{ status, cameraStream, screenStream }`
   * @param {(peerId: string) => void} [opts.onPeerGone]
   */
  constructor(opts) {
    this.selfId = opts.selfId;
    this.selfSessionId = opts.selfSessionId;
    this.iceServers = opts.iceServers?.length ? opts.iceServers : [{ urls: 'stun:stun.cloudflare.com:3478' }];
    this.localCameraStream = opts.localCameraStream ?? null;
    this.localScreenStream = null;
    this.sendSignal = opts.sendSignal;
    this.onPeerChange = opts.onPeerChange ?? (() => {});
    this.onPeerGone = opts.onPeerGone ?? (() => {});
    /** @type {Map<string, object>} */
    this.slots = new Map();
    this.closed = false;
  }

  // -------------------------------------------------------------------------
  // The server's view of the call
  // -------------------------------------------------------------------------

  /** Reconcile our connections with who is in the call. Call before `handleSignals`. */
  syncPeers(peers = []) {
    if (this.closed) return;
    const seen = new Set();
    for (const peer of peers) {
      seen.add(peer.inhabitantId);
      let slot = this.slots.get(peer.inhabitantId);

      // Same person, new join: their old connection is dead. Replace it, keep our own media.
      if (slot && peer.participantSessionId && slot.participantSessionId !== peer.participantSessionId) {
        this._closeSlot(slot);
        slot = null;
      }
      if (!slot) {
        slot = this._createSlot(peer);
        this.slots.set(peer.inhabitantId, slot);
        // The impolite side opens; the polite side waits for the offer
        if (!slot.polite) this._enqueue(slot, () => this._negotiate(slot));
      }

      const screenId = peer.screenSharing ? peer.screenStreamId ?? null : null;
      const changed = slot.cameraStreamId !== (peer.cameraStreamId ?? null) || slot.screenStreamId !== screenId;
      slot.cameraStreamId = peer.cameraStreamId ?? null;
      slot.screenStreamId = screenId;
      if (changed) this._emitStreams(slot);
    }
    for (const [peerId, slot] of this.slots) {
      if (seen.has(peerId)) continue;
      this._closeSlot(slot);
      this.slots.delete(peerId);
      this.onPeerGone(peerId);
    }
    this._capBitrates();
  }

  /** Apply descriptions addressed to us, in order. A description from an older join is dropped. */
  async handleSignals(signals = []) {
    if (this.closed) return;
    const ordered = [...signals].sort((a, b) => a.seq - b.seq);
    for (const sig of ordered) {
      const slot = this.slots.get(sig.fromInhabitantId);
      if (!slot || !sig.description) continue;
      if (sig.fromParticipantSessionId && slot.participantSessionId && sig.fromParticipantSessionId !== slot.participantSessionId) {
        continue;
      }
      await this._enqueue(slot, () => this._applyDescription(slot, sig.description));
    }
  }

  // -------------------------------------------------------------------------
  // Our own screen share rides a second stream; the camera is never replaced
  // -------------------------------------------------------------------------

  setLocalScreenStream(stream) {
    this.localScreenStream = stream ?? null;
    for (const slot of this.slots.values()) {
      if (stream) this._addScreen(slot);
      else this._removeScreen(slot);
    }
  }

  get activePeerCount() {
    return this.slots.size;
  }

  close() {
    this.closed = true;
    for (const slot of this.slots.values()) this._closeSlot(slot);
    this.slots.clear();
  }

  // -------------------------------------------------------------------------
  // Slots
  // -------------------------------------------------------------------------

  _createSlot(peer) {
    const pc = new RTCPeerConnection({ iceServers: this.iceServers, iceTransportPolicy: 'all' });
    const slot = {
      peerId: peer.inhabitantId,
      participantSessionId: peer.participantSessionId ?? null,
      polite: isPoliteTowards(this.selfId, peer.inhabitantId),
      pc,
      queue: Promise.resolve(),
      makingOffer: false,
      ready: false,
      closed: false,
      status: 'connecting',
      streams: new Map(), // remote stream id -> MediaStream, in arrival order
      cameraStreamId: peer.cameraStreamId ?? null,
      screenStreamId: peer.screenSharing ? peer.screenStreamId ?? null : null,
      screenSenders: [],
      restartAttempts: 0,
      disconnectTimer: null,
      connectTimer: null,
      recheckTimer: null,
      emitted: '',
      fallbackStream: null,
    };

    if (this.localCameraStream) {
      for (const track of this.localCameraStream.getTracks()) pc.addTrack(track, this.localCameraStream);
    }
    if (this.localScreenStream) this._addScreen(slot);

    pc.ontrack = ({ track, streams }) => {
      let stream = streams?.[0];
      if (!stream) {
        // A sender that did not name a stream: gather its tracks into one of our own
        slot.fallbackStream ??= new MediaStream();
        slot.fallbackStream.addTrack(track);
        stream = slot.fallbackStream;
      }
      if (!slot.streams.has(stream.id)) {
        slot.streams.set(stream.id, stream);
        stream.onremovetrack = () => {
          if (!stream.getTracks().length) {
            slot.streams.delete(stream.id);
            this._emitStreams(slot);
          }
        };
      }
      this._emitStreams(slot);
    };

    // Adding our tracks fires this immediately; the first offer is made explicitly, so wait for the handshake
    pc.onnegotiationneeded = () => {
      if (slot.ready) this._enqueue(slot, () => this._negotiate(slot));
    };
    pc.onsignalingstatechange = () => {
      if (pc.signalingState === 'stable' && pc.remoteDescription) slot.ready = true;
    };
    pc.oniceconnectionstatechange = () => this._onIceState(slot);

    slot.connectTimer = setTimeout(() => {
      if (slot.status !== 'connected') this._tryRestart(slot);
    }, CONNECT_TIMEOUT_MS);

    return slot;
  }

  _closeSlot(slot) {
    slot.closed = true;
    clearTimeout(slot.disconnectTimer);
    clearTimeout(slot.connectTimer);
    clearTimeout(slot.recheckTimer);
    slot.pc.ontrack = null;
    slot.pc.onnegotiationneeded = null;
    slot.pc.onsignalingstatechange = null;
    slot.pc.oniceconnectionstatechange = null;
    try {
      slot.pc.close();
    } catch {
      // already closed
    }
  }

  /** Runs one negotiation step at a time per peer. A failing step is logged, never thrown into the chain. */
  _enqueue(slot, fn) {
    slot.queue = slot.queue
      .then(() => (slot.closed || this.closed ? undefined : fn()))
      .catch((err) => console.warn('[call] negotiation step failed:', err));
    return slot.queue;
  }

  // -------------------------------------------------------------------------
  // Perfect negotiation, with one gathered description per step
  // -------------------------------------------------------------------------

  async _negotiate(slot, { iceRestart = false } = {}) {
    const { pc } = slot;
    if (slot.makingOffer) return;
    // Not stable means the other side's offer is in flight; theirs wins or loses by the polite rules
    if (pc.signalingState !== 'stable') return;
    try {
      slot.makingOffer = true;
      const offer = await pc.createOffer({ iceRestart });
      if (slot.closed || pc.signalingState !== 'stable') return;
      await pc.setLocalDescription(offer);
      await this._gatherThenSend(slot, iceRestart);
    } finally {
      slot.makingOffer = false;
    }
  }

  async _applyDescription(slot, description) {
    const { pc } = slot;
    if (description.type === 'answer' && pc.signalingState !== 'have-local-offer') return; // a stale answer
    const collision = description.type === 'offer' && (slot.makingOffer || pc.signalingState !== 'stable');
    // Impolite ignores the colliding offer; polite accepts it and its own offer is rolled back implicitly
    if (collision && !slot.polite) return;

    await pc.setRemoteDescription(description);
    if (description.type === 'offer') {
      await pc.setLocalDescription();
      await this._gatherThenSend(slot, false);
    }
  }

  async _gatherThenSend(slot, afterRestart) {
    const { pc } = slot;
    // A restart starts a new gather; let the state leave a stale "complete" before we trust it
    if (afterRestart && pc.iceGatheringState === 'complete') await sleep(50);
    await waitForIceGathering(pc);
    if (slot.closed) return;
    const d = pc.localDescription;
    if (!d) return;
    await this.sendSignal({
      description: { type: d.type, sdp: d.sdp },
      toInhabitantId: slot.peerId,
      toParticipantSessionId: slot.participantSessionId,
      fromParticipantSessionId: this.selfSessionId,
    });
  }

  // -------------------------------------------------------------------------
  // Connection health
  // -------------------------------------------------------------------------

  _onIceState(slot) {
    if (slot.closed) return;
    const state = slot.pc.iceConnectionState;
    if (state === 'connected' || state === 'completed') {
      clearTimeout(slot.disconnectTimer);
      clearTimeout(slot.connectTimer);
      clearTimeout(slot.recheckTimer);
      slot.restartAttempts = 0;
      this._setStatus(slot, 'connected');
      this._capBitrates();
    } else if (state === 'disconnected') {
      this._setStatus(slot, 'reconnecting');
      clearTimeout(slot.disconnectTimer);
      // Often a blip that heals itself; the impolite side nudges first
      slot.disconnectTimer = setTimeout(
        () => this._tryRestart(slot),
        slot.polite ? DISCONNECT_GRACE_POLITE_MS : DISCONNECT_GRACE_IMPOLITE_MS
      );
    } else if (state === 'failed') {
      // A jump straight from connected to failed is real: it is not connected any more, so let it be retried
      this._setStatus(slot, 'reconnecting');
      this._tryRestart(slot);
    }
  }

  _tryRestart(slot) {
    if (slot.closed || slot.status === 'connected') return;
    if (slot.restartAttempts >= MAX_ICE_RESTARTS) {
      this._setStatus(slot, 'failed');
      return;
    }
    slot.restartAttempts += 1;
    this._setStatus(slot, 'reconnecting');
    // Without a remote description there is nothing to restart: begin again with a plain offer
    const iceRestart = Boolean(slot.pc.remoteDescription);
    this._enqueue(slot, () => this._negotiate(slot, { iceRestart }));
    clearTimeout(slot.recheckTimer);
    slot.recheckTimer = setTimeout(() => this._tryRestart(slot), RESTART_RECHECK_MS);
  }

  _setStatus(slot, status) {
    if (slot.status === status) return;
    slot.status = status;
    this.onPeerChange(slot.peerId, { status });
  }

  // -------------------------------------------------------------------------
  // Streams in and out
  // -------------------------------------------------------------------------

  _emitStreams(slot) {
    const { camera, screen } = pickPeerStreams({
      streams: [...slot.streams.values()],
      cameraStreamId: slot.cameraStreamId,
      screenStreamId: slot.screenStreamId,
    });
    const signature = `${camera?.id ?? ''}|${screen?.id ?? ''}`;
    if (signature === slot.emitted) return;
    slot.emitted = signature;
    this.onPeerChange(slot.peerId, { cameraStream: camera, screenStream: screen });
  }

  /** Renegotiation is raised by `onnegotiationneeded`, so nothing else is needed here. */
  _addScreen(slot) {
    if (!this.localScreenStream || slot.screenSenders.length) return;
    for (const track of this.localScreenStream.getTracks()) {
      slot.screenSenders.push(slot.pc.addTrack(track, this.localScreenStream));
    }
  }

  _removeScreen(slot) {
    for (const sender of slot.screenSenders) {
      try {
        slot.pc.removeTrack(sender);
      } catch {
        // connection already closed
      }
    }
    slot.screenSenders = [];
  }

  /** Three people means two outbound camera encodes each: keep each to a sensible bitrate. */
  _capBitrates() {
    const cap = this.slots.size >= 2 ? THREE_WAY_VIDEO_BITRATE : null;
    for (const slot of this.slots.values()) {
      if (slot.closed || slot.status !== 'connected') continue;
      for (const sender of slot.pc.getSenders()) {
        if (sender.track?.kind !== 'video' || slot.screenSenders.includes(sender)) continue;
        try {
          const params = sender.getParameters();
          if (!params.encodings?.length) params.encodings = [{}];
          if ((params.encodings[0].maxBitrate ?? null) === cap) continue;
          if (cap) params.encodings[0].maxBitrate = cap;
          else delete params.encodings[0].maxBitrate;
          sender.setParameters(params).catch(() => {});
        } catch {
          // some browsers refuse before the first negotiation completes
        }
      }
    }
  }
}
