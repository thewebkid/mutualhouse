## MODIFIED Requirements

### Requirement: Private direct-to-storage media uploads with exact byte-size signing
The system SHALL upload voice recordings, images, PDFs, and Studio & Hearth documents (`.md`, `.markdown`, `.txt`, `.rtf`, `.epub`, `.csv`, `.tsv`, `.xlsx`, `.xls`, `.ods`, `.docx`, `.doc`, `.odt`, `.pptx`, `.ppt`, `.odp`, `.html`, `.htm`, `.svg`) directly from the browser to private storage using short-lived presigned `PUT` URLs cryptographically locked to the exact `Content-Length` and normalized `Content-Type` of the file (capped at 25 MB in Phase 1a, with filename-extension MIME fallback when the browser supplies an empty or generic `application/octet-stream` type), SHALL reject unsupported file types (such as video files, source code, JSON/YAML config dumps, and executables), SHALL route non-R2 signed `PUT`/`GET` URLs through proxy-safe paths and persist fallback bytes in PostgreSQL when Cloudflare R2 credentials are not configured on serverless deployments, and SHALL serve attachments exclusively via short-lived signed `GET` URLs (with `?download=1` attachment disposition support and mandatory `Content-Disposition: attachment` plus `X-Content-Type-Options: nosniff` when serving `.html` or `.svg` bytes directly).

#### Scenario: Tampered byte length or MIME type on presigned PUT is rejected at storage edge
- **WHEN** a client requests a presigned `PUT` URL for a 1.2 MB `audio/mp4` recording and attempts to upload a different byte size or `Content-Type`
- **THEN** object storage rejects the upload with `403` before any bytes are committed to the room record

#### Scenario: Withdrawn or unauthorized media cannot be fetched via stale URL
- **WHEN** an outsider without room read access attempts to fetch an attachment after its short-lived signed `GET` URL expires (or after the object is deleted/withdrawn)
- **THEN** access is denied and no permanent public bucket URL exists

#### Scenario: Presigned upload and signed read succeed across proxy rewrites and non-R2 deployments
- **WHEN** a human uploads `Mutual House -- A Working Brief v0.1.pdf` or `notes.md` on a deployment where `/api/*` requests are rewritten via query parameters (`__mh_path`) and Cloudflare R2 environment variables are not configured
- **THEN** the signed `PUT` URL resolves without `404` path-encoding errors, persists the verified bytes in the database fallback store on commit, and serves the committed file via short-lived signed `GET` URLs

#### Scenario: Studio document allowlist infers MIME from extension and blocks disallowed code or video files
- **WHEN** a client requests a presigned upload for `overview.md` or `readings.csv` with an empty browser `mimeType` (or `application/octet-stream`) versus a `.mp4`, `.js`, `.json`, or `.exe` file
- **THEN** the server normalizes `overview.md` to `text/markdown` and `readings.csv` to `text/csv` and mints the upload URL, while rejecting the video, code, or executable file with a clear validation error

#### Scenario: Direct HTML and SVG signed reads enforce safe download disposition
- **WHEN** a browser fetches the raw signed `GET` URL for an attached `.html` or `.svg` file (or any attachment with `?download=1`)
- **THEN** the response includes `Content-Disposition: attachment` and `X-Content-Type-Options: nosniff` so arbitrary script markup never executes inside the House's web origin

## ADDED Requirements

### Requirement: Dual-surface in-house document previewers and direct attachment actions
The system SHALL provide in-house previewers tailored to each attachment's spatial form alongside direct one-click card actions in the room timeline: clicking a Markdown (`.md`, `.markdown`), plain-text (`.txt`), or HTML (`.html`, `.htm`) attachment SHALL open it inside the Right-Rail Study Drawer (`Reader` tab, with sandboxed `<iframe sandbox="">` rendering and a rendered/source toggle for HTML, plus an `Expand` action to promote the reading to the center modal) so inhabitants can read while composing in the room; clicking a PDF (`.pdf`), tabular file (`.csv`, `.tsv`), or image (including `.svg` rendered safely inside `<img>`) SHALL open a dismissable center modal viewer; and every attachment card and viewer header SHALL expose direct one-click actions to download the file to disk (`↓`) or open safe types in a new browser tab (`↗`), while clicking non-previewed Office documents (`.docx`, `.xlsx`, `.pptx`, `.odt`, `.ods`, `.odp`, `.rtf`, `.epub`) SHALL download the file directly without a nested flyout menu.

#### Scenario: Clicking a Markdown or HTML attachment opens the Right-Rail Study Drawer beside the live room
- **WHEN** a human clicks an attached `.md`, `.txt`, or `.html` card in `#common-room`
- **THEN** the Right-Rail Inspector opens on the `Reader` tab displaying the formatted Markdown, plain text, or sandboxed HTML (`sandbox=""` with zero script or same-origin access) while keeping the room timeline and `TurnComposer` interactive on the left, and clicking `Expand` promotes the document into the wide center modal

#### Scenario: Clicking a PDF or CSV attachment opens the dismissable center modal viewer
- **WHEN** a human clicks an attached `.pdf` or `.csv` card in `#common-room`
- **THEN** a dismissable center modal opens rendering the PDF document (or a scrollable table grid for `.csv`/`.tsv`) with header actions to download (`↓`), open in a new tab (`↗`), or close via `Escape` or backdrop click

#### Scenario: Clicking an Office document or the download action saves the file to disk
- **WHEN** a human clicks an attached `.docx`, `.xlsx`, or `.pptx` card (or clicks the `↓` download button on any attachment card or preview header)
- **THEN** the browser downloads the file with its original filename via `Content-Disposition: attachment`
