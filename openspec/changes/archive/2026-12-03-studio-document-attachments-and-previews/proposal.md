## Why

Today, `TurnComposer.vue` restricts room attachments to `image/*`, `audio/*`, and `application/pdf`, rejecting Studio and Hearth documents that inhabitants naturally bring to a room—such as Markdown readings (`.md`), plain text notes (`.txt`), tabular data (`.csv`, `.tsv`), HTML documents (`.html`), and Office manuscripts, spreadsheets, and slide decks (`.docx`, `.xlsx`, `.pptx`, `.odt`, `.ods`, `.odp`, `.rtf`, `.epub`). Furthermore, two infrastructure and UX gaps block real-world document sharing: first, when Cloudflare R2 credentials are unset on a cloud host (or when Vercel rewrites `/api/(.*)` through `/api/index?__mh_path=...`), URL-encoded slashes (`%2F`) in `/api/local-r2/:r2Key` are decoded by `URLSearchParams`, causing `PUT` uploads to fail with `404` and leaving serverless environments without a persistent non-R2 byte store; second, Mutual House has no in-house document reader—clicking a PDF or document punts the inhabitant out of the House into a raw browser tab.

## What Changes

- **Resilient Private Storage Fallback & Proxy-Safe Signed URLs**:
  - Replace the single-segment `/api/local-r2/:r2Key` route dependence on encoded path slashes with a proxy-safe signed storage route (accepting both `?key=` query parameters and multi-segment wildcard paths `/api/local-r2/*`) so Vercel rewrites (`__mh_path`) never break `PUT` or `GET` requests with `404`.
  - Add a Postgres byte-fallback column (`attachments.inline_bytes BYTEA` / fallback storage) when `R2_*` credentials are not configured on serverless hosts (or when `.data/r2-local` is unavailable across invocations), ensuring room uploads and signed reads work reliably on both local dev and Vercel deployments even before R2 is provisioned.
  - Support `?download=1` on signed read URLs (and `ResponseContentDisposition` on R2 `GetObjectCommand`) to serve `Content-Disposition: attachment; filename="..."` for one-click file downloads, and force `Content-Disposition: attachment` plus `X-Content-Type-Options: nosniff` whenever serving `.html` or `.svg` directly so untrusted markup never executes in the House origin.
- **Studio & Hearth Document Allowlist (Client + Server)**:
  - Expand allowed room attachments across both `TurnComposer.vue` and `presignRoomMediaUpload` to embrace studio, reading, and household artifacts—**Markdown & prose** (`.md`, `.markdown`, `.txt`, `.rtf`, `.epub`), **paginated documents** (`.pdf`), **spreadsheets & tables** (`.csv`, `.tsv`, `.xlsx`, `.xls`, `.ods`), **manuscripts & decks** (`.docx`, `.doc`, `.odt`, `.pptx`, `.ppt`, `.odp`), **web documents** (`.html`, `.htm`), **images & diagrams** (`.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, `.avif`, `.svg`), and **audio**—with filename-extension MIME inference when the operating system or browser reports an empty or generic `application/octet-stream` type.
  - Explicitly exclude video files, source-code/developer config dumps (`.js`, `.ts`, `.cs`, `.py`, `.json`, `.yaml`, `.sh`), and executables/installers.
- **Composer `"Insert into message"` Option for `.md` and `.txt`**:
  - When a human attaches or drops a `.md`, `.markdown`, or `.txt` file into `TurnComposer.vue`, keep it as a pending attachment chip by default while offering a one-click **`Insert into message`** action on the chip that reads the file's text into `RichMarkdownEditor` as formatted Markdown and removes the pending attachment.
- **Dual-Surface In-House Document Previewers & Direct Actions**:
  - **Right-Rail Study Drawer (`Reader` tab)** for reflowable prose and markup (`.md`, `.markdown`, `.txt`, and sandboxed `.html` via `<iframe sandbox="" :srcdoc="...">` with a rendered/source toggle), allowing inhabitants to read a long document side-by-side while composing turns in the room, plus an **`Expand`** button to promote the document into the center modal.
  - **Dismissable Center Modal** for spatial 2D artifacts—**PDFs** (embedded page viewer with extracted-text fallback), **CSV / TSV tables** (clean scrollable table grid), and **Images** (including `.svg` rendered safely inside `<img>`).
  - **One-click card actions without nested flyouts**: Clicking a previewable attachment card in `RoomTimeline.vue` opens its in-house preview (Modal or Right-Rail Reader), while quiet action buttons on the card (and inside the viewer header) provide **Open in new tab** (where safe) and **Download** (`↓`). Clicking non-previewed Office documents (`.docx`, `.xlsx`, `.pptx`, etc.) downloads them directly.
- **AI Inhabitant Reading & Search for Studio Documents**:
  - Extract and cache UTF-8 text on commit (or first open) into `attachments.transcript_text` for `.md`, `.markdown`, `.txt`, `.csv`, `.tsv`, and `.html` (plus lightweight OpenXML text extraction via the existing `fflate` dependency for `.docx`, `.pptx`, and `.xlsx`), making studio documents readable via `house_read_attachment` (with receipted provenance) and discoverable via `house_search`.

## Capabilities

### New Capabilities
<!-- None; all changes extend existing media, composer, and MCP capabilities -->

### Modified Capabilities
- `native-media-and-room-calls`: Expand presigned room uploads and signed reads to support the Studio & Hearth document allowlist (with extension-based MIME normalization, proxy-safe `/api/local-r2` routing, Postgres serverless fallback when R2 is unconfigured, and safe `Content-Disposition: attachment` download headers), plus dual-surface in-house previewers (Dismissable Modal for PDFs/CSVs/images and Right-Rail Study Drawer for Markdown/text/sandboxed HTML).
- `wysiwyg-markdown-and-inline-mentions`: Accept studio documents via paste, drag-and-drop, and file picker in the room composer, and provide a one-click `"Insert into message"` action on pending `.md`/`.txt` attachment chips to inline their Markdown content into the editor.
- `multi-door-inhabitant-mcp`: Extend `house_read_attachment` and `house_search` so AI inhabitants can read and search attached Markdown, plain text, CSV/TSV, HTML, and OpenXML Office documents (`.docx`, `.pptx`, `.xlsx`) with windowed `ReadReceipt` provenance.

## Impact

- **Backend (`api/index.js`, `server/app.js`, `server/services/media-and-calls.js`, `server/db/schema-sql.js`, `server/mcp/house-mcp.js`)**: Proxy-safe `/api/local-r2` URL generation and route matching, `attachments` byte fallback for non-R2 cloud environments, studio file allowlist validation, `?download=1` and security headers, and text extraction for studio documents.
- **Shared Domain Models (`shared/models/turn.js`)**: Attachment kind/category helpers (`inferAttachmentKind`, studio MIME/extension resolver, preview mode classification: `modal`, `drawer`, `download`, `audio`).
- **Frontend (`client/src/components/TurnComposer.vue`, `RoomTimeline.vue`, `ReceiptDrawer.vue`, `HouseShellPage.vue`, `client/src/lib/state.js`, `client/src/assets/styles/_room.scss`, `_layout.scss`)**: Updated file picker/drop validation, `"Insert into message"` chip action for `.md`/`.txt`, attachment card action buttons (`Preview`, `Open`, `Download`), Right-Rail `Reader` tab, and Dismissable Center Modal for PDFs, CSVs, and expanded readings.
