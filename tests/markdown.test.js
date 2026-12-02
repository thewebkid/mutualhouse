/**
 * @vitest-environment jsdom
 */
import { describe, expect, it } from 'vitest';
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import Mention from '@tiptap/extension-mention';
import { formatShortDate, formatShortTime, renderMarkdown } from '../client/src/lib/markdown.js';
import {
  docToMarkdown,
  escapeMarkdownText,
  markdownToEditorHtml,
  normalizeLinkHref,
  pastedWebAddress,
  shouldReadPasteAsMarkdown,
} from '../client/src/lib/markdown-editor.js';
import { SMALL_CONSTITUTION_V02, buildSmallConstitutionMarkdown } from '../shared/lib/starter-kits.js';

describe('room markdown', () => {
  it('renders GFM and strips script tags', () => {
    const html = renderMarkdown('Hello **room**\n\n<script>alert(1)</script>');
    expect(html).toContain('<strong>room</strong>');
    expect(html).not.toContain('<script>');
    expect(renderMarkdown('')).toBe('');
  });

  it('formats a timestamp and leaves a blank value empty', () => {
    expect(formatShortTime('')).toBe('');
    expect(formatShortDate('')).toBe('');
    expect(formatShortTime('2026-11-15T16:05:00.000Z')).not.toBe('');
    expect(formatShortDate('2026-11-15T16:05:00.000Z')).toContain('2026');
  });
});

const doc = { id: 'inh-doc', kind: 'ai', name: 'Doc', handle: 'doc' };
const ron = { id: 'inh-ron', kind: 'human', name: 'Ron', handle: 'ron' };

describe('mentions in a finished turn', () => {
  it('lights up names, handles and the group words, and nothing else', () => {
    const html = renderMarkdown('Hi @Doc, and @doc, and @ai, @all and @here. Mail ron@doc.com. @Ron too.', {
      mentions: [doc, ron],
    });
    expect(html.match(/class="mention-pill"/g)).toHaveLength(6);
    expect(html).toMatch(/<span class="mention-pill" style="--sig: var\(--sig-[1-8]\)">@Doc<\/span>/);
    // The group words have no hue of their own
    expect(html).toContain('<span class="mention-pill">@ai</span>');
    expect(html).toContain('<span class="mention-pill">@here</span>');
    expect(html).toContain('ron@doc.com');
  });

  it('leaves code and links as they were written', () => {
    const html = renderMarkdown('`@Doc` and [@Doc](https://example.test) and ```\n@all\n```', { mentions: [doc] });
    expect(html).not.toContain('mention-pill');
  });

  it('is unchanged without the house to look names up in', () => {
    expect(renderMarkdown('hi @Doc')).toBe('<p>hi @Doc</p>\n');
  });

  it('keeps names and handles of people who have since left, so old turns still read', () => {
    const gone = { id: 'inh-gone', kind: 'ai', name: 'Gone', handle: 'gone', departedAt: '2026-11-01T00:00:00Z' };
    expect(renderMarkdown('@Gone was here', { mentions: [gone] })).toContain('mention-pill');
  });
});

// ---------------------------------------------------------------------------
// The bridge between the WYSIWYG editor and Markdown
// ---------------------------------------------------------------------------

// A real editor, with no screen: the same schema the composer uses
function roundTrip(markdown, mentions = []) {
  const editor = new Editor({
    element: document.createElement('div'),
    extensions: [StarterKit.configure({ underline: false, link: { openOnClick: false } }), Mention],
    content: markdownToEditorHtml(markdown, { mentions }),
  });
  const out = docToMarkdown(editor.getJSON());
  editor.destroy();
  return out;
}

const p = (...content) => ({ type: 'paragraph', content });
const text = (t, ...marks) => ({ type: 'text', text: t, ...(marks.length ? { marks } : {}) });
const docOf = (...content) => ({ type: 'doc', content });

