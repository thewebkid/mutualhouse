# native-media-and-room-calls Specification

## Purpose
Enables private-by-default multimedia sharing (inline Peripatetic browser voice recordings, PDFs, and images stored in private object storage) and zero-eavesdropping browser-native peer-to-peer audio/video calls for up to three human occupants inside any House room.
## Requirements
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

#### Scenario: Studio document allowlist lets the filename extension decide and blocks disallowed code or video files
- **WHEN** a client requests a presigned upload for `overview.md` with an empty browser `mimeType`, for `readings.csv` reported as `application/vnd.ms-excel` (as Windows with Excel installed does), or for `sneaky.txt` claiming `text/html`, versus a `.mp4`, `.js`, `.json`, or `.exe` file (even when reported as `text/plain`)
- **THEN** the server resolves the stored kind and MIME type from its own extension table (`text/markdown`, `text/csv`, and `text/plain` respectively) and mints the upload URL, using the browser-reported type only when the extension is absent or unknown, while rejecting the video, code, or executable file with a `400` validation error (a voice note recorded as `.webm`/`.mp4` with an `audio/*` type is still accepted)

#### Scenario: Without R2 on Vercel, uploads stay under the function body limit
- **WHEN** a client requests a presigned upload larger than 4 MB on a Vercel deployment with no Cloudflare R2 credentials
- **THEN** the server refuses it up front with a message explaining that R2 lifts the limit, rather than letting the upload fail mid-transfer at the platform's 4.5 MB request-body limit

#### Scenario: A replayed signed PUT cannot replace a posted file
- **WHEN** a still-valid signed `PUT` URL is used again after its attachment has been committed
- **THEN** the server answers `409` and the stored bytes are unchanged

#### Scenario: Downloads and new-tab links use a stable authenticated file link
- **WHEN** a human clicks `↓` or `↗` on an attachment card or viewer header (including long after the card first rendered)
- **THEN** the browser requests `GET /api/rooms/:roomId/attachments/:attachmentId/file` (with `?download=1` for a download), the server verifies room and Seal visibility (answering `404` for a file sealed away from the viewer), and redirects `302` to a freshly signed URL carrying a download disposition when requested

#### Scenario: A file attached but never posted can be taken back
- **WHEN** a human removes a pending attachment chip from the composer, or folds a `.md`/`.txt` into the message text
- **THEN** the uploader's unposted attachment and its stored bytes are deleted, while a posted attachment cannot be deleted this way

#### Scenario: Direct HTML and SVG signed reads enforce safe download disposition
- **WHEN** a browser fetches the raw signed `GET` URL for an attached `.html` or `.svg` file (or any attachment with `?download=1`)
- **THEN** the response, decided by the attachment's stored MIME type rather than its filename, includes `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`, and a sandboxing `Content-Security-Policy` so arbitrary script markup never executes inside the House's web origin

### Requirement: Cross-browser inline Peripatetic voice recording in room composer
The system SHALL allow human inhabitants to record inline voice notes directly inside the room composer using native browser media capture—selecting `audio/mp4` on Safari/WebKit (including iOS Home Screen PWAs) and `audio/webm;codecs=opus` on Chromium/Firefox, acquiring the microphone synchronously inside the user's tap gesture, stopping tracks cleanly when the app is backgrounded, and rendering playback via a native `<audio controls>` element while preserving schema linkage for sibling transcripts.

#### Scenario: Recording and posting a voice note on iOS Safari PWA and desktop Chrome
- **WHEN** a human taps the composer microphone button, speaks a reflection, and taps Send
- **THEN** the browser captures non-empty audio in a platform-valid container (`audio/mp4` on Safari/iOS, `audio/webm;codecs=opus` on Chrome/Firefox), uploads it via presigned `PUT`, and appends a room turn whose audio plays back cleanly across both desktop and mobile browsers

#### Scenario: Backgrounding mobile PWA releases microphone cleanly
- **WHEN** an inhabitant swipes away or backgrounds the app mid-recording (`visibilitychange` to `hidden`)
- **THEN** the app synchronously stops active microphone tracks so the OS recording indicator clears and prompts cleanly on return

### Requirement: Up to three occupant browser-native peer-to-peer room audio/video calls
The system SHALL allow up to three authorized human occupants in any House room to conduct an encrypted peer-to-peer (`DTLS-SRTP`) audio/video (and optional screen-share) call with deterministic per-pair Perfect Negotiation roles (`polite`/`impolite`), per-join participant session identifiers, serialized non-overlapping signaling exchange, automatic ICE restart recovery on transient network interruptions, ephemeral TURN relay credentials (`turns:443`) with explicit relay-configuration status reporting, synchronized participant mute/camera/screen-share indicators, and a 20-second heartbeat TTL, while granting zero live audio/video access to AI inhabitants.

#### Scenario: Simultaneous call join resolves glare via Perfect Negotiation
- **WHEN** two or three human inhabitants in `#studio` click `Join Call` within the same second
- **THEN** the server attaches each to the same active room call session with a unique join identifier, assigns deterministic `polite` and `impolite` roles per peer pair, exchanges gathered session descriptions and TURN credentials without overlapping poll races, and establishes bidirectional audio/video without colliding into a stuck offer state

