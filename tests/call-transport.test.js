import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { P2PCallTransport, pickPeerStreams, MAX_ICE_RESTARTS } from '../client/src/lib/call-transport.js';
import { CallSession, MAX_CALL_PARTICIPANTS, isPoliteTowards } from '../shared/models/call-session.js';

/** Just enough of RTCPeerConnection to watch what the transport asks of it. */
class FakePC {
  static instances = [];
  constructor(config) {
    this.config = config;
    this.signalingState = 'stable';
    this.iceConnectionState = 'new';
    this.iceGatheringState = 'complete'; // so nothing waits on gathering
    this.remoteDescription = null;
    this.localDescription = null;
    this.senders = [];
    this.offerOptions = [];
    this.closed = false;
    FakePC.instances.push(this);
  }
  addTrack(track, stream) {
    const sender = { track, stream };
    this.senders.push(sender);
    return sender;
  }
  removeTrack(sender) {
    this.senders = this.senders.filter((s) => s !== sender);
  }
  getSenders() {
    return this.senders;
  }
  async createOffer(opts) {
    this.offerOptions.push(opts);
    return { type: 'offer', sdp: 'offer-sdp' };
  }
  async setLocalDescription(desc) {
    this.localDescription = desc ?? { type: this.signalingState === 'have-remote-offer' ? 'answer' : 'offer', sdp: 'auto-sdp' };
    this.signalingState = this.localDescription.type === 'offer' ? 'have-local-offer' : 'stable';
    this.onsignalingstatechange?.();
  }
  async setRemoteDescription(desc) {
    this.remoteDescription = desc;
    this.signalingState = desc.type === 'offer' ? 'have-remote-offer' : 'stable';
    this.onsignalingstatechange?.();
  }
  setIce(state) {
    this.iceConnectionState = state;
    this.oniceconnectionstatechange?.();
  }
  addEventListener() {}
  removeEventListener() {}
  close() {
    this.closed = true;
  }
}

const track = (kind) => ({ kind, enabled: true, stop: vi.fn() });
const audio = track('audio');
const video = track('video');
const cameraStream = { id: 'cam-self', getTracks: () => [audio, video] };
const screenTrack = track('video');
const screenStream = { id: 'scr-self', getTracks: () => [screenTrack] };

// 'inh_b' is polite towards 'inh_a' (waits) and impolite towards 'inh_c' (opens)
const SELF = 'inh_b';
const peer = (id, sessionId, extra = {}) => ({
  inhabitantId: id,
  participantSessionId: sessionId,
  audioEnabled: true,
  videoEnabled: true,
  screenSharing: false,
  cameraStreamId: null,
  screenStreamId: null,
  ...extra,
});

