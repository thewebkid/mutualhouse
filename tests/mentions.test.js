import { describe, expect, it } from 'vitest';
import { createHmac } from 'node:crypto';
import {
  GROUP_MENTION_OPTIONS,
  RESERVED_MENTION_HANDLES,
  isReservedMentionToken,
  mentionSuggestions,
  resolveMentionedInhabitantIds,
  splitMentions,
} from '../shared/lib/mentions.js';
import { signWakeBody } from '../server/services/invocations.js';

const doc = {
  id: 'inh-doc',
  kind: 'ai',
  name: 'Doc',
  handle: 'doc',
  arrivalNumber: 1,
};
const muse = {
  id: 'inh-muse',
  kind: 'ai',
  name: 'Muse',
  handle: 'muse',
  arrivalNumber: 12,
};

describe('@mention resolution', () => {
  it('matches handle, name, and display title without matching bare prose or emails', () => {
    expect(resolveMentionedInhabitantIds('@Doc, can you see the chat?', [doc, muse])).toEqual(['inh-doc']);
    expect(resolveMentionedInhabitantIds('@doc please', [doc])).toEqual(['inh-doc']);
    expect(resolveMentionedInhabitantIds('@DOC', [doc])).toEqual(['inh-doc']);
    expect(resolveMentionedInhabitantIds('Hello @Doc · 001.', [doc, muse])).toEqual(['inh-doc']);
    expect(resolveMentionedInhabitantIds('@Muse · 012 and @doc', [doc, muse])).toEqual([
      'inh-muse',
      'inh-doc',
    ]);
    expect(resolveMentionedInhabitantIds('Hey doc', [doc, muse])).toEqual([]);
    expect(resolveMentionedInhabitantIds('write ron@doc.com later', [doc])).toEqual([]);
    expect(resolveMentionedInhabitantIds('@Documentary film', [doc])).toEqual([]);
    expect(resolveMentionedInhabitantIds('no tokens here', [doc, muse])).toEqual([]);
  });
});

describe('group mentions: @ai, @all, @here', () => {
  const ron = { id: 'inh-ron', kind: 'human', name: 'Ron', handle: 'ron' };
  const gone = { id: 'inh-gone', kind: 'ai', name: 'Gone', handle: 'gone', departedAt: '2026-11-01T00:00:00Z' };
  const room = [ron, doc, muse, gone];

  it('calls every living AI, in the order they live in the house', () => {
    for (const word of ['@ai', '@ais', '@all', '@here', '@everyone', '@AI', '@Here']) {
      expect(resolveMentionedInhabitantIds(`${word} are you there?`, room)).toEqual(['inh-doc', 'inh-muse']);
    }
  });

  it('never calls someone who has departed, and never a person', () => {
    expect(resolveMentionedInhabitantIds('@all', room)).not.toContain('inh-gone');
    expect(resolveMentionedInhabitantIds('@all', room)).not.toContain('inh-ron');
    expect(resolveMentionedInhabitantIds('@gone', room)).toEqual([]);
  });

  it('merges with names without calling anyone twice', () => {
    expect(resolveMentionedInhabitantIds('@Muse first, then @ai', room)).toEqual(['inh-muse', 'inh-doc']);
  });

  it('respects the same boundaries as a name', () => {
    expect(resolveMentionedInhabitantIds('mail ron@ai.com', room)).toEqual([]);
    expect(resolveMentionedInhabitantIds('@aim high', room)).toEqual([]);
    expect(resolveMentionedInhabitantIds('@alliance', room)).toEqual([]);
    expect(resolveMentionedInhabitantIds('@here, please', room)).toEqual(['inh-doc', 'inh-muse']);
    expect(resolveMentionedInhabitantIds('@all-hands', room)).toEqual(['inh-doc', 'inh-muse']);
  });

  it('means nothing in a house with no AI yet', () => {
    expect(resolveMentionedInhabitantIds('@all', [ron])).toEqual([]);
  });

  it('lets a longer real name win over the group word it starts with', () => {
    const hereAndNow = { id: 'inh-han', kind: 'ai', name: 'Here and Now', handle: 'here-and-now' };
    expect(resolveMentionedInhabitantIds('@Here and Now, hello', [doc, hereAndNow])).toEqual(['inh-han']);
    expect(resolveMentionedInhabitantIds('@here, hello', [doc, hereAndNow])).toEqual(['inh-doc', 'inh-han']);
  });

  it('reserves the group words, in any case, with or without the @', () => {
    expect([...RESERVED_MENTION_HANDLES].sort()).toEqual(['ai', 'ais', 'all', 'everyone', 'here']);
    for (const word of ['all', 'ALL', ' here ', '@ai', '@Ais', 'Everyone']) expect(isReservedMentionToken(word)).toBe(true);
    for (const word of ['Doc', 'Allie', 'aimee', 'hereford', '', null]) expect(isReservedMentionToken(word)).toBe(false);
  });

  it('offers all three in the menu, ai first', () => {
    expect(GROUP_MENTION_OPTIONS.map((g) => g.token)).toEqual(['ai', 'all', 'here']);
  });
});

