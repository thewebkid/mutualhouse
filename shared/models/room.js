import { buildDef, buildInstanceFromDef, getDef } from '../lib/model-util.js';
import { Turn } from './turn.js';
import { Seal, ReadReceipt } from './seal.js';
import { CallSession } from './call-session.js';

export const ROUTING_MODES = Object.freeze({
  MANUAL: 'manual',
  ASSISTED: 'assisted',
  AUTHORIZED_AUTO: 'authorized_auto',
});

/**
 * Shared or private household space (`common`, `project`, `council`, `private`).
 * Parent pointer `this.house` is omitted from `static props`.
 */
export class Room {
  static props = [
    'id',
    'houseId',
    'slug',
    'name',
    'kind',
    'purpose',
    'routingMode',
    'paused',
    'autoTurnCap',
    'consecutiveAiTurns',
    'lastTurnSeq',
    'eventCursor',
    'archivedAt',
    'createdAt',
    'weaveLease',
    'turns',
    'seals',
    'receipts',
    'callSession',
  ];

  isRoom = true;
  house = null;
  kind = 'common';
  routingMode = ROUTING_MODES.AUTHORIZED_AUTO;
  paused = false;
  autoTurnCap = 3;
  consecutiveAiTurns = 0;
  lastTurnSeq = 0;
  eventCursor = 0;
  turns = [];
  seals = [];
  receipts = [];
  callSession = null;
  // { inhabitantId, fromSeq, toSeq, expiresAt } while someone owes the room an episode summary
  weaveLease = null;
  // Transient, never in `static props`. True while `turns` is a window somewhere in the room's
  // history that no longer reaches `lastTurnSeq` (a reader scrolled far back and the newest turns
  // were evicted to keep the buffer bounded). While detached, a live turn only advances
  // `lastTurnSeq`; it is not spliced onto the window, which would leave a silent hole in the room.
  detachedFromTail = false;

  constructor(def = {}, house = null) {
    this.house = house;
    buildInstanceFromDef(this, def);
    this.kind = def.kind ?? 'common';
    this.routingMode = def.routingMode ?? ROUTING_MODES.AUTHORIZED_AUTO;
    this.paused = Boolean(def.paused);
    this.autoTurnCap = def.autoTurnCap ?? 3;
    this.consecutiveAiTurns = def.consecutiveAiTurns ?? 0;
    this.lastTurnSeq = def.lastTurnSeq ?? 0;
    this.eventCursor = def.eventCursor ?? 0;

    this.seals = Array.isArray(def.seals) ? def.seals.map((s) => Seal.create(s, this)) : [];
    this.receipts = Array.isArray(def.receipts)
      ? def.receipts.map((r) => ReadReceipt.create(r, this))
      : [];
    this.turns = Array.isArray(def.turns)
      ? def.turns.map((t) => Turn.create(t, this)).sort((a, b) => a.seq - b.seq)
      : [];
    this.callSession = def.callSession ? CallSession.create(def.callSession, this) : null;
    this.weaveLease = def.weaveLease?.inhabitantId ? { ...def.weaveLease } : null;

    if (house?.id && !this.houseId) {
      this.houseId = house.id;
    }
  }

  static create(def = {}, house = null) {
    const parsed = typeof def === 'string' ? JSON.parse(def) : def;
    const kind = parsed?.kind ?? 'common';
    if (kind === 'project') return ProjectRoom.create(parsed, house);
    if (kind === 'council') return CouncilRoom.create(parsed, house);
    if (kind === 'private') return PrivateRoom.create(parsed, house);
    return CommonRoom.create(parsed, house);
  }

  getTurn(turnId) {
    return this.turns.find((t) => t.id === turnId) ?? null;
  }

  getSeal(sealId) {
    return this.seals.find((s) => s.id === sealId) ?? null;
  }

  getReceipt(receiptId) {
    return this.receipts.find((r) => r.id === receiptId) ?? null;
  }

  get activeSeals() {
    return this.seals.filter((s) => s.isSealed);
  }

