/**
 * The bridge between the WYSIWYG editor and the house's one text format: Markdown.
 *
 * The editor (ProseMirror, through Tiptap) edits rich text, but nothing rich is ever stored. What
 * goes into `turns.body`, `constitutions.body` and the memory tables is a Markdown string, so the
 * SHA-256 receipts, the line diffs and every AI door keep reading the plain text they always have.
 *
 *   Markdown ──markdownToEditorHtml──▶ editor            (load, paste)
 *   editor ──docToMarkdown(editor.getJSON())──▶ Markdown (every edit)
 *
 * Both halves are pure functions of their input, so they are tested without a browser editor.
 */
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import { mentionIndexFor, wrapMentions } from './markdown.js';

// ---------------------------------------------------------------------------
// Markdown -> HTML for the editor
// ---------------------------------------------------------------------------

function editorPill(entry, typed) {
  const pill = document.createElement('span');
  pill.setAttribute('data-type', 'mention');
  pill.setAttribute('data-id', entry.id);
  pill.setAttribute('data-label', typed);
  if (entry.sig) pill.setAttribute('data-sig', String(entry.sig));
  pill.textContent = `@${typed}`;
  return pill;
}

/**
 * Markdown to the sanitised HTML the editor loads. `@Doc`, `@ai`, `@all` and `@here` become mention
 * nodes (pills) when `mentions` (the house's inhabitants) is given.
 */
export function markdownToEditorHtml(markdown = '', { mentions = [] } = {}) {
  const text = String(markdown ?? '');
  if (!text.trim()) return '';
  const html = DOMPurify.sanitize(marked.parse(text, { gfm: true, breaks: true, async: false }));
  return wrapMentions(html, mentionIndexFor(mentions), editorPill);
}

// ---------------------------------------------------------------------------
// Editor JSON -> Markdown
// ---------------------------------------------------------------------------

// The order marks are opened in, so partly overlapping marks always nest cleanly. (`code` is not a
// nesting mark: it fences its own text and nothing else is allowed inside it.)
const MARK_ORDER = ['link', 'bold', 'italic', 'strike'];

function nestingMarks(marks = []) {
  return marks
    .filter((m) => MARK_ORDER.includes(m.type))
    .sort((a, b) => MARK_ORDER.indexOf(a.type) - MARK_ORDER.indexOf(b.type));
}

function markKey(mark) {
  return mark.type === 'link' ? `link:${mark.attrs?.href ?? ''}` : mark.type;
}

function openerFor(mark) {
  return { link: '[', bold: '**', italic: '*', strike: '~~' }[mark.type] ?? '';
}

function closerFor(mark) {
  if (mark.type === 'link') return `](${encodeHref(mark.attrs?.href)})`;
  return openerFor(mark);
}

function encodeHref(href) {
  return String(href ?? '').replace(/ /g, '%20').replace(/\(/g, '%28').replace(/\)/g, '%29');
}

const WORD = /[\p{L}\p{N}]/u;

/**
 * Escapes only what would change meaning when the Markdown is read back. A person who types
 * "2 * 3" or "snake_case" gets exactly that, not a trail of backslashes.
 */