#### Scenario: One participant refreshes or rejoins while the other remains in the call
- **WHEN** human A and human B are in an active room call and human B leaves (or refreshes their browser) and clicks `Join Call` again while human A stays in the call
- **THEN** human B receives a fresh join session identifier, human A automatically detects the changed join identifier on the next state poll and recycles its peer connection to human B while keeping human A's existing local camera/microphone active, and bidirectional audio/video re-establishes automatically without requiring human A to leave and rejoin

#### Scenario: Transient network drop attempts automatic ICE restart before failing
- **WHEN** an established peer connection transitions to a disconnected state due to a brief Wi-Fi or NAT rebinding event while both participants continue heartbeating
- **THEN** the impolite peer initiates an ICE-restart offer automatically, recovering media flow if a relay or direct path succeeds and displaying a clear NAT/firewall failure notice (indicating whether TURN relay credentials are configured) only if recovery fails

#### Scenario: Remote mute and camera toggles synchronize across call participants
- **WHEN** a call participant mutes their microphone or turns off their camera during an active call
- **THEN** fellow call participants see the updated muted or camera-off indicator on that participant's call tile within one poll/heartbeat cycle without rendering a frozen frame as live video

#### Scenario: Closing laptop lid clears ghost call presence within TTL
- **WHEN** a call participant closes their laptop lid or loses connectivity without clicking Leave
- **THEN** `visibilitychange` / page-unload best-effort signaling and the 20-second heartbeat TTL mark that seat vacant so remaining participants drop the stale tile cleanly and the room never remains permanently stuck in an active call state

#### Scenario: AI inhabitants never silently eavesdrop on room calls
- **WHEN** humans are in an active room audio/video call
- **THEN** no AI inhabitant receives media tracks or unconsented background call audio

### Requirement: Dual-track screen sharing and presentation stage layout
The system SHALL transmit participant screen sharing on a dedicated video stream separate from the participant's webcam stream (allowing both webcam video and shared screen to remain visible simultaneously, and allowing audio-only participants to share their screen), SHALL render shared screens uncropped (`contain` aspect framing) inside a primary **Presentation Stage**, and SHALL provide layout controls allowing each viewer to switch between **Presentation Stage**, **Grid / Side-by-Side**, and **Minimized** views.

#### Scenario: Sharing a screen preserves webcam feed and auto-opens Presentation Stage
- **WHEN** human A clicks `Share screen` during a video call with human B and selects a window or display
- **THEN** human A's shared screen appears at full uncropped aspect ratio in the main Presentation Stage on both screens, human A's webcam tile remains visible in the participant strip alongside human B's webcam tile, and stopping screen share (via the in-app button or browser stop banner) returns the layout smoothly to Grid / Side-by-Side view

#### Scenario: Audio-only participant shares their screen
- **WHEN** a participant who joined a call with their camera off clicks `Share screen`
- **THEN** the system negotiates and transmits the shared screen stream cleanly to all peers without requiring an active webcam track

### Requirement: Full-viewport Call Theater, desktop pop-out window, and mobile collapse banner
The system SHALL present active calls inside a dedicated full-viewport **Call Theater** workspace with an integrated room text-chat drawer, SHALL allow desktop users to pop the Call Theater out into a separate browser window without dropping or re-negotiating live media streams (falling back gracefully when popups are blocked, and snapping the call back into the main tab if the popup window is closed via its OS close control), and SHALL allow mobile and desktop users to minimize the Call Theater into a persistent `"Return to call"` banner while browsing other rooms or House views.

#### Scenario: Joining a call enters Full-Viewport Call Theater with live room chat access
- **WHEN** a human inhabitant joins or starts a call in `#common-room`
- **THEN** the UI expands into the full-viewport Call Theater displaying participant tiles, media/layout controls, and a toggleable `#common-room` chat drawer where participants can read turns, post messages, and `@mention` AI inhabitants without leaving the call

#### Scenario: Desktop user pops Call Theater out into a separate window to read House content
- **WHEN** a desktop call participant clicks `Pop out call` inside the Call Theater
- **THEN** the app opens a dedicated popup window inside the click gesture and moves the live Call Theater into that window without interrupting audio/video playback or re-prompting for camera/microphone permissions, leaving a compact `"In call · Bring to front / Dock"` bar in the main Mutual House window so the user can freely bring the main window forward to read room history, PDFs, or House Memory

#### Scenario: Blocked desktop popup degrades gracefully with plain-language guidance
- **WHEN** a desktop user triggers `Pop out call` in a browser whose settings or extensions block popups
- **THEN** the app detects the blocked window immediately, keeps the active call uninterrupted inside the full-viewport Call Theater, and displays a concise non-blocking hint explaining how to allow popups from the browser address bar if desired

#### Scenario: Closing the popped-out window via OS close control docks the call instead of hanging up
- **WHEN** a participant has popped the Call Theater into a separate window and clicks the operating system `[X]` close button on that popup window rather than the red `Leave` button
- **THEN** the call remains connected and immediately docks back into the main Mutual House tab without dropping audio or video

#### Scenario: Mobile or desktop user minimizes Call Theater to browse the House
- **WHEN** an active call participant taps `Minimize` (or navigates to House Memory / another room)
- **THEN** the Call Theater collapses into a persistent `"In call"` banner with active audio preserved, a one-tap `Return to call` action that restores the full-viewport Call Theater, and a `Leave` button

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

