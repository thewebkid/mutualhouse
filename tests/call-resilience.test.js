import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb, resetDbForTests } from '../server/db/index.js';
import { createServerApp } from '../server/app.js';
import { joinRoomCallInDb } from '../server/services/media-and-calls.js';
import { createSessionClient, signIn } from './_helpers.js';

/**
 * Room calls: up to three humans, a fresh join identity on every join (so a refresh or one-sided rejoin
 * recovers), signals addressed to one person and one join, and honest diagnostics about TURN.
 */
describe('Room calls: three-person mesh signalling and rejoin recovery', () => {
  let app;
  let ron;
  let ada;
  let tom;
  let sam;
  let house;
  let roomId;
  const savedEnv = {};

  const url = (path) => `/api/rooms/${roomId}/call/${path}`;
  const join = async (client, body = {}) => (await client.req(url('join'), { method: 'POST', body })).json();
  const poll = async (client, after = 0) => (await client.req(url(`state?afterSignal=${after}`))).json();
  const signal = (client, body) => client.req(url('signal'), { method: 'POST', body });
  const offer = { type: 'offer', sdp: 'v=0 fake' };

  async function invite(inviter, email, name) {
    const inv = await (
      await inviter.req(`/api/houses/${house.id}/invites`, { method: 'POST', body: { email } })
    ).json();
    const client = createSessionClient(app);
    await signIn(client, email, name);
    const res = await client.req(`/api/invites/${inv.token}/accept`, { method: 'POST', body: { name } });
    expect(res.status).toBe(200);
    return client;
  }

  beforeEach(async () => {
    for (const k of ['CF_TURN_TOKEN_ID', 'CF_TURN_API_TOKEN']) {
      savedEnv[k] = process.env[k];
      delete process.env[k];
    }
    await resetDbForTests();
    app = createServerApp();
    ron = createSessionClient(app);
    await signIn(ron, 'ron@example.com', 'Ron');
    const created = await (
      await ron.req('/api/houses', { method: 'POST', body: { name: 'The Now', slug: 'the-now' } })
    ).json();
    house = created.house;
    roomId = house.rooms[0].id;
    ada = await invite(ron, 'ada@example.com', 'Ada');
    tom = await invite(ron, 'tom@example.com', 'Tom');
    sam = await invite(ron, 'sam@example.com', 'Sam');
  });

  afterEach(() => {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    vi.unstubAllGlobals();
  });

  describe('occupancy', () => {
    it('seats three humans in one session and turns a fourth away', async () => {
      const a = await join(ron);
      const b = await join(ada);
      const c = await join(tom);
      expect(new Set([a.session.id, b.session.id, c.session.id]).size).toBe(1);
      expect(c.session.status).toBe('active');
      expect(c.peers.map((p) => p.inhabitantId).sort()).toHaveLength(2);

      const fourth = await sam.req(url('join'), { method: 'POST', body: {} });
      expect(fourth.status).toBe(400);
      expect((await fourth.json()).error).toMatch(/3 active call occupants/);
    });

    it('goes back to ringing when one of two leaves, and ends when the last does', async () => {
      await join(ron);
      const b = await join(ada);
      expect(b.session.status).toBe('active');

      const left = await (await ron.req(url('leave'), { method: 'POST' })).json();
      expect(left.session.status).toBe('ringing');
      const gone = await (await ada.req(url('leave'), { method: 'POST' })).json();
      expect(gone.session).toBeNull();
      expect((await poll(ron)).session).toBeNull();
    });

    it('never seats an AI inhabitant', async () => {
      const db = await getDb();
      await expect(
        joinRoomCallInDb(db, { houseId: house.id, roomId, actor: { id: 'inh_ai', isHuman: false } })
      ).rejects.toThrow(/AI inhabitants cannot join/);
    });
  });

  describe('a fresh join identity on every join', () => {
    it('lets a peer who stayed see that someone rejoined', async () => {
      const first = await join(ron);
      const adaJoin = await join(ada);
      expect(adaJoin.participantSessionId).toMatch(/^cjoin_/);
      expect(first.participantSessionId).not.toBe(adaJoin.participantSessionId);
      expect((await poll(ron)).peers[0].participantSessionId).toBe(adaJoin.participantSessionId);

      // Ada leaves and comes back while Ron never moves
      await ada.req(url('leave'), { method: 'POST' });
      const adaAgain = await join(ada);
      expect(adaAgain.participantSessionId).not.toBe(adaJoin.participantSessionId);

      const ronView = await poll(ron);
      expect(ronView.peers).toHaveLength(1);
      expect(ronView.peers[0].participantSessionId).toBe(adaAgain.participantSessionId);
    });

    it('does the same when she refreshes without ever pressing leave', async () => {
      await join(ron);
      const first = await join(ada);
      const second = await join(ada); // a reload: no goodbye, just a new join
      expect(second.participantSessionId).not.toBe(first.participantSessionId);

      const ronView = await poll(ron);
      expect(ronView.peers).toHaveLength(1); // one Ada, not two
      expect(ronView.peers[0].participantSessionId).toBe(second.participantSessionId);
    });

    it('keeps the polite/impolite pair consistent, and exactly one side polite', async () => {
      const a = await join(ron);
      const b = await join(ada);
      expect(a.peers).toEqual([]); // alone when Ron joined
      const ronView = await poll(ron);
      expect(ronView.polite).toBe(!b.polite);
      expect(ronView.peers[0].polite).toBe(!b.peers[0].polite);
    });

    it('ignores a late "leave" from an old tab so it cannot evict the newer seat', async () => {
      const old = await join(ron);
      await join(ada);
      // Ron refreshes: joins again (new id) while the old page's goodbye is still in flight
      const fresh = await join(ron);
      expect(fresh.participantSessionId).not.toBe(old.participantSessionId);

      const late = await (
        await ron.req(url(`leave?psid=${encodeURIComponent(old.participantSessionId)}`), { method: 'POST' })
      ).json();
      expect(late.stale).toBe(true);
      const view = await poll(ada);
      expect(view.peers.map((p) => p.participantSessionId)).toContain(fresh.participantSessionId);
    });

    it('refuses heartbeats from an older join', async () => {
      const old = await join(ron);
      const fresh = await join(ron);
      const stale = await (
        await ron.req(url('heartbeat'), { method: 'POST', body: { participantSessionId: old.participantSessionId } })
      ).json();
      expect(stale).toMatchObject({ ok: false, stale: true });
      const ok = await (
        await ron.req(url('heartbeat'), { method: 'POST', body: { participantSessionId: fresh.participantSessionId } })
      ).json();
      expect(ok.ok).toBe(true);
    });
  });

  describe('signals reach one person, for one join', () => {
    it('delivers a description only to the participant it names', async () => {
      const r = await join(ron);
      const a = await join(ada);
      const t = await join(tom);
      const adaId = t.peers.find((p) => p.participantSessionId === a.participantSessionId).inhabitantId;

      const sent = await (
        await signal(ron, {
          description: offer,
          toInhabitantId: adaId,
          fromParticipantSessionId: r.participantSessionId,
          toParticipantSessionId: a.participantSessionId,
        })
      ).json();
      expect(sent.seq).toBeGreaterThan(0);

      expect((await poll(ada)).signals).toHaveLength(1);
      expect((await poll(tom)).signals).toHaveLength(0);
      expect((await poll(ron)).signals).toHaveLength(0); // never our own
    });

    it('needs a destination once three are in the call, but infers it for two', async () => {
      await join(ron);
      await join(ada);
      const two = await signal(ron, { description: offer });
      expect(two.status).toBe(200);

      await join(tom);
      const three = await signal(ron, { description: offer });
      expect(three.status).toBe(400);
      expect((await three.json()).error).toMatch(/which participant/i);
    });

    it('does not deliver a description written for a join that has since been replaced', async () => {
      const r = await join(ron);
      const a = await join(ada);
      const adaId = (await poll(ron)).peers[0].inhabitantId;

      await signal(ron, {
        description: offer,
        toInhabitantId: adaId,
        fromParticipantSessionId: r.participantSessionId,
        toParticipantSessionId: a.participantSessionId,
      });
      await ada.req(url('leave'), { method: 'POST' });
      await join(ada); // a new join identity

      expect((await poll(ada)).signals).toHaveLength(0);
    });

    it('drops a description sent from a join that is no longer current', async () => {
      const old = await join(ron);
      await join(ada);
      await join(ron); // Ron rejoined
      const res = await (
        await signal(ron, {
          description: offer,
          fromParticipantSessionId: old.participantSessionId,
        })
      ).json();
      expect(res.stale).toBe(true);
      expect((await poll(ada)).signals).toHaveLength(0);
    });

    it('keeps enough history for a three-way negotiation', async () => {
      const r = await join(ron);
      const a = await join(ada);
      const adaId = (await poll(ron)).peers[0].inhabitantId;
      for (let i = 0; i < 50; i++) {
        await signal(ron, {
          description: offer,
          toInhabitantId: adaId,
          fromParticipantSessionId: r.participantSessionId,
          toParticipantSessionId: a.participantSessionId,
        });
      }
      // 50 would have been trimmed to the last 30 under the old buffer
      expect((await poll(ada)).signals).toHaveLength(50);
    });
  });

  describe('presence', () => {
    it('shows mute, camera and screen-share changes to everyone within one poll', async () => {
      await join(ron);
      const a = await join(ada);
      await ada.req(url('heartbeat'), {
        method: 'POST',
        body: {
          participantSessionId: a.participantSessionId,
          audioEnabled: false,
          videoEnabled: false,
          screenSharing: true,
          cameraStreamId: 'cam-ada',
          screenStreamId: 'scr-ada',
        },
      });
      const peer = (await poll(ron)).peers[0];
      expect(peer).toMatchObject({
        audioEnabled: false,
        videoEnabled: false,
        screenSharing: true,
        cameraStreamId: 'cam-ada',
        screenStreamId: 'scr-ada',
      });
    });

    it('announces a flip as a call.updated event, but not a plain heartbeat', async () => {
      await join(ron);
      const a = await join(ada);
      const db = await getDb();
      const count = async () =>
        Number(
          (
            await db.query(`SELECT COUNT(*) AS n FROM room_events WHERE room_id = $1 AND type = 'call.updated'`, [roomId])
          ).rows[0].n
        );
      const beat = (extra = {}) =>
        ada.req(url('heartbeat'), { method: 'POST', body: { participantSessionId: a.participantSessionId, ...extra } });

      await beat();
      const baseline = await count();
      await beat();
      expect(await count()).toBe(baseline); // nothing changed
      await beat({ audioEnabled: false });
      expect(await count()).toBe(baseline + 1);
    });

    it('frees a seat whose heartbeat lapsed, so the room is never stuck in a call', async () => {
      await join(ron);
      await join(ada);
      const adaId = (await poll(ron)).peers[0].inhabitantId;

      // Ada's laptop lid closes: her last heartbeat is a minute old
      const db = await getDb();
      const { rows } = await db.query(`SELECT id, participants FROM room_call_sessions WHERE room_id = $1`, [roomId]);
      const aged = rows[0].participants.map((p) =>
        p.inhabitantId === adaId ? { ...p, lastHeartbeatAt: new Date(Date.now() - 60_000).toISOString() } : p
      );
      await db.query(`UPDATE room_call_sessions SET participants = $1::jsonb WHERE id = $2`, [
        JSON.stringify(aged),
        rows[0].id,
      ]);

      const view = await poll(ron);
      expect(view.peers).toEqual([]);
      expect(view.session.status).toBe('ringing');
      expect(view.joined).toBe(true); // Ron is untouched
    });

    it('tells a participant whose own seat lapsed, so the browser can take a fresh one', async () => {
      await join(ron);
      await join(ada);
      const db = await getDb();
      const { rows } = await db.query(`SELECT id, participants FROM room_call_sessions WHERE room_id = $1`, [roomId]);
      const ronId = (await poll(ada)).peers[0].inhabitantId;
      const aged = rows[0].participants.map((p) =>
        p.inhabitantId === ronId ? { ...p, lastHeartbeatAt: new Date(Date.now() - 60_000).toISOString() } : p
      );
      await db.query(`UPDATE room_call_sessions SET participants = $1::jsonb WHERE id = $2`, [
        JSON.stringify(aged),
        rows[0].id,
      ]);

      // Ada's poll prunes Ron; Ron's next poll finds no seat of his own
      await poll(ada);
      expect((await poll(ron)).joined).toBe(false);
    });
  });

  describe('TURN diagnostics', () => {
    it('says plainly when only STUN is available', async () => {
      const j = await join(ron);
      expect(j.turnConfigured).toBe(false);
      expect((await poll(ron)).turnConfigured).toBe(false);
    });

    it('reports a relay when Cloudflare hands back TURN servers', async () => {
      process.env.CF_TURN_TOKEN_ID = 'tok';
      process.env.CF_TURN_API_TOKEN = 'secret';
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => ({
          ok: true,
          json: async () => ({
            iceServers: [
              {
                urls: ['stun:stun.cloudflare.com:3478', 'turn:turn.cloudflare.com:53?transport=udp', 'turns:turn.cloudflare.com:443?transport=tcp'],
                username: 'u',
                credential: 'c',
              },
            ],
          }),
        }))
      );
      const j = await join(ron);
      expect(j.turnConfigured).toBe(true);
      // Port 53 is stripped; browsers block it and it stalls gathering
      const urls = j.iceServers.flatMap((s) => s.urls);
      expect(urls.some((u) => u.includes(':53'))).toBe(false);
      expect(urls.some((u) => u.startsWith('turns:'))).toBe(true);
    });

    it('does not claim a relay when the credentials are set but Cloudflare refuses', async () => {
      process.env.CF_TURN_TOKEN_ID = 'tok';
      process.env.CF_TURN_API_TOKEN = 'secret';
      vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, json: async () => ({}) })));
      const j = await join(ron);
      expect(j.turnConfigured).toBe(false);
    });
  });
});
