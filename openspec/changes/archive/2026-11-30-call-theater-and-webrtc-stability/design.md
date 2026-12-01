## Context

This change starts from the existing 2-occupant browser-native WebRTC calls and raises the mesh to three human occupants, across `client/src/lib/webrtc-peer.js`, `client/src/components/CallStage.vue`, `shared/models/call-session.js`, and `server/services/media-and-calls.js`. See `proposal.md` for background on the Day-1 connection drop and the two-step roadmap (Step 1: Call Theater & WebRTC resilience; Step 2: Local WASM Toggled Transcription, Teams-style Call Records, `kokoro-js` AI voices, and Essence / Atmosphere Memory).

Five concrete defects in the current implementation caused the field failure in `"The Now"`:
1. **Unconfigured TURN fallback opacity:** When `CF_TURN_TOKEN_ID` / `CF_TURN_API_TOKEN` are unset on Vercel, `mintTurnIceServers()` silently falls back to `stun:stun.cloudflare.com:3478` with no diagnostic flag on the call payload, failing across symmetric NATs, VPNs, or router UDP pinhole timeouts.
2. **One-sided rejoin deadlock:** When Peer B leaves/refreshes and rejoins an active `room_call_sessions` row while Peer A stays connected, Peer A's existing `_pc` retains its stale `remoteDescription` and dead media tracks. Because `webrtc-peer.js` guards offer initiation behind `!_pc.remoteDescription` and `!prevPeer`, neither peer initiates a clean handshake and Peer A renders a permanent black frame.
3. **Concurrent poll race (`900ms` interval vs `2500ms` ICE gather):** `setInterval(pollSignalsOnce, 900)` has no mutex while `pollSignalsOnce()` awaits `waitForIceGathering(_pc, 2500)` inline, allowing up to three overlapping `setRemoteDescription` / `setLocalDescription` executions to race.
4. **Initial `onnegotiationneeded` glare & zero `restartIce()`:** Adding local tracks fires `onnegotiationneeded` concurrently with manual initial offer creation, and transient `iceConnectionState === 'disconnected'` drops never trigger `pc.restartIce()`.
5. **Destructive screen share & cramped inline UI:** `toggleScreenShare()` calls `sender.replaceTrack(screenTrack)`, overwriting the webcam track (and failing altogether if the user joined audio-only), while `.call-tile video { object-fit: cover }` in `_room.scss` crops shared windows inside a small two-column banner.

## Goals / Non-Goals

**Goals:**
- Keep `shared/models/call-session.js` strictly isomorphic (zero Vue imports on the server) and reconcile live participant state via monotonic `call.updated` room events and serialized call-state polls.
- Guarantee automatic recovery from both one-sided browser refreshes/rejoins (`participantSessionId` rotation) and transient network rebinds (`restartIce()`).
- Isolate WebRTC peer mechanics behind a clean `CallTransport` interface (`P2PCallTransport` supporting up to 3 human peers now, ready for drop-in `CloudflareSfuTransport` at 4–20+ peers in Phase 2).
- Deliver a calm, `--hearth-bg` Full-Viewport Call Theater with dual-track `object-fit: contain` screen-share presentation, integrated `#room` text chat, zero-drop synchronous `<Teleport>` desktop window pop-out, and mobile collapse/restore controls.

**Non-Goals:**
- Local WASM speech-to-text (`silero-vad` + `moonshine` ONNX), `TranscriptAttachment` / Teams-style inline call cards, `Media & Transcripts` rail view, `kokoro-js` AI call voices, and Essence / Atmosphere Memory (`toneMarker` + `atmosphere`)—all locked and queued for **Step 2** immediately following this change.
- Paid House-hosted AI / Haiku background weaver (`Door 5`) and 4–20+ participant Cloudflare Realtime SFU media routing (punted to Phase 2).

## Decisions

