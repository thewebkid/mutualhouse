import { beforeEach, describe, expect, it, vi } from 'vitest';
import { House } from '../shared/models/index.js';
import {
  EDGE_TURNS,
  MAX_TURNS,
  PAGE_TURNS,
  overflowAfter,
  sentinelIndex,
} from '../client/src/lib/timeline-buffer.js';

// The orchestration module talks to the server and to app state; here only the windowing matters
const api = vi.hoisted(() => ({ getRoomTurns: vi.fn() }));
vi.mock('../client/src/lib/api.js', () => ({ api }));
vi.mock('../client/src/lib/state.js', () => ({
  globalState: { activeHouse: null, ui: {} },
  getActiveRoom: () => null,
  showError: () => {},
  showNotice: () => {},
}));

const { jumpToLatestTurns, loadEarlierTurns, loadLaterTurns, openRoomWindow } = await import(
  '../client/src/lib/mut/house-orchestration.js'
);

const ROOM_ID = 'room-common';

function turnDef(seq, extra = {}) {
  return {
    id: `turn-${seq}`,
    seq,
    roomId: ROOM_ID,
    houseId: 'house-1',
    authorId: 'inh-ron',
    body: `Turn number ${seq}`,
    createdAt: new Date(Date.UTC(2026, 8, 1, 0, seq)).toISOString(),
    ...extra,
  };
}

const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

/** A room of `total` turns in which only seq `from..to` are loaded, with `episodes` summaries. */
function makeRoom({ total = 1000, from = total - 49, to = total, episodes = 0 } = {}) {
  const house = House.create({
    id: 'house-1',
    slug: 'h',
    name: 'H',
    viewerInhabitantId: 'inh-ron',
    inhabitants: [{ id: 'inh-ron', kind: 'human', name: 'Ron', handle: 'ron', isFounder: true, presence: 'participating' }],
    rooms: [
      {
        id: ROOM_ID,
        slug: 'common-room',
        name: 'Common Room',
        kind: 'common',
        lastTurnSeq: total,
        turns: range(from, to).map((seq) => turnDef(seq)),
      },
    ],
    memory: {
      episodes: range(1, episodes).map((n) => ({
        id: `ep-${n}`,
        houseId: 'house-1',
        roomId: ROOM_ID,
        slug: `ep-${n}`,
        title: `Episode ${n}`,
        episodeDate: `2026-01-${String(((n - 1) % 28) + 1).padStart(2, '0')}`,
        fromTurnSeq: n * 10 - 9,
        toTurnSeq: n * 10,
        authorInhabitantId: 'inh-ron',
      })),
      summaries: [],
    },
    constitutions: [],
  });
  return house.getRoom(ROOM_ID);
}

/** Answers the turns route the way the server does, for a room of `total` turns. */
function serveTurns(total) {
  api.getRoomTurns.mockImplementation(async (_roomId, { fromSeq, toSeq, limit = 50 } = {}) => {
    let seqs;
    if (fromSeq) seqs = range(fromSeq, Math.min(toSeq ?? total, total)).slice(0, limit);
    else seqs = range(1, Math.min(toSeq ?? total, total)).slice(-limit);
    const first = seqs[0] ?? fromSeq ?? 0;
    const last = seqs[seqs.length - 1] ?? 0;
    return {
      turns: seqs.map((seq) => turnDef(seq)),
      receipts: [],
      window: { fromSeq: first, toSeq: last, hasEarlier: first > 1, hasLater: last < total },
    };
  });
}

beforeEach(() => api.getRoomTurns.mockReset());

describe('the buffering numbers', () => {
  it('triggers on the 5th turn from an edge, and handles a short window', () => {
    expect(EDGE_TURNS).toBe(5);
    expect(sentinelIndex(50, 'top')).toBe(4);
    expect(sentinelIndex(50, 'bottom')).toBe(45);
    // The same rule is the gentle curve: ~10% of a 50-turn window, ~7% of 75, ~5% of 100
    expect(Math.round((EDGE_TURNS / 50) * 100)).toBe(10);
    expect(Math.round((EDGE_TURNS / 75) * 100)).toBe(7);
    expect(Math.round((EDGE_TURNS / 100) * 100)).toBe(5);
    expect(sentinelIndex(3, 'top')).toBe(2);
    expect(sentinelIndex(3, 'bottom')).toBe(0);
    expect(sentinelIndex(0, 'top')).toBe(-1);
  });

  it('says how many turns to drop to stay within the cap', () => {
    expect(PAGE_TURNS).toBe(25);
    expect(overflowAfter(MAX_TURNS)).toBe(0);
    expect(overflowAfter(MAX_TURNS + PAGE_TURNS)).toBe(PAGE_TURNS);
  });
});

