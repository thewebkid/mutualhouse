// Swipe right on a turn to reply to it (touch only).
//
// Phones have no hover, so the hover toolbar cannot be the only way to reply. This is the gesture
// every messenger taught people: drag the message to the right, release past the threshold. The row
// follows the finger (with some resistance past the threshold) and an arrow fades in behind it.
//
// The geometry is pure and tested (tests/turn-display.test.js). The handler factory touches the DOM
// only through the row it is handed, using `data-swiping` and two CSS custom properties, so it does
// not fight Vue's own class and style patching.

export const SWIPE_TRIGGER = 64; // px of travel that commits a reply
export const SWIPE_MAX = 88; // px the row is ever allowed to travel
const SLOP = 8; // px before we decide which way the finger is going

/** What the finger is doing, once it has moved far enough to tell. Left swipes are ignored. */
export function classifySwipe(dx, dy) {
  if (Math.abs(dx) < SLOP && Math.abs(dy) < SLOP) return 'pending';
  if (dx > 0 && Math.abs(dx) > Math.abs(dy) * 1.2) return 'horizontal';
  return 'ignore';
}

/** How far the row travels for `dx` of finger travel: 1:1 to the trigger, then it gets heavy. */
export function swipeTravel(dx) {
  if (dx <= 0) return 0;
  if (dx <= SWIPE_TRIGGER) return dx;
  return Math.min(SWIPE_MAX, SWIPE_TRIGGER + (dx - SWIPE_TRIGGER) * 0.25);
}

/** 0 to 1: how committed the gesture looks (drives the arrow's opacity). */
export function swipeProgress(dx) {
  return Math.min(1, Math.max(0, dx) / SWIPE_TRIGGER);
}

export function shouldCommitSwipe(dx) {
  return dx >= SWIPE_TRIGGER;
}

// Things that scroll sideways or play themselves keep their own horizontal gestures
const OWN_GESTURES = 'audio, video, input, textarea, pre, table, .rich-editor';

/**
 * Handlers for the timeline's `<ol>` (pointer events bubble, so one set serves every row).
 * `onReply(turnId)` fires when a swipe is released past the threshold.
 */
export function createSwipeReply({ onReply }) {
  let s = null;

  function reset() {
    if (s?.row) {
      s.row.removeAttribute('data-swiping');
      s.row.style.removeProperty('--swipe-x');
      s.row.style.removeProperty('--swipe-progress');
    }
    s = null;
  }

  function down(ev) {
    if (ev.pointerType !== 'touch') return;
    const row = ev.target?.closest?.('.turn-row[data-turn-id]');
    if (!row || ev.target.closest(OWN_GESTURES)) return;
    s = { row, id: row.dataset.turnId, pointerId: ev.pointerId, x: ev.clientX, y: ev.clientY, dx: 0, mode: 'pending' };
  }

  function move(ev) {
    if (!s || ev.pointerId !== s.pointerId) return;
    s.dx = ev.clientX - s.x;
    if (s.mode === 'pending') {
      s.mode = classifySwipe(s.dx, ev.clientY - s.y);
      if (s.mode === 'ignore') return reset();
      if (s.mode === 'horizontal') s.row.setAttribute('data-swiping', '');
    }
    if (s.mode !== 'horizontal') return;
    s.row.style.setProperty('--swipe-x', `${swipeTravel(s.dx)}px`);
    s.row.style.setProperty('--swipe-progress', String(swipeProgress(s.dx)));
  }

  function up(ev) {
    if (!s || ev.pointerId !== s.pointerId) return;
    const commit = s.mode === 'horizontal' && shouldCommitSwipe(s.dx);
    const id = s.id;
    reset();
    if (commit) onReply(id);
  }

  return { down, move, up, cancel: reset };
}
