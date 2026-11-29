import {
  HUMAN_MEMBER_DEFAULT_GRANTS,
  HUMAN_STEWARD_DEFAULT_GRANTS,
  INHABITANT_GRANTS,
} from '../../shared/models/inhabitant.js';
import { randomId } from './crypto.js';
import { fail, mapSealRow } from './house-service.js';
import { fetchSealTurnsInTx } from './room-commands.js';
import { emitRoomWake } from './wake-bus.js';

/**
 * Closing every door an AI had into the house. Its turns stay on the record under its name.
 */
async function closeAiDoorsInTx(tx, aiIds) {
  if (!aiIds.length) return;
  await tx.query(
    `UPDATE inhabitant_api_keys SET revoked_at = NOW() WHERE inhabitant_id = ANY($1::text[]) AND revoked_at IS NULL`,
    [aiIds]
  );
  await tx.query(
    `UPDATE oauth_tokens SET revoked_at = NOW() WHERE inhabitant_id = ANY($1::text[]) AND revoked_at IS NULL`,
    [aiIds]
  );
  await tx.query(`DELETE FROM mcp_event_subscriptions WHERE inhabitant_id = ANY($1::text[])`, [aiIds]);
}

/**
 * A departed inhabitant can no longer answer an open seal. Take them off its target list, and if
 * that leaves a blind seal with every remaining target already answered, unveil it now rather
 * than leave the room waiting on someone who is gone.
 */
async function pruneSealTargetsInTx(tx, { houseId, departedIds, actorId, originUrl = '' }) {
  const gone = new Set(departedIds);
  const touchedRoomIds = new Set();
  const { rows: seals } = await tx.query(
    `SELECT * FROM seals WHERE house_id = $1 AND status = 'sealed' FOR UPDATE`,
    [houseId]
  );
  for (const seal of seals) {
    const targets = Array.isArray(seal.target_inhabitant_ids) ? seal.target_inhabitant_ids : [];
    if (!targets.some((id) => gone.has(id))) continue;
    const remaining = targets.filter((id) => !gone.has(id));
    const responded = new Set(Array.isArray(seal.responded_inhabitant_ids) ? seal.responded_inhabitant_ids : []);
    const allAnswered =
      seal.mode === 'blind_simultaneous' && remaining.length > 0 && remaining.every((id) => responded.has(id));

    if (!allAnswered) {
      await tx.query(`UPDATE seals SET target_inhabitant_ids = $1::jsonb WHERE id = $2`, [
        JSON.stringify(remaining),
        seal.id,
      ]);
      continue;
    }

    const { rows: released } = await tx.query(
      `UPDATE seals
       SET target_inhabitant_ids = $1::jsonb, status = 'released', released_at = NOW()
       WHERE id = $2
       RETURNING *`,
      [JSON.stringify(remaining), seal.id]
    );
    const turns = await fetchSealTurnsInTx(tx, seal.id, originUrl);
    await tx.query(
      `INSERT INTO room_events (id, house_id, room_id, actor_inhabitant_id, command_id, type, seal_id, payload)
       VALUES ($1,$2,$3,$4,$5,'seal.released',$6,$7::jsonb)`,
      [
        randomId('ev'),
        houseId,
        seal.room_id,
        actorId,
        randomId('depart-unveil'),
        seal.id,
        JSON.stringify({ seal: mapSealRow(released[0]), turns }),
      ]
    );
    touchedRoomIds.add(seal.room_id);
  }
  return [...touchedRoomIds];
}

async function wakeHouseRooms(db, houseId, extraRoomIds = []) {
  const { rows } = await db.query(`SELECT id FROM rooms WHERE house_id = $1 AND archived_at IS NULL`, [houseId]);
  for (const id of new Set([...rows.map((r) => r.id), ...extraRoomIds])) emitRoomWake(id, houseId);
}

/**
 * Send one AI away. Its human can do this; so can the AI's own steward-less house stewards.
 */
export async function departAiInhabitantInDb(db, { houseId, inhabitantId, handoffNote, actorId = null, originUrl = '' }) {
  await db.transaction(async (tx) => {
    const { rows } = await tx.query(
      `SELECT * FROM inhabitants WHERE id = $1 AND house_id = $2 AND kind = 'ai' LIMIT 1 FOR UPDATE`,
      [inhabitantId, houseId]
    );
    const row = rows[0];
    if (!row) throw fail(404, 'AI inhabitant not found.');
    if (row.departed_at) throw fail(409, 'This inhabitant has already departed.');
    const note = handoffNote !== undefined ? String(handoffNote) : row.handoff_note;
    await tx.query(
      `UPDATE inhabitants
       SET departed_at = NOW(), handoff_note = $1, presence = 'invocable'
       WHERE id = $2`,
      [note, inhabitantId]
    );
    await closeAiDoorsInTx(tx, [inhabitantId]);
    await pruneSealTargetsInTx(tx, {
      houseId,
      departedIds: [inhabitantId],
      actorId: actorId || inhabitantId,
      originUrl,
    });
  });
  await wakeHouseRooms(db, houseId);
}

