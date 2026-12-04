import fs from 'node:fs';
import path from 'node:path';
import { S3Client, PutObjectCommand, GetObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { resolveStudioAttachmentType } from '../../shared/models/turn.js';
import { MAX_CALL_PARTICIPANTS } from '../../shared/models/call-session.js';
import { hmacSha256Hex, randomId } from './crypto.js';
import { emitRoomWake } from './wake-bus.js';

const MAX_MEDIA_BYTES = 25 * 1024 * 1024; // 25 MB cap in Phase 1a
const CALL_TTL_MS = 20_000; // 20s heartbeat staleness TTL

// Attachment metadata without `inline_bytes`: every hydration/read query uses this so a
// snapshot never pulls raw file bytes into memory. Only byte-serving paths read inline_bytes.
export const ATTACHMENT_META_COLUMNS = [
  'id', 'house_id', 'room_id', 'turn_id', 'uploaded_by_inhabitant_id', 'kind', 'file_name',
  'mime_type', 'byte_length', 'sha256', 'r2_key', 'duration_ms', 'width', 'height',
  'transcript_text', 'transcript_turn_id', 'status', 'created_at', 'page_count',
].join(', ');

let _s3Client = null;

function isR2Configured() {
  return Boolean(
    process.env.R2_ACCOUNT_ID &&
      process.env.R2_ACCESS_KEY_ID &&
      process.env.R2_SECRET_ACCESS_KEY &&
      process.env.R2_BUCKET_NAME
  );
}

function getR2Client() {
  if (_s3Client) return _s3Client;
  _s3Client = new S3Client({
    region: 'auto',
    endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    credentials: {
      accessKeyId: process.env.R2_ACCESS_KEY_ID,
      secretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
    },
    // Critical 2026 AWS SDK v3 setting: prevent default x-amz-checksum-* query headers
    // that browsers won't send on raw fetch PUT!
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
  return _s3Client;
}

function sanitizeFileName(name = 'attachment') {
  return String(name)
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 96) || 'attachment';
}

export function buildLocalMediaSignature({ r2Key, method, byteLength = null, mimeType = null, expiresAt }) {
  return hmacSha256Hex(
    'mh-local-r2-v1',
    `${method}|${r2Key}|${byteLength ?? ''}|${mimeType ?? ''}|${expiresAt}`
  );
}

// The key travels in the query string, never the path, so a proxy that decodes %2F (Vercel's
// __mh_path rewrite) can never turn the r2Key into extra path segments and 404 the route.
function buildLocalSignedUrl(originUrl, r2Key, params) {
  const query = new URLSearchParams({ key: r2Key, ...params });
  return `${originUrl}/api/local-r2?${query.toString()}`;
}

function buildLocalPutUrl(originUrl, r2Key, { size, mimeType }) {
  const expiresAt = Math.floor(Date.now() / 1000) + 300;
  const sig = buildLocalMediaSignature({ r2Key, method: 'PUT', byteLength: size, mimeType, expiresAt });
  return buildLocalSignedUrl(originUrl, r2Key, { len: String(size), type: mimeType, exp: String(expiresAt), sig });
}

/**
 * Mints a short-lived (300s) presigned PUT URL locked to the exact `byteLength`
 * and `mimeType`, creating a `pending` attachment row in Postgres.
 */
export async function presignRoomMediaUpload(
  db,
  { originUrl, houseId, roomId, actor, fileName, mimeType, byteLength, durationMs = null }
) {
  const size = Number(byteLength);
  if (!Number.isFinite(size) || size < 1) {
    throw new Error('Attachment byteLength must be greater than 0.');
  }
  if (size > MAX_MEDIA_BYTES) {
    throw new Error(`Attachment exceeds the 25 MB limit (${size} bytes).`);
  }
  const cleanMime = String(mimeType || '').trim().toLowerCase();
  // Validate against the shared studio allowlist (extension fallback covers empty/generic MIME).
  const resolved = resolveStudioAttachmentType({ fileName, mimeType: cleanMime });
  if (!resolved) {
    throw new Error(`This file type is not attachable (${fileName || cleanMime || 'unknown'}).`);
  }
  const finalMime = resolved.mimeType;
  const kind = resolved.kind;
  const attachmentId = randomId('att');
  const safeName = sanitizeFileName(fileName);
  const r2Key = `houses/${houseId}/rooms/${roomId}/${attachmentId}-${safeName}`;

  await db.query(
    `INSERT INTO attachments (
      id, house_id, room_id, uploaded_by_inhabitant_id, kind, file_name,
      mime_type, byte_length, r2_key, duration_ms, status
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'pending')`,
    [
      attachmentId,
      houseId,
      roomId,
      actor.id,
      kind,
      safeName,
      finalMime,
      size,
      r2Key,
      durationMs ? Math.round(Number(durationMs)) : null,
    ]
  );

  let uploadUrl;
  if (isR2Configured()) {
    const cmd = new PutObjectCommand({
      Bucket: process.env.R2_BUCKET_NAME,
      Key: r2Key,
      ContentType: finalMime,
      ContentLength: size,
    });
    uploadUrl = await getSignedUrl(getR2Client(), cmd, {
      expiresIn: 300,
      signableHeaders: new Set(['content-type']),
    });
  } else {
    uploadUrl = buildLocalPutUrl(originUrl, r2Key, { size, mimeType: finalMime });
  }

  return {
    attachmentId,
    r2Key,
    uploadUrl,
    expiresIn: 300,
  };
}

export async function presignInhabitantAvatar(originUrl, { houseId, inhabitantId, mimeType, byteLength }) {
  const size = Number(byteLength);
  if (!Number.isFinite(size) || size < 1 || size > 2 * 1024 * 1024) {
    throw new Error('Avatar must be an image under 2 MB.');
  }
  const cleanMime = String(mimeType || '');
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(cleanMime)) {
    throw new Error('Avatar must be jpeg, png, or webp.');
  }
  const r2Key = `houses/${houseId}/avatars/${inhabitantId}`;
  let uploadUrl;
  if (isR2Configured()) {
    const cmd = new PutObjectCommand({
      Bucket: process.env.R2_BUCKET_NAME,
      Key: r2Key,
      ContentType: cleanMime,
      ContentLength: size,
    });
    uploadUrl = await getSignedUrl(getR2Client(), cmd, { expiresIn: 300, signableHeaders: new Set(['content-type']) });
  } else {
    uploadUrl = buildLocalPutUrl(originUrl, r2Key, { size, mimeType: cleanMime });
  }
  return { r2Key, uploadUrl, expiresIn: 300 };
}

export async function mintSignedReadUrl(originUrl, attachmentRow, ttlSec = 900, { download = false } = {}) {
  if (!attachmentRow || attachmentRow.status === 'withdrawn') return null;
  if (isR2Configured()) {
    const cmd = new GetObjectCommand({
      Bucket: process.env.R2_BUCKET_NAME,
      Key: attachmentRow.r2_key,
      ...(download && attachmentRow.file_name
        ? { ResponseContentDisposition: `attachment; filename="${attachmentRow.file_name.replace(/"/g, '')}"` }
        : {}),
    });
    return getSignedUrl(getR2Client(), cmd, { expiresIn: ttlSec });
  }
  const expiresAt = Math.floor(Date.now() / 1000) + ttlSec;
  const sig = buildLocalMediaSignature({
    r2Key: attachmentRow.r2_key,
    method: 'GET',
    expiresAt,
  });
  const params = { exp: String(expiresAt), sig };
  if (download) params.download = '1';
  return buildLocalSignedUrl(originUrl, attachmentRow.r2_key, params);
}

export async function commitRoomMediaUpload(db, { originUrl, roomId, attachmentId }) {
  const { rows } = await db.query(
    `SELECT ${ATTACHMENT_META_COLUMNS} FROM attachments WHERE id = $1 AND room_id = $2`,
    [attachmentId, roomId]
  );
  const att = rows[0];
  if (!att) throw new Error('Pending attachment not found.');

  if (isR2Configured()) {
    const head = await getR2Client().send(
      new HeadObjectCommand({
        Bucket: process.env.R2_BUCKET_NAME,
        Key: att.r2_key,
      })
    );
    if (Number(head.ContentLength) !== Number(att.byte_length)) {
      throw new Error('Uploaded object size did not match presigned ContentLength.');
    }
  } else {
    // No R2: the bytes were already persisted to attachments.inline_bytes by the local-r2 PUT
    // route (serverless-safe), which also mirrors to disk in dev. Verify length from the row.
    const { rows: check } = await db.query(
      `SELECT octet_length(inline_bytes) AS stored_len FROM attachments WHERE id = $1`,
      [attachmentId]
    );
    const storedLen = check[0]?.stored_len ?? null;
    if (storedLen == null) {
      throw new Error('Media object was not uploaded before commit.');
    }
    if (Number(storedLen) !== Number(att.byte_length)) {
      throw new Error('Uploaded object size did not match presigned ContentLength.');
    }
  }

  const { rows: updated } = await db.query(
    `UPDATE attachments SET status = 'committed' WHERE id = $1 RETURNING ${ATTACHMENT_META_COLUMNS}`,
    [attachmentId]
  );
  const signedUrl = await mintSignedReadUrl(originUrl, updated[0]);
  return mapAttachmentRow(updated[0], signedUrl);
}

export function getLocalR2Path(r2Key) {
  const safeRel = String(r2Key).replace(/\.\./g, '_');
  return path.resolve(process.cwd(), '.data', 'r2-local', safeRel);
}

export async function readRawAttachmentBytes(r2Key, db = null) {
  if (isR2Configured()) {
    const res = await getR2Client().send(
      new GetObjectCommand({
        Bucket: process.env.R2_BUCKET_NAME,
        Key: r2Key,
      })
    );
    const bytes = await res.Body.transformToByteArray();
    return Uint8Array.from(bytes);
  }
  // Non-R2: bytes live in attachments.inline_bytes (serverless-safe). Disk mirror is a dev nicety.
  if (db) {
    const { rows } = await db.query(`SELECT inline_bytes FROM attachments WHERE r2_key = $1 LIMIT 1`, [r2Key]);
    if (rows[0]?.inline_bytes) return new Uint8Array(rows[0].inline_bytes);
  }
  const filePath = getLocalR2Path(r2Key);
  if (!fs.existsSync(filePath)) return null;
  return new Uint8Array(fs.readFileSync(filePath));
}

// ---------------------------------------------------------------------------
// PDF text: extracted once, kept on the attachment, so it can be read by page and searched
// ---------------------------------------------------------------------------

/** Pages are stored in `transcript_text` joined by a form feed, which full-text search treats as whitespace. */
const PDF_PAGE_BREAK = '\f';

/** Per-page text of a PDF. A page with no selectable text (a scan) comes back as an empty string. */
export async function extractPdfPages(bytes) {
  const { extractText, getDocumentProxy } = await import('unpdf');
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  const { totalPages, text } = await extractText(pdf, { mergePages: false });
  return { totalPages, pages: (Array.isArray(text) ? text : [text]).map((page) => String(page || '').trim()) };
}

/**
 * The text of a committed PDF attachment, extracted from private storage on first use and cached on
 * the row (`transcript_text` plus `page_count`). Returns null for anything that is not a PDF.
 * A PDF with no selectable text caches an empty string, so it is not re-read every time.
 */
export async function ensurePdfText(db, attachmentRow) {
  if (!attachmentRow || attachmentRow.kind !== 'pdf') return null;
  if (attachmentRow.transcript_text != null && attachmentRow.page_count != null) {
    return {
      totalPages: attachmentRow.page_count,
      pages: attachmentRow.transcript_text.split(PDF_PAGE_BREAK),
    };
  }
  const bytes = await readRawAttachmentBytes(attachmentRow.r2_key, db);
  if (!bytes || bytes.byteLength === 0) throw new Error('The PDF is not in storage.');
  const { totalPages, pages } = await extractPdfPages(bytes);
  await db.query(`UPDATE attachments SET transcript_text = $1, page_count = $2 WHERE id = $3`, [
    pages.join(PDF_PAGE_BREAK),
    totalPages,
    attachmentRow.id,
  ]);
  return { totalPages, pages };
}

// =============================================================================
// Studio document text: markdown, text, csv, html, and OpenXML office files
// =============================================================================

const TEXT_CACHE_CAP = 256 * 1024; // 256 KB of cached text per attachment
const TEXT_EXTRACT_KINDS = new Set(['markdown', 'text', 'csv', 'html', 'image']);

// OpenXML containers we can read with the already-installed fflate (no new deps).
const OPENXML_KINDS = {
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': {
    parts: (name) => name === 'word/document.xml',
  },
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': {
    parts: (name) => /^ppt\/slides\/slide\d+\.xml$/.test(name),
  },
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': {
    parts: (name) => name === 'xl/sharedStrings.xml',
  },
};