describe('P2PCallTransport', () => {
  let sent;
  let changes;
  let transport;

  const settle = (id) => transport.slots.get(id).queue;
  const lastPc = () => FakePC.instances.at(-1);

  beforeEach(() => {
    FakePC.instances = [];
    globalThis.RTCPeerConnection = FakePC;
    sent = [];
    changes = [];
    transport = new P2PCallTransport({
      selfId: SELF,
      selfSessionId: 'cjoin_self',
      iceServers: [],
      localCameraStream: cameraStream,
      sendSignal: async (payload) => sent.push(payload),
      onPeerChange: (id, patch) => changes.push([id, patch]),
    });
  });

  afterEach(() => {
    transport.close();
    vi.useRealTimers();
    delete globalThis.RTCPeerConnection;
  });

  describe('who opens', () => {
    it('opens towards a peer it is impolite to, addressing that person and that join', async () => {
      transport.syncPeers([peer('inh_c', 'cjoin_c1')]);
      await settle('inh_c');
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({
        toInhabitantId: 'inh_c',
        toParticipantSessionId: 'cjoin_c1',
        fromParticipantSessionId: 'cjoin_self',
        description: { type: 'offer' },
      });
    });

    it('waits for the offer from a peer it is polite to, then answers it', async () => {
      transport.syncPeers([peer('inh_a', 'cjoin_a1')]);
      await settle('inh_a');
      expect(sent).toHaveLength(0);

      await transport.handleSignals([
        { seq: 1, fromInhabitantId: 'inh_a', fromParticipantSessionId: 'cjoin_a1', description: { type: 'offer', sdp: 'x' } },
      ]);
      expect(sent).toHaveLength(1);
      expect(sent[0].description.type).toBe('answer');
    });

    it('keeps one connection per person in a three-way call', async () => {
      transport.syncPeers([peer('inh_a', 'cjoin_a1'), peer('inh_c', 'cjoin_c1')]);
      await settle('inh_c');
      expect(FakePC.instances).toHaveLength(2);
      expect(transport.activePeerCount).toBe(2);
      // Only the one it is impolite to gets an unprompted offer
      expect(sent.map((s) => s.toInhabitantId)).toEqual(['inh_c']);
    });
  });

  describe('a peer who refreshes or rejoins', () => {
    it('rebuilds only that connection, keeping our own camera and microphone', async () => {
      transport.syncPeers([peer('inh_c', 'cjoin_c1')]);
      await settle('inh_c');
      const first = lastPc();

      // Same person, new join identity
      transport.syncPeers([peer('inh_c', 'cjoin_c2')]);
      await settle('inh_c');
      const second = lastPc();

      expect(first.closed).toBe(true);
      expect(second).not.toBe(first);
      expect(second.closed).toBe(false);
      // The new connection carries the same live tracks; nothing of ours was stopped
      expect(second.senders.map((s) => s.track)).toEqual([audio, video]);
      expect(audio.stop).not.toHaveBeenCalled();
      expect(video.stop).not.toHaveBeenCalled();
      // And we open it afresh towards the new join
      expect(sent.at(-1)).toMatchObject({ toParticipantSessionId: 'cjoin_c2', description: { type: 'offer' } });
    });

    it('leaves a third person untouched while one of two rejoins', async () => {
      transport.syncPeers([peer('inh_a', 'cjoin_a1'), peer('inh_c', 'cjoin_c1')]);
      await settle('inh_c');
      const [forA] = FakePC.instances;

      transport.syncPeers([peer('inh_a', 'cjoin_a1'), peer('inh_c', 'cjoin_c2')]);
      expect(forA.closed).toBe(false);
    });

    it('ignores a description that was written by their previous join', async () => {
      transport.syncPeers([peer('inh_a', 'cjoin_a2')]);
      await transport.handleSignals([
        { seq: 5, fromInhabitantId: 'inh_a', fromParticipantSessionId: 'cjoin_a1', description: { type: 'offer', sdp: 'old' } },
      ]);
      expect(lastPc().remoteDescription).toBeNull();
      expect(sent).toHaveLength(0);
    });

    it('closes the connection to someone who has left the call', async () => {
      const gone = [];
      transport.onPeerGone = (id) => gone.push(id);
      transport.syncPeers([peer('inh_c', 'cjoin_c1')]);
      const pc = lastPc();
      transport.syncPeers([]);
      expect(pc.closed).toBe(true);
      expect(gone).toEqual(['inh_c']);
      expect(transport.activePeerCount).toBe(0);
    });
  });

  describe('negotiation stays orderly', () => {
    it('does not renegotiate on its own until the first handshake has settled', async () => {
      transport.syncPeers([peer('inh_c', 'cjoin_c1')]);
      await settle('inh_c');
      const pc = lastPc();
      const offersBefore = pc.offerOptions.length;

      // Adding our tracks makes the browser raise this straight away: it must be ignored
      pc.onnegotiationneeded();
      await settle('inh_c');
      expect(pc.offerOptions).toHaveLength(offersBefore);

      // Once the answer is in, a change (a screen share) may renegotiate
      await transport.handleSignals([
        { seq: 1, fromInhabitantId: 'inh_c', fromParticipantSessionId: 'cjoin_c1', description: { type: 'answer', sdp: 'a' } },
      ]);
      pc.onnegotiationneeded();
      await settle('inh_c');
      expect(pc.offerOptions).toHaveLength(offersBefore + 1);
    });

    it('drops an answer that arrives when no offer is waiting for one', async () => {
      transport.syncPeers([peer('inh_a', 'cjoin_a1')]);
      await transport.handleSignals([
        { seq: 1, fromInhabitantId: 'inh_a', fromParticipantSessionId: 'cjoin_a1', description: { type: 'answer', sdp: 'stray' } },
      ]);
      expect(lastPc().remoteDescription).toBeNull();
    });

    it('ignores a colliding offer when impolite, and accepts it when polite', async () => {
      // Impolite towards inh_c: we have an offer out, theirs is ignored
      transport.syncPeers([peer('inh_c', 'cjoin_c1')]);
      await settle('inh_c');
      await transport.handleSignals([
        { seq: 1, fromInhabitantId: 'inh_c', fromParticipantSessionId: 'cjoin_c1', description: { type: 'offer', sdp: 'theirs' } },
      ]);
      expect(lastPc().remoteDescription).toBeNull();

      // Polite towards inh_a: simulate our own offer in flight, theirs wins
      transport.syncPeers([peer('inh_c', 'cjoin_c1'), peer('inh_a', 'cjoin_a1')]);
      const forA = FakePC.instances.find((pc) => pc !== FakePC.instances[0]);
      forA.signalingState = 'have-local-offer';
      await transport.handleSignals([
        { seq: 2, fromInhabitantId: 'inh_a', fromParticipantSessionId: 'cjoin_a1', description: { type: 'offer', sdp: 'theirs' } },
      ]);
      expect(forA.remoteDescription).toMatchObject({ sdp: 'theirs' });
    });
  });

  describe('a dropped connection', () => {
    async function connected() {
      transport.syncPeers([peer('inh_c', 'cjoin_c1')]);
      await settle('inh_c');
      await transport.handleSignals([
        { seq: 1, fromInhabitantId: 'inh_c', fromParticipantSessionId: 'cjoin_c1', description: { type: 'answer', sdp: 'a' } },
      ]);
      const pc = lastPc();
      pc.setIce('connected');
      return pc;
    }

    it('reports connected, then tries an ICE restart after a short grace', async () => {
      vi.useFakeTimers();
      const pc = await connected();
      expect(changes.some(([, p]) => p.status === 'connected')).toBe(true);

      const offers = pc.offerOptions.length;
      pc.setIce('disconnected');
      expect(changes.at(-1)[1].status).toBe('reconnecting');

      await vi.advanceTimersByTimeAsync(1400); // a blip may heal on its own
      expect(pc.offerOptions).toHaveLength(offers);
      await vi.advanceTimersByTimeAsync(300);
      expect(pc.offerOptions.at(-1)).toEqual({ iceRestart: true });
    });

    it('stays connected if the blip heals before the grace is up', async () => {
      vi.useFakeTimers();
      const pc = await connected();
      const offers = pc.offerOptions.length;
      pc.setIce('disconnected');
      await vi.advanceTimersByTimeAsync(800);
      pc.setIce('connected');
      await vi.advanceTimersByTimeAsync(5000);
      expect(pc.offerOptions).toHaveLength(offers);
      expect(changes.at(-1)[1].status).toBe('connected');
    });

    it('restarts straight away on failure, and only calls it failed after trying', async () => {
      vi.useFakeTimers();
      const pc = await connected();
      const offers = pc.offerOptions.length;

      pc.setIce('failed');
      await vi.advanceTimersByTimeAsync(100);
      expect(pc.offerOptions.length).toBe(offers + 1);
      expect(changes.at(-1)[1].status).toBe('reconnecting');

      for (let i = 1; i < MAX_ICE_RESTARTS; i++) pc.setIce('failed');
      pc.setIce('failed'); // restarts used up
      expect(changes.at(-1)[1].status).toBe('failed');
    });

    it('gives up on a connection that never forms, after trying again', async () => {
      vi.useFakeTimers();
      transport.syncPeers([peer('inh_c', 'cjoin_c1')]);
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(changes.some(([, p]) => p.status === 'reconnecting')).toBe(true);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(changes.at(-1)[1].status).toBe('failed');
    });
  });

  describe('screen sharing rides its own stream', () => {
    it('adds the screen beside the camera, never in place of it', async () => {
      transport.syncPeers([peer('inh_c', 'cjoin_c1')]);
      const pc = lastPc();
      transport.setLocalScreenStream(screenStream);
      expect(pc.senders.map((s) => s.track)).toEqual([audio, video, screenTrack]);
      expect(pc.senders.at(-1).stream).toBe(screenStream);
      expect(pc.senders[1].stream).toBe(cameraStream);

      transport.setLocalScreenStream(null);
      expect(pc.senders.map((s) => s.track)).toEqual([audio, video]);
    });

    it('carries a running share into a connection built later', () => {
      transport.setLocalScreenStream(screenStream);
      transport.syncPeers([peer('inh_c', 'cjoin_c1')]);
      expect(lastPc().senders.map((s) => s.track)).toContain(screenTrack);
    });

    it('lets someone who joined without a camera present', () => {
      const audioOnly = new P2PCallTransport({
        selfId: SELF,
        selfSessionId: 'cjoin_self',
        iceServers: [],
        localCameraStream: { id: 'mic-only', getTracks: () => [audio] },
        sendSignal: async () => {},
        onPeerChange: () => {},
      });
      audioOnly.syncPeers([peer('inh_c', 'cjoin_c1')]);
      audioOnly.setLocalScreenStream(screenStream);
      expect(lastPc().senders.map((s) => s.track)).toEqual([audio, screenTrack]);
      audioOnly.close();
    });
  });

  describe('pickPeerStreams', () => {
    const s = (id) => ({ id });

    it('treats the first stream as the camera until the sender names a screen', () => {
      const [a, b] = [s('A'), s('B')];
      expect(pickPeerStreams({ streams: [a, b] })).toEqual({ camera: a, screen: null });
    });

    it('splits camera from screen once the sender names the screen stream', () => {
      const [a, b] = [s('A'), s('B')];
      expect(pickPeerStreams({ streams: [a, b], cameraStreamId: 'A', screenStreamId: 'B' })).toEqual({ camera: a, screen: b });
    });

    it('does not mistake the screen for the camera when it arrives first', () => {
      const [a, b] = [s('B'), s('A')];
      expect(pickPeerStreams({ streams: [a, b], cameraStreamId: 'A', screenStreamId: 'B' })).toEqual({ camera: b, screen: a });
    });

    it('has no camera for a presenter who joined without a microphone or camera', () => {
      const only = s('B');
      expect(pickPeerStreams({ streams: [only], screenStreamId: 'B' })).toEqual({ camera: null, screen: only });
    });

    it('shows nothing for a screen that has not arrived yet', () => {
      expect(pickPeerStreams({ streams: [s('A')], cameraStreamId: 'A', screenStreamId: 'B' }).screen).toBeNull();
    });
  });
});

