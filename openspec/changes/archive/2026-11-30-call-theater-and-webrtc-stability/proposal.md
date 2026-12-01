## Why

Our first real-world room call in `"The Now"` revealed two urgent gaps: peer connections drop across strict NATs/firewalls when Cloudflare TURN is unconfigured and enter a permanent silent deadlock whenever one participant refreshes or rejoins while the other stays in the room, and the current inline two-tile banner crops shared screens (`object-fit: cover`), overwrites the sharer's camera track, and lacks a dedicated call workspace. Fixing WebRTC connection resilience and introducing a full-viewport / pop-out Call Theater with proper screen-share presentation and an in-call room chat panel gives households rock-solid daily calls now (**Step 1**) and establishes the exact stage surface and `CallTransport` seam for toggled local WASM call transcription, Teams-style inline call records, `kokoro-js` AI voices, and Essence / Atmosphere Memory (**Step 2**).

## What Changes

- **Harden WebRTC Connection & Rejoin Recovery (`webrtc-peer.js` + `media-and-calls.js`):**
  - Assign a unique `participantSessionId` on every call join so staying peers detect a peer refresh or one-sided rejoin immediately and recycle that peer's `RTCPeerConnection` cleanly without dropping their own local camera/microphone stream or hitting a `remoteDescription` deadlock.
  - Eliminate overlapping SDP negotiation races via a single-flight signal-polling lock, Perfect Negotiation `onnegotiationneeded` glare guards during initial setup, and automatic `restartIce()` recovery on transient `disconnected` / `failed` ICE transitions before surfacing failure UI.
  - Support up to 3 human occupants in a peer-to-peer mesh behind a clean `CallTransport` interface (`P2PCallTransport` in Phase 1, designed for drop-in Cloudflare Realtime SFU scaling to 4–20+ occupants in Phase 2 without changing `CallStage.vue`).
  - Surface explicit TURN relay readiness (`turnConfigured`) in call session metadata and developer/steward diagnostics so missing `CF_TURN_TOKEN_ID` / `CF_TURN_API_TOKEN` (and `R2_*`) production environment variables are immediately visible rather than silently degrading to STUN-only.
- **Dual-Track Screen Sharing & Presentation Stage:**
  - Transmit screen sharing on a dedicated second video sender/stream instead of overwriting the webcam track via `replaceTrack`, allowing camera video to remain visible alongside a shared screen and allowing audio-only participants to share their screen.
  - Propagate participant `audioEnabled`, `videoEnabled`, and `screenSharing` states across `pollCallState` / `call.updated` events so remote tiles reflect mute, camera-off, and active screen sharing in real time.
  - Render shared screens inside a dedicated **Presentation Stage** using `object-fit: contain` (never cropping window edges or slide text) with simple layout controls (**Presentation Stage**, **Grid / Side-by-Side**, and **Minimize**), auto-switching into Presentation Stage whenever a participant starts sharing.
- **Full-Viewport Call Theater, Desktop Pop-Out Window & Mobile Collapse Bar:**
  - Expand active calls into a calm, `--hearth-bg` full-viewport Call Theater overlay (`100vw × 100dvh`) with an optional toggleable side drawer for live `#room` text chat (preserving native room `Turn`s, `@mentions`, and `Seal`s during calls) plus an optional OS Fullscreen (`requestFullscreen`) button.
  - On desktop (`pointer: fine`), provide a **Pop out call** action (and optional join-in-popout preference) that opens a synchronous same-origin popup window (`window.open('', 'mh-call', 'popup,...')`) inside the user's click gesture and renders `CallStage` via Vue `<Teleport>`—sharing the live `RTCPeerConnection` and `MediaStream`s with zero re-handshake so inhabitants can bring the main Mutual House window forward to read room history, PDFs, or House Memory. If blocked by browser settings, detect `!popup || popup.closed` synchronously, stay smoothly in the full-viewport overlay, and offer a brief address-bar popup hint; closing the popup's OS `[X]` snaps the call back into the main tab rather than hanging up.
  - On mobile and when minimized in-tab, collapse the Call Theater into a compact `"In call · Return to call"` bar beneath the room header so users can browse the House without losing the call.