function decodeUtf8(bytes) {
  return Buffer.from(bytes).toString('utf8');
}

function stripHtmlToText(html) {
  return String(html)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n\n')
    .trim();
}

function xmlText(xml) {
  return String(xml)
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n\n')
    .trim();
}

function extractOpenXmlText(bytes, mimeType, fflate) {
  const cfg = OPENXML_KINDS[mimeType];
  if (!cfg) return null;
  const files = fflate.unzipSync(new Uint8Array(bytes));
  const chunks = [];
  for (const [name, data] of Object.entries(files)) {
    if (cfg.parts(name)) chunks.push(xmlText(decodeUtf8(data)));
  }
  return chunks.filter(Boolean).join('\n\n');
}

/**
 * Whether this attachment kind supports server text extraction for AI reading + search.
 */
export function isTextExtractable(attachmentRow) {
  if (!attachmentRow) return false;
  if (attachmentRow.kind === 'pdf') return true;
  if (OPENXML_KINDS[attachmentRow.mime_type]) return true;
  if (attachmentRow.kind === 'image') return attachmentRow.mime_type === 'image/svg+xml';
  return TEXT_EXTRACT_KINDS.has(attachmentRow.kind);
}

/**
 * Extract and cache an attachment's readable text in `transcript_text` (bounded to 256 KB).
 * Idempotent: a non-null transcript_text returns as-is. Returns { text, pageCount } or null
 * when the kind is not extractable. PDFs delegate to ensurePdfText for page structure.
 */
