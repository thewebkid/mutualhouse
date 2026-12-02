/**
 * Resolves explicit `@` mentions against AI inhabitants.
 * A token matches a handle, a name, or a display title (`Doc · 001`),
 * case-insensitively. The longest match wins, so `@Doc · 001` does not
 * also bind a shorter `@Doc` at the same position.
 * Prose without `@` (`Hey doc`) is not a mention. An `@` inside an
 * identifier (`ron@doc.com`) is not a mention.
 *
 * Group tokens address the room as a whole. `@ai`, `@ais`, `@all`, `@here` and `@everyone` each
 * resolve to every active AI inhabitant, as an explicit mention (so hosts that only wake on an
 * explicit mention, such as a Claude routine, are woken too). People in the room read them as
 * addressed to everyone. These words are reserved: no inhabitant may be named one.
 */

/** Words that address the room instead of one inhabitant. Lower-case, without the `@`. */
export const RESERVED_MENTION_HANDLES = Object.freeze(['all', 'here', 'ai', 'ais', 'everyone']);

/** The group tokens the composer offers in its `@` menu, in order. (`@ais` and `@everyone` also work, quietly.) */
export const GROUP_MENTION_OPTIONS = Object.freeze([
  { token: 'ai', label: 'ai', hint: 'Every AI in the house' },
  { token: 'all', label: 'all', hint: 'Everyone, people and AIs' },
  { token: 'here', label: 'here', hint: 'Everyone who is here now' },
]);

export const RESERVED_MENTION_MESSAGE =
  'That word is reserved for addressing the whole room (@all, @here, @ai). Please choose another name.';

/** True for `all`, `@Here`, ` AI `, and the other group words, in any letter case. */
export function isReservedMentionToken(value) {
  const word = String(value ?? '')
    .trim()
    .replace(/^@/, '')
    .toLowerCase();
  return RESERVED_MENTION_HANDLES.includes(word);
}

function isIdentChar(ch) {
  return /[\p{L}\p{N}_]/u.test(ch || '');
}

// An inhabitant is shown by name alone.
export function inhabitantDisplayTitle(inhabitant) {
  if (inhabitant?.displayTitle) return String(inhabitant.displayTitle);
  return String(inhabitant?.name || '').trim();
}

// Older turns, packets and trained habits still write `@Doc · 001`. It keeps resolving, silently.
function legacyArrivalAlias(inhabitant) {
  const name = String(inhabitant?.name || '').trim();
  if (!name) return '';
  return `${name} · ${String(inhabitant?.arrivalNumber ?? 1).padStart(3, '0')}`;
}

function isAi(inhabitant) {
  if (!inhabitant) return false;
  if (inhabitant.kind) return inhabitant.kind === 'ai';
  if (typeof inhabitant.isAi === 'boolean') return inhabitant.isAi;
  return true;
}

function aliasesFor(inhabitant) {
  const values = [
    inhabitant.handle,
    inhabitant.name,
    inhabitantDisplayTitle(inhabitant),
    legacyArrivalAlias(inhabitant),
  ];
  const out = [];
  const seen = new Set();
  for (const value of values) {
    const alias = String(value || '').trim();
    const key = alias.toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push({ alias, key });
  }
  return out;
}

/**
 * Cuts prose into plain runs and `@mention` runs, for highlighting. A mention is `@` plus one of
 * `labels` (or a group word), at the same boundaries `resolveMentionedInhabitantIds` uses.
 * @param {string} text
 * @param {string[]} labels names and handles to recognise (group words are always recognised)
 * @returns {Array<{ text: string, mention?: string }>} `mention` is the matched label as given
 */
export function splitMentions(text, labels = []) {
  const source = String(text ?? '');
  if (!source.includes('@')) return [{ text: source }];

  const seen = new Set();
  const known = [];
  for (const raw of [...RESERVED_MENTION_HANDLES, ...labels]) {
    const label = String(raw ?? '').trim();
    const key = label.toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    known.push({ label, key });
  }
  known.sort((a, b) => b.label.length - a.label.length);

  const parts = [];
  let plainFrom = 0;
  for (let i = 0; i < source.length; i += 1) {
    if (source[i] !== '@') continue;
    if (i > 0 && isIdentChar(source[i - 1])) continue;
    const rest = source.slice(i + 1);
    const hit = known.find((k) => {
      if (rest.length < k.label.length) return false;
      if (rest.slice(0, k.label.length).toLowerCase() !== k.key) return false;
      return !isIdentChar(rest[k.label.length] ?? '');
    });
    if (!hit) continue;
    if (i > plainFrom) parts.push({ text: source.slice(plainFrom, i) });
    parts.push({ text: source.slice(i, i + 1 + hit.label.length), mention: hit.label });
    plainFrom = i + 1 + hit.label.length;
    i = plainFrom - 1;
  }
  if (plainFrom < source.length) parts.push({ text: source.slice(plainFrom) });
  return parts.length ? parts : [{ text: source }];
}

