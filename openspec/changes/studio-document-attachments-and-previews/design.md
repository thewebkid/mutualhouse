## Context

Mutual House's attachment pipeline (`server/services/media-and-calls.js`, `shared/models/turn.js`, `TurnComposer.vue`, `RoomTimeline.vue`) was initially scoped in Phase 1a to three media classes: `image/*`, `audio/*`, and `application/pdf`. Testing real document workflows in a live room surfaced three concrete architectural issues:

1. **Vercel Rewrite `%2F` Decoding & Ephemeral Local Storage (`404` on Upload)**:
   - When `R2_ACCOUNT_ID` / `R2_*` credentials are unset, `presignRoomMediaUpload` mints `/api/local-r2/${encodeURIComponent(r2Key)}?...` where `r2Key` is `houses/<houseId>/rooms/<roomId>/<attId>-<fileName>`.
   - On Vercel, `vercel.ts` rewrites `/api/(.*)` to `/api/index?__mh_path=/api/$1`. In `api/index.js`, `url.searchParams.get('__mh_path')` automatically decodes `%2F` into `/`, turning the path into `/api/local-r2/houses/.../rooms/.../att...`. Because Hono registers `app.put('/api/local-r2/:r2Key')` with a single-segment parameter, the request fails with `404`.
   - Furthermore, on Vercel serverless functions, `.data/r2-local` writes to ephemeral container storage that is not shared across instances or invocations.
2. **Overly Narrow Composer Gate & Missing Windows MIME Fallback**:
   - `TurnComposer.vue` tests `file.type` against `/^(image\/|audio\/|application\/pdf$)/`. On Windows and several Linux desktop environments, browsers frequently report `file.type === ""` or `"application/octet-stream"` for `.md`, `.csv`, and `.tsv` files, and reject all studio documents.
3. **No In-House Document Reader**:
   - `RoomTimeline.vue` renders every non-image, non-audio attachment as an `<a target="_blank">Open in a new tab</a>`, forcing inhabitants out of the House to read a PDF, Markdown note, or CSV table.

## Goals / Non-Goals

**Goals:**
- Guarantee zero-404 uploads and reads across Vite dev, Vercel Preview/Production (with or without Cloudflare R2 configured), and proxy rewrites.
- Enforce a shared isomorphic Studio & Hearth attachment allowlist (`shared/models/turn.js`) with extension-based MIME normalization.
- Offer a frictionless `"Insert into message"` action on pending `.md`/`.txt` attachment chips in `TurnComposer.vue`.
- Provide dual-surface in-house previewing:
  - **Right-Rail Study Drawer (`Reader` tab)** for reflowable prose and markup (`.md`, `.markdown`, `.txt`, and sandboxed `.html` via `<iframe sandbox="">`), with an `Expand` button to promote the document to the center modal.
  - **Dismissable Center Modal** for 2D spatial artifacts (`.pdf`, `.csv`/`.tsv` tables, and images including `.svg`).
- Provide one-click **Preview**, **Open in new tab** (`↗`), and **Download** (`↓`) actions without nested flyout menus.
- Extract searchable/readable text on the server for `.md`, `.txt`, `.csv`, `.tsv`, `.html`, `.svg`, and OpenXML (`.docx`, `.pptx`, `.xlsx` via `fflate`) so AI inhabitants can read and search studio documents via `house_read_attachment` and `house_search`.

**Non-Goals:**
- Video file attachments (`.mp4`, `.mov`, `.webm` video) — live room presence uses WebRTC calls; video files are out of scope.
- Developer code/config file attachments (`.js`, `.ts`, `.cs`, `.py`, `.json`, `.yaml`, `.sh`, executables).
- Visual browser rendering for `.docx`, `.xlsx`, or `.pptx` — Office files use direct download for humans and text extraction for AI inhabitants.

## Decisions