### 1. Per-Join `participantSessionId` & Pairwise `P2PCallTransport` Seam (Up to 3 Humans)
- **Decision:**
  ```text
  CALL TRANSPORT SEAM & ONE-SIDED REJOIN RECOVERY
  ═══════════════════════════════════════════════════════════════════════════
  CallStage.vue ──► CallController (globalState.call)
                         │
                         ▼
                  CallTransport interface
                  ├── P2PCallTransport (Phase 1: up to 2 remote peers = up to 3 humans)
                  └── CloudflareSfuTransport (Phase 2 seam: 4–20+ humans)

  Participant entry in `room_call_sessions.participants`:
  {
    inhabitantId: "inh_don",
    participantSessionId: "cjoin_9f8a...",  // Fresh random ID on EVERY /call/join!
    joinedAt, lastHeartbeatAt,
    audioEnabled: true, videoEnabled: true, screenSharing: false
  }
  ```
  - Generate a fresh `participantSessionId = randomId('cjoin')` on every `POST /api/rooms/:roomId/call/join` and attach `toInhabitantId` + `fromParticipantSessionId` + `toParticipantSessionId` on every signal in `room_call_sessions.signals` (increasing ring buffer cap from `30` to `80` entries so 3-peer mesh negotiations never evict unread offers).
  - `P2PCallTransport` maintains a `Map<peerInhabitantId, PeerSlot>` (`{ pc, participantSessionId, polite, makingOffer, ignoreOffer, cameraStream, screenStream, iceRestartAttempted }`).
  - Whenever `pollCallState` observes a new `peer.inhabitantId` OR a changed `peer.participantSessionId` for an existing peer, `P2PCallTransport` tears down **only** that peer's stale `RTCPeerConnection` and spins up a fresh `RTCPeerConnection` attached to the local user's already-open `localCameraStream` (and `localScreenStream` if sharing), immediately initiating a fresh gathered offer from the impolite side (`String(selfInhabitantId) < String(peerInhabitantId)`).
  - Enforce a strict single-flight `let _polling = false` mutex around `pollSignalsOnce()` and suppress `onnegotiationneeded` until initial remote/local handshake settles (`slot.readyForRenegotiation = true`), preventing concurrent gather/apply races.
  - On `pc.iceConnectionState === 'disconnected'` (after a `1500ms` grace timer) or `'failed'`, the impolite peer triggers `pc.restartIce()` + `setLocalDescription()` once before transitioning the peer slot to `'failed'`.
  - Include `turnConfigured: Boolean(process.env.CF_TURN_TOKEN_ID && process.env.CF_TURN_API_TOKEN)` in `/call/join` and `/call/state` responses so failure banners state plainly when an environment is running STUN-only without TURN relay credentials.
- **Alternatives considered:**
  - *Forcing the entire room call session to end whenever one participant leaves:* Would kick remaining participants out of a 3-person call or force the staying peer on a 2-person call to re-click Join after a brief browser reload. Per-join `participantSessionId` recovers invisibly in ~1.5 seconds.
  - *Trickle ICE over stateless HTTP:* Generates 30–60 concurrent serverless POSTs per join and out-of-order candidate races in Postgres JSONB; gathered single-SDP (`waitForIceGathering` capped at `2500ms` with port `53` stripped) remains clean and fast once serialized behind the single-flight mutex.

### 2. Dual-Stream Camera + Screen Share (`streamRole` Metadata + Dedicated Transceiver)
- **Decision:**
  - Never overwrite the camera sender with `replaceTrack(screenTrack)`. Instead:
    - Local webcam/mic tracks belong to `localCameraStream` (`id` recorded on participant state as `cameraStreamId`).
    - Starting screen share via `getDisplayMedia({ video: true, audio: false })` creates a separate `localScreenStream` (`screenStreamId` sent via heartbeat / renegotiation signal metadata) and adds a second video track (`pc.addTrack(screenTrack, localScreenStream)`), triggering clean Perfect Negotiation renegotiation across active `PeerSlot`s even if the sharer joined audio-only (`video: false`).
    - Remote peers classify incoming `ontrack` streams deterministically by comparing `streams[0].id` against the peer's advertised `screenStreamId` (falling back to second active video track on that peer), binding webcam video to the participant's tile (`object-fit: cover`) and screen-share video to the **Presentation Stage** (`object-fit: contain`).
    - Stopping screen share removes the screen sender track (`pc.removeTrack(screenSender)`), clears `screenSharing: false` + `screenStreamId: null`, triggers renegotiation, and exits Presentation Stage automatically if no other peer is sharing.
- **Alternatives considered:**
  - *Keeping `replaceTrack` and toggling `object-fit: contain` when `peer.screenSharing` is true:* Still hides the presenter's face while speaking and breaks completely when an audio-only participant tries to share their screen (no existing video sender).

