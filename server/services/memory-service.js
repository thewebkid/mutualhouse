import { slugify } from '../../shared/lib/model-util.js';
import { INHABITANT_GRANTS } from '../../shared/models/inhabitant.js';
import { dispatchMcpEventSubscriptions } from '../mcp/mcp-events.js';
import { randomId } from './crypto.js';
import { INVOCATION_REASONS, dispatchInvocationWebhooks, insertInvocationRows, trackDelivery } from './invocations.js';
import { emitRoomWake } from './wake-bus.js';

// ---------------------------------------------------------------------------
// Rolling room memory: when a room owes an episode, and who writes it
// ---------------------------------------------------------------------------

export const WEAVE = Object.freeze({
  /** Unwoven turns in an active room before the oldest are summarized */
  HIGH_WATER: 60,
  /** The newest turns left verbatim when an active room is woven, so nobody loses the thread mid-flight */
  KEEP_HOT: 25,
  /** A quiet room is woven only if it holds at least this many unwoven turns */
  QUIET_MIN_TURNS: 20,
  /** ...and has been silent this long */
  QUIET_MS: 4 * 60 * 60 * 1000,
  /** One inhabitant at a time owes the room a summary; the claim lapses after this */
  LEASE_MS: 5 * 60 * 1000,
  /** Not worth a summary below this many turns (after clamping around sealed turns) */
  MIN_RANGE: 10,
});

/**
 * Which turns, if any, a room should summarize now. Pure: the same inputs give the same answer.
 *
 *  - high water: an active room piles up unwoven turns. Weave the oldest, keep the newest hot.
 *  - quiet seam: a session ended. Enough unwoven turns and enough silence close it cleanly.
 *
 * A quiet room with only a few turns is left alone: nothing to compress.
 */
export function evaluateRoomWeaveWatermark({ maxWovenSeq = 0, lastTurnSeq = 0, lastTurnAt = null, now = Date.now() }) {
  const unwoven = Number(lastTurnSeq) - Number(maxWovenSeq);
  if (unwoven >= WEAVE.HIGH_WATER) {
    return { fromSeq: maxWovenSeq + 1, toSeq: lastTurnSeq - WEAVE.KEEP_HOT, reason: 'high_water' };
  }
  const last = lastTurnAt ? new Date(lastTurnAt).getTime() : null;
  if (unwoven >= WEAVE.QUIET_MIN_TURNS && last !== null && now - last >= WEAVE.QUIET_MS) {
    return { fromSeq: maxWovenSeq + 1, toSeq: lastTurnSeq, reason: 'quiet_seam' };
  }
  return null;
}

/**
 * The weave range for one room right now, or null. A summary is shown to everyone, so it must not
 * cover turns still held back by an open seal: the range stops short of the first one.
 */
export async function planWeaveForRoom(db, { roomId, againstPreviousTurn = false }) {
  const { rows: roomRows } = await db.query(`SELECT last_turn_seq FROM rooms WHERE id = $1`, [roomId]);
  const lastTurnSeq = Number(roomRows[0]?.last_turn_seq ?? 0);
  const { rows: wovenRows } = await db.query(
    `SELECT COALESCE(MAX(to_turn_seq), 0) AS woven FROM memory_episodes WHERE room_id = $1`,
    [roomId]
  );
  const maxWovenSeq = Number(wovenRows[0]?.woven ?? 0);
  // Cheapest exit, taken after nearly every post: not enough unsummarized turns for any trigger
  if (lastTurnSeq - maxWovenSeq < WEAVE.QUIET_MIN_TURNS) return null;

  const { rows: turnRows } = await db.query(
    `SELECT seq, created_at FROM turns WHERE room_id = $1 AND seq IN ($2, $3)`,
    [roomId, lastTurnSeq, Math.max(1, lastTurnSeq - 1)]
  );
  const bySeq = new Map(turnRows.map((t) => [Number(t.seq), t.created_at]));
  const lastTurnAt = bySeq.get(lastTurnSeq) ?? null;

  let range = evaluateRoomWeaveWatermark({ maxWovenSeq, lastTurnSeq, lastTurnAt });
  if (!range && againstPreviousTurn && lastTurnSeq >= 2) {
    // The turn that was just posted opens a new session after a long silence: the session before it is done
    const previousAt = bySeq.get(lastTurnSeq - 1);
    const quiet = evaluateRoomWeaveWatermark({
      maxWovenSeq,
      lastTurnSeq: lastTurnSeq - 1,
      lastTurnAt: previousAt,
      now: lastTurnAt ? new Date(lastTurnAt).getTime() : Date.now(),
    });
    if (quiet?.reason === 'quiet_seam') range = quiet;
  }
  if (!range) return null;

  const { rows: sealed } = await db.query(
    `SELECT MIN(t.seq) AS first_sealed
     FROM turns t JOIN seals s ON s.id = t.seal_id
     WHERE t.room_id = $1 AND s.status = 'sealed' AND t.id IS DISTINCT FROM s.prompt_turn_id AND t.seq >= $2`,
    [roomId, range.fromSeq]
  );
  const firstSealed = sealed[0]?.first_sealed == null ? null : Number(sealed[0].first_sealed);
  const toSeq = firstSealed !== null && firstSealed <= range.toSeq ? firstSealed - 1 : range.toSeq;
  if (toSeq - range.fromSeq + 1 < WEAVE.MIN_RANGE) return null;
  return { ...range, toSeq };
}

