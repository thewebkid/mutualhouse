/**
 * How a room's timeline buffers history. One place for the numbers, so the component, the
 * orchestration commands and the tests all agree on them.
 *
 * The model is a sliding window over a room's turns, the way Slack and Teams do it:
 *
 *   - The room opens on its latest `INITIAL_TURNS` (the server decides that; see
 *     `INITIAL_TURNS_PER_ROOM` in house-service.js).
 *   - When the reader scrolls into the first `EDGE_TURNS` turns of the window, the next `PAGE_TURNS`
 *     older turns are loaded. The same applies at the other end while the window is parked in
 *     history. This is a "5th turn from the edge" trigger, not a scroll percentage, so it is the same
 *     gentle ~10% of a 50-turn window, ~7% of 75, ~5% of 100 and so on, with no per-size tuning, and
 *     it holds for any turn height. (It is a position test, not an intersection: turns can be taller
 *     than a fifth of the viewport, so the 5th turn is not always "visible" at the very top.)
 *   - The window never holds more than `MAX_TURNS`. Loading at one end drops the same count from the
 *     other, so memory and DOM size stay flat however far someone scrolls. Dropped turns are not
 *     lost; they are one scroll away again.
 *
 * Real DOM, not virtualization, on purpose: at 200 turns the browser handles it comfortably, and
 * text selection, Ctrl+F and screen readers keep working across everything that is rendered.
 */

/** Turns fetched per page at either edge. */
export const PAGE_TURNS = 25;

/** The most turns a room's window holds in memory (and in the DOM) at once. */
export const MAX_TURNS = 200;

/**
 * The window re-trims to this once a reader is back at the live tail and settled, so a room left
 * open for days does not keep everything it ever received live.
 */
export const RESTING_TURNS = 100;

/** A turn this many places in from an edge of the window is the one that triggers loading. */
export const EDGE_TURNS = 5;

/**
 * After a page lands, wait this long before the next may start. A reader dragging the scrollbar thumb
 * keeps asking; this paces the fetches so each page can settle (and the thumb slide) before the next.
 */
export const COOLDOWN_MS = 200;

/**
 * Index of the turn that carries the "load more" sentinel at the top (`side: 'top'`) or bottom
 * (`'bottom'`) of a window of `count` turns. Short windows use their outermost turn.
 */
export function sentinelIndex(count, side) {
  if (count <= 0) return -1;
  const depth = Math.min(EDGE_TURNS, count) - 1;
  return side === 'top' ? depth : count - 1 - depth;
}

/** How many turns to drop from the far edge after `incoming` more were added, to stay within `MAX_TURNS`. */
export function overflowAfter(count) {
  return Math.max(0, count - MAX_TURNS);
}
