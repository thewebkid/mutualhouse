## 1. Isomorphic Call Session Model & Multi-Peer Signaling Backend

- [x] 1.1 Update `shared/models/call-session.js` to support up to 3 human occupants (`MAX_CALL_PARTICIPANTS = 3`), per-join `participantSessionId`, `cameraStreamId` / `screenStreamId` metadata, `turnConfigured` flag, `activeScreenSharer` getter, and pairwise `isPoliteFor(selfId, peerId)` helpers
- [x] 1.2 Update `server/services/media-and-calls.js` and `server/app.js` (`/call/join`, `/call/signal`, `/call/state`, `/call/heartbeat`, `/call/leave`) to mint a fresh `participantSessionId` on each join, accept up to 3 active human participants, route targeted SDP signals (`toInhabitantId`, `fromParticipantSessionId`, `toParticipantSessionId`) with an 80-signal ring buffer, emit `call.updated` on participant/media state transitions, and return `turnConfigured` diagnostics

## 2. `CallTransport` Seam, Rejoin Recovery & Dual-Track Screen Share

- [x] 2.1 Create `client/src/lib/call-transport.js` implementing `P2PCallTransport` with pairwise `PeerSlot` management, single-flight signal-polling mutex, `onnegotiationneeded` initial-glare suppression, automatic per-peer `RTCPeerConnection` recycling whenever `peer.participantSessionId` rotates (preserving local camera/mic streams on one-sided refresh/rejoin), and automatic `restartIce()` recovery on transient `disconnected` / `failed` ICE transitions
- [x] 2.2 Refactor `client/src/lib/webrtc-peer.js` and `client/src/lib/state.js` (`globalState.call`) to drive `P2PCallTransport`, synchronize remote `audioEnabled` / `videoEnabled` / `screenSharing` flags from `pollCallState` and `call.updated` events, and transmit screen sharing via a dedicated second video sender (`localScreenStream` / `screenStreamId`) so webcam video stays live alongside screen share and audio-only participants can share screens

## 3. Full-Viewport Call Theater, Presentation Stage & Desktop `<Teleport>` Pop-Out

- [x] 3.1 Create a synchronous desktop pop-out window manager (`client/src/lib/call-popout.js`) that invokes `window.open('', 'mh-call-theater', 'popup,width=1200,height=780')` on line 1 of the click handler, clones active stylesheets and theme tokens into the child document, detects popup blocking (`!win || win.closed`) cleanly with a plain-language address-bar hint, docks the live call back into the main tab on popup `pagehide` without hanging up, and closes the popup on main-tab unload
- [x] 3.2 Upgrade `client/src/components/CallStage.vue`, `client/src/pages/HouseShellPage.vue`, `client/src/components/RoomHeader.vue`, and `client/src/assets/styles/_room.scss` to deliver the `--hearth-bg` Full-Viewport Call Theater (`100vw × 100dvh`), automatic `object-fit: contain` **Presentation Stage** + **Grid / Side-by-Side** layout switcher, toggleable in-call `#room` text-chat drawer, `<Teleport>` pop-out rendering (with cross-document `<video>` `srcObject` re-binding + hidden main-tab `<audio>` continuity), OS Fullscreen toggle, and mobile/in-tab `"In call · Return to call"` collapse banner

## 4. Automated Tests, Docs & Production TURN/R2 Readiness

- [x] 4.1 Add automated unit and integration tests in `tests/` covering 2- and 3-occupant call joins, `participantSessionId` rotation on one-sided leave/rejoin, targeted SDP signal filtering, stale heartbeat pruning, `turnConfigured` reporting, and AI call-join rejection
- [x] 4.2 Update `.arch-docs/media-and-calls.md`, `.arch-docs/domain-models.md`, and `.arch-docs/styles.md` to document `CallTransport` / `P2PCallTransport`, `participantSessionId` rejoin semantics, dual-stream screen sharing, and the Call Theater / `<Teleport>` pop-out architecture