export async function ensureAttachmentText(db, attachmentRow) {
  if (!attachmentRow) return null;
  if (attachmentRow.kind === 'pdf') {
    const doc = await ensurePdfText(db, attachmentRow);
    return { text: attachmentRow.transcript_text ?? null, pageCount: doc?.totalPages ?? null };
  }
  if (!isTextExtractable(attachmentRow)) return null;
  if (attachmentRow.transcript_text != null) {
    return { text: attachmentRow.transcript_text, pageCount: attachmentRow.page_count ?? null };
  }
  const bytes = await readRawAttachmentBytes(attachmentRow.r2_key, db);
  if (!bytes || bytes.byteLength === 0) return null;

  let text = '';
  try {
    if (OPENXML_KINDS[attachmentRow.mime_type]) {
      const fflate = await import('fflate');
      text = extractOpenXmlText(bytes, attachmentRow.mime_type, fflate) || '';
    } else if (attachmentRow.mime_type === 'text/html' || attachmentRow.mime_type === 'image/svg+xml') {
      text = stripHtmlToText(decodeUtf8(bytes));
    } else {
      text = decodeUtf8(bytes);
    }
  } catch {
    text = '';
  }
  if (text.length > TEXT_CACHE_CAP) text = `${text.slice(0, TEXT_CACHE_CAP)}\n\n…(truncated)`;

  await db.query(`UPDATE attachments SET transcript_text = $1 WHERE id = $2`, [text, attachmentRow.id]);
  return { text, pageCount: null };
}