  get latestActiveSeal() {
    const active = this.activeSeals;
    return active.length ? active[active.length - 1] : null;
  }

  /** Episodes woven for this room, oldest first. */
  get episodes() {
    return (this.house?.memory?.episodes ?? [])
      .filter((e) => e.roomId === this.id)
      .slice()
      .sort(
        (a, b) =>
          Number(a.toTurnSeq || 0) - Number(b.toTurnSeq || 0) ||
          String(a.createdAt || '').localeCompare(String(b.createdAt || ''))
      );
  }

  /** Highest turn seq already summarized by an episode (0 when nothing is woven). */
  get maxWovenSeq() {
    return this.episodes.reduce((max, ep) => Math.max(max, Number(ep.toTurnSeq || 0)), 0);
  }

  /**
   * Turns since the most recent `MemoryEpisode` woven for this room.
   */
  get unwovenTurns() {
    const maxWovenSeq = this.maxWovenSeq;
    return this.turns.filter((t) => !t.sealedStub && t.seq > maxWovenSeq);
  }

  /**
   * Turns not yet summarized by an episode, counted from the room's sequence rather than from the
   * turns loaded here (a room only holds its recent turns in memory).
   */
  get unwovenCount() {
    return Math.max(0, Number(this.lastTurnSeq || 0) - this.maxWovenSeq);
  }

  /** True while older turns exist that this room has not loaded. */
  get hasEarlierTurns() {
    const first = this.turns[0]?.seq;
    return Boolean(first && first > 1);
  }

  /** Seq of the newest turn held in memory (0 when none). */
  get lastLoadedSeq() {
    return this.turns[this.turns.length - 1]?.seq ?? 0;
  }

  /** True while newer turns exist that this room has not loaded (the window is detached from the live tail). */
  get hasLaterTurns() {
    return this.detachedFromTail && this.lastLoadedSeq < Number(this.lastTurnSeq || 0);
  }

  /**
   * Drops the `count` oldest turns held in memory, so a bounded window can slide forward. The room's
   * sequence numbers are untouched: the turns are still there, just not loaded.
   */
  trimOldest(count) {
    const n = Math.min(Math.max(0, Math.floor(count) || 0), this.turns.length);
    if (n > 0) this.turns.splice(0, n);
    if (n > 0) this.pruneReceipts();
    return n;
  }

  /**
   * Drops the `count` newest turns held in memory. The window now stops short of the live tail, so the
   * room is marked detached until it is re-attached by paging forward or reloading the latest turns.
   */
  trimNewest(count) {
    const n = Math.min(Math.max(0, Math.floor(count) || 0), this.turns.length);
    if (n > 0) {
      this.turns.splice(this.turns.length - n, n);
      this.detachedFromTail = true;
      this.pruneReceipts();
    }
    return n;
  }

  /**
   * Marks the window as reaching the live tail again, once paging forward has loaded the newest turn.
   * Until then `upsertTurn` keeps live turns out of the window (see `detachedFromTail`).
   */
  reattachToTail() {
    this.detachedFromTail = false;
  }

  /**
   * Replaces the whole window with the room's latest turns (the same shape a fresh load returns) and
   * re-attaches it to the live tail. Edits `turns` in place so existing reactive views stay bound.
   */
  replaceWithLatest(turnDefs = []) {
    const next = turnDefs.map((t) => (t?.isTurn ? t : Turn.create(t, this))).sort((a, b) => a.seq - b.seq);
    this.turns.splice(0, this.turns.length, ...next);
    for (const t of next) t.room = this;
    const newest = this.lastLoadedSeq;
    if (newest > this.lastTurnSeq) this.lastTurnSeq = newest;
    this.detachedFromTail = false;
    this.pruneReceipts();
  }

