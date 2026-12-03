import { describe, expect, it, vi } from 'vitest';
import { canInspectTurn, unmentionedNames, weaveLabel } from '../client/src/lib/turn-display.js';
import {
  SWIPE_MAX,
  SWIPE_TRIGGER,
  classifySwipe,
  createSwipeReply,
  shouldCommitSwipe,
  swipeProgress,
  swipeTravel,
} from '../client/src/lib/swipe-reply.js';

describe('canInspectTurn', () => {
  it('is true for AI turns and anything with a receipt', () => {
    expect(canInspectTurn({ author: { isAi: true } })).toBe(true);
    expect(canInspectTurn({ readReceiptId: 'r' })).toBe(true);
    expect(canInspectTurn({ author: { isAi: false } })).toBe(false);
    expect(canInspectTurn(null)).toBe(false);
  });
});

describe('weaveLabel', () => {
  it('quotes the turn range when numbers are shown', () => {
    expect(weaveLabel({ name: 'Doc', fromSeq: 1, toSeq: 96, showNumbers: true })).toBe(
      'Doc is reading and summarizing turns #1–#96'
    );
  });

  it('says how many turns, not which numbers, when they are hidden', () => {
    expect(weaveLabel({ name: 'Doc', fromSeq: 1, toSeq: 96 })).toBe('Doc is reading and summarizing 96 turns');
    expect(weaveLabel({ name: 'Doc', fromSeq: 5, toSeq: 5 })).toBe('Doc is reading and summarizing 1 turn');
  });

  it('falls back to the range if the numbers make no sense as a count', () => {
    expect(weaveLabel({ name: 'Doc', fromSeq: undefined, toSeq: undefined })).toContain('turns #');
  });
});

describe('unmentionedNames', () => {
  it('drops names the body already shows as a mention', () => {
    expect(unmentionedNames(['Doc', 'Sam'], 'hey @Doc can you look?')).toEqual(['Sam']);
  });

  it('matches case-insensitively and keeps group-word expansions', () => {
    expect(unmentionedNames(['Doc'], 'hey @doc')).toEqual([]);
    expect(unmentionedNames(['Doc', 'Sam'], '@all please read')).toEqual(['Doc', 'Sam']);
  });

  it('copes with an empty body and empty names', () => {
    expect(unmentionedNames(['Doc'], undefined)).toEqual(['Doc']);
    expect(unmentionedNames([], 'x')).toEqual([]);
  });
});

describe('swipe geometry', () => {
  it('waits until the finger has moved, then picks a direction', () => {
    expect(classifySwipe(3, 2)).toBe('pending');
    expect(classifySwipe(30, 4)).toBe('horizontal');
  });

  it('leaves vertical scrolling and left swipes alone', () => {
    expect(classifySwipe(4, 40)).toBe('ignore');
    expect(classifySwipe(-40, 2)).toBe('ignore');
    expect(classifySwipe(20, 20)).toBe('ignore'); // diagonal is a scroll, not a reply
  });

  it('follows the finger 1:1 to the trigger, then gets heavy, and stops at the max', () => {
    expect(swipeTravel(-10)).toBe(0);
    expect(swipeTravel(40)).toBe(40);
    expect(swipeTravel(SWIPE_TRIGGER)).toBe(SWIPE_TRIGGER);
    expect(swipeTravel(SWIPE_TRIGGER + 40)).toBeLessThan(SWIPE_TRIGGER + 40);
    expect(swipeTravel(SWIPE_TRIGGER + 40)).toBeGreaterThan(SWIPE_TRIGGER);
    expect(swipeTravel(1000)).toBe(SWIPE_MAX);
  });

  it('reports progress from 0 to 1', () => {
    expect(swipeProgress(0)).toBe(0);
    expect(swipeProgress(SWIPE_TRIGGER / 2)).toBeCloseTo(0.5);
    expect(swipeProgress(500)).toBe(1);
    expect(swipeProgress(-5)).toBe(0);
  });

  it('commits only at or past the trigger', () => {
    expect(shouldCommitSwipe(SWIPE_TRIGGER - 1)).toBe(false);
    expect(shouldCommitSwipe(SWIPE_TRIGGER)).toBe(true);
  });
});