- **Sequenced Roadmap & Explicit Non-Goals (Step 2 vs. Intentionally Punted):**
  - **Queued immediately next in Step 2 (`call-transcripts-essence-memory-and-voices`):**
    1. *Toggled $0 Local Call Transcription:* Explicit Teams-style **Transcribe** toggle visible to all call participants, powered on desktop by `silero-vad` + `moonshine` ONNX in a Web Worker (`WebGPU` with `WASM` fallback; clean desktop-only notice on mobile for v1) for zero cloud STT cost and deterministic per-mic speaker attribution.
    2. *Teams-Style Inline Call Records & `Media & Transcripts` Shelf:* Completed calls (`>= 2` humans or `>= 1` utterance) commit one canonical `Turn` (`contributionKind = 'call'`) with a `TranscriptAttachment` (`kind = 'transcript'`), browsable via a new left-rail **Media & Transcripts** view and recallable months later by Door 1 AIs (`Claude`, `ChatGPT`, `Gemini`, `GrokBot`) via `house_search`, `house_list_media`, and paginated `house_read_attachment`.
    3. *Essence / Atmosphere Memory & Fair Round-Robin Weaving:* Expand `MemoryEpisode`, Call Recaps, and human-confirmed `LivingSummary` with `toneMarker` (2–4 words) + `atmosphere` (relational weather, groundedness vs. drift, coherence) surfaced in Episodes, Call Recaps, and the Room Header's room-condition line; trigger weaves on calls with `>= 15` utterances, cap backlog weaves to `50`-turn chunks, rotate weavers round-robin (`last_woven_at ASC NULLS FIRST`), and show a calm `"Unwoven memory"` notice when no live Door 1/2 weaver is connected.
    4. *Door 1 AI Call Dock & Free `kokoro-js` Voices:* Video-off AI doorway cards in the Call Theater dock with 1-click **`[Ask]`**, **Polite hand-raise** (`"Doc has a reflection"`—never uninvited chatter in manual/assisted rooms), opt-in phonetic/calibrated voice wake, and `kokoro-js` WASM/WebGPU local voices configured in `InhabitantProfileModal.vue` with instant static preview clips.
  - **Intentionally punted (Non-Goals for Step 1 and Step 2):** Paid House-hosted AI / Haiku background weaver (`Door 5`, tracked in `openspec/future-paid-house-ai.md`), server-billed cloud STT APIs, complex Door 3 copy/paste call stopgaps, and 4–20+ participant Cloudflare Realtime SFU transport implementation (deferred to Phase 2 white-labeling).

## Capabilities

### New Capabilities
<!-- None introduced in Step 1; expands existing native-media-and-room-calls -->

### Modified Capabilities
- `native-media-and-room-calls`: Hardens WebRTC signaling for up to 3 human occupants and one-sided rejoin/ICE recovery behind a modular `CallTransport` seam, adds dual-track camera + `object-fit: contain` screen-share Presentation Stage, and replaces the inline call banner with a full-viewport Call Theater featuring synchronous desktop `<Teleport>` window pop-out, in-call room chat, and mobile collapse/restore controls.

## Impact

- **Isomorphic Models (`shared/`):** `shared/models/call-session.js` (`participantSessionId`, up to 3 human P2P participants, synced `audioEnabled` / `videoEnabled` / `screenSharing` flags, `turnConfigured`, active screen-sharer getter).
- **Backend (`server/`):** `server/services/media-and-calls.js` and `server/app.js` (per-join `participantSessionId`, targeted `toInhabitantId` SDP/ICE signaling for up to 3 peers, `turnConfigured` metadata, stale participant pruning without stranding staying peers).
- **Client (`client/src/`):** New `client/src/lib/call-transport.js` (`P2PCallTransport`), refactored `client/src/lib/webrtc-peer.js`, upgraded `client/src/components/CallStage.vue` + pop-out window `<Teleport>` host, `client/src/pages/HouseShellPage.vue`, `client/src/components/RoomHeader.vue`, and `client/src/assets/styles/_room.scss`.
- **Operations / Deployment:** Provision `CF_TURN_TOKEN_ID`, `CF_TURN_API_TOKEN`, and `R2_*` credentials in Vercel Preview/Production environments (`vercel env add`). Zero new paid dependencies or npm runtime bloat.
