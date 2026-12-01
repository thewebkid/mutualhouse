import { strFromU8, unzipSync } from 'fflate';
import { beforeEach, describe, expect, it } from 'vitest';
import { getDb, resetDbForTests } from '../server/db/index.js';
import { createServerApp } from '../server/app.js';
import { flushInvocationDeliveries } from '../server/services/invocations.js';
import { WEAVE, evaluateRoomWeaveWatermark, planWeaveForRoom } from '../server/services/memory-service.js';
import { callTool, createSessionClient, signIn } from './_helpers.js';

const HOUR = 60 * 60 * 1000;

describe('When a room owes a summary (pure)', () => {
  const at = (hoursAgo) => new Date(Date.now() - hoursAgo * HOUR).toISOString();

  it('leaves a quiet room with a few turns alone, however long it sits', () => {
    expect(evaluateRoomWeaveWatermark({ maxWovenSeq: 0, lastTurnSeq: 6, lastTurnAt: at(14 * 24) })).toBeNull();
    expect(evaluateRoomWeaveWatermark({ maxWovenSeq: 0, lastTurnSeq: WEAVE.QUIET_MIN_TURNS - 1, lastTurnAt: at(48) })).toBeNull();
  });

  it('closes a session after enough turns and enough silence, and not before', () => {
    expect(evaluateRoomWeaveWatermark({ maxWovenSeq: 0, lastTurnSeq: 35, lastTurnAt: at(5) })).toEqual({
      fromSeq: 1,
      toSeq: 35,
      reason: 'quiet_seam',
    });
    expect(evaluateRoomWeaveWatermark({ maxWovenSeq: 0, lastTurnSeq: 35, lastTurnAt: at(1) })).toBeNull();
  });

  it('weaves the oldest of an active room and keeps the newest 25 turns hot', () => {
    expect(evaluateRoomWeaveWatermark({ maxWovenSeq: 0, lastTurnSeq: 60, lastTurnAt: at(0) })).toEqual({
      fromSeq: 1,
      toSeq: 35,
      reason: 'high_water',
    });
    // Counted from what is already woven
    expect(evaluateRoomWeaveWatermark({ maxWovenSeq: 40, lastTurnSeq: 100, lastTurnAt: at(0) })).toEqual({
      fromSeq: 41,
      toSeq: 75,
      reason: 'high_water',
    });
    expect(evaluateRoomWeaveWatermark({ maxWovenSeq: 40, lastTurnSeq: 99, lastTurnAt: at(0) })).toBeNull();
  });
});