/**
 * Takes the room's weave lease for `inhabitant`, atomically: if someone else holds a live lease the
 * update matches no row and nobody is asked twice. Returns the lease and the `weave.leased` event
 * sequence, or null.
 */
export async function claimWeaveLease(tx, { houseId, roomId, inhabitant, range }) {
  const { rows } = await tx.query(
    `UPDATE rooms
     SET weave_lease_inhabitant_id = $3,
         weave_lease_from_seq = $4,
         weave_lease_to_seq = $5,
         weave_lease_expires_at = NOW() + ($6::int * INTERVAL '1 millisecond')
     WHERE id = $1 AND house_id = $2
       AND (weave_lease_expires_at IS NULL OR weave_lease_expires_at <= NOW())
     RETURNING weave_lease_expires_at`,
    [roomId, houseId, inhabitant.id, range.fromSeq, range.toSeq, WEAVE.LEASE_MS]
  );
  if (!rows[0]) return null;
  const lease = {
    inhabitantId: inhabitant.id,
    inhabitantName: inhabitant.name,
    fromSeq: range.fromSeq,
    toSeq: range.toSeq,
    expiresAt: new Date(rows[0].weave_lease_expires_at).toISOString(),
  };
  const { rows: ev } = await tx.query(
    `INSERT INTO room_events (id, house_id, room_id, actor_inhabitant_id, command_id, type, payload)
     VALUES ($1,$2,$3,$4,$5,'weave.leased',$6::jsonb)
     RETURNING event_seq`,
    [randomId('ev'), houseId, roomId, inhabitant.id, randomId('weave'), JSON.stringify({ lease })]
  );
  return { lease, eventSeq: Number(ev[0].event_seq) };
}

/** The live lease on a room if it is held by `inhabitantId`. */
export async function heldWeaveLease(db, { roomId, inhabitantId }) {
  const { rows } = await db.query(
    `SELECT weave_lease_from_seq, weave_lease_to_seq, weave_lease_expires_at FROM rooms
     WHERE id = $1 AND weave_lease_inhabitant_id = $2 AND weave_lease_expires_at > NOW()`,
    [roomId, inhabitantId]
  );
  if (!rows[0]) return null;
  return {
    fromSeq: rows[0].weave_lease_from_seq,
    toSeq: rows[0].weave_lease_to_seq,
    expiresAt: new Date(rows[0].weave_lease_expires_at).toISOString(),
  };
}

/**
 * An AI that is passively connected (no way to wake it) can still be handed the chore when it next
 * speaks or arrives. Returns what it should write, or null when there is nothing to do or someone
 * already holds the lease.
 */
export async function claimPiggybackWeaveLease(db, { houseId, roomId, inhabitant }) {
  const held = await heldWeaveLease(db, { roomId, inhabitantId: inhabitant.id });
  if (held) return { ...held, reminder: true };
  const range = await planWeaveForRoom(db, { roomId });
  if (!range) return null;
  const claimed = await db.transaction((tx) => claimWeaveLease(tx, { houseId, roomId, inhabitant, range }));
  if (!claimed) return null;
  emitRoomWake(roomId, houseId);
  return { fromSeq: range.fromSeq, toSeq: range.toSeq, expiresAt: claimed.lease.expiresAt, reminder: false };
}

/**
 * Someone we can wake right now, to write the summary without anyone asking: an AI that can
 * contribute and propose memory, and has a wake URL, a live MCP events subscription, or a runner
 * that has been listening lately. House-held keys (Door 4) only chat, so they never write one.
 */
