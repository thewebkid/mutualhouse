import { describe, expect, it } from 'vitest';
import {
  Attachment,
  STUDIO_ATTACHMENT_ACCEPT,
  canInsertKindIntoTurn,
  isActiveContentMime,
  resolveStudioAttachmentType,
} from '../shared/models/turn.js';
import { decodeText, stripHtmlToText } from '../server/services/media-and-calls.js';

const resolve = (fileName, mimeType = '') => resolveStudioAttachmentType({ fileName, mimeType });

describe('resolveStudioAttachmentType', () => {
  it('lets a known extension decide, whatever the browser claims', () => {
    expect(resolve('ledger.csv', 'application/vnd.ms-excel')).toMatchObject({ kind: 'csv', mimeType: 'text/csv' });
    expect(resolve('notes.md')).toMatchObject({ kind: 'markdown', mimeType: 'text/markdown' });
    expect(resolve('notes.md', 'application/octet-stream')).toMatchObject({ kind: 'markdown' });
    expect(resolve('notes.md', 'video/mp4')).toMatchObject({ kind: 'markdown' });
    expect(resolve('sneaky.txt', 'text/html')).toMatchObject({ kind: 'text', mimeType: 'text/plain' });
    expect(resolve('sneaky.png', 'image/svg+xml')).toMatchObject({ kind: 'image', mimeType: 'image/png' });
    expect(resolve('Brief.PDF', '')).toMatchObject({ kind: 'pdf', mimeType: 'application/pdf' });
  });

  it('falls back to a recognised type when the extension is missing or unknown', () => {
    expect(resolve('', 'image/png')).toMatchObject({ kind: 'image', mimeType: 'image/png' });
    expect(resolve('photo.heic', 'image/heic')).toMatchObject({ kind: 'image', mimeType: 'image/heic' });
    expect(resolve('diagram', 'image/svg+xml')).toMatchObject({ kind: 'image', mimeType: 'image/svg+xml' });
    expect(resolve('note', 'audio/webm;codecs=opus')).toMatchObject({ kind: 'audio', mimeType: 'audio/webm;codecs=opus' });
    expect(resolve('mystery.bin', '')).toBeNull();
    expect(resolve('mystery.bin', 'application/octet-stream')).toBeNull();
  });

  it('never carries code, config, programs or video, even when called text', () => {
    for (const name of ['a.js', 'a.ts', 'a.py', 'a.cs', 'a.json', 'a.yaml', 'a.yml', 'a.sh', 'a.ps1', 'a.exe', 'a.msi', 'a.dll', 'a.jar']) {
      expect(resolve(name, 'text/plain'), name).toBeNull();
      expect(resolve(name, ''), name).toBeNull();
    }
    for (const name of ['a.mp4', 'a.mov', 'a.mkv', 'a.avi', 'a.webm']) {
      expect(resolve(name, 'video/mp4'), name).toBeNull();
      expect(resolve(name, ''), name).toBeNull();
    }
  });

  it('admits a browser-recorded voice note, but only when its type says audio', () => {
    expect(resolve('walk.webm', 'audio/webm;codecs=opus')).toMatchObject({ kind: 'audio' });
    expect(resolve('walk.mp4', 'audio/mp4')).toMatchObject({ kind: 'audio', mimeType: 'audio/mp4' });
    expect(resolve('walk.m4a', 'audio/x-m4a')).toMatchObject({ kind: 'audio' });
  });

  it('is idempotent, so the client and the server can both run it', () => {
    const cases = [
      ['ledger.csv', 'application/vnd.ms-excel'],
      ['notes.md', ''],
      ['walk.webm', 'audio/webm;codecs=opus'],
      ['photo.heic', 'image/heic'],
      ['', 'image/png'],
      ['schedule.docx', 'application/octet-stream'],
    ];
    for (const [name, mime] of cases) {
      const first = resolve(name, mime);
      expect(resolve(name, first.mimeType), name).toMatchObject({ kind: first.kind, mimeType: first.mimeType });
    }
  });

  it('offers the picker the extensions it takes, not .webm', () => {
    const accept = STUDIO_ATTACHMENT_ACCEPT.split(',');
    expect(accept).toContain('.md');
    expect(accept).toContain('.docx');
    expect(accept).toContain('image/*');
    expect(accept).not.toContain('.webm');
    expect(accept).not.toContain('.js');
  });
});

describe('what a card does', () => {
  const card = (fileName, mimeType) => {
    const resolved = resolve(fileName, mimeType);
    return Attachment.create({ id: 'a', fileName, mimeType: resolved.mimeType, kind: resolved.kind });
  };

  it('routes by kind alone: prose to the reader, spatial files to the modal, office files to disk', () => {
    expect(card('a.md').previewMode).toBe('drawer');
    expect(card('a.txt').previewMode).toBe('drawer');
    expect(card('a.html').previewMode).toBe('drawer');
    expect(card('a.pdf').previewMode).toBe('modal');
    expect(card('a.csv', 'application/vnd.ms-excel').previewMode).toBe('modal');
    expect(card('a.png').previewMode).toBe('modal');
    expect(card('a.docx').previewMode).toBe('download');
  });

  it('will not open markup in a tab, and offers Insert only for markdown and text', () => {
    expect(card('a.html').canOpenInNewTab).toBe(false);
    expect(card('a.svg').canOpenInNewTab).toBe(false);
    expect(card('a.pdf').canOpenInNewTab).toBe(true);
    expect(card('a.md').canInsertIntoTurn).toBe(true);
    expect(card('a.csv').canInsertIntoTurn).toBe(false);
    expect(canInsertKindIntoTurn('text')).toBe(true);
    expect(canInsertKindIntoTurn('html')).toBe(false);
  });

  it('knows which types would run inline', () => {
    expect(isActiveContentMime('text/html; charset=utf-8')).toBe(true);
    expect(isActiveContentMime('IMAGE/SVG+XML')).toBe(true);
    expect(isActiveContentMime('application/xhtml+xml')).toBe(true);
    expect(isActiveContentMime('text/plain')).toBe(false);
    expect(isActiveContentMime('application/pdf')).toBe(false);
  });
});

describe('decodeText', () => {
  it('strips a UTF-8 byte-order mark', () => {
    expect(decodeText(new Uint8Array([0xef, 0xbb, 0xbf, 0x68, 0x69]))).toBe('hi');
  });

  it('reads UTF-16 with a mark, in either order, and UTF-16LE without one', () => {
    expect(decodeText(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('héllo', 'utf16le')]))).toBe('héllo');
    expect(decodeText(Buffer.from([0xfe, 0xff, 0x00, 0x68, 0x00, 0x69]))).toBe('hi');
    expect(decodeText(Buffer.from('hello', 'utf16le'))).toBe('hello');
  });

  it('removes NUL characters, which Postgres text cannot hold', () => {
    expect(decodeText(new Uint8Array([0x61, 0x00, 0x62, 0x00]))).not.toContain('\u0000');
    expect(decodeText(new Uint8Array([0x61, 0x00, 0x00, 0x62]))).toBe('ab');
  });
});

describe('stripHtmlToText', () => {
  it('drops script and style, breaks on blocks, and decodes entities once', () => {
    const html =
      '<style>p{color:red}</style><h1>Title</h1><p>One &amp; two</p><script>alert(1)</script><p>&amp;lt;b&amp;gt; stays escaped</p>';
    const text = stripHtmlToText(html);
    expect(text).toBe('Title\nOne & two\n&lt;b&gt; stays escaped');
    expect(text).not.toContain('alert');
    expect(text).not.toContain('color');
  });
});
