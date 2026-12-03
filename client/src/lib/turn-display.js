// How a run of turns is laid out in the timeline. Pure, so tests/turn-display.test.js covers it.
//
// The timeline groups a person's consecutive messages under a single byline (as Teams and Slack do)
// to save the vertical space a repeated name and time would take. Grouping is conservative: it only
// ever hides a byline that carries no information the reader would miss.

export const GROUP_WINDOW_MS = 5 * 60 * 1000;

/** A turn has a receipt to inspect when it recorded one, or when an AI wrote it. */
export function canInspectTurn(turn) {
  return Boolean(turn?.readReceiptId || turn?.author?.isAi);
}

function dayOf(turn) {
  return String(turn?.createdAt || '').slice(0, 10);
}

/** Whether a turn's byline carries something that must stay visible (a badge, a seal, a provenance). */
function needsOwnByline(turn) {
  if (!turn) return true;
  if (turn.contributionKind && turn.contributionKind !== 'turn') return true; // proposal, decision, ...
  if (turn.packetDrift) return true;
  if (turn.sealId || turn.sealedStub) return true;
  if (turn.origin === 'imported') return true;
  // Every AI turn keeps its own byline: that is where its receipt is, and receipts are disclosure.
  if (canInspectTurn(turn)) return true;
  return false;
}

/**
 * True when `turn` can sit directly under `prev` with no byline of its own: the same person, shortly
 * after, on the same day, and nothing about either turn that wants a byline. Turn numbers need a
 * byline to sit in, so showing them turns grouping off entirely.
 */
export function isContinuation(prev, turn, { showNumbers = false } = {}) {
  if (showNumbers || !prev || !turn) return false;
  if (!turn.authorId || turn.authorId !== prev.authorId) return false;
  if (needsOwnByline(turn) || prev.sealedStub) return false;
  if (dayOf(turn) !== dayOf(prev) || !dayOf(turn)) return false;
  const gap = Date.parse(turn.createdAt) - Date.parse(prev.createdAt);
  return Number.isFinite(gap) && gap >= 0 && gap <= GROUP_WINDOW_MS;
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