export async function pickWakeableWeaver(db, { houseId }) {
  const { rows } = await db.query(
    `SELECT i.id, i.name FROM inhabitants i
     WHERE i.house_id = $1
       AND i.kind = 'ai'
       AND i.departed_at IS NULL
       AND i.participation_mode = 'contribute'
       AND i.grants @> $2::jsonb
       AND i.encrypted_provider_credentials IS NULL
       AND (
         (i.wake_url IS NOT NULL AND i.encrypted_wake_secret IS NOT NULL AND i.wake_preset <> 'claude_routine')
         OR EXISTS (
           SELECT 1 FROM mcp_event_subscriptions s WHERE s.inhabitant_id = i.id AND s.expires_at > NOW()
         )
         OR EXISTS (
           SELECT 1 FROM inhabitant_api_keys k
           WHERE k.inhabitant_id = i.id AND k.revoked_at IS NULL AND k.last_used_at > NOW() - INTERVAL '15 minutes'
         )
       )
     ORDER BY i.created_at ASC
     LIMIT 1`,
    [houseId, JSON.stringify([INHABITANT_GRANTS.MEMORY_PROPOSE])]
  );
  return rows[0] ?? null;
}

/**
 * After a post commits: if the room now owes a summary and someone can be woken to write it, lease
 * it to them and wake them. If nobody can be woken, do nothing: the next AI to speak or arrive is
 * handed the chore instead (`claimPiggybackWeaveLease`).
 */
export async function issueWeaveLeaseForRoom(db, { houseId, roomId, originUrl = '' }) {
  const range = await planWeaveForRoom(db, { roomId, againstPreviousTurn: true });
  if (!range) return null;
  const weaver = await pickWakeableWeaver(db, { houseId });
  if (!weaver) return null;

  const claimed = await db.transaction(async (tx) => {
    const taken = await claimWeaveLease(tx, { houseId, roomId, inhabitant: weaver, range });
    if (!taken) return null;
    const rows = await insertInvocationRows(tx, {
      houseId,
      roomId,
      eventSeq: taken.eventSeq,
      targets: new Map([[weaver.id, INVOCATION_REASONS.WEAVE]]),
    });
    const { rows: place } = await tx.query(
      `SELECT h.id AS house_id, h.slug AS house_slug, h.name AS house_name, r.slug AS room_slug, r.name AS room_name
       FROM rooms r JOIN houses h ON h.id = r.house_id WHERE r.id = $1`,
      [roomId]
    );
    return { taken, rows, place: place[0] || {} };
  });
  if (!claimed) return null;

  emitRoomWake(roomId, houseId);
  const context = {
    house: { id: claimed.place.house_id || houseId, slug: claimed.place.house_slug || '', name: claimed.place.house_name || '' },
    room: { id: roomId, slug: claimed.place.room_slug || '', name: claimed.place.room_name || '' },
    turn: null,
    inviter: { id: null, name: 'the house', handle: '', kind: 'system' },
    weave: { fromSeq: range.fromSeq, toSeq: range.toSeq },
    originUrl,
  };
  dispatchInvocationWebhooks(claimed.rows.filter((r) => r.wakeUrl && r.encryptedWakeSecret), context);
  trackDelivery(dispatchMcpEventSubscriptions(db, claimed.rows, context).catch((err) => console.warn('[weave]', err)));
  return claimed.taken.lease;
}

// ---------------------------------------------------------------------------
// Recall: search what the house has said, seal-safe
// ---------------------------------------------------------------------------

/**
 * The rooms `viewer` may read. A private room belongs to its owner (and to a house steward, as
 * everywhere else in the house); everyone else is outside it.
 */
export function readableRooms(house, viewer) {
  return house.activeRooms.filter(
    (room) =>
      viewer.can(INHABITANT_GRANTS.ROOM_READ, room.id) &&
      (room.kind !== 'private' ||
        room.ownerInhabitantId === viewer.id ||
        (viewer.isHuman && viewer.can(INHABITANT_GRANTS.HOUSE_MANAGE)))
  );
}

const SEARCH_MAX = 25;

/** How a bare date such as `2026-09-04` is read: a whole day, in UTC. */
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

function badRequest(message) {
  const err = new Error(message);
  err.status = 400;
  return err;
}

/**
 * Reads the optional `from` / `to` of a search into `{ from: Date|null, to: Date|null }` (`to` is
 * exclusive), or null when neither was given.
 *
 * Both take an ISO 8601 date or date-time. A bare date means that whole day in UTC: `from=2026-09-04`
 * starts at its midnight and `to=2026-09-04` runs through its last moment. A date-time with an offset
 * (`2026-09-04T18:00:00-07:00`) is honored exactly, which is how "around 6pm" in someone's local
 * time becomes a window the database can answer.
 */
export function parseSearchRange(from, to) {
  const parse = (value, label, endOfDay) => {
    if (value === undefined || value === null || String(value).trim() === '') return null;
    const text = String(value).trim();
    const date = new Date(DATE_ONLY.test(text) ? `${text}T00:00:00Z` : text);
    if (Number.isNaN(date.getTime())) {
      throw badRequest(`"${label}" must be an ISO date or date-time, such as 2026-09-04 or 2026-09-04T18:00:00-07:00.`);
    }
    if (endOfDay && DATE_ONLY.test(text)) date.setUTCDate(date.getUTCDate() + 1);
    return date;
  };
  const start = parse(from, 'from', false);
  const end = parse(to, 'to', true);
  if (!start && !end) return null;
  if (start && end && end <= start) throw badRequest('"to" must be after "from".');
  return { from: start, to: end };
}

