import { Turn } from '../../shared/models/turn.js';
import { mapTurnRow } from './house-service.js';
import { ATTACHMENT_META_COLUMNS, mapAttachmentRow, mintSignedReadUrl } from './media-and-calls.js';

/** What a reader gets by default: the most recent turns, verbatim. Everything older is summarized or asked for. */
export const TAIL_TURNS = 35;
export const MAX_WINDOW_TURNS = 100;

const MAX_SEQ = 2147483647;

function clampLimit(limit) {
  const n = Math.floor(Number(limit));
  if (!Number.isFinite(n) || n < 1) return TAIL_TURNS;
  return Math.min(n, MAX_WINDOW_TURNS);
}

function optionalSeq(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Math.floor(Number(value));
  return Number.isFinite(n) && n >= 1 ? n : null;
}

/**
 * Reads one slice of a room's turns for `viewer`, honoring open seals.
 *
 *  - no range: the latest `limit` turns (the hot tail), or the latest `limit` after `afterSeq`
 *  - `fromSeq`: `limit` turns starting at that seq (forward, for reading history)
 *  - `toSeq` alone: the `limit` turns ending at that seq
 *
 * `fromSeq`/`toSeq` on the result describe the rows fetched, hidden ones included, so a receipt
 * proves the slice was contiguous. `turns` holds only what `viewer` may see.
 *
 * @returns {Promise<{
 *   turns: Turn[], fromSeq: number, toSeq: number, hasEarlier: boolean,
 *   skippedAfter: { fromSeq: number, toSeq: number } | null, excludedSealIds: string[]
 * }>}
 */
export async function loadRoomWindow(
  db,
  { room, viewer, afterSeq = 0, fromSeq = null, toSeq = null, limit = TAIL_TURNS, originUrl = '' }
) {
  const lim = clampLimit(limit);
  const from = optionalSeq(fromSeq);
  const to = optionalSeq(toSeq);
  const after = Math.max(0, Math.floor(Number(afterSeq)) || 0);

  let rows;
  if (from !== null) {
    ({ rows } = await db.query(
      `SELECT * FROM turns WHERE room_id = $1 AND seq >= $2 AND seq <= $3 ORDER BY seq ASC LIMIT $4`,
      [room.id, from, to ?? MAX_SEQ, lim]
    ));
  } else {
    const ceiling = to ?? MAX_SEQ;
    ({ rows } = await db.query(
      `SELECT * FROM (
         SELECT * FROM turns WHERE room_id = $1 AND seq > $2 AND seq <= $3 ORDER BY seq DESC LIMIT $4
       ) recent ORDER BY seq ASC`,
      [room.id, after, ceiling, lim]
    ));
  }

  const attachmentsByTurn = new Map();
  if (rows.length) {
    const { rows: attRows } = await db.query(
      `SELECT ${ATTACHMENT_META_COLUMNS} FROM attachments WHERE turn_id = ANY($1::text[]) AND status = 'committed' ORDER BY created_at ASC`,
      [rows.map((r) => r.id)]
    );
    for (const a of attRows) {
      const signedUrl = originUrl ? await mintSignedReadUrl(originUrl, a) : null;
      if (!attachmentsByTurn.has(a.turn_id)) attachmentsByTurn.set(a.turn_id, []);
      attachmentsByTurn.get(a.turn_id).push(mapAttachmentRow(a, signedUrl));
    }
  }

  const fetched = rows.map((row) => Turn.create(mapTurnRow(row, attachmentsByTurn.get(row.id) || []), room));
  const turns = room.visibleTurnsFor(viewer, fetched);
  const excludedSealIds = room.seals
    .filter((seal) => seal.isSealed && fetched.some((turn) => seal.hidesTurnFrom(turn, viewer)))
    .map((seal) => seal.id);

  const windowFrom = rows.length ? rows[0].seq : from ?? 0;
  const windowTo = rows.length ? rows[rows.length - 1].seq : to ?? 0;
  return {
    turns,
    fromSeq: windowFrom,
    toSeq: windowTo,
    hasEarlier: windowFrom > 1,
    // Only a catch-up read can leave a hole: the turns after `afterSeq` that did not fit the window
    skippedAfter:
      from === null && after > 0 && rows.length && windowFrom > after + 1
        ? { fromSeq: after + 1, toSeq: windowFrom - 1 }
        : null,
    excludedSealIds,
  };
}