describe('Markdown in, Markdown out', () => {
  it('carries A Small Constitution through the editor without changing a word', () => {
    expect(roundTrip(SMALL_CONSTITUTION_V02)).toBe(SMALL_CONSTITUTION_V02.trim());
    const mine = buildSmallConstitutionMarkdown({ founderName: 'Ron', aiNames: ['Doc', 'Muse'] });
    expect(roundTrip(mine)).toBe(mine.trim());
  });

  it('keeps emphasis, code and links', () => {
    const md = 'A **bold** and *italic* and ~~struck~~ and `code` and [a link](https://example.test/a).';
    expect(roundTrip(md)).toBe(md);
  });

  it('keeps headings, quotes, rules, lists and fenced code', () => {
    const md = [
      '# One',
      '',
      '## Two',
      '',
      '> a quoted line',
      '',
      '---',
      '',
      '- first',
      '- second',
      '  - nested',
      '',
      '1. alpha',
      '2. beta',
      '',
      '```js',
      'const a = 1;',
      '```',
    ].join('\n');
    expect(roundTrip(md)).toBe(md);
  });

  it('keeps a poem’s line breaks (a new line is a line break, a blank line is a new paragraph)', () => {
    const md = 'We begin with belonging.\nNo one belongs more.\n\nSecond stanza.';
    expect(roundTrip(md)).toBe(md);
  });

  it('turns @mentions into pills and back into the same words', () => {
    const md = 'Hey @Doc and @ai, and @all, please read **this**.';
    const html = markdownToEditorHtml(md, { mentions: [doc] });
    expect(html.match(/data-type="mention"/g)).toHaveLength(3);
    expect(html).toMatch(/data-id="inh-doc"[^>]*data-label="Doc"[^>]*data-sig="[1-8]"/);
    expect(html).toContain('data-id="group:ai"');
    expect(roundTrip(md, [doc])).toBe(md);
  });

  it('never lets pasted HTML through', () => {
    const html = markdownToEditorHtml('<img src=x onerror=alert(1)> <script>alert(2)</script> **ok**');
    expect(html).not.toMatch(/onerror|<script/i);
    expect(html).toContain('<strong>ok</strong>');
    expect(markdownToEditorHtml('   ')).toBe('');
  });
});

describe('writing that looks like Markdown but is not', () => {
  it('leaves ordinary punctuation alone', () => {
    const doc1 = docOf(p(text('2 * 3 = 6, snake_case_name, a_b, 5 > 3, x < y, and a lone _ here')));
    expect(docToMarkdown(doc1)).toBe('2 * 3 = 6, snake_case_name, a_b, 5 > 3, x < y, and a lone _ here');
  });

  it('escapes what would change meaning when read back', () => {
    expect(docToMarkdown(docOf(p(text('*not italic* and _nor this_'))))).toBe('\\*not italic\\* and \\_nor this\\_');
    expect(docToMarkdown(docOf(p(text('# not a heading'))))).toBe('\\# not a heading');
    expect(docToMarkdown(docOf(p(text('1. not a list'))))).toBe('1\\. not a list');
    expect(docToMarkdown(docOf(p(text('- not a bullet'))))).toBe('\\- not a bullet');
    expect(docToMarkdown(docOf(p(text('use `tick` marks'))))).toBe('use \\`tick\\` marks');
    expect(docToMarkdown(docOf(p(text('see [x](y) and <b>tags</b>'))))).toBe('see \\[x\\](y) and \\<b>tags\\</b>');
    // A path keeps its backslashes; only one that would escape something gets doubled
    expect(escapeMarkdownText('C:\\src\\mutualhouse')).toBe('C:\\src\\mutualhouse');
    expect(escapeMarkdownText('a \\* b')).toBe('a \\\\\\* b');
  });

  it('reads back the same text it wrote', () => {
    for (const literal of ['*not italic*', '# not a heading', '1. not a list', 'see [x](y)', 'snake_case and 2 * 3']) {
      const written = docToMarkdown(docOf(p(text(literal))));
      const editor = new Editor({
        element: document.createElement('div'),
        extensions: [StarterKit.configure({ underline: false })],
        content: markdownToEditorHtml(written),
      });
      expect(editor.getText()).toBe(literal);
      editor.destroy();
    }
  });
});

