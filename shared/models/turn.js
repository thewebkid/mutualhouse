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
  // .webm is ambiguous with video, so it never resolves by extension: only an audio/* type admits it.
  webm: { kind: 'audio', mimeType: 'audio/webm', previewMode: 'inline', badge: 'WEBM', label: 'Audio', mimeOnly: true },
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
    ...Object.entries(STUDIO_TYPES).filter(([, def]) => !def.mimeOnly).map(([ext]) => `.${ext}`),
    ...Object.keys(MIME_TO_EXT),
    'image/*',
    'audio/*',
  ]),
].join(',');

// Extensions the House never carries, whatever the browser claims the type is: source code,
// config dumps, executables and installers. (The browser's MIME for these is unreliable: some
// platforms report many of them as text/plain.)
const DENIED_EXTENSIONS = new Set([
  'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'cs', 'py', 'rb', 'go', 'rs', 'java', 'kt', 'swift',
  'c', 'cc', 'cpp', 'h', 'hpp', 'php', 'pl', 'lua', 'sql', 'sh', 'bash', 'zsh', 'ps1', 'psm1', 'bat', 'cmd',
  'json', 'jsonc', 'json5', 'yaml', 'yml', 'toml', 'ini', 'env', 'xml',
  'exe', 'msi', 'dll', 'com', 'scr', 'app', 'dmg', 'pkg', 'deb', 'rpm', 'apk', 'jar', 'iso',
]);

// Video containers. Live presence is WebRTC, so video files are out of scope. A voice note recorded
// by a browser can legitimately arrive as .mp4 or .webm, so these pass only when the type says audio.
const VIDEO_EXTENSIONS = new Set(['mp4', 'm4v', 'mov', 'avi', 'mkv', 'wmv', 'flv', 'mpg', 'mpeg', 'webm', 'ogv', '3gp']);

// Bytes a browser would execute or render as a document if served inline from the House's own
// origin. These are always served as attachments (signed-read route, and R2 disposition).
const ACTIVE_CONTENT_MIME = /^(text\/html|application\/xhtml\+xml|image\/svg\+xml|text\/xml|application\/xml)$/i;

export function isActiveContentMime(mimeType = '') {
  return ACTIVE_CONTENT_MIME.test(String(mimeType || '').split(';')[0].trim());
}

/**
 * Normalizes what a room may attach.
 *
 * The filename extension decides whenever the House knows it. The browser's MIME is a hint, not
 * evidence: Windows reports .csv as application/vnd.ms-excel when Excel is installed, reports .md as
 * nothing, and a hostile client can claim any type for any name. The stored kind and MIME therefore
 * come from our own table. The reported MIME is used only when the extension is absent or unknown
 * (clipboard images, voice notes, a .heic from a phone).
 *
 * Idempotent: resolving a result's own mimeType with the same name returns the same thing, so the
 * client and the server can both run it. Returns null for anything outside the allowlist.
 */
export function resolveStudioAttachmentType({ fileName = '', mimeType = '' } = {}) {
  const name = String(fileName || '');
  const ext = name.includes('.') ? name.split('.').pop().trim().toLowerCase() : '';
  const rawMime = String(mimeType || '').trim().toLowerCase();
  const baseMime = rawMime.split(';')[0].trim();
  const generic = !baseMime || baseMime === 'application/octet-stream';

  if (DENIED_EXTENSIONS.has(ext)) return null;
  if (VIDEO_EXTENSIONS.has(ext) && !baseMime.startsWith('audio/')) return null;

  // 1. A known extension wins.
  const byExt = STUDIO_TYPES[ext];
  if (byExt && !byExt.mimeOnly) return { ...byExt, fileName: name };

  // 2. Otherwise, a type we recognise.
  if (!generic) {
    const byMime = MIME_TO_EXT[baseMime];
    // Any raster image the browser paints (bmp, tiff, heic, ...) travels as an image card.
    if (baseMime.startsWith('image/') && baseMime !== 'image/svg+xml' && !byMime) {
      return { kind: 'image', mimeType: baseMime, previewMode: 'modal', badge: ext.toUpperCase().slice(0, 4) || 'IMG', label: 'Image', fileName: name };
    }
    if (baseMime.startsWith('audio/')) {
      // Keep the full type, codecs included: the presigned PUT is locked to it.
      return { kind: 'audio', mimeType: rawMime, previewMode: 'inline', badge: ext.toUpperCase().slice(0, 4) || 'AUDIO', label: 'Audio', fileName: name };
    }
    if (byMime) return { ...STUDIO_TYPES[byMime], fileName: name };
  }
  return null;
}

/** Only markdown and plain text can flow into the composer as words. */
export function canInsertKindIntoTurn(kind) {
  return kind === 'markdown' || kind === 'text';
}

// Where an attachment card opens. Derived from `kind` alone: the resolver guarantees the stored kind
// matches the extension, so there is one source of truth.
const PREVIEW_MODE_BY_KIND = {
  audio: 'inline',
  image: 'modal',
  pdf: 'modal',
  csv: 'modal',
  markdown: 'drawer',
  text: 'drawer',
  html: 'drawer',
};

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
    return PREVIEW_MODE_BY_KIND[this.kind] ?? 'download';
  }

  get badgeLabel() {
    if (this.isPdf) return 'PDF';
    if (this.isAudio) return 'AUDIO';
    const ext = this.fileName?.split('.').pop()?.toLowerCase() ?? '';
    return STUDIO_TYPES[ext]?.badge ?? (ext ? ext.toUpperCase().slice(0, 4) : 'FILE');
  }

  get canOpenInNewTab() {
    // HTML and SVG are always served with attachment disposition; the new-tab path would be a download.
    return !isActiveContentMime(this.mimeType);
  }

  get canInsertIntoTurn() {
    return canInsertKindIntoTurn(this.kind);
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