describe('CallSession (shared model)', () => {
  const seat = (id, extra = {}) => ({ inhabitantId: id, participantSessionId: `cjoin_${id}`, ...extra });

  it('allows three people and calls the fourth seat full', () => {
    expect(MAX_CALL_PARTICIPANTS).toBe(3);
    const two = CallSession.create({ id: 'c', status: 'active', participants: [seat('a'), seat('b')] });
    const three = CallSession.create({ id: 'c', status: 'active', participants: [seat('a'), seat('b'), seat('c')] });
    expect(two.isFull).toBe(false);
    expect(three.isFull).toBe(true);
  });

  it('makes exactly one side of every pair polite, and both sides agree', () => {
    const ids = ['inh_a', 'inh_b', 'inh_c'];
    for (const x of ids) {
      for (const y of ids) {
        if (x === y) continue;
        expect(isPoliteTowards(x, y)).toBe(!isPoliteTowards(y, x));
      }
    }
    const session = CallSession.create({ id: 'c', participants: ids.map((id) => seat(id)) });
    expect(session.isPoliteFor('inh_b', 'inh_a')).toBe(true);
    expect(session.isPoliteFor('inh_b', 'inh_c')).toBe(false);
  });

  it('knows who is presenting', () => {
    const s = CallSession.create({
      id: 'c',
      participants: [seat('a'), seat('b', { screenSharing: true, screenStreamId: 'scr' })],
    });
    expect(s.activeScreenSharer.inhabitantId).toBe('b');
    expect(s.peersOf('a').map((p) => p.inhabitantId)).toEqual(['b']);
  });
});