/**
 * Structured preview content for the in-house viewers: returns the extracted text plus
 * enough metadata for the drawer/modal to render. Raw HTML is returned separately so the
 * client can sandbox it. Capped like ensureAttachmentText.
 */
export async function readAttachmentPreviewContent(db, attachmentRow) {
  if (!attachmentRow) return null;
  const base = {
    attachmentId: attachmentRow.id,
    kind: attachmentRow.kind,
    fileName: attachmentRow.file_name,
    mimeType: attachmentRow.mime_type,
    byteLength: attachmentRow.byte_length,
    pageCount: attachmentRow.page_count ?? null,
  };
  if (!isTextExtractable(attachmentRow)) return { ...base, textContent: null };

  // For HTML/SVG previews the drawer wants the raw markup to sandbox; others want text.
  const wantsRaw = ['text/html', 'image/svg+xml'].includes(attachmentRow.mime_type);
  if (wantsRaw) {
    const bytes = await readRawAttachmentBytes(attachmentRow.r2_key, db);
    const raw = bytes ? decodeUtf8(bytes) : '';
    const capped = raw.length > TEXT_CACHE_CAP ? raw.slice(0, TEXT_CACHE_CAP) : raw;
    return { ...base, textContent: capped, isRawMarkup: true };
  }
  const ensured = await ensureAttachmentText(db, attachmentRow);
  return { ...base, textContent: ensured?.text ?? null };
}

