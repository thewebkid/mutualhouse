import { marked } from 'marked';
import DOMPurify from 'dompurify';
import { RESERVED_MENTION_HANDLES, splitMentions } from '@shared/lib/mentions.js';
import { signatureIndex } from './signature.js';

marked.setOptions({
  gfm: true,
  breaks: true,
});

/**
 * What the house knows how to light up as a mention: every name and handle, plus the group words.
 * `inhabitants` may include people who have since departed, so old turns keep their highlights.
 */
export function mentionIndexFor(inhabitants = []) {
  const byLabel = new Map();
  for (const word of RESERVED_MENTION_HANDLES) {
    byLabel.set(word, { id: `group:${word}`, label: word, kind: 'group', sig: null });
  }
  for (const inh of inhabitants) {
    if (!inh?.id) continue;
    for (const raw of [inh.name, inh.handle]) {
      const label = String(raw || '').trim();
      if (!label || byLabel.has(label.toLowerCase())) continue;
      byLabel.set(label.toLowerCase(), {
        id: inh.id,
        label,
        kind: inh.kind === 'ai' ? 'ai' : 'human',
        sig: signatureIndex(inh),
      });
    }
  }
  return { byLabel, labels: [...byLabel.values()].map((e) => e.label) };
}

/**
 * Wraps every `@mention` in already-sanitised HTML. Code, preformatted text and links are left alone.
 * `makePill(entry, typed)` builds the element for one mention, so the timeline and the editor each
 * get the markup they need from the same walk.
 */
export function wrapMentions(html, index, makePill) {
  if (!html || !html.includes('@') || typeof document === 'undefined') return html;
  const holder = document.createElement('template');
  holder.innerHTML = html;
  const walker = document.createTreeWalker(holder.content, 4 /* NodeFilter.SHOW_TEXT */);
  const textNodes = [];
  while (walker.nextNode()) textNodes.push(walker.currentNode);

  for (const node of textNodes) {
    if (node.parentElement?.closest('code, pre, a')) continue;
    const parts = splitMentions(node.nodeValue, index.labels);
    if (parts.length === 1 && !parts[0].mention) continue;
    const fragment = document.createDocumentFragment();
    for (const part of parts) {
      const entry = part.mention ? index.byLabel.get(part.mention.toLowerCase()) : null;
      if (entry) fragment.append(makePill(entry, part.text.slice(1)));
      else fragment.append(document.createTextNode(part.text));
    }
    node.replaceWith(fragment);
  }
  return holder.innerHTML;
}

function readPill(entry, typed) {
  const pill = document.createElement('span');
  pill.className = 'mention-pill';
  if (entry.sig) pill.setAttribute('style', `--sig: var(--sig-${entry.sig})`);
  pill.textContent = `@${typed}`;
  return pill;
}

/**
 * Markdown to safe HTML for reading. Pass `mentions` (the house's inhabitants) to light up `@Doc`,
 * `@ai`, `@all` and `@here` in the inhabitant's own hue.
 */
export function renderMarkdown(md = '', { mentions = null } = {}) {
  if (!md) return '';
  const html = DOMPurify.sanitize(marked.parse(String(md)));
  if (!mentions) return html;
  return wrapMentions(html, mentionIndexFor(mentions), readPill);
}

export function formatShortTime(isoString) {
  if (!isoString) return '';
  try {
    const d = new Date(isoString);
    return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  } catch {
    return '';
  }
}

export function formatShortDate(isoString) {
  if (!isoString) return '';
  try {
    const d = new Date(isoString);
    return d.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
  } catch {
    return String(isoString).slice(0, 10);
  }
}