### 1. Proxy-Safe `/api/local-r2` Routing + Postgres `inline_bytes` Fallback
- **Decision**:
  - Mint local/fallback signed URLs as `/api/local-r2?key=${encodeURIComponent(r2Key)}&...` while also registering wildcard routes (`app.put('/api/local-r2/*', ...)` and `app.put('/api/local-r2', ...)`) in `server/app.js` and preserving raw encoded path segments in `api/index.js` when reconstructing `__mh_path`.
  - Add `ALTER TABLE attachments ADD COLUMN IF NOT EXISTS inline_bytes BYTEA;` in `server/db/schema-sql.js`. When `isR2Configured()` is `false`, `PUT /api/local-r2` stores the verified buffer in `attachments.inline_bytes` (and optionally mirrors to `.data/r2-local` in local dev) so serverless deployments work out-of-the-box before Cloudflare R2 credentials are added.
  - `hydrateHouseForViewer` and `commitRoomMediaUpload` always `SELECT` explicit metadata columns (excluding `inline_bytes`) so hydrating a room never pulls raw file blobs into memory; only `GET /api/local-r2` and `readRawAttachmentBytes(r2Key, db)` read `inline_bytes`.
- **Rationale**: Eliminates both the Vercel `__mh_path` `%2F` decoding `404` and serverless ephemeral-disk loss in one stroke.