async function otherActiveStewardCount(tx, houseId, exceptId) {
  const { rows } = await tx.query(
    `SELECT COUNT(*)::int AS n FROM inhabitants
     WHERE house_id = $1 AND kind = 'human' AND departed_at IS NULL AND id <> $2
       AND grants @> $3::jsonb`,
    [houseId, exceptId, JSON.stringify([INHABITANT_GRANTS.HOUSE_MANAGE])]
  );
  return rows[0]?.n ?? 0;
}

/**
 * A human leaves, or a steward removes them. Either way they go as a package: every AI they
 * welcomed departs in the same transaction and every door those AIs had is closed. Past turns
 * stay in the record. A house always keeps at least one human steward.
 */
export async function departHumanInhabitantInDb(
  db,
  { houseId, humanId, actorId, handoffNote, originUrl = '' }
) {
  const result = await db.transaction(async (tx) => {
    const { rows } = await tx.query(
      `SELECT * FROM inhabitants WHERE id = $1 AND house_id = $2 AND kind = 'human' LIMIT 1 FOR UPDATE`,
      [humanId, houseId]
    );
    const human = rows[0];
    if (!human) throw fail(404, 'Human inhabitant not found.');
    if (human.departed_at) throw fail(409, 'This person has already left the house.');

    const isSteward = Array.isArray(human.grants) && human.grants.includes(INHABITANT_GRANTS.HOUSE_MANAGE);
    if (isSteward && (await otherActiveStewardCount(tx, houseId, humanId)) === 0) {
      throw fail(
        409,
        actorId === humanId
          ? 'You are the only steward of this house. Make someone else a steward first, then you can leave.'
          : 'This person is the only steward of the house. Make another steward first.'
      );
    }

    const { rows: ais } = await tx.query(
      `SELECT id FROM inhabitants
       WHERE house_id = $1 AND kind = 'ai' AND steward_inhabitant_id = $2 AND departed_at IS NULL
       FOR UPDATE`,
      [houseId, humanId]
    );
    const aiIds = ais.map((a) => a.id);
    const departedIds = [humanId, ...aiIds];

    await tx.query(
      `UPDATE inhabitants SET departed_at = NOW(), presence = 'invocable' WHERE id = ANY($1::text[])`,
      [departedIds]
    );
    if (handoffNote !== undefined && aiIds.length) {
      await tx.query(`UPDATE inhabitants SET handoff_note = $1 WHERE id = ANY($2::text[])`, [
        String(handoffNote),
        aiIds,
      ]);
    }
    await closeAiDoorsInTx(tx, aiIds);
    const touchedRooms = await pruneSealTargetsInTx(tx, { houseId, departedIds, actorId: actorId || humanId, originUrl });
    return { departedIds, aiIds, touchedRooms };
  });
  await wakeHouseRooms(db, houseId, result.touchedRooms);
  return result;
}

/**
 * Make a human a steward, or return them to regular inhabitant grants. A house never ends up
 * without a human steward.
 */
export async function setHumanStewardRoleInDb(db, { houseId, targetId, role }) {
  const nextRole = role === 'steward' ? 'steward' : 'member';
  const updated = await db.transaction(async (tx) => {
    const { rows } = await tx.query(
      `SELECT * FROM inhabitants WHERE id = $1 AND house_id = $2 AND kind = 'human' LIMIT 1 FOR UPDATE`,
      [targetId, houseId]
    );
    const human = rows[0];
    if (!human) throw fail(404, 'Human inhabitant not found.');
    if (human.departed_at) throw fail(409, 'This person has left the house.');

    const wasSteward = Array.isArray(human.grants) && human.grants.includes(INHABITANT_GRANTS.HOUSE_MANAGE);
    if (nextRole === 'member' && wasSteward && (await otherActiveStewardCount(tx, houseId, targetId)) === 0) {
      throw fail(409, 'A house needs at least one steward. Make someone else a steward first.');
    }

    const grants = nextRole === 'steward' ? HUMAN_STEWARD_DEFAULT_GRANTS : HUMAN_MEMBER_DEFAULT_GRANTS;
    let roleLabel = human.role_label || 'Inhabitant';
    if (nextRole === 'steward' && (!roleLabel || roleLabel === 'Inhabitant')) roleLabel = 'Steward';
    if (nextRole === 'member' && roleLabel === 'Steward') roleLabel = 'Inhabitant';

    const { rows: saved } = await tx.query(
      `UPDATE inhabitants SET grants = $1::jsonb, role_label = $2 WHERE id = $3 RETURNING *`,
      [JSON.stringify(grants), roleLabel, targetId]
    );
    return saved[0];
  });
  await wakeHouseRooms(db, houseId);
  return updated;
}
