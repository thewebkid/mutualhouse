// Small pure helpers for how a turn is drawn in the timeline. Pure, so tests/turn-display.test.js covers it.
//
// (A byline-grouping helper, `isContinuation`, lived here while turns were bubbles. It was removed when
// the bubbles were backed out; see commit 4c01607 if grouping ever returns as an option.)

/** A turn has a receipt to inspect when it recorded one, or when an AI wrote it. */
export function canInspectTurn(turn) {
  return Boolean(turn?.readReceiptId || turn?.author?.isAi);
}

/**
 * The room note while an AI writes an episode summary. Turn numbers are only quoted when the reader
 * has chosen to see them; otherwise a count says the same thing without pointing at numbers that are
 * not on screen.
 */
export function weaveLabel({ name = 'Someone', fromSeq, toSeq, showNumbers = false }) {
  const count = Math.max(0, Number(toSeq) - Number(fromSeq) + 1);
  if (showNumbers || !Number.isFinite(count) || count === 0) {
    return `${name} is reading and summarizing turns #${fromSeq}–#${toSeq}`;
  }
  return `${name} is reading and summarizing ${count} ${count === 1 ? 'turn' : 'turns'}`;
}

/**
 * Who a turn called, minus anyone the body already shows as a mention pill. The "→ @Name" line only
 * earns its space when it says something the text does not (a group word like @all expanding to names).
 */
export function unmentionedNames(names = [], body = '') {
  const text = String(body).toLowerCase();
  return names.filter((name) => name && !text.includes(`@${String(name).toLowerCase()}`));
}