describe('serialising the editor’s document', () => {
  const bold = { type: 'bold' };
  const italic = { type: 'italic' };
  const link = (href) => ({ type: 'link', attrs: { href } });

  it('moves whitespace out of a mark so it still applies', () => {
    expect(docToMarkdown(docOf(p(text('bold ', bold), text('then plain'))))).toBe('**bold** then plain');
    expect(docToMarkdown(docOf(p(text('plain'), text(' bold', bold))))).toBe('plain **bold**');
  });

  it('nests overlapping marks', () => {
    expect(docToMarkdown(docOf(p(text('a ', bold), text('b', bold, italic), text(' c', bold))))).toBe('**a *b* c**');
  });

  it('writes a bare address as itself, and a labelled link as a link', () => {
    expect(docToMarkdown(docOf(p(text('https://example.test/x', link('https://example.test/x')))))).toBe(
      'https://example.test/x'
    );
    expect(docToMarkdown(docOf(p(text('docs', link('https://example.test/a (b)')))))).toBe(
      '[docs](https://example.test/a%20%28b%29)'
    );
  });

  it('writes mentions, breaks and code, and drops empty paragraphs', () => {
    const mention = { type: 'mention', attrs: { id: 'inh-doc', label: 'Doc' } };
    const out = docToMarkdown(
      docOf(p(text('Hi '), mention, { type: 'hardBreak' }, text('next')), p(), {
        type: 'codeBlock',
        attrs: { language: null },
        content: [text('a ``` b')],
      })
    );
    expect(out).toBe('Hi @Doc\nnext\n\n````\na ``` b\n````');
    expect(docToMarkdown(null)).toBe('');
    expect(docToMarkdown(docOf(p()))).toBe('');
  });

  it('keeps backticks inside inline code', () => {
    expect(docToMarkdown(docOf(p(text('a`b', { type: 'code' }))))).toBe('``a`b``');
  });
});

describe('paste and links', () => {
  it('reads plain text as Markdown, but leaves styled web pages to the browser', () => {
    expect(shouldReadPasteAsMarkdown(['text/plain'], '# Title\n\n- a')).toBe(true);
    expect(shouldReadPasteAsMarkdown(['text/plain', 'text/html'], '# Title')).toBe(false);
    // A code editor puts coloured HTML on the clipboard beside its Markdown
    expect(shouldReadPasteAsMarkdown(['text/plain', 'text/html', 'vscode-editor-data'], '# Title')).toBe(true);
    expect(shouldReadPasteAsMarkdown(['text/plain'], '   ')).toBe(false);
    expect(shouldReadPasteAsMarkdown(['Files'], '')).toBe(false);
  });

  it('knows when what was pasted is a single web address', () => {
    expect(pastedWebAddress(' https://example.test/a?b=1 ')).toBe('https://example.test/a?b=1');
    expect(pastedWebAddress('see https://example.test')).toBeNull();
    expect(pastedWebAddress('example.test')).toBeNull();
  });

  it('completes and vets a link typed into the link box', () => {
    expect(normalizeLinkHref('example.test/a')).toBe('https://example.test/a');
    expect(normalizeLinkHref(' http://example.test ')).toBe('http://example.test');
    expect(normalizeLinkHref('ron@example.test')).toBe('mailto:ron@example.test');
    expect(normalizeLinkHref('#section')).toBe('#section');
    expect(normalizeLinkHref('javascript:alert(1)')).toBeNull();
    expect(normalizeLinkHref('JavaScript:alert(1)')).toBeNull();
    expect(normalizeLinkHref('data:text/html,hi')).toBeNull();
    expect(normalizeLinkHref('   ')).toBeNull();
  });
});
