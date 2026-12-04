import { buildDef, buildInstanceFromDef, getDef } from '../lib/model-util.js';

// Studio & Hearth attachment taxonomy: one source of truth for what a room accepts, so the
// composer's client-side filter and the server's presigner always agree (see design.md).
// Extensions the House will not carry: video, source code, config dumps, executables.
const STUDIO_TYPES = {
  md: { kind: 'markdown', mimeType: 'text/markdown', previewMode: 'drawer', badge: 'MD', label: 'Markdown document' },
  markdown: { kind: 'markdown', mimeType: 'text/markdown', previewMode: 'drawer', badge: 'MD', label: 'Markdown document' },
  txt: { kind: 'text', mimeType: 'text/plain', previewMode: 'drawer', badge: 'TXT', label: 'Plain text note' },
  rtf: { kind: 'file', mimeType: 'application/rtf', previewMode: 'download', badge: 'RTF', label: 'Rich text document' },
  epub: { kind: 'file', mimeType: 'application/epub+zip', previewMode: 'download', badge: 'EPUB', label: 'Ebook' },
  pdf: { kind: 'pdf', mimeType: 'application/pdf', previewMode: 'modal', badge: 'PDF', label: 'PDF document' },
  csv: { kind: 'csv', mimeType: 'text/csv', previewMode: 'modal', badge: 'CSV', label: 'Spreadsheet table' },
  tsv: { kind: 'csv', mimeType: 'text/tab-separated-values', previewMode: 'modal', badge: 'TSV', label: 'Spreadsheet table' },
  xlsx: { kind: 'file', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', previewMode: 'download', badge: 'XLSX', label: 'Excel workbook' },
  xls: { kind: 'file', mimeType: 'application/vnd.ms-excel', previewMode: 'download', badge: 'XLS', label: 'Excel workbook' },
  ods: { kind: 'file', mimeType: 'application/vnd.oasis.opendocument.spreadsheet', previewMode: 'download', badge: 'ODS', label: 'Spreadsheet' },
  docx: { kind: 'file', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', previewMode: 'download', badge: 'DOCX', label: 'Word document' },
  doc: { kind: 'file', mimeType: 'application/msword', previewMode: 'download', badge: 'DOC', label: 'Word document' },
  odt: { kind: 'file', mimeType: 'application/vnd.oasis.opendocument.text', previewMode: 'download', badge: 'ODT', label: 'Text document' },
  pptx: { kind: 'file', mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', previewMode: 'download', badge: 'PPTX', label: 'Slide deck' },
  ppt: { kind: 'file', mimeType: 'application/vnd.ms-powerpoint', previewMode: 'download', badge: 'PPT', label: 'Slide deck' },
  odp: { kind: 'file', mimeType: 'application/vnd.oasis.opendocument.presentation', previewMode: 'download', badge: 'ODP', label: 'Slide deck' },
  html: { kind: 'html', mimeType: 'text/html', previewMode: 'drawer', badge: 'HTML', label: 'Web document' },
  htm: { kind: 'html', mimeType: 'text/html', previewMode: 'drawer', badge: 'HTML', label: 'Web document' },
  svg: { kind: 'image', mimeType: 'image/svg+xml', previewMode: 'modal', badge: 'SVG', label: 'Vector diagram' },
  png: { kind: 'image', mimeType: 'image/png', previewMode: 'modal', badge: 'PNG', label: 'Image' },
  jpg: { kind: 'image', mimeType: 'image/jpeg', previewMode: 'modal', badge: 'JPG', label: 'Image' },
  jpeg: { kind: 'image', mimeType: 'image/jpeg', previewMode: 'modal', badge: 'JPG', label: 'Image' },
  webp: { kind: 'image', mimeType: 'image/webp', previewMode: 'modal', badge: 'WEBP', label: 'Image' },
  gif: { kind: 'image', mimeType: 'image/gif', previewMode: 'modal', badge: 'GIF', label: 'Image' },
  avif: { kind: 'image', mimeType: 'image/avif', previewMode: 'modal', badge: 'AVIF', label: 'Image' },
  m4a: { kind: 'audio', mimeType: 'audio/mp4', previewMode: 'inline', badge: 'M4A', label: 'Audio' },
  mp3: { kind: 'audio', mimeType: 'audio/mpeg', previewMode: 'inline', badge: 'MP3', label: 'Audio' },
  wav: { kind: 'audio', mimeType: 'audio/wav', previewMode: 'inline', badge: 'WAV', label: 'Audio' },
  ogg: { kind: 'audio', mimeType: 'audio/ogg', previewMode: 'inline', badge: 'OGG', label: 'Audio' },
  aac: { kind: 'audio', mimeType: 'audio/aac', previewMode: 'inline', badge: 'AAC', label: 'Audio' },
  webm: { kind: 'audio', mimeType: 'audio/webm', previewMode: 'inline', badge: 'WEBM', label: 'Audio' },
};

// Browsers sometimes lie or know nothing; map what they do report back onto the taxonomy above.
const MIME_TO_EXT = Object.fromEntries(
  Object.entries(STUDIO_TYPES)
    .map(([ext, def]) => [def.mimeType, ext])
);
// A few well-known aliases
MIME_TO_EXT['text/x-markdown'] = 'md';
MIME_TO_EXT['audio/x-m4a'] = 'm4a';
MIME_TO_EXT['audio/mp3'] = 'mp3';

export const STUDIO_ATTACHMENT_ACCEPT = [
  ...new Set([
    ...Object.keys(STUDIO_TYPES).map((ext) => `.${ext}`),
    ...Object.keys(MIME_TO_EXT),
    'image/*',
    'audio/*',
  ]),
].join(',');

/**
 * Normalizes what a room may attach, with filename-extension fallback when the browser
 * reports an empty or generic `application/octet-stream` type (common on Windows for .md/.csv).
 * Returns null for anything outside the allowlist (video, code, config dumps, executables).
 */
export function resolveStudioAttachmentType({ fileName = '', mimeType = '' } = {}) {
  const name = String(fileName || '');
  const ext = name.includes('.') ? name.split('.').pop().toLowerCase() : '';
  const rawMime = String(mimeType || '').trim().toLowerCase();

  // Browser gave a real type: honor it only when the House knows it.
  if (rawMime && rawMime !== 'application/octet-stream') {
    const byMime = MIME_TO_EXT[rawMime];
    if (byMime) return { ...STUDIO_TYPES[byMime], fileName: name };
    if (rawMime.startsWith('image/') && rawMime !== 'image/svg+xml') {
      // Any raster image the browser paints (bmp, tiff, heic, ...) travels as an image card;
      // svg must carry the exact taxonomy entry because it is served with download disposition.
      return { kind: 'image', mimeType: rawMime, previewMode: 'modal', badge: ext.toUpperCase() || 'IMG', label: 'Image', fileName: name };
    }
    if (rawMime.startsWith('audio/')) {
      return { kind: 'audio', mimeType: rawMime, previewMode: 'inline', badge: ext.toUpperCase() || 'AUDIO', label: 'Audio', fileName: name };
    }
    return null;
  }

  // No usable MIME: trust the extension.
  const byExt = STUDIO_TYPES[ext];
  if (byExt) return { ...byExt, fileName: name };
  return null;
}

export class Attachment {
  static props = [
    'id',
    'turnId',
    'kind',
    'fileName',
    'mimeType',
    'byteLength',
    'sha256',
    'r2Key',
    'signedUrl',
    'signedUrlExpiresAt',
    'createdAt',
  ];

  isAttachment = true;
  turn = null;
  kind = 'file';

  constructor(def = {}, turn = null) {
    this.turn = turn;
    buildInstanceFromDef(this, def);
  }

  static create(def = {}, turn = null) {
    const parsed = typeof def === 'string' ? JSON.parse(def) : def;
    const kind = parsed?.kind ?? inferAttachmentKind(parsed?.mimeType);
    if (kind === 'audio') return AudioAttachment.create(parsed, turn);
    if (kind === 'image') return ImageAttachment.create(parsed, turn);
    if (kind === 'pdf') return PdfAttachment.create(parsed, turn);
    return new Attachment({ ...parsed, kind }, turn);
  }

  get isAudio() {
    return this.kind === 'audio';
  }

  get isImage() {
    return this.kind === 'image';
  }

  get isPdf() {
    return this.kind === 'pdf';
  }

  // Where this attachment opens when its card is clicked (see RoomTimeline).
  get previewMode() {
    const ext = this.fileName?.split('.').pop()?.toLowerCase() ?? '';
    const meta = STUDIO_TYPES[ext] ?? null;
    if (this.kind === 'audio') return 'inline';
    if (this.kind === 'image') return 'modal';
    if (this.kind === 'pdf') return 'modal';
    if (meta) return meta.previewMode;
    if (this.kind === 'csv') return 'modal';
    if (this.kind === 'markdown' || this.kind === 'text' || this.kind === 'html') return 'drawer';
    return 'download';
  }

  get badgeLabel() {
    if (this.isPdf) return 'PDF';
    if (this.isAudio) return 'AUDIO';
    const ext = this.fileName?.split('.').pop()?.toLowerCase() ?? '';
    return STUDIO_TYPES[ext]?.badge ?? (ext ? ext.toUpperCase().slice(0, 4) : 'FILE');
  }

  get canOpenInNewTab() {
    // HTML and SVG are always served with attachment disposition; the new-tab path is a download.
    return !['html', 'svg'].includes(this.fileName?.split('.').pop()?.toLowerCase() ?? '');
  }

  // Only markdown and plain text can flow into the composer as words.
  get canInsertIntoTurn() {
    return ['markdown', 'text'].includes(this.kind);
  }

  get def() {
    return buildDef(this);
  }
}

export class AudioAttachment extends Attachment {
  static props = [...Attachment.props, 'durationMs', 'transcriptText', 'transcriptTurnId'];

  kind = 'audio';
  durationMs = null;
  transcriptText = null;
  transcriptTurnId = null;

  constructor(def = {}, turn = null) {
    super({ ...def, kind: 'audio' }, turn);
    this.durationMs = def.durationMs ?? null;
    this.transcriptText = def.transcriptText ?? null;
    this.transcriptTurnId = def.transcriptTurnId ?? null;
  }

  static create(def = {}, turn = null) {
    return new AudioAttachment(def, turn);
  }

  get formattedDuration() {
    if (!this.durationMs) return '';
    const totalSec = Math.round(this.durationMs / 1000);
    const min = Math.floor(totalSec / 60);
    const sec = String(totalSec % 60).padStart(2, '0');
    return `${min}:${sec}`;
  }
}

export class ImageAttachment extends Attachment {
  static props = [...Attachment.props, 'width', 'height', 'alt'];

  kind = 'image';

  constructor(def = {}, turn = null) {
    super({ ...def, kind: 'image' }, turn);
    this.width = def.width ?? null;
    this.height = def.height ?? null;
    this.alt = def.alt ?? '';
  }

  static create(def = {}, turn = null) {
    return new ImageAttachment(def, turn);
  }
}

export class PdfAttachment extends Attachment {
  static props = [...Attachment.props, 'pageCount'];

  kind = 'pdf';

  constructor(def = {}, turn = null) {
    super({ ...def, kind: 'pdf' }, turn);
    this.pageCount = def.pageCount ?? null;
  }

  static create(def = {}, turn = null) {
    return new PdfAttachment(def, turn);
  }
}

export function inferAttachmentKind(mimeType = '') {
  const m = String(mimeType).toLowerCase();
  if (m.startsWith('audio/')) return 'audio';
  if (m.startsWith('image/')) return 'image';
  if (m === 'application/pdf') return 'pdf';
  const byMime = MIME_TO_EXT[m];
  if (byMime) return STUDIO_TYPES[byMime].kind;
  return 'file';
}

/**
 * Spoken or imported contribution inside a Room (`Tier 0` verbatim record).
 */
export class Turn {
  static props = [
    'id',
    'seq',
    'roomId',
    'houseId',
    'commandId',
    'authorId',
    'replyToId',
    'origin',
    'contributionKind',
    'body',
    'bodySha256',
    'sealedStub',
    'sealId',
    'invokedInhabitantIds',
    'memoryVersion',
    'readReceiptId',
    'packetDrift',
    'transcriptOfTurnId',
    'attachments',
    'createdAt',
  ];

  isTurn = true;
  room = null;
  origin = 'native'; // native | imported
  contributionKind = 'turn'; // turn | proposal | draft | critique | decision | arrival | departure
  sealedStub = false;
  packetDrift = false;
  invokedInhabitantIds = [];
  attachments = [];
  _optimistic = false;

  constructor(def = {}, room = null) {
    this.room = room;
    buildInstanceFromDef(this, def);
    this.origin = def.origin ?? 'native';
    this.contributionKind = def.contributionKind ?? 'turn';
    this.sealedStub = Boolean(def.sealedStub);
    this.packetDrift = Boolean(def.packetDrift);
    this.invokedInhabitantIds = Array.isArray(def.invokedInhabitantIds)
      ? [...def.invokedInhabitantIds]
      : [];
    this.attachments = Array.isArray(def.attachments)
      ? def.attachments.map((a) => Attachment.create(a, this))
      : [];
    this._optimistic = Boolean(def._optimistic);
  }

  static create(def = {}, room = null) {
    return new Turn(typeof def === 'string' ? JSON.parse(def) : def, room);
  }

  get author() {
    return this.room?.house?.getInhabitant(this.authorId) ?? null;
  }

  get replyTo() {
    if (!this.replyToId) return null;
    return this.room?.getTurn(this.replyToId) ?? null;
  }

  get seal() {
    if (!this.sealId) return null;
    return this.room?.getSeal(this.sealId) ?? null;
  }

  get readReceipt() {
    if (!this.readReceiptId) return null;
    return this.room?.getReceipt(this.readReceiptId) ?? null;
  }

  get siblingTranscriptTurn() {
    return this.room?.turns?.find((t) => t.transcriptOfTurnId === this.id) ?? null;
  }

  /**
   * Returns a viewer-safe projection of this turn's plain `.def` (omitting `body`
   * and `attachments` if an active Seal restricts `viewer`).
   */
  toVisibleDef(viewer) {
    const activeSeal = this.seal;
    if (activeSeal && activeSeal.hidesTurnFrom(this, viewer)) {
      return {
        id: this.id,
        seq: this.seq,
        roomId: this.roomId,
        houseId: this.houseId,
        authorId: this.authorId,
        replyToId: this.replyToId ?? null,
        origin: this.origin,
        contributionKind: this.contributionKind,
        body: '',
        bodySha256: this.bodySha256,
        sealedStub: true,
        sealId: this.sealId,
        invokedInhabitantIds: [],
        memoryVersion: this.memoryVersion ?? null,
        readReceiptId: this.readReceiptId ?? null,
        attachments: [],
        createdAt: this.createdAt,
      };
    }
    return this.def;
  }

  get def() {
    const base = buildDef(this);
    base.attachments = this.attachments.map(getDef);
    return base;
  }
}