### 3. Full-Viewport Call Theater + Synchronous Same-Origin `<Teleport>` Pop-Out Window
- **Decision:**
  ```text
  DESKTOP POP-OUT ARCHITECTURE (Zero Second WebRTC Connection!)
  ═══════════════════════════════════════════════════════════════════════════
  User clicks [↗ Pop out]
         │
         ▼  (Line 1 of click handler — synchronous, preserves User Activation!)
  const win = window.open('', 'mh-call-theater', 'popup,width=1200,height=780')
         │
         ├── if (!win || win.closed) ──► Stay in Full-Viewport Overlay + show
         │                               calm popup-blocked address-bar tip
         │
         └── if (win) ──► Copy <style>/<link> + theme tokens into `win.document`,
                          mount `#mh-call-popout-root`, set `popoutTarget = root`,
                          and Vue `<Teleport :to="popoutTarget">` moves CallStage!
                          • `win.addEventListener('pagehide')` ─► sets `popoutTarget = null`
                            (docks live call back into main tab — NEVER hangs up!)
  ```
  - **Three display states for an active call (`globalState.call.viewMode`):**
    1. `'theater'` *(default on join)*: Fixed `100vw × 100dvh` (`z-index` above `.shell`, `@include hearth` dark tokens) containing:
       - **Top bar:** Room `#slug`, call status/elapsed timer, TURN warning pill (if STUN-only and failing), layout switcher (**Grid** | **Presentation**), **Chat** drawer toggle (with unread turn indicator dot during call), **`[↗ Pop out]`** (on `pointer: fine` desktop), **`[⛶]`** OS Fullscreen toggle, and **`[— Minimize]`**.
       - **Main canvas:** Either **Grid / Side-by-Side** (equal responsive 16:9 tiles for 2–3 participants) or **Presentation Stage** (`flex: 1` uncropped `object-fit: contain` shared screen + compact camera strip along the bottom/side).
       - **Side drawer (toggleable inside Theater):** Reuses `RoomTimeline` + `TurnComposer` scoped to the call's room so participants can read history, drop files/links, and `@mention` Door 1 AI inhabitants right alongside video.
       - **Bottom control bar:** Mic mute, Camera on/off, Screen share, Chat toggle, Pop-out / Dock toggle, and red **Leave** button.
    2. `'popout'` *(desktop `window.open`)*: Renders `CallStage` inside the child `Window` via Vue `<Teleport>` while the main Mutual House window displays a slim sticky call bar (`"In call in #common-room · [Bring call to front] [Dock here] [Leave]"`), letting desktop users pull the main window in front of the call window (Slack Huddle / Discord style) to read long documents or other rooms. Note: when `<video>` elements reparent across documents during `<Teleport>`, a `watch` on `popoutTarget` re-assigns `videoEl.srcObject = toRaw(stream)` and calls `videoEl.play().catch(() => {})` on `nextTick` so Chrome/Safari/Firefox never pause playback across DOM document boundaries.
    3. `'minimized'` *(mobile collapse or desktop in-tab minimize)*: Collapses the overlay into the slim sticky bar beneath `.room-head` (or top of `.stage` when viewing House Memory / Constitution / Housekeeping) with live audio continuing and a one-tap **`Return to call`** button.
- **Alternatives considered:**
  - *Chrome `documentPictureInPicture.requestWindow()`:* Forces `alwaysOnTop` at the OS window-manager level, preventing the user from bringing the main Mutual House window in front of the call window, and lacks Firefox/Safari support. Standard `'popup'` `window.open` works across Chrome, Edge, Firefox, and Safari and allows normal OS window stacking.
  - *Opening a separate SPA route (`/call/:roomId`) in the popup:* Would boot a second Vue app instance and require tearing down and re-negotiating WebRTC/getUserMedia across windows. Same-origin blank popup + `<Teleport>` shares the exact JS heap and live `MediaStream`s.

## Risks / Trade-offs

- **[Browser pauses `<video>` when reparented across `document` boundaries via `<Teleport>`]** → Explicitly re-bind `srcObject` and invoke `.play()` inside `nextTick()` whenever `viewMode` switches between `'theater'`, `'popout'`, and `'minimized'`, keeping a hidden `<audio autoplay>` anchor in the main document so audio never glitches even during DOM reparenting.
- **[Main tab closed while call is popped out]** → Attach `beforeunload` / `pagehide` cleanup on the main window that closes `popoutWindow` and fires `navigator.sendBeacon('/api/rooms/:id/call/leave')` so neither an orphaned blank popup nor a ghost server seat survives.
- **[3-way P2P upload bandwidth on weak mobile connections]** → Cap P2P mesh occupancy at `MAX_CALL_PARTICIPANTS = 3` with `720p` camera constraints (`maxBitrate: 1_200_000` via `RTCRtpSender.setParameters` when 3 peers are present); 4+ participant calls will route through `CloudflareSfuTransport` in Phase 2.
- **[Missing Cloudflare TURN / R2 credentials in Vercel Production]** → Surface `turnConfigured: false` clearly in UI diagnostics when ICE fails and document the exact `vercel env add` checklist in Migration Plan.

## Migration Plan

1. **Zero destructive SQL changes required:** `room_call_sessions.participants` and `room_call_sessions.signals` are already `JSONB` columns on both Neon Postgres and local PGlite; adding `participantSessionId`, `cameraStreamId`, `screenStreamId`, and targeted `toInhabitantId` signal envelopes is 100% backward-compatible with existing schema migrations.
2. **Production Environment Wiring (`thewebkids-projects/mutualhouse`):**
   - Provision Cloudflare Realtime TURN credentials (`CF_TURN_TOKEN_ID`, `CF_TURN_API_TOKEN`) and Cloudflare R2 bucket credentials (`R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME`) in Vercel Preview & Production via `vercel env add`.
3. **Rollback:** Purely additive client/service changes; reverting the deployment restores the prior inline 2-tile call component with zero database rollback steps.