  /**
   * Keeps the receipts a window needs: those its loaded turns point at, plus the newest few (what a
   * fresh load carries). Older receipts are fetched again with the turns they belong to.
   */
  pruneReceipts(keepNewest = 50) {
    if (this.receipts.length <= keepNewest) return;
    const needed = new Set(this.turns.map((t) => t.readReceiptId).filter(Boolean));
    const newest = new Set(
      this.receipts
        .slice()
        .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
        .slice(0, keepNewest)
        .map((r) => r.id)
    );
    const kept = this.receipts.filter((r) => needed.has(r.id) || newest.has(r.id));
    if (kept.length !== this.receipts.length) this.receipts.splice(0, this.receipts.length, ...kept);
  }

  /** The weave lease, only while it has not expired. */
  get activeWeaveLease() {
    const lease = this.weaveLease;
    if (!lease?.inhabitantId) return null;
    const expires = lease.expiresAt ? new Date(lease.expiresAt).getTime() : 0;
    if (!expires || expires <= Date.now()) return null;
    return { ...lease, inhabitant: this.house?.getInhabitant(lease.inhabitantId) ?? null };
  }

  /**
   * What a reader needs to catch up on this room without replaying it: the most recent
   * `fullCount` episodes in full, and a one-line index of the `indexMax` episodes before them.
   *
   * The index is bounded on purpose. A room that runs for years would otherwise grow every read by a
   * line per episode, forever. Episodes older than the index are not lost: the last line says how
   * many there are and sends the reader to `house_search` (by topic, or by `from`/`to` date), which
   * finds them and names the exact turns to read. `episodeIds` lists only what was delivered (full
   * or indexed), so a receipt never claims a reader saw an episode it was not shown.
   */
  buildEpisodeSpine({ fullCount = 3, indexMax = 25 } = {}) {
    const all = this.episodes;
    const recent = fullCount > 0 ? all.slice(-fullCount) : [];
    const older = all.slice(0, all.length - recent.length);
    const indexed = indexMax > 0 ? older.slice(-indexMax) : [];
    const omitted = older.length - indexed.length;
    const lines = [];
    if (older.length) {
      lines.push(`### Earlier episodes in #${this.slug} (ask for the turn range to read them)`);
      if (omitted > 0) {
        lines.push(
          `- …and ${omitted} still earlier episode${omitted === 1 ? '' : 's'}, back to ${older[0].episodeDate}, ` +
            `not listed here. Use house_search with a topic, or from/to dates, to find them.`
        );
      }
      for (const ep of indexed) {
        lines.push(`- ${ep.episodeDate} · ${ep.title} · turns #${ep.fromTurnSeq}–#${ep.toTurnSeq} · \`${ep.id}\``);
      }
      lines.push('');
    }
    for (const ep of recent) {
      lines.push(ep.toMarkdown(), '');
    }
    return {
      recent,
      older,
      indexed,
      omitted,
      episodeIds: [...indexed, ...recent].map((ep) => ep.id),
      maxWovenSeq: this.maxWovenSeq,
      markdown: lines.join('\n').trim(),
    };
  }

  /**
   * Returns ordered Turn projections permitted for `viewer` under active seals.
   * For AI inhabitants (`viewer.kind === 'ai'`), sealed sibling turns are omitted
   * completely so neither their text nor existence biases independent first readings.
   */
  visibleTurnsFor(viewer, turns = this.turns) {
    const result = [];
    for (const turn of turns) {
      const seal = turn.seal;
      if (seal && seal.hidesTurnFrom(turn, viewer)) {
        if (viewer?.kind === 'human') {
          result.push(Turn.create(turn.toVisibleDef(viewer), this));
        }
        continue;
      }
      result.push(turn);
    }
    return result.sort((a, b) => a.seq - b.seq);
  }

