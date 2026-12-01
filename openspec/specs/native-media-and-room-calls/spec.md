# native-media-and-room-calls Specification

## Purpose
Enables private-by-default multimedia sharing (inline Peripatetic browser voice recordings, PDFs, and images stored in private object storage) and zero-eavesdropping browser-native peer-to-peer audio/video calls for up to three human occupants inside any House room.
## Requirements
### Requirement: Private direct-to-storage media uploads with exact byte-size signing
The system SHALL upload voice recordings, images, and PDFs directly from the browser to private object storage using short-lived presigned `PUT` URLs cryptographically locked to the exact `Content-Length` and `Content-Type` of the file (capped at 25 MB for voice/media in Phase 1a), and SHALL serve media exclusively via short-lived signed `GET` URLs (never permanent public bucket URLs).

#### Scenario: Tampered byte length or MIME type on presigned PUT is rejected at storage edge
- **WHEN** a client requests a presigned `PUT` URL for a 1.2 MB `audio/mp4` recording and attempts to upload a different byte size or `Content-Type`
- **THEN** object storage rejects the upload with `403` before any bytes are committed to the room record

#### Scenario: Withdrawn or unauthorized media cannot be fetched via stale URL
- **WHEN** an outsider without room read access attempts to fetch an attachment after its short-lived signed `GET` URL expires (or after the object is deleted/withdrawn)
- **THEN** access is denied and no permanent public bucket URL exists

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