export function mapAttachmentRow(row, signedUrl = null) {
  return {
    id: row.id,
    turnId: row.turn_id,
    kind: row.kind,
    fileName: row.file_name,
    mimeType: row.mime_type,
    byteLength: row.byte_length,
    sha256: row.sha256,
    r2Key: row.r2_key,
    durationMs: row.duration_ms,
    width: row.width,
    height: row.height,
    pageCount: row.page_count ?? null,
    transcriptText: row.transcript_text,
    transcriptTurnId: row.transcript_turn_id,
    signedUrl,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

// =============================================================================
// BROWSER-NATIVE ROOM CALLS (up to 3 humans, `RTCPeerConnection` mesh + Cloudflare TURN)
// =============================================================================

const SIGNAL_RING = 80; // 3 peers means 3 pairs; keep room so an unread offer is never evicted

/** True when Cloudflare TURN credentials are present, so a failed call can say why plainly. */
export function isTurnConfigured() {
  return Boolean(process.env.CF_TURN_TOKEN_ID && process.env.CF_TURN_API_TOKEN);
}

export async function mintTurnIceServers() {
  const tokenId = process.env.CF_TURN_TOKEN_ID;
  const apiToken = process.env.CF_TURN_API_TOKEN;
  const fallback = [{ urls: 'stun:stun.cloudflare.com:3478' }];

  if (!tokenId || !apiToken) return fallback;

  try {
    const res = await fetch(
      `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(tokenId)}/credentials/generate-ice-servers`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${apiToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ ttl: 7200 }),
      }
    );
    if (!res.ok) return fallback;
    const data = await res.json();
    const servers = Array.isArray(data.iceServers) ? data.iceServers : fallback;
    // Strip port 53 URLs (browsers block port 53 and stall non-trickle ICE gathering)
    return servers
      .map((srv) => {
        const urls = (Array.isArray(srv.urls) ? srv.urls : [srv.urls]).filter(
          (u) => typeof u === 'string' && !u.includes(':53')
        );
        return { ...srv, urls };
      })
      .filter((s) => s.urls.length > 0);
  } catch {
    return fallback;
  }
}

/** True when the minted ICE servers include an actual relay, not just STUN. */
function hasTurnRelay(iceServers = []) {
  return iceServers.some((s) => (Array.isArray(s.urls) ? s.urls : [s.urls]).some((u) => /^turns?:/i.test(u)));
}

function pruneStaleCallParticipants(participants = [], nowMs = Date.now()) {
  return participants.filter((p) => {
    const beat = new Date(p.lastHeartbeatAt || p.joinedAt || 0).getTime();
    return nowMs - beat <= CALL_TTL_MS;
  });
}

function nextCallStatus(count) {
  if (count <= 0) return 'ended';
  return count >= 2 ? 'active' : 'ringing';
}

/** Who this inhabitant must negotiate with, in a stable order (so `polite` is the same on both ends). */
function peersFor(participants, selfId) {
  return participants
    .filter((p) => p.inhabitantId !== selfId)
    .sort((a, b) => String(a.inhabitantId).localeCompare(String(b.inhabitantId)))
    .map((p) => ({
      inhabitantId: p.inhabitantId,
      participantSessionId: p.participantSessionId ?? null,
      audioEnabled: p.audioEnabled !== false,
      videoEnabled: p.videoEnabled !== false,
      screenSharing: Boolean(p.screenSharing),
      cameraStreamId: p.cameraStreamId ?? null,
      screenStreamId: p.screenStreamId ?? null,
      polite: String(selfId) > String(p.inhabitantId),
    }));
}