  /**
   * Upserts a Turn (deduplicating optimistic `commandId` or matching `id`) and
   * keeps `this.turns` sorted by chronological `turn.seq` without replacing the array.
   */
  upsertTurn(turnDef, { force = false } = {}) {
    const incoming = turnDef?.isTurn ? turnDef : Turn.create(turnDef, this);
    incoming.room = this;

    const existingIdx = this.turns.findIndex(
      (t) =>
        (incoming.id && t.id === incoming.id) ||
        (incoming.commandId && t.commandId && t.commandId === incoming.commandId)
    );

    if (existingIdx >= 0) {
      this.turns.splice(existingIdx, 1, incoming);
    } else if (this.detachedFromTail && !force && incoming.seq > this.lastLoadedSeq) {
      // A live turn arriving while the window is parked in history: only the sequence moves. The
      // turn is fetched when the reader pages forward or jumps to the latest. (`force` is for
      // paging itself, which deliberately appends turns just past the window.)
    } else {
      // Insert in chronological `seq` order so unveiled sealed turns land in place
      const insertAt = this.turns.findIndex((t) => t.seq > incoming.seq);
      if (insertAt === -1) {
        this.turns.push(incoming);
      } else {
        this.turns.splice(insertAt, 0, incoming);
      }
    }
    if (incoming.seq > this.lastTurnSeq) {
      this.lastTurnSeq = incoming.seq;
    }
    return incoming;
  }

  upsertSeal(sealDef) {
    const incoming = sealDef?.isSeal ? sealDef : Seal.create(sealDef, this);
    incoming.room = this;
    const idx = this.seals.findIndex((s) => s.id === incoming.id);
    if (idx >= 0) {
      this.seals.splice(idx, 1, incoming);
    } else {
      this.seals.push(incoming);
    }
    return incoming;
  }

  upsertReceipt(receiptDef) {
    const incoming = receiptDef?.isReadReceipt
      ? receiptDef
      : ReadReceipt.create(receiptDef, this);
    incoming.room = this;
    const idx = this.receipts.findIndex((r) => r.id === incoming.id);
    if (idx >= 0) {
      this.receipts.splice(idx, 1, incoming);
    } else {
      this.receipts.push(incoming);
    }
    return incoming;
  }

  toTranscriptMarkdown() {
    const lines = [`# Room Transcript — #${this.slug} (${this.name})`, ''];
    for (const turn of this.turns) {
      if (turn.sealedStub) continue;
      const authorName = turn.author?.name ?? turn.authorId;
      const originNote = turn.origin === 'imported' ? ' *(imported packet)*' : '';
      lines.push(`## ${authorName} · #${turn.seq} · ${turn.createdAt}${originNote}`);
      lines.push('');
      lines.push(turn.body || '*(attachment)*');
      for (const att of turn.attachments) {
        lines.push(`- Attachment [${att.kind}]: \`${att.fileName || att.r2Key}\``);
      }
      lines.push('');
    }
    return lines.join('\n');
  }

  get def() {
    const base = buildDef(this);
    base.turns = this.turns.map(getDef);
    base.seals = this.seals.map(getDef);
    base.receipts = this.receipts.map(getDef);
    base.callSession = this.callSession ? getDef(this.callSession) : null;
    return base;
  }
}

export class CommonRoom extends Room {
  kind = 'common';
  static create(def = {}, house = null) {
    return new CommonRoom({ ...def, kind: 'common' }, house);
  }
}

export class ProjectRoom extends Room {
  static props = [...Room.props, 'category'];
  kind = 'project';
  constructor(def = {}, house = null) {
    super({ ...def, kind: 'project' }, house);
    this.category = def.category ?? '';
  }
  static create(def = {}, house = null) {
    return new ProjectRoom(def, house);
  }
}

export class CouncilRoom extends Room {
  kind = 'council';
  static create(def = {}, house = null) {
    return new CouncilRoom({ ...def, kind: 'council' }, house);
  }
}

export class PrivateRoom extends Room {
  static props = [...Room.props, 'ownerInhabitantId'];
  kind = 'private';
  constructor(def = {}, house = null) {
    super({ ...def, kind: 'private' }, house);
    this.ownerInhabitantId = def.ownerInhabitantId ?? null;
  }
  static create(def = {}, house = null) {
    return new PrivateRoom(def, house);
  }
}
