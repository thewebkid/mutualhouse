import { beforeEach, describe, expect, it } from 'vitest';
import { getDb, resetDbForTests } from '../server/db/index.js';
import { createServerApp } from '../server/app.js';
import { flushInvocationDeliveries } from '../server/services/invocations.js';
import fs from 'node:fs';
import { restoreRewrittenRequest } from '../server/vercel-rewrite.js';
import { ATTACHMENT_META_COLUMNS, getLocalR2Path, mintSignedReadUrl } from '../server/services/media-and-calls.js';
import { ORIGIN, callTool, createSessionClient, signIn } from './_helpers.js';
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
    // The browser PUTs with the type the server signed, which is not always the one it reported
    const put = await ron.req(url.pathname + url.search, {
      method: 'PUT',
      headers: { 'content-type': url.searchParams.get('type') ?? mimeType },
      body: bytes,
    });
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
      expect(opened.structuredContent.textContent).toContain('Morphogenesis begins here');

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
      expect(after.structuredContent.textContent).toContain('The wash was dry today.');
    });

    describe('studio documents', () => {
      const WORD = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
      const SHEET = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
      const SLIDES = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
      const utf8 = (text) => new TextEncoder().encode(text);

      async function presignRaw(body, room = roomId) {
        return ron.req(`/api/rooms/${room}/media/presign`, { method: 'POST', body });
      }

      /** An attachment's committed row, plus a signed read URL minted the way the timeline does. */
      async function signedRead(attachmentId, { download = false, ttl = 900 } = {}) {
        const { rows } = await db.query(`SELECT ${ATTACHMENT_META_COLUMNS} FROM attachments WHERE id = $1`, [attachmentId]);
        return mintSignedReadUrl(ORIGIN, rows[0], ttl, { download });
      }

      async function read(attachmentId, reader = doc) {
        return callTool(app, reader.id, reader.key, 'house_read_attachment', { attachmentId });
      }

      /**
       * Make the turn carrying an attachment Doc's own blind reading, which hides it from everyone
       * else (a peer_sealed reading hides only from other AIs; humans may inspect those).
       */
      async function sealAway(attachmentId, sealId = 'seal-s') {
        await db.query(
          `INSERT INTO seals (id, house_id, room_id, prompt_turn_id, mode, status, opened_by_inhabitant_id)
           VALUES ($1, $2, $3, 'nope', 'blind_simultaneous', 'sealed', $4)`,
          [sealId, house.id, roomId, ronInhId]
        );
        await db.query(
          `UPDATE turns SET author_id = $1, seal_id = $2 WHERE id = (SELECT turn_id FROM attachments WHERE id = $3)`,
          [doc.id, sealId, attachmentId]
        );
      }

      describe('what a room will carry', () => {
        it('refuses code, config, video and programs with a 400, whatever the browser says they are', async () => {
          for (const bad of [
            { fileName: 'clip.mp4', mimeType: 'video/mp4' },
            { fileName: 'movie.mov', mimeType: 'video/quicktime' },
            { fileName: 'app.js', mimeType: 'text/javascript' },
            { fileName: 'app.js', mimeType: 'text/plain' }, // some platforms call source text/plain
            { fileName: 'config.json', mimeType: 'application/json' },
            { fileName: 'config.yaml', mimeType: 'text/plain' },
            { fileName: 'setup.exe', mimeType: 'application/octet-stream' },
            { fileName: 'run.sh', mimeType: '' },
          ]) {
            const res = await presignRaw({ ...bad, byteLength: 128 });
            expect(res.status, `${bad.fileName} (${bad.mimeType})`).toBe(400);
            expect((await res.json()).error).toContain('not attachable');
          }
        });

        it('lets the extension decide, so a blank or generic type still lands as the right kind', async () => {
          const cases = [
            ['notes.md', '', 'text/markdown', 'markdown'],
            ['notes.md', 'application/octet-stream', 'text/markdown', 'markdown'],
            ['readings.tsv', '', 'text/tab-separated-values', 'csv'],
            // Windows with Excel installed reports a .csv as an Excel file
            ['ledger.csv', 'application/vnd.ms-excel', 'text/csv', 'csv'],
            ['schedule.docx', '', WORD, 'file'],
          ];
          for (const [fileName, mimeType, expectedMime, expectedKind] of cases) {
            const res = await presignRaw({ fileName, mimeType, byteLength: 64 });
            expect(res.status, fileName).toBe(200);
            const body = await res.json();
            expect(new URL(body.uploadUrl).searchParams.get('type')).toBe(expectedMime);
            const { rows } = await db.query(`SELECT kind, mime_type FROM attachments WHERE id = $1`, [body.attachmentId]);
            expect(rows[0], fileName).toEqual({ kind: expectedKind, mime_type: expectedMime });
          }
        });

        it('does not let a claimed type outrank the filename: a .txt called text/html is plain text', async () => {
          const html = await (await presignRaw({ fileName: 'sneaky.txt', mimeType: 'text/html', byteLength: 32 })).json();
          const svg = await (await presignRaw({ fileName: 'sneaky.png', mimeType: 'image/svg+xml', byteLength: 32 })).json();
          const rows = (
            await db.query(`SELECT id, kind, mime_type FROM attachments WHERE id = ANY($1::text[])`, [[html.attachmentId, svg.attachmentId]])
          ).rows;
          const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
          expect(byId[html.attachmentId]).toMatchObject({ kind: 'text', mime_type: 'text/plain' });
          expect(byId[svg.attachmentId]).toMatchObject({ kind: 'image', mime_type: 'image/png' });
        });

        it('still takes a browser-recorded voice note, including a .webm or .mp4 that says it is audio', async () => {
          for (const [fileName, mimeType] of [
            ['walk-note-1.webm', 'audio/webm;codecs=opus'],
            ['walk-note-2.m4a', 'audio/mp4'],
            ['walk-note-3.mp4', 'audio/mp4'],
          ]) {
            const res = await presignRaw({ fileName, mimeType, byteLength: 64, durationMs: 1200 });
            expect(res.status, fileName).toBe(200);
            const { attachmentId } = await res.json();
            const { rows } = await db.query(`SELECT kind FROM attachments WHERE id = $1`, [attachmentId]);
            expect(rows[0].kind).toBe('audio');
          }
        });

        it('keeps uploads under the Vercel function body limit when there is no R2', async () => {
          const before = process.env.VERCEL;
          process.env.VERCEL = '1';
          try {
            const big = await presignRaw({ fileName: 'big.pdf', mimeType: 'application/pdf', byteLength: 5 * 1024 * 1024 });
            expect(big.status).toBe(400);
            expect((await big.json()).error).toContain('4 MB');
            const small = await presignRaw({ fileName: 'small.pdf', mimeType: 'application/pdf', byteLength: 3 * 1024 * 1024 });
            expect(small.status).toBe(200);
          } finally {
            if (before === undefined) delete process.env.VERCEL;
            else process.env.VERCEL = before;
          }
        });
      });

      describe('storage without R2', () => {
        it('keeps the bytes in the database, and a snapshot of the house never carries them', async () => {
          const bytes = utf8('# Kept in Postgres');
          const { attachmentId } = await share({ fileName: 'kept.md', mimeType: 'text/markdown', bytes, commandId: 'cmd-kept' });
          const { rows } = await db.query(`SELECT octet_length(inline_bytes) AS len FROM attachments WHERE id = $1`, [attachmentId]);
          expect(Number(rows[0].len)).toBe(bytes.byteLength);

          expect(ATTACHMENT_META_COLUMNS).not.toContain('inline_bytes');
          const snapshot = await (await ron.req(`/api/houses/${house.slug}`)).json();
          expect(JSON.stringify(snapshot)).not.toContain('inline_bytes');
          expect(JSON.stringify(snapshot)).toContain(attachmentId);
        });

        it('serves the file with the disk mirror gone, as a serverless host would', async () => {
          const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 9, 9, 9, 9]);
          const { attachmentId } = await share({ fileName: 'ephemeral.png', mimeType: 'image/png', bytes, commandId: 'cmd-eph' });
          const { rows } = await db.query(`SELECT r2_key FROM attachments WHERE id = $1`, [attachmentId]);
          fs.rmSync(getLocalR2Path(rows[0].r2_key), { force: true });

          // the signed GET route, AI image reading (MCP), and the house export all read the database
          const res = await app.fetch(new Request(await signedRead(attachmentId)));
          expect(res.status).toBe(200);
          expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes);

          const opened = await read(attachmentId);
          expect(Buffer.from(opened.content.find((c) => c.type === 'image').data, 'base64')).toEqual(Buffer.from(bytes));
        });

        it('survives the Vercel rewrite: the storage key rides in the query, so PUT and GET never 404', async () => {
          const bytes = utf8('# Through the rewrite');
          const presign = await (
            await presignRaw({ fileName: 'Mutual House -- A Working Brief v0.1.md', mimeType: 'text/markdown', byteLength: bytes.byteLength })
          ).json();
          const signed = new URL(presign.uploadUrl);

          // /api/local-r2?key=... becomes /api/index?__mh_path=/api/local-r2&key=... on Vercel
          const rewritten = new URL(`${ORIGIN}/api/index`);
          rewritten.searchParams.set('__mh_path', signed.pathname);
          for (const [k, v] of signed.searchParams) rewritten.searchParams.set(k, v);

          const put = await app.fetch(
            restoreRewrittenRequest(
              new Request(rewritten, { method: 'PUT', headers: { 'content-type': signed.searchParams.get('type') }, body: bytes })
            )
          );
          expect(put.status).toBe(200);

          const commit = await ron.req(`/api/rooms/${roomId}/media/${presign.attachmentId}/commit`, { method: 'POST' });
          expect(commit.status).toBe(200);

          const readUrl = new URL(await signedRead(presign.attachmentId));
          const readRewritten = new URL(`${ORIGIN}/api/index`);
          readRewritten.searchParams.set('__mh_path', readUrl.pathname);
          for (const [k, v] of readUrl.searchParams) readRewritten.searchParams.set(k, v);
          const get = await app.fetch(restoreRewrittenRequest(new Request(readRewritten)));
          expect(get.status).toBe(200);
          expect(new Uint8Array(await get.arrayBuffer())).toEqual(bytes);
        });

        it('still answers a link minted before the key moved into the query string', async () => {
          const { attachmentId } = await share({ fileName: 'old.md', mimeType: 'text/markdown', bytes: utf8('old link'), commandId: 'cmd-old' });
          const url = new URL(await signedRead(attachmentId));
          const key = url.searchParams.get('key');
          url.searchParams.delete('key');
          const legacy = `${ORIGIN}/api/local-r2/${encodeURIComponent(key)}${url.search}`;
          const res = await app.fetch(new Request(legacy));
          expect(res.status).toBe(200);
          expect(await res.text()).toBe('old link');
        });

        it('refuses a replayed PUT that would swap the bytes of a posted file', async () => {
          const bytes = utf8('original words');
          const presign = await (
            await presignRaw({ fileName: 'once.md', mimeType: 'text/markdown', byteLength: bytes.byteLength })
          ).json();
          const url = new URL(presign.uploadUrl);
          const put = (body) =>
            ron.req(url.pathname + url.search, { method: 'PUT', headers: { 'content-type': 'text/markdown' }, body });
          expect((await put(bytes)).status).toBe(200);
          await ron.req(`/api/rooms/${roomId}/media/${presign.attachmentId}/commit`, { method: 'POST' });

          const replay = await put(utf8('replaced words')); // same length, same type, still-valid signature
          expect(replay.status).toBe(409);
          const { rows } = await db.query(`SELECT inline_bytes FROM attachments WHERE id = $1`, [presign.attachmentId]);
          expect(Buffer.from(rows[0].inline_bytes).toString('utf8')).toBe('original words');
        });

        it('stores and serves an avatar through the database too', async () => {
          const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 5, 5, 5, 5]);
          const presign = await (
            await ron.req(`/api/inhabitants/${ronInhId}/avatar/presign`, {
              method: 'POST',
              body: { mimeType: 'image/png', byteLength: png.byteLength },
            })
          ).json();
          const url = new URL(presign.uploadUrl);
          const put = await ron.req(url.pathname + url.search, { method: 'PUT', headers: { 'content-type': 'image/png' }, body: png });
          expect(put.status).toBe(200);
          const commit = await (
            await ron.req(`/api/inhabitants/${ronInhId}/avatar/commit`, { method: 'POST', body: { r2Key: presign.r2Key } })
          ).json();
          expect(commit.inhabitant.avatarUrl).toContain('/api/local-r2');

          const res = await app.fetch(new Request(commit.inhabitant.avatarUrl));
          expect(res.status).toBe(200);
          expect(res.headers.get('content-type')).toBe('image/png');
          expect(new Uint8Array(await res.arrayBuffer())).toEqual(png);
        });
      });

      describe('signed reads', () => {
        it('serves HTML and SVG only as inert attachments', async () => {
          const html = await share({
            fileName: 'page.html',
            mimeType: 'text/html',
            bytes: utf8('<html><body><script>alert(1)</script></body></html>'),
            commandId: 'cmd-html-dl',
          });
          const svg = await share({
            fileName: 'diagram.svg',
            mimeType: 'image/svg+xml',
            bytes: utf8('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
            commandId: 'cmd-svg-dl',
          });
          for (const [{ attachmentId }, type, name] of [
            [html, 'text/html', 'page.html'],
            [svg, 'image/svg+xml', 'diagram.svg'],
          ]) {
            const res = await app.fetch(new Request(await signedRead(attachmentId)));
            expect(res.status).toBe(200);
            expect(res.headers.get('content-type')).toBe(type);
            expect(res.headers.get('content-disposition')).toMatch(new RegExp(`^attachment; filename="${name}"`));
            expect(res.headers.get('x-content-type-options')).toBe('nosniff');
            expect(res.headers.get('content-security-policy')).toContain('sandbox');
          }
        });

        it('serves a mislabelled upload as the harmless thing its name says it is', async () => {
          // sneaky.txt claimed text/html; the server stored text/plain, and that is what comes back
          const { attachmentId } = await share({
            fileName: 'sneaky.txt',
            mimeType: 'text/html',
            bytes: utf8('<script>alert(1)</script>'),
            commandId: 'cmd-sneaky',
          });
          const res = await app.fetch(new Request(await signedRead(attachmentId)));
          expect(res.headers.get('content-type')).toBe('text/plain');
          expect(res.headers.get('x-content-type-options')).toBe('nosniff');
        });

        it('adds a download disposition only on request, and refuses a tampered or expired link', async () => {
          const { attachmentId } = await share({
            fileName: 'brief.pdf',
            mimeType: 'application/pdf',
            bytes: makeTextPdf(['Inline by default']),
            commandId: 'cmd-dl',
          });
          const inline = await app.fetch(new Request(await signedRead(attachmentId)));
          expect(inline.status).toBe(200);
          expect(inline.headers.get('content-disposition')).toBeNull();
          expect(inline.headers.get('content-type')).toBe('application/pdf');

          const download = await app.fetch(new Request(await signedRead(attachmentId, { download: true })));
          expect(download.headers.get('content-disposition')).toMatch(/^attachment; filename="brief.pdf"/);

          const tampered = new URL(await signedRead(attachmentId));
          tampered.searchParams.set('key', `${tampered.searchParams.get('key')}x`);
          expect((await app.fetch(new Request(tampered))).status).toBe(403);

          const expired = await signedRead(attachmentId, { ttl: -10 });
          expect((await app.fetch(new Request(expired))).status).toBe(403);
        });

        it('gives a filename with quotes, newlines or non-ASCII letters a safe header', async () => {
          const { attachmentId } = await share({
            fileName: 'Résumé "final".md',
            mimeType: 'text/markdown',
            bytes: utf8('words'),
            commandId: 'cmd-name',
          });
          // the stored name is sanitised on the way in; force a hostile one to prove the header holds
          await db.query(`UPDATE attachments SET file_name = $1 WHERE id = $2`, ['a"b\r\nSet-Cookie: x=1é.md', attachmentId]);
          const res = await app.fetch(new Request(await signedRead(attachmentId, { download: true })));
          const header = res.headers.get('content-disposition');
          expect(header).not.toMatch(/[\r\n]/);
          expect(header).toMatch(/^attachment; filename="abSet-Cookie: x=1_\.md"; filename\*=UTF-8''/);
          expect(res.headers.get('set-cookie')).toBeNull();
        });
      });

      describe('the file link', () => {
        it('answers a viewer with a fresh signed URL, and with a download disposition when asked', async () => {
          const { attachmentId } = await share({
            fileName: 'brief.pdf',
            mimeType: 'application/pdf',
            bytes: makeTextPdf(['Linked']),
            commandId: 'cmd-file',
          });
          const base = `/api/rooms/${roomId}/attachments/${attachmentId}/file`;

          const open = await ron.req(base);
          expect(open.status).toBe(302);
          const openUrl = new URL(open.headers.get('location'));
          expect(openUrl.pathname).toBe('/api/local-r2');
          expect(openUrl.searchParams.get('download')).toBeNull();
          expect((await app.fetch(new Request(openUrl))).headers.get('content-disposition')).toBeNull();

          const dl = await ron.req(`${base}?download=1`);
          expect(dl.status).toBe(302);
          const followed = await app.fetch(new Request(dl.headers.get('location')));
          expect(followed.status).toBe(200);
          expect(followed.headers.get('content-disposition')).toMatch(/^attachment; filename="brief.pdf"/);
        });

        it('turns away a stranger, and a file sealed away from the viewer looks like one that does not exist', async () => {
          const { attachmentId } = await share({
            fileName: 'sealed.pdf',
            mimeType: 'application/pdf',
            bytes: makeTextPdf(['Not yet']),
            commandId: 'cmd-file-sealed',
          });
          const base = `/api/rooms/${roomId}/attachments/${attachmentId}/file`;
          const stranger = createSessionClient(app);
          await signIn(stranger, 'eve@example.com', 'Eve');
          expect((await stranger.req(base)).status).toBe(403);
          expect((await ron.req(base)).status).toBe(302);

          await sealAway(attachmentId);
          expect((await ron.req(base)).status).toBe(404);
          expect((await ron.req(`/api/rooms/${roomId}/attachments/att_nope/file`)).status).toBe(404);
        });
      });

      describe('reading them (AI and previews)', () => {
        it('reads markdown, csv, html and docx as their text, searchable afterwards', async () => {
          const md = await share({ fileName: 'overview.md', mimeType: 'text/markdown', bytes: utf8('# Distilled Overview\n\nThe practice begins here.'), commandId: 'cmd-md' });
          const mdRead = await read(md.attachmentId);
          expect(mdRead.content[0].text).toContain('Distilled Overview');
          expect(mdRead.structuredContent.hasText).toBe(true);
          expect(mdRead.structuredContent.textContent).toContain('The practice begins here.');

          const csv = await share({ fileName: 'ledger.csv', mimeType: 'text/csv', bytes: utf8('item,cost\nkiln,1200'), commandId: 'cmd-csv' });
          expect((await read(csv.attachmentId)).content[0].text).toContain('kiln,1200');

          const html = await share({
            fileName: 'report.html',
            mimeType: 'text/html',
            bytes: utf8('<html><body><h1>Field Report</h1><p>Observations here.</p><script>alert(1)</script></body></html>'),
            commandId: 'cmd-html',
          });
          const htmlText = (await read(html.attachmentId)).content[0].text;
          expect(htmlText).toContain('Field Report');
          expect(htmlText).not.toContain('<script>');

          const { zipSync } = await import('fflate');
          const docx = await share({
            fileName: 'schedule.docx',
            mimeType: WORD,
            bytes: zipSync({ 'word/document.xml': utf8('<w:document><w:body><w:p><w:r><w:t>The kiln schedule holds.</w:t></w:r></w:p></w:body></w:document>') }),
            commandId: 'cmd-docx',
          });
          expect((await read(docx.attachmentId)).content[0].text).toContain('The kiln schedule holds.');

          const found = await callTool(app, muse.id, muse.key, 'house_search', { query: 'kiln' });
          expect(found.structuredContent.attachments.length).toBeGreaterThanOrEqual(2);
        });

        it('keeps the words of a Word file whole and its paragraphs apart', async () => {
          const { zipSync } = await import('fflate');
          const xml =
            '<w:document><w:body>' +
            '<w:p><w:r><w:t>Hel</w:t></w:r><w:r><w:t xml:space="preserve">lo kiln &amp;amp; clay</w:t></w:r></w:p>' +
            '<w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs></w:pPr><w:r><w:t>Second</w:t></w:r></w:p>' +
            '<w:p><w:del><w:r><w:delText>struck out</w:delText></w:r></w:del><w:r><w:t>Third</w:t></w:r></w:p>' +
            '</w:body></w:document>';
          const { attachmentId } = await share({
            fileName: 'draft.docx',
            mimeType: WORD,
            bytes: zipSync({ 'word/document.xml': utf8(xml) }),
            commandId: 'cmd-docx-para',
          });
          const text = (await read(attachmentId)).content[0].text;
          expect(text).toContain('Hello kiln &amp; clay\nSecond\nThird');
          expect(text).not.toContain('struck out');
        });

        it('reads a deck slide by slide in order, and a workbook one string per line', async () => {
          const { zipSync } = await import('fflate');
          const slide = (words) => utf8(`<p:sld><a:p><a:r><a:t>${words}</a:t></a:r></a:p></p:sld>`);
          const deck = await share({
            fileName: 'deck.pptx',
            mimeType: SLIDES,
            bytes: zipSync({
              'ppt/slides/slide10.xml': slide('tenth'),
              'ppt/slides/slide2.xml': slide('second'),
              'ppt/slides/slide1.xml': slide('first'),
            }),
            commandId: 'cmd-pptx',
          });
          const deckText = (await read(deck.attachmentId)).content[0].text;
          expect(deckText).toContain('## Slide 1\nfirst');
          expect(deckText.indexOf('## Slide 2')).toBeLessThan(deckText.indexOf('## Slide 10'));

          const sheet = await share({
            fileName: 'book.xlsx',
            mimeType: SHEET,
            bytes: zipSync({
              'xl/sharedStrings.xml': utf8('<sst><si><t>alpha</t></si><si><t>beta</t></si></sst>'),
              'xl/media/unrelated.bin': new Uint8Array(1024),
            }),
            commandId: 'cmd-xlsx',
          });
          expect((await read(sheet.attachmentId)).content[0].text).toContain('alpha\nbeta');
        });

        it('reads UTF-16 text and a byte-order mark without choking on the NUL bytes', async () => {
          const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('item\tcost\nkiln\t1200', 'utf16le')]);
          const sheet = await share({ fileName: 'excel-unicode.csv', mimeType: 'text/csv', bytes: new Uint8Array(utf16), commandId: 'cmd-utf16' });
          expect((await read(sheet.attachmentId)).content[0].text).toContain('kiln\t1200');

          const bom = await share({
            fileName: 'bom.txt',
            mimeType: 'text/plain',
            bytes: new Uint8Array(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('plain words')])),
            commandId: 'cmd-bom',
          });
          const bomText = (await read(bom.attachmentId)).content[0].text;
          expect(bomText).toContain('plain words');
          expect(bomText).not.toContain('\uFEFF');

          // A binary file with a text name stores something (no NULs) instead of failing the commit
          const junk = await share({ fileName: 'junk.txt', mimeType: 'text/plain', bytes: new Uint8Array([0, 1, 2, 0, 65, 66, 0]), commandId: 'cmd-junk' });
          const { rows } = await db.query(`SELECT transcript_text FROM attachments WHERE id = $1`, [junk.attachmentId]);
          expect(rows[0].transcript_text).not.toContain('\u0000');
        });

        it('tells the preview it is looking at the start of a long file, and still returns a PDF\'s text the first time', async () => {
          const long = await share({
            fileName: 'long.csv',
            mimeType: 'text/csv',
            bytes: utf8(`word\n${'lorem ipsum dolor sit amet\n'.repeat(12000)}`),
            commandId: 'cmd-long',
          });
          const longBody = await (await ron.req(`/api/rooms/${roomId}/attachments/${long.attachmentId}/content`)).json();
          expect(longBody.truncated).toBe(true);
          expect(longBody.textContent.length).toBeLessThan(260 * 1024);

          const short = await share({ fileName: 'short.md', mimeType: 'text/markdown', bytes: utf8('short'), commandId: 'cmd-short' });
          expect((await (await ron.req(`/api/rooms/${roomId}/attachments/${short.attachmentId}/content`)).json()).truncated).toBe(false);

          // committed but never opened: extraction happens on this very call, and its text comes back
          const pdf = await share({ fileName: 'fresh.pdf', mimeType: 'application/pdf', bytes: makeTextPdf(['Fresh text']), commandId: 'cmd-fresh' });
          await db.query(`UPDATE attachments SET transcript_text = NULL, page_count = NULL WHERE id = $1`, [pdf.attachmentId]);
          const pdfBody = await (await ron.req(`/api/rooms/${roomId}/attachments/${pdf.attachmentId}/content`)).json();
          expect(pdfBody.textContent).toContain('Fresh text');
          expect(pdfBody.pageCount).toBe(1);
        });

        it('serves the preview to the room, not to a stranger, and not for a file sealed away from the viewer', async () => {
          const { attachmentId } = await share({ fileName: 'brief.md', mimeType: 'text/markdown', bytes: utf8('# Brief\n\nSome words.'), commandId: 'cmd-content' });
          const path = `/api/rooms/${roomId}/attachments/${attachmentId}/content`;
          const res = await ron.req(path);
          expect(res.status).toBe(200);
          const body = await res.json();
          expect(body).toMatchObject({ fileName: 'brief.md', kind: 'markdown', mimeType: 'text/markdown' });
          expect(body.textContent).toContain('# Brief');

          const stranger = createSessionClient(app);
          await signIn(stranger, 'eve@example.com', 'Eve');
          expect((await stranger.req(path)).status).toBe(403);

          await sealAway(attachmentId);
          expect((await ron.req(path)).status).toBe(404);
          await db.query(`UPDATE seals SET status = 'released' WHERE id = 'seal-s'`);
          expect((await ron.req(path)).status).toBe(200);
        });

        it('returns raw markup for an HTML preview so the client can sandbox it', async () => {
          const { attachmentId } = await share({ fileName: 'page.html', mimeType: 'text/html', bytes: utf8('<html><body><p>hi</p></body></html>'), commandId: 'cmd-html-raw' });
          const body = await (await ron.req(`/api/rooms/${roomId}/attachments/${attachmentId}/content`)).json();
          expect(body).toMatchObject({ mimeType: 'text/html', isRawMarkup: true });
          expect(body.textContent).toContain('<p>hi</p>');
        });
      });

      describe('taking back a file that was never posted', () => {
        async function upload(fileName, mimeType, bytes) {
          const presign = await (await presignRaw({ fileName, mimeType, byteLength: bytes.byteLength })).json();
          const url = new URL(presign.uploadUrl);
          await ron.req(url.pathname + url.search, { method: 'PUT', headers: { 'content-type': mimeType }, body: bytes });
          await ron.req(`/api/rooms/${roomId}/media/${presign.attachmentId}/commit`, { method: 'POST' });
          return presign.attachmentId;
        }

        it('deletes an unposted upload and its bytes, but never a posted one', async () => {
          const unposted = await upload('draft.md', 'text/markdown', utf8('never sent'));
          const del = await ron.req(`/api/rooms/${roomId}/media/${unposted}`, { method: 'DELETE' });
          expect(del.status).toBe(200);
          const gone = await db.query(`SELECT 1 FROM attachments WHERE id = $1`, [unposted]);
          expect(gone.rows).toHaveLength(0);
          expect((await ron.req(`/api/rooms/${roomId}/media/${unposted}`, { method: 'DELETE' })).status).toBe(404);

          const { attachmentId: posted } = await share({ fileName: 'sent.md', mimeType: 'text/markdown', bytes: utf8('sent'), commandId: 'cmd-posted' });
          expect((await ron.req(`/api/rooms/${roomId}/media/${posted}`, { method: 'DELETE' })).status).toBe(404);
          expect((await db.query(`SELECT 1 FROM attachments WHERE id = $1`, [posted])).rows).toHaveLength(1);
        });

        it('lets only the uploader take it back', async () => {
          const mine = await upload('mine.md', 'text/markdown', utf8('mine'));
          const stranger = createSessionClient(app);
          await signIn(stranger, 'eve@example.com', 'Eve');
          expect((await stranger.req(`/api/rooms/${roomId}/media/${mine}`, { method: 'DELETE' })).status).toBe(403);
          expect((await db.query(`SELECT 1 FROM attachments WHERE id = $1`, [mine])).rows).toHaveLength(1);
        });
      });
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

    describe('by time: "what was said Sept 4 around 6pm?"', () => {
      /** Turns on three September days, written by Ron, at known UTC times. */
      async function seedSeptember() {
        const at = {
          1: '2026-09-03T23:40:00Z',
          2: '2026-09-04T17:55:00Z',
          3: '2026-09-04T18:04:00Z',
          4: '2026-09-04T18:20:00Z',
          5: '2026-09-04T21:00:00Z',
          6: '2026-09-05T09:00:00Z',
        };
        const words = {
          1: 'Late on the third we mentioned the kiln.',
          2: 'Before six we were still on the kiln schedule.',
          3: 'At six: the glaze test failed, the kiln ran hot.',
          4: 'A little later, nothing about firing at all.',
          5: 'Evening, a note about the garden gate.',
          6: 'Next morning the kiln was cold.',
        };
        for (const seq of [1, 2, 3, 4, 5, 6]) {
          await seedTurn({ seq, authorId: ronInhId, body: words[seq] });
          await db.query(`UPDATE turns SET created_at = $1 WHERE room_id = $2 AND seq = $3`, [at[seq], roomId, seq]);
        }
      }

      it('lists what was said in a window with no words at all, oldest first', async () => {
        await seedSeptember();
        const found = await callTool(app, muse.id, muse.key, 'house_search', {
          from: '2026-09-04T17:30:00Z',
          to: '2026-09-04T18:30:00Z',
        });
        expect(found.structuredContent.turns.map((t) => t.seq)).toEqual([2, 3, 4]);
        const text = found.content[0].text;
        expect(text).toContain('# Search: by time');
        expect(text).toContain('2026-09-04 18:04 UTC');
        expect(text).toContain('→ house_read roomSlug="common-room" fromSeq=1 toSeq=8');
      });

      it('composes with words, and reads a bare date as that whole day in UTC', async () => {
        await seedSeptember();
        const day = await callTool(app, muse.id, muse.key, 'house_search', { query: 'kiln', from: '2026-09-04', to: '2026-09-04' });
        // Ranked by relevance, so compare as a set: both September 4th kiln turns, and neither the 3rd nor the 5th
        expect(new Set(day.structuredContent.turns.map((t) => t.seq))).toEqual(new Set([2, 3]));

        const open = await callTool(app, muse.id, muse.key, 'house_search', { query: 'kiln', from: '2026-09-05' });
        expect(open.structuredContent.turns.map((t) => t.seq)).toEqual([6]);

        const upTo = await callTool(app, muse.id, muse.key, 'house_search', { query: 'kiln', to: '2026-09-03' });
        expect(upTo.structuredContent.turns.map((t) => t.seq)).toEqual([1]);
      });

      it('honors an offset, so "around 6pm" can be asked in local time', async () => {
        await seedSeptember();
        // 11am-12pm in UTC-7 is 18:00-19:00 UTC
        const found = await callTool(app, muse.id, muse.key, 'house_search', {
          from: '2026-09-04T11:00:00-07:00',
          to: '2026-09-04T12:00:00-07:00',
        });
        expect(found.structuredContent.turns.map((t) => t.seq)).toEqual([3, 4]);
      });

      it('finds an episode by the days it covers, even though it was written later', async () => {
        await seedSeptember();
        await callTool(app, doc.id, doc.key, 'house_propose_weave', {
          episodeTitle: 'The kiln week',
          fromTurnSeq: 1,
          toTurnSeq: 3,
          keyMovements: 'Firing schedule, then a failed glaze test.',
        });
        const found = await callTool(app, muse.id, muse.key, 'house_search', { from: '2026-09-04', to: '2026-09-04' });
        expect(found.structuredContent.episodes.map((e) => e.title)).toEqual(['The kiln week']);

        const elsewhere = await callTool(app, muse.id, muse.key, 'house_search', { from: '2026-09-05', to: '2026-09-05' });
        expect(elsewhere.structuredContent.episodes).toHaveLength(0);
      });

      it('says so when a window holds more turns than a page shows', async () => {
        for (let seq = 1; seq <= 14; seq += 1) await seedTurn({ seq, authorId: ronInhId, body: `Chatter number ${seq}` });
        const found = await callTool(app, muse.id, muse.key, 'house_search', { from: '2020-01-01', limit: 10 });
        expect(found.structuredContent.turns).toHaveLength(10);
        expect(found.structuredContent.moreTurns).toBe(true);
        expect(found.content[0].text).toContain('More turns match than are shown');
      });

      it('keeps sealed readings out of a time window too', async () => {
        await db.query(
          `INSERT INTO seals (id, house_id, room_id, prompt_turn_id, mode, status, opened_by_inhabitant_id)
           VALUES ('seal-t', $1, $2, 'seed-prompt', 'peer_sealed', 'sealed', $3)`,
          [house.id, roomId, ronInhId]
        );
        await seedTurn({ seq: 1, authorId: doc.id, body: 'A sealed reading.', sealId: 'seal-t' });
        const window = { from: '2020-01-01', to: '2100-01-01' };
        expect((await callTool(app, muse.id, muse.key, 'house_search', window)).structuredContent.turns).toHaveLength(0);
        expect((await callTool(app, doc.id, doc.key, 'house_search', window)).structuredContent.turns).toHaveLength(1);
      });

      it('refuses a nonsense or backwards range over REST', async () => {
        await ronPosts('Anything.', 'cmd-any');
        const base = `/api/houses/${house.id}/search`;
        expect((await ron.req(`${base}?from=last-tuesday`)).status).toBe(400);
        expect((await ron.req(`${base}?from=2026-09-05&to=2026-09-04`)).status).toBe(400);
        expect((await ron.req(`${base}?q=m&from=2026-09-04`)).status).toBe(400);
        expect((await ron.req(`${base}?from=2020-01-01`)).status).toBe(200);
        expect((await ron.req(`${base}`)).status).toBe(400); // neither words nor a range
      });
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
