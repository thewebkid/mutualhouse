## 1. Shared Studio & Hearth Attachment Allowlist & Domain Model Helpers

- [ ] 1.1 Extend `shared/models/turn.js` with `STUDIO_ATTACHMENT_ACCEPT`, `resolveStudioAttachmentType({ fileName, mimeType })` (supporting `.md`, `.markdown`, `.txt`, `.rtf`, `.epub`, `.pdf`, `.csv`, `.tsv`, `.xlsx`, `.xls`, `.ods`, `.docx`, `.doc`, `.odt`, `.pptx`, `.ppt`, `.odp`, `.html`, `.htm`, `.svg`, raster images, and audio while rejecting video, code/JSON/YAML files, and executables), and `Attachment` getters (`previewMode`: `'modal' | 'drawer' | 'download' | 'inline'`, `badgeLabel`, `canOpenInNewTab`, `canInsertIntoTurn`)
- [ ] 1.2 Update `client/src/lib/mut/house-orchestration.js` (`uploadRoomFile`) to normalize the file's `mimeType` via `resolveStudioAttachmentType` before calling `api.presignUpload` and executing the presigned `PUT`

## 2. Proxy-Safe Storage Routing, Serverless DB Fallback & Safe Download Headers

- [ ] 2.1 Add `ALTER TABLE attachments ADD COLUMN IF NOT EXISTS inline_bytes BYTEA;` to `server/db/schema-sql.js` and ensure room hydration queries exclude `inline_bytes` so room snapshots remain lightweight
- [ ] 2.2 Update `presignRoomMediaUpload`, `presignInhabitantAvatar`, `mintSignedReadUrl`, `commitRoomMediaUpload`, and `readRawAttachmentBytes` in `server/services/media-and-calls.js` to validate uploads against `resolveStudioAttachmentType`, mint proxy-safe `/api/local-r2?key=...` URLs (alongside R2 presigned URLs), and persist/read `inline_bytes` in PostgreSQL when `isR2Configured()` is `false`
- [ ] 2.3 Update `api/index.js` and `server/app.js` (`/api/local-r2`, `/api/local-r2/*`, and `/api/local-r2/:r2Key`) so Vercel `__mh_path` rewrites and encoded slashes never return `404`, and enforce `Content-Disposition: attachment` + `X-Content-Type-Options: nosniff` when `?download=1` is requested or when serving `.html` or `.svg` directly

## 3. Server Text Extraction, Preview Content Endpoint & MCP `house_read_attachment`

- [ ] 3.1 Implement `ensureAttachmentText(db, attachmentRow)` and `readAttachmentPreviewContent(db, attachmentRow)` in `server/services/media-and-calls.js` to extract and cache UTF-8 text into `attachments.transcript_text` for `.md`, `.markdown`, `.txt`, `.csv`, `.tsv`, `.html`, `.svg`, and OpenXML Office documents (`.docx`, `.pptx`, `.xlsx` via `fflate`), triggering extraction on commit in `server/app.js`
- [ ] 3.2 Add `GET /api/rooms/:roomId/attachments/:attachmentId/content` in `server/app.js` (and `api.getAttachmentContent` in `client/src/lib/api.js`) enforcing `requireRoomViewer` and Seal visibility to return structured preview content (`textContent`, `kind`, `mimeType`, `fileName`, `pageCount`) for in-house viewers
- [ ] 3.3 Update `house_read_attachment` in `server/mcp/house-mcp.js` so AI inhabitants can read attached `.md`, `.txt`, `.csv`, `.tsv`, `.html`, `.svg`, `.docx`, `.pptx`, and `.xlsx` documents with atomic `ReadReceipt` recording and `house_search` indexing

## 4. Composer Studio File Support & `"Insert into message"` for `.md` / `.txt`

- [ ] 4.1 Update `client/src/components/TurnComposer.vue` to validate dropped, pasted, and picked files with `resolveStudioAttachmentType`, update the `<input type="file" :accept="...">` attribute, and retain source `File` references for pending attachments
- [ ] 4.2 Add the `Insert into message` action on pending `.md`, `.markdown`, and `.txt` chips in `TurnComposer.vue` (and an `insertMarkdown(text)` method exposed on `RichMarkdownEditor.vue`) that inserts the file's UTF-8 Markdown into the editor and removes the pending attachment chip

## 5. Dual-Surface In-House Previewers (Right-Rail `Reader` + Dismissable Modal) & Timeline Actions

- [ ] 5.1 Extend `globalState.ui` (`client/src/lib/state.js`) and `ReceiptDrawer.vue` / `HouseShellPage.vue` with a `Reader` tab (`ui.inspectorTab === 'reader'`, `ui.inspectedAttachmentId`) that renders `.md`/`.txt` prose and sandboxed `.html` (`<iframe sandbox="" :srcdoc="...">` with a Rendered / Source toggle), widens the desktop drawer when active, and includes `Expand` (to modal) and `Download` (`↓`) actions
- [ ] 5.2 Create `client/src/components/AttachmentModal.vue` (and wire into `RoomTimeline.vue` / `HouseShellPage.vue`) as a dismissable center modal for `.pdf` documents, `.csv`/`.tsv` tables (rendered as a scrollable table grid), images (including `.svg` via `<img>`), and expanded Right-Rail readings, with header `Open in new tab` (`↗`), `Download` (`↓`), and `Close` (`Escape`) controls
- [ ] 5.3 Update attachment cards in `client/src/components/RoomTimeline.vue` and `client/src/assets/styles/_room.scss` so clicking a card performs its primary action (opens Right-Rail `Reader` for `.md`/`.txt`/`.html`, opens Center Modal for `.pdf`/`.csv`/images, or downloads `.docx`/`.xlsx`/`.pptx`) while providing quiet one-click `↗` (Open) and `↓` (Download) buttons on the card

## 6. Verification & Architecture Documentation

- [ ] 6.1 Add automated integration and component tests in `tests/recall-and-files.test.js` covering Vercel `__mh_path` rewrite uploads, Postgres fallback storage when R2 is unset, studio document allowlist/rejection, `.md`/`.csv`/`.html`/`.docx` text extraction + `house_read_attachment`, and `/content` preview security
- [ ] 6.2 Update `.arch-docs/media-and-calls.md` and `.arch-docs/database.md` to document the Studio & Hearth attachment taxonomy, proxy-safe `/api/local-r2` + `inline_bytes` fallback, and dual-surface preview architecture