/** Backwards-compatible view of the first peer, for callers that predate the 3-person mesh. */
function firstPeerView(peers) {
  const first = peers[0] ?? null;
  return { peerInhabitantId: first?.inhabitantId ?? null, polite: first?.polite ?? false };
}

async function insertCallUpdatedEvent(tx, { houseId, roomId, actorId, session }) {
  await tx.query(
    `INSERT INTO room_events (id, house_id, room_id, actor_inhabitant_id, command_id, type, payload)
     VALUES ($1,$2,$3,$4,$5,'call.updated',$6::jsonb)`,
    [
      randomId('ev'),
      houseId,
      roomId,
      actorId,
      randomId('cmd'),
      JSON.stringify({ callSession: session ? mapCallRow(session) : null }),
    ]
  );
}

export async function joinRoomCallInDb(
  db,
  { houseId, roomId, actor, audioEnabled = true, videoEnabled = true }
) {
  if (!actor.isHuman) {
    throw new Error('AI inhabitants cannot join live room audio/video calls.');
  }

  const nowIso = new Date().toISOString();
  // A fresh id on EVERY join. A peer that stayed in the call sees it change and rebuilds its
  // connection to us, so a refresh or one-sided rejoin recovers instead of deadlocking.
  const participantSessionId = randomId('cjoin');
  const seat = {
    inhabitantId: actor.id,
    participantSessionId,
    joinedAt: nowIso,
    lastHeartbeatAt: nowIso,
    audioEnabled: Boolean(audioEnabled),
    videoEnabled: Boolean(videoEnabled),
    screenSharing: false,
    cameraStreamId: null,
    screenStreamId: null,
  };

  const result = await db.transaction(async (tx) => {
    const { rows } = await tx.query(
      `SELECT * FROM room_call_sessions
       WHERE room_id = $1 AND status IN ('ringing', 'active')
       LIMIT 1`,
      [roomId]
    );

    let session = rows[0];
    if (session) {
      const fresh = pruneStaleCallParticipants(session.participants);
      const others = fresh.filter((p) => p.inhabitantId !== actor.id);
      // `others` excludes us, so with three already there a fourth would make four
      if (others.length >= MAX_CALL_PARTICIPANTS) {
        throw new Error(`This room already has ${MAX_CALL_PARTICIPANTS} active call occupants.`);
      }
      const updatedParticipants = [...others, seat];
      const { rows: saved } = await tx.query(
        `UPDATE room_call_sessions
         SET participants = $1::jsonb, status = $2
         WHERE id = $3
         RETURNING *`,
        [JSON.stringify(updatedParticipants), nextCallStatus(updatedParticipants.length), session.id]
      );
      session = saved[0];
    } else {
      const { rows: created } = await tx.query(
        `INSERT INTO room_call_sessions (id, house_id, room_id, status, participants, signals)
         VALUES ($1,$2,$3,'ringing',$4::jsonb,'[]'::jsonb)
         RETURNING *`,
        [randomId('call'), houseId, roomId, JSON.stringify([seat])]
      );
      session = created[0];
    }

    await insertCallUpdatedEvent(tx, { houseId, roomId, actorId: actor.id, session });
    return session;
  });

  emitRoomWake(roomId);
  const iceServers = await mintTurnIceServers();
  const peers = peersFor(result.participants || [], actor.id);
  const signals = Array.isArray(result.signals) ? result.signals : [];

  return {
    session: mapCallRow(result),
    iceServers,
    turnConfigured: hasTurnRelay(iceServers),
    participantSessionId,
    peers,
    ...firstPeerView(peers),
    lastSignalSeq: signals.length ? signals[signals.length - 1].seq : 0,
  };
}

/**
 * Stores one SDP description for one specific peer. `fromParticipantSessionId` must match the
 * sender's current seat, so a stale tab (an old join) can never talk over its replacement.
 */