describe('Rolling room memory', () => {
  let app;
  let ron;
  let house;
  let roomId;
  let ronInhId;
  let db;

  async function foundHouse() {
    ron = createSessionClient(app);
    await signIn(ron, 'ron@example.com', 'Ron');
    const created = await (await ron.req('/api/houses', { method: 'POST', body: { name: 'The Now', slug: 'the-now' } })).json();
    house = created.house;
    roomId = house.rooms[0].id;
    ronInhId = house.viewerInhabitantId;
    db = await getDb();
  }

  /** `n` gapless turns straight into the room, the newest one `ageHours` old. */
  async function seedTurns(n, { ageHours = 0 } = {}) {
    await db.query(
      `INSERT INTO turns (id, seq, house_id, room_id, command_id, author_id, body, body_sha256, created_at)
       SELECT 't' || g, g, $1, $2, 'c' || g, $3, 'turn body ' || g, 'sha' || g,
              NOW() - ($5::int * INTERVAL '1 hour') - (($4::int - g) * INTERVAL '1 minute')
       FROM generate_series(1, $4::int) g`,
      [house.id, roomId, ronInhId, n, ageHours]
    );
    await db.query(`UPDATE rooms SET last_turn_seq = $1 WHERE id = $2`, [n, roomId]);
  }

  /** Episodes `from`..`to` of ten turns each (episode g covers turns g*10-9..g*10), the newest just now. */
  async function seedEpisodes(to, from = 1) {
    await db.query(
      `INSERT INTO memory_episodes (id, house_id, room_id, slug, title, episode_date, from_turn_seq, to_turn_seq, author_inhabitant_id, created_at)
       SELECT 'ep' || g, $1, $2, 'ep' || g, 'Episode ' || g, '2026-01-01', g * 10 - 9, g * 10, $3,
              NOW() - (($4::int - g) * INTERVAL '1 hour')
       FROM generate_series($5::int, $4::int) g`,
      [house.id, roomId, ronInhId, to, from]
    );
  }

  async function welcomeRunner(name) {
    const res = await ron.req(`/api/houses/${house.id}/inhabitants/ai`, {
      method: 'POST',
      body: { name, hostKind: 'custom', doorType: 'agent_loop' },
    });
    const body = await res.json();
    return { id: body.inhabitant.id, key: body.apiKey };
  }

  /** A runner that has been listening lately can be woken for housekeeping. */
  async function runnerIsListening(ai) {
    await db.query(`UPDATE inhabitant_api_keys SET last_used_at = NOW() WHERE inhabitant_id = $1`, [ai.id]);
  }

  async function ronPosts(body, commandId) {
    return (
      await ron.req(`/api/rooms/${roomId}/commands`, {
        method: 'POST',
        body: { commandId, type: 'turn.post', payload: { body } },
      })
    ).json();
  }

  async function lease() {
    const { rows } = await db.query(
      `SELECT weave_lease_inhabitant_id AS who, weave_lease_from_seq AS "fromSeq", weave_lease_to_seq AS "toSeq"
       FROM rooms WHERE id = $1`,
      [roomId]
    );
    return rows[0];
  }

  beforeEach(async () => {
    await resetDbForTests();
    app = createServerApp();
    await foundHouse();
  });

  describe('what an AI is shown', () => {
    it('gets the tail and a plain note about the gap, however long the room has run', async () => {
      await seedTurns(3000);
      const doc = await welcomeRunner('Doc');

      const read = await callTool(app, doc.id, doc.key, 'house_read', {});
      const text = read.content[0].text;
      expect(read.structuredContent.turns).toHaveLength(35);
      expect(read.structuredContent.window).toEqual({ fromSeq: 2966, toSeq: 3000, hasEarlier: true });
      expect(text).toContain('### #3000');
      expect(text).toContain('### #2966');
      expect(text).not.toContain('### #2965');
      expect(text).toMatch(/Turns #1–#2965 are not summarized into an episode yet/);

      // The receipt describes that window and nothing else: its size follows the window, not the room
      const { rows } = await db.query(`SELECT * FROM read_receipts WHERE id = $1`, [read.structuredContent.readReceiptId]);
      expect(rows[0].window_from_seq).toBe(2966);
      expect(rows[0].window_to_seq).toBe(3000);
      expect(rows[0].turn_ids).toHaveLength(35);
      expect(JSON.stringify(rows[0].turn_digests).length).toBeLessThan(8000);
    });

    it('is given a woven episode in place of the turns it summarizes', async () => {
      await seedTurns(120);
      const doc = await welcomeRunner('Doc');
      await callTool(app, doc.id, doc.key, 'house_propose_weave', {
        episodeTitle: 'The first long stretch',
        fromTurnSeq: 1,
        toTurnSeq: 85,
        keyMovements: 'They found their rhythm.',
      });

      const read = await callTool(app, doc.id, doc.key, 'house_read', {});
      const text = read.content[0].text;
      expect(text).toContain('The first long stretch');
      expect(text).toContain('They found their rhythm.');
      expect(text).not.toMatch(/not summarized into an episode yet/);
      expect(read.structuredContent.episodes.full.map((e) => e.title)).toEqual(['The first long stretch']);
      const { rows } = await db.query(`SELECT episode_ids FROM read_receipts WHERE id = $1`, [read.structuredContent.readReceiptId]);
      expect(rows[0].episode_ids).toHaveLength(1);
    });

    it('reads history by range and catches up from a cursor, each without the memory preamble', async () => {
      await seedTurns(300);
      const doc = await welcomeRunner('Doc');

      const range = await callTool(app, doc.id, doc.key, 'house_read', { fromSeq: 100, toSeq: 109 });
      expect(range.structuredContent.turns.map((t) => t.seq)).toEqual([100, 101, 102, 103, 104, 105, 106, 107, 108, 109]);
      expect(range.content[0].text).not.toContain('What this room has summarized');
      expect(range.content[0].text).toContain('Earlier turns exist before #100');

      const limited = await callTool(app, doc.id, doc.key, 'house_read', { fromSeq: 100, limit: 5 });
      expect(limited.structuredContent.turns.map((t) => t.seq)).toEqual([100, 101, 102, 103, 104]);

      const caughtUp = await callTool(app, doc.id, doc.key, 'house_read', { afterSeq: 290 });
      expect(caughtUp.structuredContent.turns.map((t) => t.seq)).toEqual([291, 292, 293, 294, 295, 296, 297, 298, 299, 300]);

      // A cursor far behind gets the latest turns and is told what it skipped
      const behind = await callTool(app, doc.id, doc.key, 'house_read', { afterSeq: 100 });
      expect(behind.structuredContent.turns).toHaveLength(35);
      expect(behind.content[0].text).toMatch(/Turns #101–#265 came after your cursor/);
    });

    it('never shows a turn held back by an open seal, in a window or in the receipt', async () => {
      await seedTurns(40);
      const muse = await welcomeRunner('Muse');
      const doc = await welcomeRunner('Doc');
      await db.query(
        `INSERT INTO seals (id, house_id, room_id, prompt_turn_id, mode, status, opened_by_inhabitant_id)
         VALUES ('seal-x', $1, $2, 't30', 'peer_sealed', 'sealed', $3)`,
        [house.id, roomId, ronInhId]
      );
      // Doc's sealed reading is turn 35; Muse is a sibling and must not see it
      await db.query(`UPDATE turns SET author_id = $1, seal_id = 'seal-x' WHERE seq = 35`, [doc.id]);

      const read = await callTool(app, muse.id, muse.key, 'house_read', {});
      const seqs = read.structuredContent.turns.map((t) => t.seq);
      expect(seqs).not.toContain(35);
      expect(seqs).toContain(34);
      expect(seqs).toContain(36);
      const { rows } = await db.query(`SELECT excluded_seal_ids, turn_ids FROM read_receipts WHERE id = $1`, [
        read.structuredContent.readReceiptId,
      ]);
      expect(rows[0].excluded_seal_ids).toEqual(['seal-x']);
      expect(rows[0].turn_ids).not.toContain('t35');

      // The author still sees their own
      const own = await callTool(app, doc.id, doc.key, 'house_read', {});
      expect(own.structuredContent.turns.map((t) => t.seq)).toContain(35);
    });

    it('stamps every turn with the time it was said, so "around 6pm" can be answered from the text alone', async () => {
      await seedTurns(3);
      const doc = await welcomeRunner('Doc');
      await db.query(`UPDATE turns SET created_at = '2026-09-04T18:04:30Z' WHERE seq = 3`);

      const text = (await callTool(app, doc.id, doc.key, 'house_read', {})).content[0].text;
      expect(text).toContain('### #3 · Ron (human) · 2026-09-04 18:04 UTC · id:`t3`');
    });

    it('lists a bounded index of older episodes however many the room has, and says where the rest are', async () => {
      await seedTurns(500);
      await seedEpisodes(40); // episodes 1..40 cover turns 1..400
      const doc = await welcomeRunner('Doc');

      const read = await callTool(app, doc.id, doc.key, 'house_read', {});
      const text = read.content[0].text;
      // 3 in full, 25 in the index, and the 12 before those named but not listed
      expect(text).toContain('…and 12 still earlier episodes');
      expect(text).toContain('house_search');
      expect(text).toContain('Episode 15');
      expect(text).not.toContain('Episode 12 ·');
      expect(read.structuredContent.episodes).toMatchObject({ earlierCount: 37, omittedCount: 12 });

      // The receipt records what the reader was actually shown
      const { rows } = await db.query(`SELECT episode_ids FROM read_receipts WHERE id = $1`, [read.structuredContent.readReceiptId]);
      expect(rows[0].episode_ids).toHaveLength(28);
      expect(rows[0].episode_ids).not.toContain('ep1');
      expect(rows[0].episode_ids).toContain('ep40');
    });

    it('lists a voice note\'s transcript and a file\'s id inline', async () => {
      await seedTurns(3);
      const doc = await welcomeRunner('Doc');
      await db.query(
        `INSERT INTO attachments (id, house_id, room_id, turn_id, uploaded_by_inhabitant_id, kind, file_name, mime_type,
                                  byte_length, r2_key, duration_ms, transcript_text, status)
         VALUES ('att_voice', $1, $2, 't2', $3, 'audio', 'walk.m4a', 'audio/mp4', 1000, 'k/voice', 65000, 'The wash was dry today.', 'committed'),
                ('att_pdf', $1, $2, 't3', $3, 'pdf', 'notes.pdf', 'application/pdf', 2048, 'k/pdf', NULL, NULL, 'committed')`,
        [house.id, roomId, ronInhId]
      );
      await db.query(`UPDATE attachments SET page_count = 14 WHERE id = 'att_pdf'`);

      const text = (await callTool(app, doc.id, doc.key, 'house_read', {})).content[0].text;
      expect(text).toContain('Transcript of the voice note: The wash was dry today.');
      expect(text).toContain('[attachment id="att_voice" kind="audio" name="walk.m4a"');
      expect(text).toContain('[attachment id="att_pdf" kind="pdf" name="notes.pdf" bytes=2048 pages=14]');
    });
  });

  describe('what a human is shown', () => {
    it('loads the recent tail, then older turns and their receipts on demand', async () => {
      await seedTurns(120);
      const doc = await welcomeRunner('Doc');
      await db.query(`UPDATE turns SET read_receipt_id = NULL`);
      const read = await callTool(app, doc.id, doc.key, 'house_read', { fromSeq: 40, toSeq: 50 });
      await db.query(`UPDATE turns SET read_receipt_id = $1 WHERE seq = 45`, [read.structuredContent.readReceiptId]);

      const view = (await (await ron.req('/api/houses/the-now')).json()).house;
      const loaded = view.rooms.find((r) => r.id === roomId);
      expect(loaded.lastTurnSeq).toBe(120);
      expect(loaded.turns).toHaveLength(50);
      expect(loaded.turns[0].seq).toBe(71);
      // ...and a receipt the loaded turns do not reference is not carried along either
      expect(loaded.receipts.length).toBeGreaterThanOrEqual(1);

      const page = await (await ron.req(`/api/rooms/${roomId}/turns?toSeq=70&limit=20`)).json();
      expect(page.turns.map((t) => t.seq)).toEqual(Array.from({ length: 20 }, (_, i) => 51 + i));
      expect(page.window.hasEarlier).toBe(true);

      const withReceipt = await (await ron.req(`/api/rooms/${roomId}/turns?fromSeq=44&limit=3`)).json();
      expect(withReceipt.receipts.map((r) => r.id)).toEqual([read.structuredContent.readReceiptId]);
      const one = await ron.req(`/api/receipts/${read.structuredContent.readReceiptId}`);
      expect(one.status).toBe(200);
      expect((await one.json()).receipt.windowFromSeq).toBe(40);
    });

    it('keeps another member\'s private room private on the new endpoints', async () => {
      const invite = await (
        await ron.req(`/api/houses/${house.id}/invites`, { method: 'POST', body: { email: 'ada@example.com' } })
      ).json();
      const ada = createSessionClient(app);
      await signIn(ada, 'ada@example.com', 'Ada');
      await ada.req(`/api/invites/${invite.token}/accept`, { method: 'POST', body: { name: 'Ada' } });

      const journal = (
        await (await ron.req(`/api/houses/${house.id}/rooms`, { method: 'POST', body: { name: 'Journal', kind: 'private' } })).json()
      ).room;
      expect((await ron.req(`/api/rooms/${journal.id}/turns`)).status).toBe(200);
      expect((await ada.req(`/api/rooms/${journal.id}/turns`)).status).toBe(403);
      expect(
        (await ada.req(`/api/rooms/${journal.id}/commands`, { method: 'POST', body: { commandId: 'x', type: 'turn.post', payload: { body: 'hi' } } })).status
      ).toBe(403);
    });

    it('still exports the whole history when a steward leaves with it', async () => {
      await seedTurns(120);
      const zip = await ron.req(`/api/houses/${house.id}/export`);
      expect(zip.status).toBe(200);
      const files = unzipSync(new Uint8Array(await zip.arrayBuffer()));
      const transcript = strFromU8(files['conversations/full/room-common-room-full.md']);
      expect(transcript).toContain('turn body 1\n');
      expect(transcript).toContain('turn body 120');
    });
  });

  describe('who writes the summary', () => {
    it('wakes an AI that can be woken, shows the room who, and clears when the episode lands', async () => {
      await seedTurns(120);
      const doc = await welcomeRunner('Doc');
      await runnerIsListening(doc);

      await ronPosts('One more.', 'cmd-121');
      await flushInvocationDeliveries();
      expect(await lease()).toEqual({ who: doc.id, fromSeq: 1, toSeq: 96 });

      // The room is told, and so is Doc
      const events = (await (await ron.req(`/api/rooms/${roomId}/events?after=0&waitMs=0`)).json()).events;
      const leased = events.find((e) => e.type === 'weave.leased');
      expect(leased.payload.lease).toMatchObject({ inhabitantName: 'Doc', fromSeq: 1, toSeq: 96 });
      const inbox = await callTool(app, doc.id, doc.key, 'house_inbox', {});
      expect(inbox.content[0].text).toContain('fromSeq 1, toSeq 96');
      expect(inbox.content[0].text).toContain('house_propose_weave');

      await callTool(app, doc.id, doc.key, 'house_propose_weave', {
        episodeTitle: 'Long stretch',
        fromTurnSeq: 1,
        toTurnSeq: 96,
        keyMovements: 'Much happened.',
      });
      expect((await lease()).who).toBeNull();
      const after = (await (await ron.req(`/api/rooms/${roomId}/events?after=0&waitMs=0`)).json()).events;
      expect(after.find((e) => e.type === 'memory.updated').payload.weaveLeaseCleared).toBe(true);

      // 25 turns remain hot and unwoven: nothing more is owed
      await ronPosts('And another.', 'cmd-122');
      await flushInvocationDeliveries();
      expect((await lease()).who).toBeNull();
    });

    it('asks one passive AI when it next arrives, and nobody else at the same time', async () => {
      await seedTurns(120);
      const muse = await welcomeRunner('Muse');
      const clod = await welcomeRunner('Clod');

      // Nobody has been listening, so nobody can be woken and the post leaves no lease
      await ronPosts('One more.', 'cmd-121');
      await flushInvocationDeliveries();
      expect((await lease()).who).toBeNull();

      const museEnter = (await callTool(app, muse.id, muse.key, 'house_enter', {})).content[0].text;
      expect(museEnter).toContain('## Housekeeping for you');
      expect(museEnter).toContain('fromSeq 1, toSeq 96');
      expect((await lease()).who).toBe(muse.id);

      const clodEnter = (await callTool(app, clod.id, clod.key, 'house_enter', {})).content[0].text;
      expect(clodEnter).not.toContain('## Housekeeping for you');
      expect((await lease()).who).toBe(muse.id);
    });

    describe('inviting a Living Summary draft along with the episode', () => {
      /** Muse arrives and is asked for housekeeping; returns what the chore said. */
      async function choreFor(ai) {
        await db.query(`UPDATE rooms SET weave_lease_expires_at = NULL, weave_lease_inhabitant_id = NULL WHERE id = $1`, [roomId]);
        return (await callTool(app, ai.id, ai.key, 'house_enter', {})).content[0].text;
      }

      it('asks once the house has woven enough since its summary was last confirmed', async () => {
        await seedTurns(300);
        await seedEpisodes(6); // turns 1..60 woven; 240 more are owed
        const muse = await welcomeRunner('Muse');

        const text = await choreFor(muse);
        expect(text).toContain('## Housekeeping for you');
        expect(text).toContain('woven 6 episodes since its Living Summary was last confirmed');
        expect(text).toContain('livingSummaryDraft');
        expect(text).toContain('A person reviews and confirms it');
      });

      it('stays quiet while few episodes are new, or a draft already waits for a person', async () => {
        await seedTurns(300);
        await seedEpisodes(4);
        const muse = await welcomeRunner('Muse');
        expect(await choreFor(muse)).not.toContain('Living Summary was last confirmed');

        await seedEpisodes(10, 5);
        expect(await choreFor(muse)).toContain('Living Summary was last confirmed');

        await db.query(
          `INSERT INTO living_summaries (id, house_id, version, status, arc, drafted_by_inhabitant_id)
           VALUES ('ls-draft', $1, 1, 'draft', 'A draft.', $2)`,
          [house.id, muse.id]
        );
        expect(await choreFor(muse)).not.toContain('Living Summary was last confirmed');
      });

      it('counts only episodes since the last confirmation', async () => {
        await seedTurns(300);
        await seedEpisodes(8);
        await db.query(
          `INSERT INTO living_summaries (id, house_id, version, status, arc, drafted_by_inhabitant_id, confirmed_by_inhabitant_id, confirmed_at)
           VALUES ('ls-ok', $1, 1, 'confirmed', 'Settled.', $2, $3, NOW())`,
          [house.id, ronInhId, ronInhId]
        );
        const muse = await welcomeRunner('Muse');
        expect(await choreFor(muse)).not.toContain('Living Summary was last confirmed');
      });
    });

    it('lets a lapsed lease be taken by the next AI', async () => {
      await seedTurns(120);
      const muse = await welcomeRunner('Muse');
      const clod = await welcomeRunner('Clod');
      await callTool(app, muse.id, muse.key, 'house_enter', {});
      expect((await lease()).who).toBe(muse.id);

      await db.query(`UPDATE rooms SET weave_lease_expires_at = NOW() - INTERVAL '1 minute' WHERE id = $1`, [roomId]);
      const clodEnter = (await callTool(app, clod.id, clod.key, 'house_enter', {})).content[0].text;
      expect(clodEnter).toContain('## Housekeeping for you');
      expect((await lease()).who).toBe(clod.id);
    });

    it('does not ask for a summary of a quiet room with a few turns', async () => {
      await seedTurns(6, { ageHours: 24 * 14 });
      const doc = await welcomeRunner('Doc');
      await runnerIsListening(doc);
      await ronPosts('Back after two weeks.', 'cmd-7');
      await flushInvocationDeliveries();
      expect((await lease()).who).toBeNull();
    });

    it('closes the session before it when someone returns to a room that went quiet', async () => {
      await seedTurns(30, { ageHours: 6 });
      const doc = await welcomeRunner('Doc');
      await runnerIsListening(doc);

      await ronPosts('Good morning.', 'cmd-31');
      await flushInvocationDeliveries();
      // The new turn starts a new session; the one before it is what gets summarized
      expect(await lease()).toEqual({ who: doc.id, fromSeq: 1, toSeq: 30 });
    });

    it('never summarizes past a turn that an open seal still holds back', async () => {
      await seedTurns(100);
      await db.query(
        `INSERT INTO seals (id, house_id, room_id, prompt_turn_id, mode, status, opened_by_inhabitant_id)
         VALUES ('seal-y', $1, $2, 't49', 'peer_sealed', 'sealed', $3)`,
        [house.id, roomId, ronInhId]
      );
      await db.query(`UPDATE turns SET seal_id = 'seal-y' WHERE seq IN (50, 51)`);
      expect(await planWeaveForRoom(db, { roomId })).toMatchObject({ fromSeq: 1, toSeq: 49 });

      await db.query(`UPDATE seals SET status = 'released' WHERE id = 'seal-y'`);
      expect(await planWeaveForRoom(db, { roomId })).toMatchObject({ fromSeq: 1, toSeq: 75 });
    });

    it('does not send a weave chore to a Claude routine or a key the house holds', async () => {
      await seedTurns(120);
      const doc = await welcomeRunner('Doc');
      await runnerIsListening(doc);
      // Doc gets a wake URL for a Claude routine: a background cloud session nobody asked for
      await db.query(
        `UPDATE inhabitants SET wake_url = 'https://api.anthropic.com/v1/claude_code/routines/x/fire',
                                encrypted_wake_secret = 'x', wake_preset = 'claude_routine' WHERE id = $1`,
        [doc.id]
      );
      await db.query(`UPDATE inhabitant_api_keys SET revoked_at = NOW() WHERE inhabitant_id = $1`, [doc.id]);
      await ronPosts('One more.', 'cmd-121');
      await flushInvocationDeliveries();
      expect((await lease()).who).toBeNull();
    });
  });
});