### 2. Shared Studio & Hearth Allowlist (`shared/models/turn.js`)
- **Decision**: Define `STUDIO_ATTACHMENT_TYPES` and `resolveStudioAttachmentType({ fileName, mimeType })` in `shared/models/turn.js`, shared by `TurnComposer.vue`, `house-orchestration.js`, and `presignRoomMediaUpload`:
  - **Images (`kind: 'image'`, `previewMode: 'modal'`)**: `.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, `.avif`, `.svg` (`image/svg+xml`).
  - **Audio (`kind: 'audio'`, `previewMode: 'inline'`)**: `audio/mp4`, `audio/mpeg`, `audio/mp3`, `audio/wav`, `audio/ogg`, `audio/webm`, `audio/aac`, `audio/x-m4a` (`.m4a`, `.mp3`, `.wav`, `.ogg`, `.aac`).
  - **PDF (`kind: 'pdf'`, `previewMode: 'modal'`)**: `.pdf` (`application/pdf`).
  - **Prose & Markup (`kind: 'markdown' | 'text' | 'html'`, `previewMode: 'drawer'`)**:
    - `.md`, `.markdown` → `text/markdown` (`kind: 'markdown'`)
    - `.txt` → `text/plain` (`kind: 'text'`)
    - `.html`, `.htm` → `text/html` (`kind: 'html'`)
  - **Tables (`kind: 'csv'`, `previewMode: 'modal'`)**:
    - `.csv` → `text/csv` (`kind: 'csv'`)
    - `.tsv` → `text/tab-separated-values` (`kind: 'csv'`)
  - **Office & Studio Documents (`kind: 'file'`, `previewMode: 'download'`)**:
    - `.docx`, `.doc`, `.odt`, `.rtf`, `.epub`, `.xlsx`, `.xls`, `.ods`, `.pptx`, `.ppt`, `.odp`.
- **Rationale**: A single source of truth guarantees the browser and server agree on every extension and MIME type, even when Windows omits `file.type`.

### 3. Safe Content-Disposition & Sandboxed HTML Previewing
- **Decision**:
  - Support `?download=1` on signed read URLs (`mintSignedReadUrl(originUrl, row, { download: true })` or appending `&download=1` on `/api/local-r2` and `ResponseContentDisposition` on R2).
  - Whenever serving `text/html` or `image/svg+xml` directly from `/api/local-r2` (or when `?download=1` is present), set `Content-Disposition: attachment; filename="<safeName>"` and `X-Content-Type-Options: nosniff`.
  - Provide a dedicated authenticated JSON/text content endpoint `GET /api/rooms/:roomId/attachments/:attachmentId/content` that verifies `requireRoomViewer` and Seal visibility and returns `{ attachmentId, kind, fileName, mimeType, textContent, pageCount }` for in-house previewing of `.md`, `.txt`, `.csv`, `.tsv`, and `.html`.
  - Render `.html` previews inside `<iframe sandbox="" :srcdoc="textContent" referrerpolicy="no-referrer">` with zero script execution and zero same-origin privileges, plus a toggle to view extracted text/source.

### 4. Dual-Surface Viewer Architecture (Right-Rail `Reader` + Dismissable Modal)
- **Decision**:
  - Extend `globalState.ui` with:
    - `inspectedAttachmentId: null` (opened in the Right-Rail `ReceiptDrawer.vue` under a new `'reader'` tab when `ui.inspectorTab === 'reader'`).
    - `modalAttachmentId: null` (opened in a center `AttachmentModal.vue` teleported to `body` for `.pdf`, `.csv`/`.tsv`, images, or when the user clicks `Expand` in the Right-Rail `Reader`).
  - Widen `--drawer-width` on desktop when `ui.inspectorTab === 'reader'` (`min(44vw, 34rem)`) so prose and sandboxed HTML read comfortably alongside the room leaf.
  - In `TurnComposer.vue`, pending attachment chips for `.md`, `.markdown`, and `.txt` retain their `File` reference (`pendingFiles` map) and render an `↱ Insert into message` button that reads `await file.text()`, inserts or appends it into `RichMarkdownEditor`, and removes the pending attachment chip.

### 5. Server Text Extraction for Studio Documents & OpenXML (`fflate`)
- **Decision**:
  - Generalize `ensurePdfText` with `ensureAttachmentText(db, attachmentRow)` in `server/services/media-and-calls.js` (invoked non-blockingly on commit and on-demand in `house_read_attachment` and `/content`):
    - `.md`, `.markdown`, `.txt`, `.csv`, `.tsv`: decode UTF-8 (capped at 256 KB of cached text in `transcript_text`).
    - `.html`, `.htm`, `.svg`: extract readable text (stripping `<script>`/`<style>` tags) for `transcript_text` while `/content` also returns the bounded raw UTF-8 markup for the sandboxed viewer.
    - `.docx`, `.pptx`, `.xlsx`: unzip in memory via `fflate.unzipSync` and extract text nodes from `word/document.xml`, `ppt/slides/slide*.xml`, and `xl/sharedStrings.xml`, caching the result in `transcript_text`.

## Risks / Trade-offs

- **[Large CSV or Markdown files in browser preview]** → Cap `/content` text payloads and `transcript_text` extraction to 256 KB (and CSV preview tables to the first 500 rows) with a clear notice and a one-click `Download full file` button.
- **[Postgres `inline_bytes` size when R2 is unconfigured]** → `MAX_MEDIA_BYTES` (25 MB) already bounds uploads, and `inline_bytes` is only written when `isR2Configured()` is `false` and never selected during `hydrateHouseForViewer`. On Vercel the `PUT` passes through a Function whose request body is capped at 4.5 MB, so without R2 uploads are refused above 4 MB (see amendments).

## Amendments after review

Review of the first implementation changed these decisions (details in `tasks.md` §7 and `.arch-docs/media-and-calls.md`):

- **Extension beats MIME (Decision 2).** The first cut honoured a browser-reported MIME ahead of the extension. That misfiled a Windows `.csv` (`application/vnd.ms-excel`) as an Excel file and let a client store `text/html` under a `.txt` name. The extension now decides whenever the House knows it; MIME is only a fallback, and an extension denylist (not a MIME check) is what rejects code and video.
- **Disposition from the stored MIME (Decision 3).** "Force attachment for `.html`/`.svg`" is decided from `mime_type`, not the filename, plus a sandboxing CSP on the response.
- **A stable `/file` link (new).** `&download=1` cannot be appended to an R2 presigned URL, and stored signed URLs expire in 15 minutes. All open/download links go through `GET .../attachments/:id/file[?download=1]`, which re-checks visibility and redirects to a fresh signed URL.
- **No `SELECT *` on `attachments` (Decision 1).** Every reader selects `ATTACHMENT_META_COLUMNS`; every byte reader takes `db`. Avatars use `local_blobs`.
- **Unposted uploads are deletable (new).** Uploading on pick means a removed chip would otherwise orphan up to 25 MB.