export async function appendCallSignalInDb(
  db,
  { roomId, actor, description, toInhabitantId = null, fromParticipantSessionId = null, toParticipantSessionId = null }
) {
  if (!description) throw new Error('A call signal needs a session description.');
  return db.transaction(async (tx) => {
    const { rows } = await tx.query(
      `SELECT * FROM room_call_sessions WHERE room_id = $1 AND status IN ('ringing', 'active') LIMIT 1`,
      [roomId]
    );
    const session = rows[0];
    if (!session) throw new Error('No active call session in this room.');

    const self = (session.participants || []).find((p) => p.inhabitantId === actor.id);
    if (!self) throw new Error('You are not in this call.');
    if (fromParticipantSessionId && self.participantSessionId !== fromParticipantSessionId) {
      return { stale: true, seq: null };
    }

    // With exactly one other person the destination is obvious; with two it must be named
    const others = (session.participants || []).filter((p) => p.inhabitantId !== actor.id);
    let target = toInhabitantId;
    if (!target && others.length === 1) target = others[0].inhabitantId;
    if (!target) throw new Error('Say which participant this signal is for.');
    if (!others.some((p) => p.inhabitantId === target)) return { stale: true, seq: null };

    const signals = Array.isArray(session.signals) ? [...session.signals] : [];
    const nextSeq = (signals[signals.length - 1]?.seq ?? 0) + 1;
    signals.push({
      seq: nextSeq,
      fromInhabitantId: actor.id,
      fromParticipantSessionId: self.participantSessionId ?? null,
      toInhabitantId: target,
      toParticipantSessionId: toParticipantSessionId ?? null,
      description,
      createdAt: new Date().toISOString(),
    });
    await tx.query(`UPDATE room_call_sessions SET signals = $1::jsonb WHERE id = $2`, [
      JSON.stringify(signals.slice(-SIGNAL_RING)),
      session.id,
    ]);
    return { seq: nextSeq, stale: false };
  });
}

export async function pollCallStateInDb(db, { roomId, actor, afterSignalSeq = 0 }) {
  const empty = { session: null, signals: [], peers: [], polite: false, peerInhabitantId: null, joined: false, turnConfigured: isTurnConfigured() };
  const { rows } = await db.query(
    `SELECT * FROM room_call_sessions WHERE room_id = $1 AND status IN ('ringing', 'active') LIMIT 1`,
    [roomId]
  );
  const session = rows[0];
  if (!session) return empty;

  const fresh = pruneStaleCallParticipants(session.participants);
  if (fresh.length === 0) {
    await db.transaction(async (tx) => {
      await tx.query(
        `UPDATE room_call_sessions SET status = 'ended', participants = '[]'::jsonb, ended_at = NOW() WHERE id = $1`,
        [session.id]
      );
      await insertCallUpdatedEvent(tx, { houseId: session.house_id, roomId, actorId: actor.id, session: null });
    });
    emitRoomWake(roomId);
    return empty;
  }
  if (fresh.length !== session.participants.length) {
    // Someone's heartbeat lapsed (closed laptop, lost signal): free the seat and tell every browser
    const updated = await db.transaction(async (tx) => {
      const { rows: saved } = await tx.query(
        `UPDATE room_call_sessions SET participants = $1::jsonb, status = $2 WHERE id = $3 RETURNING *`,
        [JSON.stringify(fresh), nextCallStatus(fresh.length), session.id]
      );
      await insertCallUpdatedEvent(tx, { houseId: session.house_id, roomId, actorId: actor.id, session: saved[0] });
      return saved[0];
    });
    session.participants = updated.participants;
    session.status = updated.status;
    emitRoomWake(roomId);
  }

  const self = fresh.find((p) => p.inhabitantId === actor.id) ?? null;
  const peers = peersFor(fresh, actor.id);
  const after = Number(afterSignalSeq) || 0;
  // Only what was written for this participant, and only for the join it was written to
  const signals = (session.signals || []).filter(
    (s) =>
      s.seq > after &&
      s.fromInhabitantId !== actor.id &&
      (!s.toInhabitantId || s.toInhabitantId === actor.id) &&
      (!s.toParticipantSessionId || !self?.participantSessionId || s.toParticipantSessionId === self.participantSessionId)
  );

  return {
    session: mapCallRow(session),
    joined: Boolean(self),
    participantSessionId: self?.participantSessionId ?? null,
    peers,
    ...firstPeerView(peers),
    turnConfigured: isTurnConfigured(),
    signals,
  };
}