/**
 * What the composer's `@` menu offers for a typed query: group words first, then AIs, then people.
 * Pure, so the menu and its tests agree.
 * @param {Array<{ id: string, kind?: string, name?: string, handle?: string, departedAt?: string|null }>} inhabitants
 * @param {string} query text typed after the `@`
 * @param {{ excludeId?: string|null, limit?: number }} [options]
 * @returns {Array<{ id: string, label: string, kind: 'group'|'ai'|'human', hint: string }>}
 */
export function mentionSuggestions(inhabitants = [], query = '', { excludeId = null, limit = 8 } = {}) {
  const q = String(query ?? '').trim().toLowerCase();
  const living = inhabitants.filter((i) => i?.id && !i.departedAt && i.id !== excludeId);
  const ais = living.filter((i) => isAi(i));
  const people = living.filter((i) => !isAi(i));

  const matches = (label, handle = '') =>
    !q || label.toLowerCase().startsWith(q) || String(handle).toLowerCase().startsWith(q) || label.toLowerCase().includes(` ${q}`);

  const items = [];
  for (const group of GROUP_MENTION_OPTIONS) {
    // `@ai` means nothing in a house with no AI yet; `@all` and `@here` still greet the people
    if (group.token === 'ai' && !ais.length) continue;
    if (matches(group.token)) items.push({ id: `group:${group.token}`, label: group.label, kind: 'group', hint: group.hint });
  }
  for (const ai of ais) {
    if (matches(ai.name || ai.handle || '', ai.handle)) {
      items.push({ id: ai.id, label: ai.name || ai.handle, kind: 'ai', hint: ai.provider ? `AI · ${ai.provider}` : 'AI' });
    }
  }
  for (const person of people) {
    if (matches(person.name || person.handle || '', person.handle)) {
      items.push({ id: person.id, label: person.name || person.handle, kind: 'human', hint: person.roleLabel || 'Person' });
    }
  }
  return items.slice(0, limit);
}

/**
 * @param {string} body
 * @param {Array<{ id: string, kind?: string, name?: string, handle?: string, arrivalNumber?: number, displayTitle?: string, departedAt?: string|null }>} inhabitants
 * @returns {string[]} inhabitant ids in first-mention order
 */
export function resolveMentionedInhabitantIds(body, inhabitants = []) {
  const text = String(body ?? '');
  if (!text.includes('@')) return [];

  const aiIds = [];
  const aliases = [];
  for (const inhabitant of inhabitants) {
    if (!isAi(inhabitant) || !inhabitant.id || inhabitant.departedAt) continue;
    aiIds.push(inhabitant.id);
    for (const alias of aliasesFor(inhabitant)) {
      aliases.push({ ids: [inhabitant.id], sortId: inhabitant.id, ...alias });
    }
  }
  // A group token reaches every AI. It sits among the names so a longer real name still wins.
  if (aiIds.length) {
    for (const word of RESERVED_MENTION_HANDLES) {
      aliases.push({ ids: aiIds, sortId: `~group:${word}`, alias: word, key: word });
    }
  }
  aliases.sort((a, b) => b.alias.length - a.alias.length || a.sortId.localeCompare(b.sortId));

  const found = [];
  const seen = new Set();

  for (let i = 0; i < text.length; i += 1) {
    if (text[i] !== '@') continue;
    if (i > 0 && isIdentChar(text[i - 1])) continue;

    const rest = text.slice(i + 1);
    let maxLen = 0;
    const hits = [];
    for (const candidate of aliases) {
      if (maxLen && candidate.alias.length < maxLen) break;
      if (rest.length < candidate.alias.length) continue;
      if (rest.slice(0, candidate.alias.length).toLowerCase() !== candidate.key) continue;
      const next = rest[candidate.alias.length] ?? '';
      if (next && isIdentChar(next)) continue;
      if (candidate.alias.length > maxLen) {
        maxLen = candidate.alias.length;
        hits.length = 0;
      }
      hits.push(...candidate.ids);
    }
    if (!maxLen) continue;

    for (const id of hits) {
      if (seen.has(id)) continue;
      seen.add(id);
      found.push(id);
    }
    i += maxLen;
  }

  return found;
}