describe('a Room as a sliding window over its turns', () => {
  it('knows what it holds apart from what the room has', () => {
    const room = makeRoom({ total: 3000, from: 2951, to: 3000 });
    expect(room.turns).toHaveLength(50);
    expect(room.hasEarlierTurns).toBe(true);
    expect(room.lastLoadedSeq).toBe(3000);
    expect(room.detachedFromTail).toBe(false);
    expect(room.hasLaterTurns).toBe(false);
  });

  it('drops the oldest turns without touching the room sequence', () => {
    const room = makeRoom({ total: 500, from: 301, to: 500 });
    expect(room.trimOldest(25)).toBe(25);
    expect(room.turns[0].seq).toBe(326);
    expect(room.lastTurnSeq).toBe(500);
    expect(room.detachedFromTail).toBe(false);
    expect(room.trimOldest(10_000)).toBe(175); // never more than it holds
  });

  it('parks the window in history when its newest turns are dropped', () => {
    const room = makeRoom({ total: 500, from: 301, to: 500 });
    room.trimNewest(25);
    expect(room.lastLoadedSeq).toBe(475);
    expect(room.detachedFromTail).toBe(true);
    expect(room.hasLaterTurns).toBe(true);
  });

  it('keeps a live turn out of a parked window instead of splicing it in with a hole behind it', () => {
    const room = makeRoom({ total: 500, from: 301, to: 500 });
    room.trimNewest(25);

    room.upsertTurn(turnDef(501));
    expect(room.lastLoadedSeq).toBe(475); // not placed under the reader
    expect(room.lastTurnSeq).toBe(501); // but the room knows it exists
    expect(room.hasLaterTurns).toBe(true);

    // Paging is allowed to append just past the window
    room.upsertTurn(turnDef(476), { force: true });
    expect(room.lastLoadedSeq).toBe(476);
  });

  it('still updates a turn it already holds while parked (an edit or an unveiled reading)', () => {
    const room = makeRoom({ total: 500, from: 301, to: 500 });
    room.trimNewest(25);
    room.upsertTurn(turnDef(400, { body: 'Edited' }));
    expect(room.turns.find((t) => t.seq === 400).body).toBe('Edited');
    expect(room.turns.filter((t) => t.seq === 400)).toHaveLength(1);
  });

  it('flows live turns again once re-attached to the tail', () => {
    const room = makeRoom({ total: 500, from: 301, to: 500 });
    room.trimNewest(25);
    room.reattachToTail();
    room.upsertTurn(turnDef(501));
    expect(room.lastLoadedSeq).toBe(501);
  });

  it('replaces the window with the latest turns and re-attaches', () => {
    const room = makeRoom({ total: 500, from: 101, to: 150 });
    room.trimNewest(10);
    expect(room.detachedFromTail).toBe(true);
    room.replaceWithLatest(range(451, 500).map((seq) => turnDef(seq)));
    expect(room.turns[0].seq).toBe(451);
    expect(room.lastLoadedSeq).toBe(500);
    expect(room.lastTurnSeq).toBe(500);
    expect(room.detachedFromTail).toBe(false);
  });

  it('lets go of receipts for turns that are no longer loaded, but keeps the newest', () => {
    const room = makeRoom({ total: 500, from: 301, to: 500 });
    for (let n = 1; n <= 120; n += 1) {
      room.upsertReceipt({
        id: `rcpt-${n}`,
        houseId: 'house-1',
        roomId: ROOM_ID,
        inhabitantId: 'inh-ron',
        createdAt: new Date(Date.UTC(2026, 8, 1, 0, n)).toISOString(),
      });
    }
    room.turns[0].readReceiptId = 'rcpt-1'; // an old receipt that a loaded turn still points at
    room.trimNewest(1);
    const ids = new Set(room.receipts.map((r) => r.id));
    expect(ids.has('rcpt-1')).toBe(true); // needed by a loaded turn
    expect(ids.has('rcpt-120')).toBe(true); // among the newest
    expect(ids.has('rcpt-2')).toBe(false); // neither
    expect(room.receipts.length).toBeLessThan(120);
  });
});

describe('the episode spine stays bounded however long a room runs', () => {
  it('indexes only the newest 25 older episodes and points at house_search for the rest', () => {
    const room = makeRoom({ total: 1000, episodes: 100 });
    const spine = room.buildEpisodeSpine();

    expect(spine.recent.map((e) => e.id)).toEqual(['ep-98', 'ep-99', 'ep-100']);
    expect(spine.indexed).toHaveLength(25);
    expect(spine.indexed[0].id).toBe('ep-73');
    expect(spine.indexed[24].id).toBe('ep-97');
    expect(spine.omitted).toBe(72);
    expect(spine.markdown).toContain('…and 72 still earlier episodes');
    expect(spine.markdown).toContain('house_search');
    expect(spine.markdown).not.toContain('Episode 50'); // an omitted one is not listed

    // The receipt claims only what the reader was shown
    expect(spine.episodeIds).toHaveLength(28);
    expect(spine.episodeIds).not.toContain('ep-1');
  });

  it('is unchanged for a young room', () => {
    const room = makeRoom({ total: 100, episodes: 10 });
    const spine = room.buildEpisodeSpine();
    expect(spine.omitted).toBe(0);
    expect(spine.indexed).toHaveLength(7);
    expect(spine.markdown).not.toContain('still earlier');
    expect(spine.episodeIds).toHaveLength(10);
  });
});