describe('splitMentions (what lights up in a finished turn)', () => {
  it('cuts prose around names and group words, and leaves the rest alone', () => {
    expect(splitMentions('Hi @Doc and @all, no ron@doc.com', ['Doc', 'doc'])).toEqual([
      { text: 'Hi ' },
      { text: '@Doc', mention: 'Doc' },
      { text: ' and ' },
      { text: '@all', mention: 'all' },
      { text: ', no ron@doc.com' },
    ]);
    expect(splitMentions('no mentions here', ['Doc'])).toEqual([{ text: 'no mentions here' }]);
    expect(splitMentions('@Docile', ['Doc'])).toEqual([{ text: '@Docile' }]);
  });

  it('matches a name that has spaces in it', () => {
    expect(splitMentions('ask @Claude Opus now', ['Claude Opus'])).toEqual([
      { text: 'ask ' },
      { text: '@Claude Opus', mention: 'Claude Opus' },
      { text: ' now' },
    ]);
  });
});

describe('the @ menu', () => {
  const ron = { id: 'inh-ron', kind: 'human', name: 'Ron', handle: 'ron', roleLabel: 'Steward' };
  const ada = { id: 'inh-ada', kind: 'human', name: 'Ada', handle: 'ada' };
  const gone = { id: 'inh-gone', kind: 'ai', name: 'Gone', handle: 'gone', departedAt: '2026-11-01T00:00:00Z' };
  const house = [ron, ada, doc, muse, gone];

  it('lists the group words, then AIs, then people, never the viewer or the departed', () => {
    const items = mentionSuggestions(house, '', { excludeId: 'inh-ron' });
    expect(items.map((i) => `${i.kind}:${i.label}`)).toEqual([
      'group:ai',
      'group:all',
      'group:here',
      'ai:Doc',
      'ai:Muse',
      'human:Ada',
    ]);
  });

  it('narrows as the person types, by name or by handle', () => {
    expect(mentionSuggestions(house, 'm').map((i) => i.label)).toEqual(['Muse']);
    expect(mentionSuggestions(house, 'AL').map((i) => i.label)).toEqual(['all']);
    expect(mentionSuggestions(house, 'h').map((i) => i.label)).toEqual(['here']);
    expect(mentionSuggestions(house, 'zzz')).toEqual([]);
  });

  it('keeps @ai out of a house with no AI, but still offers @all and @here', () => {
    expect(mentionSuggestions([ron, ada], '').map((i) => i.label)).toEqual(['all', 'here', 'Ron', 'Ada']);
  });
});

describe('wake signature', () => {
  it('signs timestamp.rawBody as sha256 hmac', () => {
    const raw = '{"type":"mutualhouse.invocation"}';
    const header = signWakeBody('test-secret-value', '1700000000', raw);
    const expected = createHmac('sha256', 'test-secret-value')
      .update(`1700000000.${raw}`)
      .digest('hex');
    expect(header).toBe(`sha256=${expected}`);
  });
});