export async function heartbeatRoomCallInDb(
  db,
  {
    roomId,
    actor,
    audioEnabled = true,
    videoEnabled = true,
    screenSharing = false,
    cameraStreamId = null,
    screenStreamId = null,
    participantSessionId = null,
  }
) {
  const { rows } = await db.query(
    `SELECT * FROM room_call_sessions WHERE room_id = $1 AND status IN ('ringing', 'active') LIMIT 1`,
    [roomId]
  );
  const session = rows[0];
  if (!session) return { ok: false };

  const current = (session.participants || []).find((p) => p.inhabitantId === actor.id);
  if (!current) return { ok: false, joined: false };
  // An older tab from a previous join must not keep a newer seat alive or flip its mute state
  if (participantSessionId && current.participantSessionId !== participantSessionId) {
    return { ok: false, stale: true };
  }

  const next = {
    audioEnabled: Boolean(audioEnabled),
    videoEnabled: Boolean(videoEnabled),
    screenSharing: Boolean(screenSharing),
    cameraStreamId: cameraStreamId ?? null,
    screenStreamId: screenSharing ? screenStreamId ?? null : null,
  };
  const before = {
    audioEnabled: current.audioEnabled !== false,
    videoEnabled: current.videoEnabled !== false,
    screenSharing: Boolean(current.screenSharing),
    cameraStreamId: current.cameraStreamId ?? null,
    screenStreamId: current.screenStreamId ?? null,
  };
  const changed = Object.keys(next).some((k) => before[k] !== next[k]);

  const fresh = pruneStaleCallParticipants(session.participants).map((p) =>
    p.inhabitantId === actor.id ? { ...p, ...next, lastHeartbeatAt: new Date().toISOString() } : p
  );

  await db.transaction(async (tx) => {
    const { rows: saved } = await tx.query(
      `UPDATE room_call_sessions SET participants = $1::jsonb, status = $2 WHERE id = $3 RETURNING *`,
      [JSON.stringify(fresh), nextCallStatus(fresh.length), session.id]
    );
    // Mute, camera and screen-share flips (and a lapsed seat) are announced; a plain beat is not
    if (changed || fresh.length !== session.participants.length) {
      await insertCallUpdatedEvent(tx, { houseId: session.house_id, roomId, actorId: actor.id, session: saved[0] });
    }
  });
  if (changed) emitRoomWake(roomId);
  return { ok: true };
}

export async function leaveRoomCallInDb(db, { houseId, roomId, actor, participantSessionId = null }) {
  const updated = await db.transaction(async (tx) => {
    const { rows } = await tx.query(
      `SELECT * FROM room_call_sessions WHERE room_id = $1 AND status IN ('ringing', 'active') LIMIT 1`,
      [roomId]
    );
    const session = rows[0];
    if (!session) return null;

    // A late "leave" from a refreshed tab (sendBeacon) must not remove the seat its replacement just took
    const current = (session.participants || []).find((p) => p.inhabitantId === actor.id);
    if (participantSessionId && current && current.participantSessionId !== participantSessionId) {
      return { stale: true, row: session };
    }

    const remaining = pruneStaleCallParticipants(session.participants).filter(
      (p) => p.inhabitantId !== actor.id
    );
    const nextStatus = nextCallStatus(remaining.length);
    const { rows: saved } = await tx.query(
      `UPDATE room_call_sessions
       SET participants = $1::jsonb,
           status = $2,
           ended_at = CASE WHEN $2 = 'ended' THEN NOW() ELSE ended_at END
       WHERE id = $3
       RETURNING *`,
      [JSON.stringify(remaining), nextStatus, session.id]
    );
    await insertCallUpdatedEvent(tx, {
      houseId,
      roomId,
      actorId: actor.id,
      session: nextStatus === 'ended' ? null : saved[0],
    });
    return { stale: false, row: saved[0] };
  });
  if (updated?.stale) return { session: mapCallRow(updated.row), stale: true };
  emitRoomWake(roomId);
  return { session: updated && updated.row.status !== 'ended' ? mapCallRow(updated.row) : null };
}

export function mapCallRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    roomId: row.room_id,
    status: row.status,
    participants: row.participants ?? [],
    startedAt: new Date(row.started_at).toISOString(),
    endedAt: row.ended_at ? new Date(row.ended_at).toISOString() : null,
  };
}