/**
 * Says plainly when turns between the last episode and the window are neither summarized nor shown,
 * so a reader knows to ask for them instead of assuming it saw everything.
 */
export function describeUnwovenGap({ maxWovenSeq = 0, windowFromSeq = 0 }) {
  if (windowFromSeq <= maxWovenSeq + 1) return '';
  return `Turns #${maxWovenSeq + 1}–#${windowFromSeq - 1} are not summarized into an episode yet and are not shown here. Call house_read with fromSeq and toSeq to read them.`;
}

/**
 * A turn's time as an AI reads it: `2026-09-04 18:04 UTC`. Minutes, not seconds, and always UTC, so
 * "what was said Sept 4 around 6pm?" can be answered from the text alone, on any host, whether or not
 * it passes structured content to the model.
 */
export function formatTurnStamp(createdAt) {
  const d = createdAt ? new Date(createdAt) : null;
  if (!d || Number.isNaN(d.getTime())) return '';
  return `${d.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

/**
 * The housekeeping chore as an AI reads it. The lease is the room's claim on this one inhabitant
 * for a few minutes, so two AIs are never asked to write the same summary.
 *
 * `summaryEpisodes` is how many episodes the house has woven since its Living Summary was last
 * confirmed (see `summaryNudgeFor`). When it is set the chore gently invites a draft in the same call.
 * A draft governs nothing until a human confirms it.
 */
export function formatWeaveChore({ roomSlug, fromSeq, toSeq, expiresAt, reminder = false, summaryEpisodes = null }) {
  const until = expiresAt ? new Date(expiresAt).toISOString().slice(11, 16) + ' UTC' : 'a few minutes';
  return [
    `- \`#${roomSlug}\` has turns #${fromSeq}–#${toSeq} that no episode summarizes yet.${reminder ? ' (still yours)' : ''}`,
    `  1. Call \`house_read\` with roomSlug \`${roomSlug}\`, fromSeq ${fromSeq}, toSeq ${toSeq}, limit 100 and read them.`,
    `  2. Call \`house_propose_weave\` with episodeTitle, fromTurnSeq ${fromSeq}, toTurnSeq ${toSeq}, keyMovements, and the other fields you can fill honestly.`,
    ...(summaryEpisodes
      ? [
          `  3. Optional: the house has woven ${summaryEpisodes} episodes since its Living Summary was last confirmed. If you can, add \`livingSummaryDraft\` (arc, throughLines, livingEdge) to that same call. A person reviews and confirms it before it governs any arrival.`,
        ]
      : []),
    `  The room is waiting on you until ${until}. Summarize what was said; do not add to it.`,
  ].join('\n');
}

/**
 * Attachment lines for a turn: one descriptor per file (so a reader can ask for it by id), and a
 * voice note's transcript inline, so speech is never an opaque blob.
 */
export function formatTurnAttachments(turn) {
  const lines = [];
  for (const a of turn.attachments || []) {
    const bits = [`id="${a.id}"`, `kind="${a.kind}"`, `name="${a.fileName || ''}"`, `bytes=${a.byteLength ?? 0}`];
    if (a.kind === 'audio' && a.durationMs) bits.push(`duration="${a.formattedDuration || Math.round(a.durationMs / 1000) + 's'}"`);
    if (a.pageCount) bits.push(`pages=${a.pageCount}`);
    lines.push(`[attachment ${bits.join(' ')}]`);
    if (a.kind === 'audio' && a.transcriptText) {
      lines.push(`> Transcript of the voice note: ${a.transcriptText}`);
    }
  }
  return lines;
}
