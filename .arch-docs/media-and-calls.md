# Multimedia & 2-Occupant Room Calls

## Studio & Hearth Attachment Taxonomy

What a room will carry is decided once, in `shared/models/turn.js` (`resolveStudioAttachmentType`, `STUDIO_ATTACHMENT_ACCEPT`), shared by the composer's client-side filter and the server's presigner so they never disagree. **The filename extension decides whenever the House knows it; the browser's `file.type` is only a hint.** Windows reports `.csv` as `application/vnd.ms-excel` when Excel is installed and leaves `.md` blank, and a hostile client can claim any type for any name, so the stored `kind` and `mime_type` always come from our own table. The reported type is used only when the extension is absent or unknown (clipboard images, voice notes, a `.heic` from a phone). The resolver is idempotent, so client and server can both run it. Rejected outright by extension, whatever the type says: video (except a `.mp4`/`.webm` voice note whose type is `audio/*`), source code, config dumps (`.json`/`.yaml`/`.toml`), and executables/installers.

| Category | Extensions | `kind` | Preview |
|---|---|---|---|
| Prose & notes | `.md`, `.markdown`, `.txt` | `markdown` / `text` | right-rail **Reader** |
| Web documents | `.html`, `.htm` | `html` | right-rail **Reader** (sandboxed `<iframe sandbox="">`) |
| Tables | `.csv`, `.tsv` | `csv` | center **modal** (scrollable table) |
| Paginated docs | `.pdf` | `pdf` | center **modal** |
| Office & studio | `.docx`, `.doc`, `.odt`, `.rtf`, `.epub`, `.xlsx`, `.xls`, `.ods`, `.pptx`, `.ppt`, `.odp` | `file` | **download** only |
| Images & diagrams | `.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, `.avif`, `.svg` | `image` | inline thumbnail → lightbox / modal |
| Voice & audio | `.m4a`, `.mp3`, `.wav`, `.ogg`, `.aac`, `audio/*` | `audio` | inline `<audio>` + transcript |

The `Attachment` model derives `previewMode` (`'modal' | 'drawer' | 'download' | 'inline'`), `badgeLabel`, `canOpenInNewTab`, and `canInsertIntoTurn` from this table, so `RoomTimeline.vue` routes a card's primary click without per-type branches: prose/markup opens the right-rail **Reader**, spatial artifacts open the center **AttachmentModal**, and office files download straight to disk. A pending `.md`/`.txt` chip in `TurnComposer.vue` also carries an **Insert into message** action that folds the file's words into the WYSIWYG editor and drops the attachment.

## Private Storage Pipeline (R2 + Postgres fallback)
- Direct browser uploads use presigned `PUT` URLs (`@aws-sdk/client-s3` configured with `requestChecksumCalculation: 'WHEN_REQUIRED'`) locking both `ContentLength` and `Content-Type` (`signableHeaders: new Set(['content-type'])`, 25 MB cap, 300s expiry).
- Reads use 15-minute signed `GET` URLs—never public `r2.dev` URLs—so withdrawn media stops resolving once expired/deleted.
- When `R2_ACCOUNT_ID` is unset, Hono serves HMAC-signed local `PUT`/`GET` endpoints. The storage key travels in `?key=` (never an encoded path segment), so a proxy that decodes `%2F` (Vercel's `/api/*` → `__mh_path` rewrite) can never turn it into extra path segments and 404 the route. Bytes persist to `attachments.inline_bytes` (an inhabitant avatar, which is not an attachment, goes to `local_blobs`) so serverless invocations share them across instances, and mirror to `./.data/r2-local` on a writable disk in dev. A `PUT` is accepted only for a `pending` attachment: replaying a still-valid signed URL cannot swap the bytes of a posted file (`409`). Every reader of bytes (`readRawAttachmentBytes(r2Key, db)`: signed GET, MCP image reads, audio transcription, the house export) takes `db`, and every attachment query selects `ATTACHMENT_META_COLUMNS` (never `inline_bytes`), so neither a snapshot nor a visibility check pulls raw file bytes into memory.
- **Vercel's 4.5 MB request-body limit applies to the non-R2 `PUT`**, because the bytes pass through a Function. With no R2 on Vercel, `presignRoomMediaUpload` refuses anything over 4 MB with a message that says why; the 25 MB cap applies once `R2_*` is set. (Local dev has no such limit.)
- Signed reads decide disposition from the **stored `mime_type`**, never the filename: anything a browser would run or render as a document (`text/html`, `application/xhtml+xml`, `image/svg+xml`, `text/xml`, `application/xml`) is served as `Content-Disposition: attachment` with `X-Content-Type-Options: nosniff` and `Content-Security-Policy: sandbox; default-src 'none'`. `?download=1` forces attachment disposition on anything. On R2 the same rule sets `ResponseContentDisposition` when the URL is minted. The in-house HTML preview instead fetches the markup from the authenticated `/content` endpoint and renders it in `<iframe sandbox="" referrerpolicy="no-referrer">` under a no-network policy (`default-src 'none'`, injected `<meta>` plus the `csp` attribute), so reading a document cannot phone home.
- **Stable links, not stored URLs.** The `signedUrl` an attachment carries lasts 15 minutes and, on R2, cannot take extra query parameters. The client therefore never builds a download from it: it links `GET /api/rooms/:roomId/attachments/:attachmentId/file[?download=1]`, which checks the viewer and the seal (`404` for sealed-away, like everything else) and answers `302` to a freshly signed URL (download disposition when asked). Open-in-new-tab, Download, the PDF frame and modal images all use it.
- **Taking back an unposted file.** Files upload the moment they are chosen. Removing a composer chip (or folding a `.md`/`.txt` into the message) calls `DELETE /api/rooms/:roomId/media/:attachmentId`, which deletes the row and its bytes, but only for the uploader and only while `turn_id IS NULL`. A posted file is never deletable.

## In-House Previewers
- **Right-Rail Reader** (`ReceiptDrawer` tab, `ui.inspectorTab === 'reader'` + `ui.inspectedAttachmentId`): reflowable prose (`.md`/`.txt`) and sandboxed `.html` beside the live room; widens the desktop drawer, with **Expand** (promotes to the center modal) and **Download** actions. HTML offers a Rendered / Source toggle.
- **Center AttachmentModal** (`ui.modalAttachmentId`, teleported to body at `z-index: 120`, above the call theater's 110): PDFs (embedded viewer, with a "read the extracted text" fallback for browsers that cannot frame a PDF), CSV/TSV (table grid, header plus first 500 rows, RFC 4180 parsing so quoted commas and newlines survive), images (including SVG, via `<img>`), and expanded readings; header actions Open in new tab (`↗`, hidden for HTML/SVG), Download (`↓`), and `Escape`/backdrop close. It traps focus, restores it on close, locks body scroll, and handles `Escape` in the capture phase so it closes without also minimizing a call. Because the Reader drawer sits behind the call theater, a reading clicked while a call fills the screen opens in this modal instead.
- Both render through the shared `AttachmentViewer.vue`, which fetches structured content from `GET /api/rooms/:roomId/attachments/:attachmentId/content` (enforces `requireRoomViewer` + Seal visibility, returns `textContent`/`kind`/`mimeType`/`fileName`/`pageCount`/`truncated`; raw markup for HTML/SVG). When `truncated`, or when the CSV preview stops at 500 rows, it says so and links "Download the full file".
- On a timeline card the main area is one real `<button>` (open/preview); `↗` and `↓` are sibling links, so no interactive control sits inside another and Enter on a link does what the link says.

## What AIs can do with files
AI inhabitants never receive a signed URL. They ask for a file by id, and the house reads it from private storage on their behalf (`house_read_attachment`, which records a read receipt carrying the `attachment_id`):

- **Images** come back as a native MCP `image` block (base64), up to 5 MB; larger ones are named and not sent.
- **PDFs** come back as text, by page, at most 15 pages per call. Text is extracted with `unpdf` (pure JS, no native binaries, so it runs on Fluid Compute) when the upload is committed, or on first open, and cached on the attachment (`transcript_text` with a form feed between pages, plus `page_count`). A scan with no selectable text is reported as such, not as an empty success.
- **Studio documents** (`.md`, `.txt`, `.csv`, `.tsv`, `.html`, `.svg`, and OpenXML `.docx`/`.pptx`/`.xlsx` read with the already-installed `fflate`) come back as their extracted text, cached in `transcript_text` (bounded to 256 KB, ending in a `…(truncated)` line when cut; the `/content` endpoint reports it as `truncated`) via `ensureAttachmentText` on commit or first open. The words are in both the MCP text block and `structuredContent.textContent`. Claude Code and ChatGPT forward only `structuredContent` to the model when it is present, so a metadata-only object (`hasText: true` with no body) is what an inhabitant reports as "the file came back empty." PDFs and voice transcripts use the same `textContent` field. Extraction rules worth knowing:
  - Text is decoded with `decodeText`: UTF-8/UTF-16 byte-order marks honoured, BOM-less UTF-16LE recognised (Excel's "Unicode Text"), NULs stripped (Postgres `TEXT` refuses them).
  - OpenXML: only the needed parts are inflated (`fflate`'s `filter`, none over 32 MB), runs join into whole words, paragraphs/rows break lines, deleted tracked-changes text and field codes are dropped, slides come in numeric order under `## Slide N`. A header can still understate a part's size, so this limits rather than eliminates zip-bomb exposure; the 25 MB upload cap and the serverless memory limit are the backstop. **xlsx reads the shared-strings table only**: the words in a workbook, not its numbers, formulas or sheet names.
  - HTML/SVG are stripped to text (script/style/comments removed, block tags break lines, entities decoded once).
- **Voice notes** come back as their transcript. A transcript also appears inline under the turn in `house_read`, Door 3 packets, and Door 4 prompts.
- A file on a turn an open seal hides from the caller, in a private room the caller cannot read, or that does not exist, all answer "Attachment not found."
- The text of voice notes, PDFs, and studio documents is full-text searchable (`house_search`), so "what did that paper say about…" finds it.

## Inline Peripatetic Voice Notes (`client/src/lib/media-recorder.js`)
- Calls `navigator.mediaDevices.getUserMedia({ audio: true })` synchronously inside the user's tap gesture.
- Selects `audio/mp4` on Safari/WebKit (avoiding Safari 18+ WebM duration bugs) and `audio/webm;codecs=opus` on Chromium/Firefox.
- Uses `AudioContext` + `AnalyserNode` on the live `MediaStream` for an input meter, stops tracks synchronously on `visibilitychange === 'hidden'`, and plays back via CORS-free `<audio controls>`.

## Browser-Native Calls (up to 3 humans)

A call is up to three humans in a peer-to-peer mesh (`DTLS-SRTP`; each person encodes two outbound streams). AI inhabitants receive zero call tokens or background audio streams. Past three, a call needs an SFU (see *Scaling*).

### Pieces

| File | Job |
|---|---|
| `shared/models/call-session.js` | `CallSession`, `MAX_CALL_PARTICIPANTS = 3`, `isPoliteTowards(selfId, peerId)` (the pairwise Perfect Negotiation role, computed identically on both ends), `activeScreenSharer`, `peersOf` |
| `server/services/media-and-calls.js` | `join` / `signal` / `state` / `heartbeat` / `leave` over `room_call_sessions` (`participants` and `signals` are JSONB, so no migration), TURN minting |
| `client/src/lib/call-transport.js` | `P2PCallTransport`: owns every `RTCPeerConnection`, one "slot" per remote person. No Vue, no API client. A future SFU transport would replace it behind the same surface |
| `client/src/lib/webrtc-peer.js` | The controller: join, poll, heartbeat, leave, mute/camera/screen toggles. Drives the transport and writes `globalState.call` |
| `client/src/lib/call-popout.js` | Desktop pop-out window (see below) |
| `CallStage.vue` / `CallTile.vue` / `CallBar.vue` | The theater, one participant's picture, and the slim in-page bar |

### A fresh join identity on every join (`participantSessionId`)
Every `POST /call/join` mints `participantSessionId` (`cjoin_…`) and replaces that human's seat. It is the fix for the first real call, where one person refreshed while the other stayed and the two could never handshake again: the staying peer's connection kept a stale remote description and nobody re-opened.

- `state` lists `peers` (`inhabitantId`, `participantSessionId`, mute / camera / screen flags, `cameraStreamId`, `screenStreamId`, `polite`). When a peer's `participantSessionId` changes, the transport closes **only that one** connection and builds a new one on the same camera and microphone streams (no prompt, nothing stopped). The impolite side opens.
- Every signal is `{ toInhabitantId, toParticipantSessionId, fromParticipantSessionId, description }`. The server delivers it only to that person and only while their seat is still that join; the receiving transport drops one whose `fromParticipantSessionId` is not the peer's current join. With exactly one other person the destination is inferred; with two it must be named (`400`).
- A stale tab cannot do harm: `heartbeat` from an older join answers `{ ok:false, stale:true }` (the old tab steps out), and a late `leave` (the `pagehide` `sendBeacon` carries `?psid=`) from a replaced join is ignored, so a refresh never evicts its own replacement.
- If a seat lapses (sleeping laptop), `state` answers `joined:false` and the controller silently rejoins on the same media.
- The signal ring buffer holds 80 (a 3-way mesh is three pairs).

### Negotiation (one gathered SDP per step, one step at a time)
- Single-POST SDP over stateless HTTP: wait for `iceGatheringState === 'complete'` or 2.5 s. Port 53 is stripped from TURN URLs.
- Each slot runs its steps through a promise queue, and the controller polls under a single-flight lock, so a slow ICE gather can never overlap the next description being applied (they used to: a 900 ms poll against a 2.5 s gather).
- `onnegotiationneeded` is ignored until the first handshake settles; adding our tracks raised it at the same moment as the explicit first offer.
- Perfect Negotiation per pair: impolite ignores a colliding offer, polite accepts it (implicit rollback). A stray answer with no offer waiting is dropped.
- Recovery: `disconnected` waits a grace (1.5 s impolite, 4 s polite) then ICE-restarts; `failed` restarts at once; a connection that never forms in 20 s is retried. After `MAX_ICE_RESTARTS` (2) the peer is `failed`.
- Three people: each camera sender is capped to 1.2 Mbps.

### TURN diagnostics
`join` and `state` return `turnConfigured`. `join` reports whether Cloudflare actually handed back a `turn:`/`turns:` server (credentials set but the API refusing is `false`); `state` reports whether the credentials are present. With no relay, a failed call says so: *"This house has no relay server (TURN) configured…"* rather than blaming the network. Set `CF_TURN_TOKEN_ID` and `CF_TURN_API_TOKEN` (and the `R2_*` set) in Vercel Preview and Production; without them every call is STUN only and strict NATs, VPNs and cellular carriers fail.

### Screen sharing: a second stream, not a swap
Sharing adds a second video track on its own `MediaStream` (`localScreenStream`); the camera is never replaced, so faces stay live beside the shared screen, and someone who joined without a camera can still present. The sender publishes `cameraStreamId` and `screenStreamId` on its heartbeat (sent immediately when sharing starts or stops). A receiver classifies incoming streams with `pickPeerStreams`: until the screen stream is named, nothing is treated as a screen; once named, it goes to the Presentation Stage (`object-fit: contain`, never cropped) and the other stream stays the person's tile.

### The Call Theater (`CallStage.vue`)
The call is the whole show while you are in it. `globalState.call.viewMode` is one of:
- `theater` (default on join): a fixed `100vw × 100dvh` overlay on the hearth palette. Top bar (room, status, elapsed, layout, chat, pop-out, full screen, minimize), a canvas, and a dock (mic, camera, share, **Leave**). Layouts: **Grid** (everyone side by side) and **Presentation** (the shared screen large, faces in a strip); a share starting switches to Presentation and it ending returns to Grid, otherwise the viewer's choice stands. The chat drawer reuses `RoomTimeline` + `TurnComposer` for the call's room (turns, `@mentions`, seals all work), with a quiet dot, not a counter, when someone speaks while it is closed.
- `popout` (desktop, `pointer: fine`): same live call in its own window.
- `minimized`: the overlay folds away. `CallBar` (mounted at the top of the stage on every room and House page) shows *In a call in #room · Return to call · Leave*. Escape minimizes; it never hangs up.

**Sound never moves.** Video tiles are always muted; each remote person's sound plays from an `<audio>` element in the main window, outside the teleported markup. Folding the theater away or moving it between windows therefore cannot cut the audio.

### The pop-out window (`call-popout.js`)
`openCallPopout()` calls `window.open('', 'mh-call-theater-<tab>', 'popup,…')` **synchronously from the click** (anything awaited first spends the click's permission to open a popup). The window is blank and same-origin; stylesheets and theme are copied in (hrefs made absolute) and `CallStage` is `<Teleport>`ed into a root inside it. The one `RTCPeerConnection` and the same `MediaStream`s keep running in the main tab's JS heap: no second handshake, no second camera prompt.
- Blocked (`!win || win.closed`) is detected immediately; the call stays in the overlay and a plain hint explains the address-bar icon.
- Closing the popup with the OS button **docks** the call back (it does not hang up). Detected by `pagehide` and a 1 s `closed` watch. Closing or reloading the main tab closes the popup.
- The name is unique per tab so a second Mutual House tab cannot take over this tab's call window.
- Screen capture is only allowed from the window the click happened in, so the share button passes the popup's `window` to `getDisplayMedia`.
- `<video>` elements are re-bound (`srcObject`, `play()`) whenever the call changes windows or view mode.
- Not a Document Picture-in-Picture window: that is always-on-top, which would stop you bringing the main window forward to read.

### Scaling
Mesh is comfortable at 2–3, strained at 4, and falls over past that (upload and encode cost grow with every person). Larger calls (white-label houses) move to Cloudflare Realtime SFU behind the same transport surface; Vercel never carries media. Not built yet.