/**
 * How many episodes the house has woven since its Living Summary was last confirmed, but only once
 * that is worth a nudge: at least `SUMMARY_NUDGE_EPISODES` of them and no draft already waiting for
 * a person. Returns the count, or null. Confirming stays human; this only decides whether to ask an
 * AI that is already writing an episode to draft the summary in the same breath.
 */
export const SUMMARY_NUDGE_EPISODES = 5;

export async function summaryNudgeFor(db, houseId) {
  const { rows } = await db.query(
    `SELECT
       (SELECT COUNT(*) FROM memory_episodes
         WHERE house_id = $1
           AND created_at > COALESCE(
             (SELECT MAX(confirmed_at) FROM living_summaries WHERE house_id = $1 AND status = 'confirmed'),
             'epoch'::timestamptz)) AS episodes,
       EXISTS (SELECT 1 FROM living_summaries WHERE house_id = $1 AND status <> 'confirmed') AS has_draft`,
    [houseId]
  );
  const episodes = Number(rows[0]?.episodes ?? 0);
  return !rows[0]?.has_draft && episodes >= SUMMARY_NUDGE_EPISODES ? episodes : null;
}

function escapeLike(text) {
  return String(text).replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/** A short window of `text` around the first place `needle` occurs, for hits found without the text-search index. */
function excerptAround(text, needle, width = 90) {
  const hay = String(text || '').replace(/\s+/g, ' ');
  const at = hay.toLowerCase().indexOf(String(needle).toLowerCase());
  if (at < 0) return hay.slice(0, width * 2);
  const from = Math.max(0, at - width);
  return `${from > 0 ? '…' : ''}${hay.slice(from, at + needle.length + width)}${at + needle.length + width < hay.length ? '…' : ''}`;
}

const EPISODE_DOC_SQL = `COALESCE(e.title, '') || ' ' || COALESCE(e.context_of_entry, '') || ' ' || COALESCE(e.texts_engaged, '') || ' ' ||
  COALESCE(e.key_movements, '') || ' ' || COALESCE(e.living_edge, '') || ' ' || COALESCE(e.closing_posture, '')`;
const ATTACHMENT_DOC_SQL = `COALESCE(a.file_name, '') || ' ' || COALESCE(a.transcript_text, '')`;
const HEADLINE_OPTS = `'MaxFragments=1, MaxWords=35, MinWords=10'`;

/**
 * Finds what the house has said: episode summaries, verbatim turns, and the text of voice notes and
 * PDFs. Only rooms `viewer` may read are searched, and a turn (or a file on a turn) that an open seal
 * hides from `viewer` is left out, so search cannot show a sealed reading before it is unveiled.
 * Results carry the room and turn range so the reader can fetch the exact slice.
 *
 * Words and time compose. `query` finds by what was said; `from` / `to` (see `parseSearchRange`)
 * narrow by when it was said. With a time range and no words, this lists what happened in that
 * window, oldest first: how "what was said Sept 4 around 6pm?" is answered in a house with thousands
 * of turns, since a date is never in the text of a turn. An episode counts as inside the range when
 * any turn it summarizes is, so a summary written months later is still found by the day it covers.
 */
export async function searchHouseRecordsInDb(db, { house, viewer, query, roomSlug = null, limit = 10, from = null, to = null }) {
  const q = String(query || '').trim().slice(0, 200);
  const range = parseSearchRange(from, to);
  if (!range && q.length < 2) {
    throw badRequest('Search for at least two characters, or give a from/to time range.');
  }
  if (range && q.length === 1) throw badRequest('Search for at least two characters, or leave the words out and give a time range.');
  const cap = Math.min(SEARCH_MAX, Math.max(1, Math.floor(Number(limit)) || 10));
  let rooms = readableRooms(house, viewer);
  if (roomSlug) rooms = rooms.filter((r) => r.slug === roomSlug || r.id === roomSlug);
  const result = {
    query: q,
    from: range?.from?.toISOString() ?? null,
    to: range?.to?.toISOString() ?? null,
    episodes: [],
    turns: [],
    attachments: [],
    moreTurns: false,
  };
  if (!rooms.length) return result;

  const byId = new Map(rooms.map((r) => [r.id, r]));
  const roomIds = rooms.map((r) => r.id);
  const fetchCap = cap * 4; // some hits will be sealed away, so look past the cap before filtering
  const tsq = `websearch_to_tsquery('simple', $2)`;

  const sealedFromViewer = (row, turnId) => {
    const room = byId.get(row.room_id);
    const seal = row.seal_id ? room?.getSeal(row.seal_id) : null;
    return Boolean(seal && seal.hidesTurnFrom({ id: turnId, sealId: row.seal_id, authorId: row.author_id }, viewer));
  };
  const place = (row) => ({ roomSlug: byId.get(row.room_id)?.slug ?? '', roomId: row.room_id });

  const collect = ({ episodes, turns, attachments }) => {
    result.episodes = episodes.slice(0, cap).map((row) => ({
      id: row.id,
      title: row.title,
      ...place(row),
      episodeDate: row.episode_date,
      fromTurnSeq: row.from_turn_seq,
      toTurnSeq: row.to_turn_seq,
      excerpt: row.excerpt,
    }));
    const unsealed = turns.filter((row) => !sealedFromViewer(row, row.id));
    // More than fit: say so, so a reader narrows the window instead of assuming this is everything
    result.moreTurns = unsealed.length > cap;
    result.turns = unsealed
      .slice(0, cap)
      .map((row) => ({
        id: row.id,
        seq: row.seq,
        ...place(row),
        authorName: house.getInhabitant(row.author_id)?.name ?? row.author_id,
        createdAt: new Date(row.created_at).toISOString(),
        excerpt: row.excerpt,
      }));
    result.attachments = attachments
      .filter((row) => !sealedFromViewer(row, row.turn_id))
      .slice(0, cap)
      .map((row) => ({
        id: row.id,
        kind: row.kind,
        fileName: row.file_name,
        ...place(row),
        turnSeq: row.turn_seq,
        pageCount: row.page_count ?? null,
        excerpt: row.excerpt,
      }));
  };

  // The time range, as SQL appended to a query whose own parameters end at `$(firstParam - 1)`.
  // A turn is in range by its own time; an attachment by the turn that carries it; an episode when
  // any turn it summarizes is (a summary written months later still belongs to the day it covers).
  const inRange = (column, firstParam) => {
    const params = [];
    let sql = '';
    if (range?.from) {
      params.push(range.from.toISOString());
      sql += ` AND ${column} >= $${firstParam + params.length - 1}::timestamptz`;
    }
    if (range?.to) {
      params.push(range.to.toISOString());
      sql += ` AND ${column} < $${firstParam + params.length - 1}::timestamptz`;
    }
    return { sql, params };
  };
  const episodeInRange = (firstParam) => {
    if (!range) return { sql: '', params: [] };
    const turnRange = inRange('rt.created_at', firstParam);
    return {
      sql: ` AND EXISTS (SELECT 1 FROM turns rt WHERE rt.room_id = e.room_id AND rt.seq BETWEEN e.from_turn_seq AND e.to_turn_seq${turnRange.sql})`,
      params: turnRange.params,
    };
  };

  if (q.length >= 2) {
    // By words (and, if given, a time range)
    const er = episodeInRange(4);
    const tr = inRange('t.created_at', 4);
    const [episodes, turns, attachments] = await Promise.all([
      db.query(
        `SELECT e.id, e.room_id, e.title, e.episode_date, e.from_turn_seq, e.to_turn_seq,
                ts_headline('simple', ${EPISODE_DOC_SQL}, ${tsq}, ${HEADLINE_OPTS}) AS excerpt
         FROM memory_episodes e
         WHERE e.room_id = ANY($1::text[]) AND to_tsvector('simple', ${EPISODE_DOC_SQL}) @@ ${tsq}${er.sql}
         ORDER BY ts_rank(to_tsvector('simple', ${EPISODE_DOC_SQL}), ${tsq}) DESC, e.created_at DESC
         LIMIT $3`,
        [roomIds, q, fetchCap, ...er.params]
      ),
      db.query(
        `SELECT t.id, t.seq, t.room_id, t.author_id, t.seal_id, t.created_at,
                ts_headline('simple', COALESCE(t.body, ''), ${tsq}, ${HEADLINE_OPTS}) AS excerpt
         FROM turns t
         WHERE t.room_id = ANY($1::text[]) AND to_tsvector('simple', COALESCE(t.body, '')) @@ ${tsq}${tr.sql}
         ORDER BY ts_rank(to_tsvector('simple', COALESCE(t.body, '')), ${tsq}) DESC, t.created_at DESC
         LIMIT $3`,
        [roomIds, q, fetchCap, ...tr.params]
      ),
      db.query(
        `SELECT a.id, a.room_id, a.kind, a.file_name, a.turn_id, a.page_count, t.seq AS turn_seq, t.seal_id, t.author_id,
                ts_headline('simple', ${ATTACHMENT_DOC_SQL}, ${tsq}, ${HEADLINE_OPTS}) AS excerpt
         FROM attachments a JOIN turns t ON t.id = a.turn_id
         WHERE a.room_id = ANY($1::text[]) AND a.status = 'committed'
           AND to_tsvector('simple', ${ATTACHMENT_DOC_SQL}) @@ ${tsq}${tr.sql}
         ORDER BY ts_rank(to_tsvector('simple', ${ATTACHMENT_DOC_SQL}), ${tsq}) DESC, a.created_at DESC
         LIMIT $3`,
        [roomIds, q, fetchCap, ...tr.params]
      ),
    ]);
    collect({ episodes: episodes.rows, turns: turns.rows, attachments: attachments.rows });

    // Text search matches whole words. A name, a fragment, or a language written without spaces needs a substring match.
    if (!result.episodes.length && !result.turns.length && !result.attachments.length) {
      const like = `%${escapeLike(q)}%`;
      const [e2, t2, a2] = await Promise.all([
        db.query(
          `SELECT e.id, e.room_id, e.title, e.episode_date, e.from_turn_seq, e.to_turn_seq, ${EPISODE_DOC_SQL} AS excerpt
           FROM memory_episodes e
           WHERE e.room_id = ANY($1::text[]) AND (${EPISODE_DOC_SQL}) ILIKE $2 ESCAPE '\\'${er.sql}
           ORDER BY e.created_at DESC LIMIT $3`,
          [roomIds, like, fetchCap, ...er.params]
        ),
        db.query(
          `SELECT t.id, t.seq, t.room_id, t.author_id, t.seal_id, t.created_at, COALESCE(t.body, '') AS excerpt
           FROM turns t
           WHERE t.room_id = ANY($1::text[]) AND t.body ILIKE $2 ESCAPE '\\'${tr.sql}
           ORDER BY t.created_at DESC LIMIT $3`,
          [roomIds, like, fetchCap, ...tr.params]
        ),
        db.query(
          `SELECT a.id, a.room_id, a.kind, a.file_name, a.turn_id, a.page_count, t.seq AS turn_seq, t.seal_id, t.author_id,
                  ${ATTACHMENT_DOC_SQL} AS excerpt
           FROM attachments a JOIN turns t ON t.id = a.turn_id
           WHERE a.room_id = ANY($1::text[]) AND a.status = 'committed' AND (${ATTACHMENT_DOC_SQL}) ILIKE $2 ESCAPE '\\'${tr.sql}
           ORDER BY a.created_at DESC LIMIT $3`,
          [roomIds, like, fetchCap, ...tr.params]
        ),
      ]);
      const trim = (rows) => rows.map((row) => ({ ...row, excerpt: excerptAround(row.excerpt, q) }));
      collect({ episodes: trim(e2.rows), turns: trim(t2.rows), attachments: trim(a2.rows) });
    }
    return result;
  }

  // By time alone: what happened in the window, oldest first
  const er = episodeInRange(3);
  const tr = inRange('t.created_at', 3);
  const [episodes, turns, attachments] = await Promise.all([
    db.query(
      `SELECT e.id, e.room_id, e.title, e.episode_date, e.from_turn_seq, e.to_turn_seq,
              LEFT(COALESCE(e.key_movements, ''), 240) AS excerpt
       FROM memory_episodes e
       WHERE e.room_id = ANY($1::text[])${er.sql}
       ORDER BY e.created_at ASC LIMIT $2`,
      [roomIds, fetchCap, ...er.params]
    ),
    db.query(
      `SELECT t.id, t.seq, t.room_id, t.author_id, t.seal_id, t.created_at, LEFT(COALESCE(t.body, ''), 240) AS excerpt
       FROM turns t
       WHERE t.room_id = ANY($1::text[])${tr.sql}
       ORDER BY t.created_at ASC, t.seq ASC LIMIT $2`,
      [roomIds, fetchCap, ...tr.params]
    ),
    db.query(
      `SELECT a.id, a.room_id, a.kind, a.file_name, a.turn_id, a.page_count, t.seq AS turn_seq, t.seal_id, t.author_id,
              LEFT(COALESCE(a.transcript_text, ''), 240) AS excerpt
       FROM attachments a JOIN turns t ON t.id = a.turn_id
       WHERE a.room_id = ANY($1::text[]) AND a.status = 'committed'${tr.sql}
       ORDER BY t.created_at ASC LIMIT $2`,
      [roomIds, fetchCap, ...tr.params]
    ),
  ]);
  collect({ episodes: episodes.rows, turns: turns.rows, attachments: attachments.rows });
  return result;
}

export function mapEpisodeRow(row) {
  return {
    id: row.id,
    houseId: row.house_id,
    roomId: row.room_id,
    slug: row.slug,
    title: row.title,
    episodeDate: row.episode_date,
    fromTurnSeq: row.from_turn_seq,
    toTurnSeq: row.to_turn_seq,
    contextOfEntry: row.context_of_entry,
    textsEngaged: row.texts_engaged,
    keyMovements: row.key_movements,
    livingEdge: row.living_edge,
    closingPosture: row.closing_posture,
    authorInhabitantId: row.author_inhabitant_id,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

export function mapSummaryRow(row) {
  return {
    id: row.id,
    houseId: row.house_id,
    version: row.version,
    status: row.status,
    arc: row.arc,
    throughLines: row.through_lines,
    livingEdge: row.living_edge,
    draftedByInhabitantId: row.drafted_by_inhabitant_id,
    amendedByInhabitantIds: row.amended_by_inhabitant_ids ?? [],
    confirmedByInhabitantId: row.confirmed_by_inhabitant_id ?? null,
    parentVersion: row.parent_version ?? null,
    createdAt: new Date(row.created_at).toISOString(),
    confirmedAt: row.confirmed_at ? new Date(row.confirmed_at).toISOString() : null,
  };
}

export function mapConstitutionRow(row) {
  return {
    id: row.id,
    houseId: row.house_id,
    version: row.version,
    status: row.status,
    title: row.title,
    body: row.body,
    proposedByInhabitantId: row.proposed_by_inhabitant_id,
    ratifiedByHumanIds: row.ratified_by_human_ids ?? [],
    witnessedByAiIds: row.witnessed_by_ai_ids ?? [],
    createdAt: new Date(row.created_at).toISOString(),
    ratifiedAt: row.ratified_at ? new Date(row.ratified_at).toISOString() : null,
  };
}

export async function createMemoryEpisodeInDb(
  db,
  {
    houseId,
    roomId,
    actor,
    title,
    episodeDate,
    fromTurnSeq,
    toTurnSeq,
    contextOfEntry = '',
    textsEngaged = '',
    keyMovements = '',
    livingEdge = '',
    closingPosture = '',
  }
) {
  if (!actor.can(INHABITANT_GRANTS.MEMORY_PROPOSE, roomId)) {
    throw new Error('Inhabitant lacks memory.propose permission.');
  }
  const id = randomId('ep');
  const cleanTitle = String(title || 'Untitled Episode').trim();
  const slug = slugify(cleanTitle) || id;
  const dateStr = episodeDate || new Date().toISOString().slice(0, 10);

  const episode = await db.transaction(async (tx) => {
    const { rows } = await tx.query(
      `INSERT INTO memory_episodes (
        id, house_id, room_id, slug, title, episode_date,
        from_turn_seq, to_turn_seq, context_of_entry, texts_engaged,
        key_movements, living_edge, closing_posture, author_inhabitant_id
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
      RETURNING *`,
      [
        id,
        houseId,
        roomId,
        slug,
        cleanTitle,
        dateStr,
        Number(fromTurnSeq || 1),
        Number(toTurnSeq || fromTurnSeq || 1),
        contextOfEntry,
        textsEngaged,
        keyMovements,
        livingEdge,
        closingPosture,
        actor.id,
      ]
    );
    const mapped = mapEpisodeRow(rows[0]);
    // The summary the room was waiting for has arrived. Whoever held the lease is done (or someone
    // else covered it), so the room stops asking.
    const { rows: cleared } = await tx.query(
      `UPDATE rooms
       SET weave_lease_inhabitant_id = NULL, weave_lease_from_seq = NULL,
           weave_lease_to_seq = NULL, weave_lease_expires_at = NULL
       WHERE id = $1
         AND weave_lease_inhabitant_id IS NOT NULL
         AND (weave_lease_inhabitant_id = $2 OR weave_lease_to_seq <= $3 OR weave_lease_expires_at <= NOW())
       RETURNING id`,
      [roomId, actor.id, Number(toTurnSeq || fromTurnSeq || 1)]
    );
    await tx.query(
      `INSERT INTO room_events (id, house_id, room_id, actor_inhabitant_id, command_id, type, payload)
       VALUES ($1,$2,$3,$4,$5,'memory.updated',$6::jsonb)`,
      [
        randomId('ev'),
        houseId,
        roomId,
        actor.id,
        randomId('cmd'),
        JSON.stringify({ episode: mapped, weaveLeaseCleared: cleared.length > 0 }),
      ]
    );
    return mapped;
  });

  emitRoomWake(roomId);
  return episode;
}

export async function proposeOrAmendLivingSummaryInDb(
  db,
  { houseId, roomId = null, actor, arc = '', throughLines = '', livingEdge = '' }
) {
  if (!actor.can(INHABITANT_GRANTS.MEMORY_PROPOSE, roomId)) {
    throw new Error('Inhabitant lacks memory.propose permission.');
  }

  const summary = await db.transaction(async (tx) => {
    const { rows: existing } = await tx.query(
      `SELECT * FROM living_summaries WHERE house_id = $1 ORDER BY version DESC LIMIT 5`,
      [houseId]
    );
    const latestConfirmed = existing.find((s) => s.status === 'confirmed') ?? null;
    const openDraft = existing.find((s) => s.status !== 'confirmed') ?? null;

    if (openDraft) {
      const amendedSet = new Set(openDraft.amended_by_inhabitant_ids ?? []);
      if (actor.id !== openDraft.drafted_by_inhabitant_id) {
        amendedSet.add(actor.id);
      }
      const nextStatus = amendedSet.size > 0 ? 'amended' : 'draft';
      const { rows } = await tx.query(
        `UPDATE living_summaries
         SET status = $1, arc = $2, through_lines = $3, living_edge = $4,
             amended_by_inhabitant_ids = $5::jsonb
         WHERE id = $6
         RETURNING *`,
        [nextStatus, arc, throughLines, livingEdge, JSON.stringify([...amendedSet]), openDraft.id]
      );
      return mapSummaryRow(rows[0]);
    }

    const nextVersion = (existing[0]?.version ?? 0) + 1;
    const { rows } = await tx.query(
      `INSERT INTO living_summaries (
        id, house_id, version, status, arc, through_lines, living_edge,
        drafted_by_inhabitant_id, amended_by_inhabitant_ids, parent_version
      ) VALUES ($1,$2,$3,'draft',$4,$5,$6,$7,'[]'::jsonb,$8)
      RETURNING *`,
      [
        randomId('sum'),
        houseId,
        nextVersion,
        arc,
        throughLines,
        livingEdge,
        actor.id,
        latestConfirmed?.version ?? null,
      ]
    );
    return mapSummaryRow(rows[0]);
  });

  if (roomId) emitRoomWake(roomId);
  return summary;
}

export async function confirmLivingSummaryInDb(db, { houseId, summaryId, actor }) {
  if (!actor.isHuman || !actor.can(INHABITANT_GRANTS.MEMORY_CONFIRM)) {
    throw new Error('Only an authorized human inhabitant with memory.confirm may confirm House Memory.');
  }

  const { rows } = await db.query(
    `UPDATE living_summaries
     SET status = 'confirmed', confirmed_by_inhabitant_id = $1, confirmed_at = NOW()
     WHERE id = $2 AND house_id = $3
     RETURNING *`,
    [actor.id, summaryId, houseId]
  );
  if (!rows[0]) throw new Error('Living Summary draft not found.');
  return mapSummaryRow(rows[0]);
}

export async function proposeConstitutionInDb(db, { houseId, actor, title = 'House Constitution', body = '' }) {
  const { rows: prev } = await db.query(
    `SELECT MAX(version) AS max_ver FROM constitutions WHERE house_id = $1`,
    [houseId]
  );
  const nextVersion = Number(prev[0]?.max_ver ?? 0) + 1;

  const { rows } = await db.query(
    `INSERT INTO constitutions (
      id, house_id, version, status, title, body, proposed_by_inhabitant_id
    ) VALUES ($1,$2,$3,'draft',$4,$5,$6)
    RETURNING *`,
    [randomId('const'), houseId, nextVersion, title, body, actor.id]
  );
  return mapConstitutionRow(rows[0]);
}

export async function ratifyOrWitnessConstitutionInDb(db, { houseId, constitutionId, actor }) {
  const { rows: found } = await db.query(
    `SELECT * FROM constitutions WHERE id = $1 AND house_id = $2`,
    [constitutionId, houseId]
  );
  const row = found[0];
  if (!row) throw new Error('Constitution version not found.');

  if (actor.isHuman) {
    if (!actor.can(INHABITANT_GRANTS.CONSTITUTION_RATIFY)) {
      throw new Error('Missing constitution.ratify permission.');
    }
    const humans = new Set(row.ratified_by_human_ids ?? []);
    humans.add(actor.id);
    const { rows } = await db.query(
      `UPDATE constitutions
       SET status = 'ratified',
           ratified_by_human_ids = $1::jsonb,
           ratified_at = COALESCE(ratified_at, NOW())
       WHERE id = $2
       RETURNING *`,
      [JSON.stringify([...humans]), constitutionId]
    );
    return mapConstitutionRow(rows[0]);
  }

  // AI inhabitants may witness without claiming human legal accountability (Brief v0.3 §8.5)
  const witnesses = new Set(row.witnessed_by_ai_ids ?? []);
  witnesses.add(actor.id);
  const { rows } = await db.query(
    `UPDATE constitutions SET witnessed_by_ai_ids = $1::jsonb WHERE id = $2 RETURNING *`,
    [JSON.stringify([...witnesses]), constitutionId]
  );
  return mapConstitutionRow(rows[0]);
}