describe('createSwipeReply', () => {
  // The smallest DOM that the handler touches: a row with a dataset, attributes and style
  function fakeRow(id = 'turn-1') {
    const attrs = new Map();
    const style = new Map();
    return {
      dataset: { turnId: id },
      attrs,
      style: {
        setProperty: (k, v) => style.set(k, v),
        removeProperty: (k) => style.delete(k),
        props: style,
      },
      setAttribute: (k, v) => attrs.set(k, v),
      removeAttribute: (k) => attrs.delete(k),
    };
  }

  function touchTarget(row, { blocked = false } = {}) {
    return {
      closest: (sel) => {
        if (sel.startsWith('.turn-row')) return row;
        return blocked ? {} : null; // the "own gestures" selector
      },
    };
  }

  const ev = (target, x, y, extra = {}) => ({ pointerType: 'touch', pointerId: 1, target, clientX: x, clientY: y, ...extra });

  it('replies when a rightward drag is released past the trigger', () => {
    const onReply = vi.fn();
    const swipe = createSwipeReply({ onReply });
    const row = fakeRow('turn-9');
    const target = touchTarget(row);

    swipe.down(ev(target, 10, 100));
    swipe.move(ev(target, 40, 102));
    expect(row.attrs.has('data-swiping')).toBe(true);
    expect(row.style.props.get('--swipe-x')).toBe('30px');

    swipe.move(ev(target, 10 + SWIPE_TRIGGER + 4, 104));
    swipe.up(ev(target, 10 + SWIPE_TRIGGER + 4, 104));

    expect(onReply).toHaveBeenCalledWith('turn-9');
    // and the row is put back
    expect(row.attrs.has('data-swiping')).toBe(false);
    expect(row.style.props.size).toBe(0);
  });

  it('does not reply on a short drag, and puts the row back', () => {
    const onReply = vi.fn();
    const swipe = createSwipeReply({ onReply });
    const row = fakeRow();
    const target = touchTarget(row);
    swipe.down(ev(target, 0, 0));
    swipe.move(ev(target, 30, 2));
    swipe.up(ev(target, 30, 2));
    expect(onReply).not.toHaveBeenCalled();
    expect(row.attrs.has('data-swiping')).toBe(false);
  });

  it('lets a vertical scroll go by without ever marking the row', () => {
    const onReply = vi.fn();
    const swipe = createSwipeReply({ onReply });
    const row = fakeRow();
    const target = touchTarget(row);
    swipe.down(ev(target, 0, 0));
    swipe.move(ev(target, 2, 40));
    swipe.move(ev(target, 120, 80)); // later wandering right changes nothing: the gesture was a scroll
    swipe.up(ev(target, 120, 80));
    expect(row.attrs.has('data-swiping')).toBe(false);
    expect(onReply).not.toHaveBeenCalled();
  });

  it('ignores a mouse or pen, and the browser cancelling the gesture', () => {
    const onReply = vi.fn();
    const swipe = createSwipeReply({ onReply });
    const row = fakeRow();
    const target = touchTarget(row);

    swipe.down(ev(target, 0, 0, { pointerType: 'mouse' }));
    swipe.move(ev(target, 200, 0, { pointerType: 'mouse' }));
    swipe.up(ev(target, 200, 0, { pointerType: 'mouse' }));
    expect(onReply).not.toHaveBeenCalled();

    swipe.down(ev(target, 0, 0));
    swipe.move(ev(target, 100, 0));
    swipe.cancel();
    swipe.up(ev(target, 100, 0));
    expect(onReply).not.toHaveBeenCalled();
    expect(row.attrs.has('data-swiping')).toBe(false);
  });

  it('leaves audio players, code and tables to their own horizontal gestures', () => {
    const onReply = vi.fn();
    const swipe = createSwipeReply({ onReply });
    const row = fakeRow();
    const target = touchTarget(row, { blocked: true });
    swipe.down(ev(target, 0, 0));
    swipe.move(ev(target, 120, 0));
    swipe.up(ev(target, 120, 0));
    expect(onReply).not.toHaveBeenCalled();
  });
});
