import { beforeEach, describe, expect, it } from 'vitest';
import { getDb, resetDbForTests } from '../server/db/index.js';
import { createServerApp } from '../server/app.js';
import { flushInvocationDeliveries } from '../server/services/invocations.js';
import { callTool, createSessionClient, signIn } from './_helpers.js';
import { makeTextPdf } from './_pdf.js';

describe('Recall and files over MCP', () => {
  let app;
  let ron;
  let house;
  let roomId;
  let ronInhId;
  let db;
  let doc;
  let muse;

  async function welcomeRunner(name) {
    const res = await ron.req(`/api/houses/${house.id}/inhabitants/ai`, {
      method: 'POST',
      body: { name, hostKind: 'custom', doorType: 'agent_loop' },
    });
    const body = await res.json();
    return { id: body.inhabitant.id, key: body.apiKey };
  }

  /** Upload a file through the real presign, PUT, commit flow, then post it on a turn. */
  async function share({ fileName, mimeType, bytes, body = 'Here it is.', room = roomId, commandId }) {
    const presign = await (
      await ron.req(`/api/rooms/${room}/media/presign`, {
        method: 'POST',
        body: { fileName, mimeType, byteLength: bytes.byteLength },
      })
    ).json();
    const url = new URL(presign.uploadUrl);
    const put = await ron.req(url.pathname + url.search, { method: 'PUT', headers: { 'content-type': mimeType }, body: bytes });
    expect(put.status).toBe(200);
    const commit = await ron.req(`/api/rooms/${room}/media/${presign.attachmentId}/commit`, { method: 'POST' });
    expect(commit.status).toBe(200);
    await flushInvocationDeliveries();
    const posted = await (
      await ron.req(`/api/rooms/${room}/commands`, {
        method: 'POST',
        body: { commandId, type: 'turn.post', payload: { body, attachmentIds: [presign.attachmentId] } },
      })
    ).json();
    return { attachmentId: presign.attachmentId, turn: posted.turn };
  }

  async function ronPosts(body, commandId, room = roomId) {
    return (
      await ron.req(`/api/rooms/${room}/commands`, {
        method: 'POST',
        body: { commandId, type: 'turn.post', payload: { body } },
      })
    ).json();
  }

  /** A turn straight into the room, optionally under a seal, written by `authorId`. */
  async function seedTurn({ seq, authorId, body, sealId = null, room = roomId }) {
    await db.query(
      `INSERT INTO turns (id, seq, house_id, room_id, command_id, author_id, body, body_sha256, seal_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'sha', $8)`,
      [`seed-${room}-${seq}`, seq, house.id, room, `seed-cmd-${room}-${seq}`, authorId, body, sealId]
    );
    await db.query(`UPDATE rooms SET last_turn_seq = GREATEST(last_turn_seq, $1) WHERE id = $2`, [seq, room]);
  }

  beforeEach(async () => {
    await resetDbForTests();
    app = createServerApp();
    ron = createSessionClient(app);
    await signIn(ron, 'ron@example.com', 'Ron');
    house = (await (await ron.req('/api/houses', { method: 'POST', body: { name: 'The Now', slug: 'the-now' } })).json()).house;
    roomId = house.rooms[0].id;
    ronInhId = house.viewerInhabitantId;
    db = await getDb();
    doc = await welcomeRunner('Doc');
    muse = await welcomeRunner('Muse');
  });

  describe('opening a PDF', () => {
    it('reads it by page, remembers the text, and records what was opened', async () => {
      const { attachmentId } = await share({
        fileName: 'brief.pdf',
        mimeType: 'application/pdf',
        bytes: makeTextPdf(['Morphogenesis begins here', '', 'Third page: the field effect']),
        commandId: 'cmd-pdf',
      });

      // Extracted when it was committed, and kept on the file
      const { rows } = await db.query(`SELECT page_count, transcript_text FROM attachments WHERE id = $1`, [attachmentId]);
      expect(rows[0].page_count).toBe(3);
      expect(rows[0].transcript_text.split('\f')).toEqual(['Morphogenesis begins here', '', 'Third page: the field effect']);

      // house_read names the file so it can be asked for
      const read = await callTool(app, doc.id, doc.key, 'house_read', {});
      expect(read.content[0].text).toContain(`[attachment id="${attachmentId}" kind="pdf" name="brief.pdf"`);

      const opened = await callTool(app, doc.id, doc.key, 'house_read_attachment', { attachmentId });
      const text = opened.content[0].text;
      expect(text).toContain('## Page 1 of 3');
      expect(text).toContain('Morphogenesis begins here');
      expect(text).toContain('## Page 2 of 3\n_(no text on this page)_');
      expect(opened.structuredContent).toMatchObject({ totalPages: 3, fromPage: 1, toPage: 3, hasMore: false });

      const receipt = await db.query(`SELECT attachment_id, turn_ids FROM read_receipts WHERE id = $1`, [
        opened.structuredContent.readReceiptId,
      ]);
      expect(receipt.rows[0].attachment_id).toBe(attachmentId);
      expect(receipt.rows[0].turn_ids).toHaveLength(1);

      const lastPage = await callTool(app, doc.id, doc.key, 'house_read_attachment', { attachmentId, fromPage: 3 });
      expect(lastPage.content[0].text).toContain('Third page: the field effect');
      expect(lastPage.content[0].text).not.toContain('Morphogenesis begins here');
    });

    it('hands back a long PDF a few pages at a time', async () => {
      const pages = Array.from({ length: 20 }, (_, i) => `Page text ${i + 1}`);
      const { attachmentId } = await share({
        fileName: 'long.pdf',
        mimeType: 'application/pdf',
        bytes: makeTextPdf(pages),
        commandId: 'cmd-long',
      });
      const first = await callTool(app, doc.id, doc.key, 'house_read_attachment', { attachmentId });
      expect(first.structuredContent).toMatchObject({ fromPage: 1, toPage: 10, totalPages: 20, hasMore: true });
      expect(first.content[0].text).toContain('call again with fromPage 11');

      const capped = await callTool(app, doc.id, doc.key, 'house_read_attachment', { attachmentId, toPage: 20 });
      expect(capped.structuredContent).toMatchObject({ fromPage: 1, toPage: 15 });
    });

    it('says plainly when a PDF is a scan with no text', async () => {
      const { attachmentId } = await share({
        fileName: 'scan.pdf',
        mimeType: 'application/pdf',
        bytes: makeTextPdf(['', '']),
        commandId: 'cmd-scan',
      });
      const opened = await callTool(app, doc.id, doc.key, 'house_read_attachment', { attachmentId });
      expect(opened.content[0].text).toContain('0 extractable text characters');
      expect(opened.structuredContent.hasText).toBe(false);
    });
  });

  describe('opening other files', () => {
    it('returns an image as a picture without a public link', async () => {
      const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);
      const { attachmentId } = await share({ fileName: 'sedona.png', mimeType: 'image/png', bytes, commandId: 'cmd-img' });

      const opened = await callTool(app, doc.id, doc.key, 'house_read_attachment', { attachmentId });
      const image = opened.content.find((c) => c.type === 'image');
      expect(image.mimeType).toBe('image/png');
      expect(Buffer.from(image.data, 'base64')).toEqual(Buffer.from(bytes));
      expect(JSON.stringify(opened)).not.toMatch(/https?:\/\//);

      // Too big to send inline: told so, not truncated
      await db.query(`UPDATE attachments SET byte_length = $1 WHERE id = $2`, [6 * 1024 * 1024, attachmentId]);
      const big = await callTool(app, doc.id, doc.key, 'house_read_attachment', { attachmentId });
      expect(big.content[0].text).toContain('too large');
      expect(big.content.some((c) => c.type === 'image')).toBe(false);
    });

    it('returns a voice note as its transcript', async () => {
      const { attachmentId } = await share({
        fileName: 'walk.m4a',
        mimeType: 'audio/mp4',
        bytes: new Uint8Array(512).fill(7),
        commandId: 'cmd-voice',
      });
      const before = await callTool(app, doc.id, doc.key, 'house_read_attachment', { attachmentId });
      expect(before.content[0].text).toContain('no transcript yet');
      await db.query(`UPDATE attachments SET transcript_text = 'The wash was dry today.' WHERE id = $1`, [attachmentId]);
      const after = await callTool(app, doc.id, doc.key, 'house_read_attachment', { attachmentId });
      expect(after.content[0].text).toContain('The wash was dry today.');
    });

    it('does not tell a file that is sealed away, or in a private room, from one that does not exist', async () => {
      const { attachmentId } = await share({
        fileName: 'brief.pdf',
        mimeType: 'application/pdf',
        bytes: makeTextPdf(['Hidden until unveiled']),
        commandId: 'cmd-sealed-file',
      });
      // Make the turn carrying it Doc's own sealed reading
      await db.query(
        `INSERT INTO seals (id, house_id, room_id, prompt_turn_id, mode, status, opened_by_inhabitant_id)
         VALUES ('seal-f', $1, $2, 'nope', 'peer_sealed', 'sealed', $3)`,
        [house.id, roomId, ronInhId]
      );
      await db.query(`UPDATE turns SET author_id = $1, seal_id = 'seal-f' WHERE id = (SELECT turn_id FROM attachments WHERE id = $2)`, [
        doc.id,
        attachmentId,
      ]);
      await expect(callTool(app, muse.id, muse.key, 'house_read_attachment', { attachmentId })).rejects.toThrow('Attachment not found.');
      await expect(callTool(app, muse.id, muse.key, 'house_read_attachment', { attachmentId: 'att_nope' })).rejects.toThrow(
        'Attachment not found.'
      );
      // Its author reads it fine, and once it is unveiled so does everyone
      await callTool(app, doc.id, doc.key, 'house_read_attachment', { attachmentId });
      await db.query(`UPDATE seals SET status = 'released' WHERE id = 'seal-f'`);
      await callTool(app, muse.id, muse.key, 'house_read_attachment', { attachmentId });

      const journal = (
        await (await ron.req(`/api/houses/${house.id}/rooms`, { method: 'POST', body: { name: 'Journal', kind: 'private' } })).json()
      ).room;
      const secret = await share({
        fileName: 'diary.pdf',
        mimeType: 'application/pdf',
        bytes: makeTextPdf(['Private words']),
        room: journal.id,
        commandId: 'cmd-diary',
      });
      await expect(callTool(app, muse.id, muse.key, 'house_read_attachment', { attachmentId: secret.attachmentId })).rejects.toThrow(
        'Attachment not found.'
      );
    });
  });

  describe('searching what the house has said', () => {
    it('finds episodes, turns, voice notes and PDFs, each with the call that reads it', async () => {
      await ronPosts('We talked about morphogenesis on the walk.', 'cmd-1');
      await callTool(app, doc.id, doc.key, 'house_propose_weave', {
        episodeTitle: 'Apache Wash walk',
        fromTurnSeq: 1,
        toTurnSeq: 1,
        keyMovements: 'A long quiet walk toward the vortex.',
      });
      const voice = await share({ fileName: 'walk.m4a', mimeType: 'audio/mp4', bytes: new Uint8Array(256).fill(1), commandId: 'cmd-v' });
      await db.query(`UPDATE attachments SET transcript_text = 'The Apache Wash was dry today.' WHERE id = $1`, [voice.attachmentId]);
      const pdf = await share({
        fileName: 'brief.pdf',
        mimeType: 'application/pdf',
        bytes: makeTextPdf(['Morphogenesis begins here']),
        commandId: 'cmd-p',
      });

      const byWalk = await callTool(app, muse.id, muse.key, 'house_search', { query: 'apache wash' });
      expect(byWalk.structuredContent.episodes.map((e) => e.title)).toEqual(['Apache Wash walk']);
      expect(byWalk.structuredContent.attachments.map((a) => a.id)).toEqual([voice.attachmentId]);
      expect(byWalk.content[0].text).toContain('→ house_read roomSlug="common-room" fromSeq=1 toSeq=1');
      expect(byWalk.content[0].text).toContain(`→ house_read_attachment attachmentId="${voice.attachmentId}"`);
      expect(byWalk.content[0].text).toMatch(/\*\*Apache\*\* \*\*Wash\*\*|\*\*Apache Wash\*\*/);

      const byWord = await callTool(app, muse.id, muse.key, 'house_search', { query: 'morphogenesis' });
      expect(byWord.structuredContent.turns).toHaveLength(1);
      expect(byWord.structuredContent.turns[0]).toMatchObject({ seq: 1, roomSlug: 'common-room', authorName: 'Ron' });
      expect(byWord.structuredContent.attachments.map((a) => a.id)).toEqual([pdf.attachmentId]);

      const none = await callTool(app, muse.id, muse.key, 'house_search', { query: 'zeppelin' });
      expect(none.content[0].text).toContain('No matches for "zeppelin"');
    });

    it('finds a fragment or a language written without spaces', async () => {
      await ronPosts('Reading DeepSeek深度学习 notes tonight.', 'cmd-cjk');
      const hit = await callTool(app, muse.id, muse.key, 'house_search', { query: '深度学习' });
      expect(hit.structuredContent.turns).toHaveLength(1);
      expect(hit.structuredContent.turns[0].excerpt).toContain('深度学习');
      // A wildcard typed in a search box is just text
      expect((await callTool(app, muse.id, muse.key, 'house_search', { query: '100%' })).structuredContent.turns).toHaveLength(0);
    });

    it('keeps a sealed reading out of the results until it is unveiled', async () => {
      await db.query(
        `INSERT INTO seals (id, house_id, room_id, prompt_turn_id, mode, status, opened_by_inhabitant_id)
         VALUES ('seal-s', $1, $2, 'seed-prompt', 'peer_sealed', 'sealed', $3)`,
        [house.id, roomId, ronInhId]
      );
      await seedTurn({ seq: 1, authorId: doc.id, body: 'My independent reading is about the opal.', sealId: 'seal-s' });
      await db.query(`UPDATE turns SET created_at = created_at WHERE id = 'seed-prompt'`);

      expect((await callTool(app, muse.id, muse.key, 'house_search', { query: 'opal' })).structuredContent.turns).toHaveLength(0);
      expect((await callTool(app, doc.id, doc.key, 'house_search', { query: 'opal' })).structuredContent.turns).toHaveLength(1);

      await db.query(`UPDATE seals SET status = 'released' WHERE id = 'seal-s'`);
      expect((await callTool(app, muse.id, muse.key, 'house_search', { query: 'opal' })).structuredContent.turns).toHaveLength(1);
    });

    it('stays out of private rooms and honors a room filter', async () => {
      const journal = (
        await (await ron.req(`/api/houses/${house.id}/rooms`, { method: 'POST', body: { name: 'Journal', kind: 'private' } })).json()
      ).room;
      const walks = (
        await (await ron.req(`/api/houses/${house.id}/rooms`, { method: 'POST', body: { name: 'Walks', kind: 'project' } })).json()
      ).room;
      await ronPosts('A private thought about cacti.', 'cmd-priv', journal.id);
      await ronPosts('A shared thought about cacti.', 'cmd-pub', roomId);
      await ronPosts('Another cacti note, in walks.', 'cmd-walk', walks.id);

      const ai = await callTool(app, muse.id, muse.key, 'house_search', { query: 'cacti' });
      expect(ai.structuredContent.turns.map((t) => t.roomSlug).sort()).toEqual(['common-room', 'walks']);
      const filtered = await callTool(app, muse.id, muse.key, 'house_search', { query: 'cacti', roomSlug: 'walks' });
      expect(filtered.structuredContent.turns.map((t) => t.roomSlug)).toEqual(['walks']);

      // Ron owns the journal, so over REST he finds it too
      const rest = await (await ron.req(`/api/houses/${house.id}/search?q=cacti`)).json();
      expect(rest.turns.map((t) => t.roomSlug).sort()).toEqual(['common-room', 'journal', 'walks']);
    });

    it('answers over REST, and refuses a stranger or a one-letter search', async () => {
      await ronPosts('Something memorable here.', 'cmd-m');
      expect((await ron.req(`/api/houses/${house.id}/search?q=memorable`)).status).toBe(200);
      expect((await ron.req(`/api/houses/${house.id}/search?q=m`)).status).toBe(400);

      const stranger = createSessionClient(app);
      await signIn(stranger, 'eve@example.com', 'Eve');
      expect((await stranger.req(`/api/houses/${house.id}/search?q=memorable`)).status).toBe(403);
    });
  });
});