describe('paging a room through its history', () => {
  it('loads 25 older turns and slides the window back while staying under the cap', async () => {
    serveTurns(1000);
    const room = makeRoom({ total: 1000, from: 951, to: 1000 });

    await loadEarlierTurns(room);
    expect(room.turns[0].seq).toBe(926);
    expect(room.turns).toHaveLength(75);
    expect(room.detachedFromTail).toBe(false);
    expect(api.getRoomTurns).toHaveBeenCalledWith(ROOM_ID, { toSeq: 950, limit: PAGE_TURNS });
  });

  it('drops the newest turns once past the cap, and parks the window in history', async () => {
    serveTurns(1000);
    const room = makeRoom({ total: 1000, from: 951, to: 1000 });

    // Seven pages: 50 + 7 * 25 = 225 turns requested, so the window holds at most 200
    for (let page = 0; page < 7; page += 1) await loadEarlierTurns(room);

    expect(room.turns.length).toBeLessThanOrEqual(MAX_TURNS);
    expect(room.turns[0].seq).toBe(951 - 7 * PAGE_TURNS);
    expect(room.detachedFromTail).toBe(true);
    expect(room.lastLoadedSeq).toBeLessThan(1000);
    expect(room.hasLaterTurns).toBe(true);
    // A contiguous window, no holes
    for (let i = 1; i < room.turns.length; i += 1) expect(room.turns[i].seq).toBe(room.turns[i - 1].seq + 1);
  });

  it('shares one fetch between two timelines asking at once', async () => {
    serveTurns(1000);
    const room = makeRoom({ total: 1000, from: 951, to: 1000 });
    await Promise.all([loadEarlierTurns(room), loadEarlierTurns(room), loadEarlierTurns(room)]);
    expect(api.getRoomTurns).toHaveBeenCalledTimes(1);
    expect(room.turns).toHaveLength(75);
  });

  it('pages forward again, drops the oldest past the cap, and re-attaches at the tail', async () => {
    serveTurns(1000);
    const room = makeRoom({ total: 1000, from: 951, to: 1000 });
    for (let page = 0; page < 9; page += 1) await loadEarlierTurns(room);
    expect(room.detachedFromTail).toBe(true);

    let guard = 0;
    while (room.hasLaterTurns && guard < 40) {
      await loadLaterTurns(room);
      guard += 1;
      expect(room.turns.length).toBeLessThanOrEqual(MAX_TURNS);
    }
    expect(room.lastLoadedSeq).toBe(1000);
    expect(room.detachedFromTail).toBe(false);

    // Live turns flow in again
    room.upsertTurn(turnDef(1001));
    expect(room.lastLoadedSeq).toBe(1001);
  });

  it('does nothing when there is nothing in that direction', async () => {
    serveTurns(1000);
    const attached = makeRoom({ total: 1000, from: 951, to: 1000 });
    expect(await loadLaterTurns(attached)).toBe(0);
    const start = makeRoom({ total: 1000, from: 1, to: 50 });
    expect(await loadEarlierTurns(start)).toBe(0);
    expect(api.getRoomTurns).not.toHaveBeenCalled();
  });

  it('jumps back to the latest turns from anywhere in history', async () => {
    serveTurns(1000);
    const room = makeRoom({ total: 1000, from: 101, to: 200 });
    room.trimNewest(1);
    room.upsertTurn(turnDef(1000)); // arrived live while parked: held back, but counted
    expect(room.detachedFromTail).toBe(true);

    await jumpToLatestTurns(room);
    expect(room.detachedFromTail).toBe(false);
    expect(room.lastLoadedSeq).toBe(1000);
    expect(room.turns[0].seq).toBeGreaterThan(900);
  });
});

describe('opening a room', () => {
  it('brings a room that was left parked in history back to its latest turns', async () => {
    serveTurns(1000);
    const room = makeRoom({ total: 1000, from: 101, to: 200 });
    room.trimNewest(1);
    const release = await openRoomWindow(room);
    expect(room.detachedFromTail).toBe(false);
    expect(room.lastLoadedSeq).toBe(1000);
    release();
  });

  it('cuts back a window that grew while open, but not for a second view of the same room', async () => {
    serveTurns(1000);
    const room = makeRoom({ total: 1000, from: 801, to: 1000 });
    const first = await openRoomWindow(room);
    expect(room.turns).toHaveLength(100);

    // The call drawer opens the same room while the stage is still showing it
    await loadEarlierTurns(room);
    const lengthBefore = room.turns.length;
    const second = await openRoomWindow(room);
    expect(room.turns).toHaveLength(lengthBefore);

    second();
    first();
    // Everyone has left; the next open starts clean again
    const again = await openRoomWindow(room);
    expect(room.turns.length).toBeLessThanOrEqual(100);
    again();
  });
});