export function escapeMarkdownText(text) {
  const s = String(text);
  return s
    .replace(/\\(?=[!-/:-@[-`{-~])/g, '\\\\')
    .replace(/`/g, '\\`')
    .replace(/[*_]/g, (ch, at) => {
      const prev = s[at - 1] ?? '';
      const next = s[at + 1] ?? '';
      const touchesWord = (prev && !/\s/.test(prev)) || (next && !/\s/.test(next));
      if (!touchesWord) return ch; // a lone "*" or "_" between spaces means nothing
      if (ch === '_' && WORD.test(prev) && WORD.test(next)) return ch; // snake_case stays as typed
      return `\\${ch}`;
    })
    .replace(/~~/g, '\\~\\~')
    .replace(/<(?=[A-Za-z/!])/g, '\\<')
    .replace(/\[([^\]\n]*)\]([([])/g, '\\[$1\\]$2');
}

/** A line that merely starts like a heading, quote or list would turn into one when read back. */
function escapeLineStarts(text) {
  return text
    .split('\n')
    .map((line) =>
      line
        .replace(/^(#{1,6})(\s)/, '\\$1$2')
        .replace(/^>/, '\\>')
        .replace(/^([-+*])(\s)/, '\\$1$2')
        .replace(/^(\d+)([.)])(\s)/, '$1\\$2$3')
        .replace(/^(-{3,}|\*{3,}|_{3,})\s*$/, '\\$1')
    )
    .join('\n');
}

function codeSpan(text) {
  const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = '`'.repeat(longest + 1);
  const pad = text.startsWith('`') || text.endsWith('`') ? ' ' : '';
  return `${fence}${pad}${text}${pad}${fence}`;
}

function plainText(node) {
  if (node.type === 'text') return node.text ?? '';
  if (node.type === 'hardBreak') return '\n';
  return (node.content ?? []).map(plainText).join('');
}

/** A run of text, mentions and line breaks, with its bold / italic / strike / link / code marks. */
function serializeInline(nodes = []) {
  // A line that is only an address (the link text is the link) reads back as itself, no brackets
  if (
    nodes.length === 1 &&
    nodes[0].type === 'text' &&
    nodes[0].marks?.length === 1 &&
    nodes[0].marks[0].type === 'link' &&
    nodes[0].marks[0].attrs?.href === nodes[0].text
  ) {
    return nodes[0].text;
  }

  let out = '';
  let open = [];

  const closeTo = (keep) => {
    if (open.length <= keep) return;
    // Whitespace just inside a closing mark moves outside it: `**bold **` is not bold
    const trailing = out.match(/\s+$/)?.[0] ?? '';
    if (trailing) out = out.slice(0, -trailing.length);
    for (let i = open.length - 1; i >= keep; i -= 1) out += closerFor(open[i]);
    out += trailing;
    open = open.slice(0, keep);
  };

  for (const node of nodes) {
    const marks = nestingMarks(node.marks);
    let keep = 0;
    while (keep < open.length && keep < marks.length && markKey(open[keep]) === markKey(marks[keep])) keep += 1;
    closeTo(keep);

    let text = '';
    if (node.type === 'text') text = node.text ?? '';
    else if (node.type === 'hardBreak') text = '\n';
    else if (node.type === 'mention') text = `@${node.attrs?.label ?? node.attrs?.id ?? ''}`;

    const opening = marks.slice(keep);
    if (opening.length) {
      // Whitespace just inside an opening mark moves outside it, too
      const lead = text.match(/^\s+/)?.[0] ?? '';
      out += lead;
      text = text.slice(lead.length);
      for (const m of opening) out += openerFor(m);
      open = [...open, ...opening];
    }

    if (node.type !== 'text') out += text;
    else if (node.marks?.some((m) => m.type === 'code')) out += codeSpan(text);
    else out += escapeMarkdownText(text);
  }
  closeTo(0);
  return out;
}

function indent(text, spaces) {
  const pad = ' '.repeat(spaces);
  return text
    .split('\n')
    .map((line, i) => (i === 0 || !line ? line : pad + line))
    .join('\n');
}

function serializeList(node, ordered) {
  const start = Number(node.attrs?.start ?? 1) || 1;
  const items = (node.content ?? []).map((item, i) => {
    const marker = ordered ? `${start + i}. ` : '- ';
    const blocks = (item.content ?? []).map((child) => ({ child, text: serializeBlock(child) })).filter((b) => b.text !== '');
    const body = blocks
      .map((b, idx) => {
        if (idx === 0) return b.text;
        // A nested list hugs the line above it; two paragraphs in one item keep their blank line
        const tight = /List$/.test(b.child.type) || /List$/.test(blocks[idx - 1].child.type);
        return `${tight ? '\n' : '\n\n'}${b.text}`;
      })
      .join('');
    return marker + indent(body, marker.length);
  });
  return items.join('\n');
}

function serializeBlock(node) {
  switch (node.type) {
    case 'paragraph':
      return escapeLineStarts(serializeInline(node.content ?? []));
    case 'heading':
      return `${'#'.repeat(Math.min(6, Math.max(1, Number(node.attrs?.level) || 1)))} ${serializeInline(node.content ?? [])}`;
    case 'bulletList':
      return serializeList(node, false);
    case 'orderedList':
      return serializeList(node, true);
    case 'blockquote':
      return serializeBlocks(node.content ?? [])
        .split('\n')
        .map((line) => (line ? `> ${line}` : '>'))
        .join('\n');
    case 'codeBlock': {
      // `marked` ends a code block's text with a newline; the closing fence supplies that one
      const code = plainText(node).replace(/\n$/, '');
      const longest = Math.max(0, ...[...code.matchAll(/`{3,}/g)].map((m) => m[0].length));
      const fence = '`'.repeat(Math.max(3, longest + 1));
      return `${fence}${node.attrs?.language ?? ''}\n${code}\n${fence}`;
    }
    case 'horizontalRule':
      return '---';
    default:
      // A block the editor does not know keeps its words
      return serializeInline(node.content ?? []);
  }
}

function serializeBlocks(nodes = []) {
  return nodes
    .map(serializeBlock)
    .filter((text) => text !== '')
    .join('\n\n');
}

/** The editor's document (`editor.getJSON()`) as Markdown. */
export function docToMarkdown(doc) {
  if (!doc || !Array.isArray(doc.content)) return '';
  return serializeBlocks(doc.content).replace(/\s+$/, '');
}

// ---------------------------------------------------------------------------
// Paste and links
// ---------------------------------------------------------------------------

/**
 * Should pasted text be read as Markdown? Yes whenever the clipboard carries plain text and no
 * styled HTML (a copied `.md` file, a chat reply, a terminal), or when the HTML came from a code
 * editor, whose colouring would otherwise be pasted as styled spans. Ordinary web or word-processor
 * HTML keeps the rich paste the browser already does well.
 */
export function shouldReadPasteAsMarkdown(types = [], text = '') {
  if (!String(text).trim()) return false;
  const list = Array.from(types);
  if (list.includes('vscode-editor-data')) return true;
  return !list.includes('text/html');
}

/** A single web address, nothing else: pasting it over selected words makes them a link. */
export function pastedWebAddress(text = '') {
  const t = String(text).trim();
  return /^https?:\/\/\S+$/i.test(t) ? t : null;
}

/** What a person types into the link box, made safe and complete. Returns null for anything unusable. */
export function normalizeLinkHref(raw = '') {
  const value = String(raw).trim();
  if (!value) return null;
  if (/^(javascript|data|vbscript):/i.test(value)) return null;
  if (/^(https?:|mailto:|tel:)/i.test(value)) return value;
  if (/^[\w.+-]+@[\w-]+(\.[\w-]+)+$/.test(value)) return `mailto:${value}`;
  if (/^[#/]/.test(value)) return value;
  return `https://${value}`;
}
