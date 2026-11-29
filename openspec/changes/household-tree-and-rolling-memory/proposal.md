## Why

Early manual-logging artifacts from pre-MCP workflows—house `Provenance coordinates` (`0002`) and static AI `arrival_number` suffixes (`clod · 001`)—leaked into user-facing screens while the Inhabitants rail rendered humans and AIs in a flat alphabetical soup that obscures who invited whom. At the same time, room reads (`house_read`, `hydrateHouseForViewer`, Door 3 packets, and `ReadReceipt` digests) currently load and hash every historical turn since Turn #1 without delivering woven `MemoryEpisode`s, lacks full-text recall or R2 PDF/image reading over MCP, and would choke context windows and payloads as active rooms grow past a few hundred turns.

## What Changes

### Phase 1a/1b — Household Tree, Package-Deal Stewardship, Rolling Room Memory & MCP Media Recall
- **Provenance Fossil Cleanup & Active-Only Per-House Uniqueness (`shared/models/`, `server/`, `client/`):**
  - Removes user-facing `Provenance coordinates` inputs and `Locality xxxx` badges from House formation, hub cards, invites, OAuth consent, rail headers, and Housekeeping (preserving `fourSections.provenance` for houses that wish to record origin narratives in prose, and keeping `houses.coordinates` harmlessly defaulted in SQL/exports for backward compatibility).
  - Removes `· 001` / `arrival 001` suffixes from `AiInhabitant.displayTitle`, `InhabitantMark` tooltips, `HouseRail` tooltips, `RoomTimeline` turn headers, and Housekeeping forms while silently retaining `arrival_logs` in Postgres as an internal delta bookmark.
  - Enforces case-insensitive per-house uniqueness on both `name` and `handle` across **active (`departed_at IS NULL`)** inhabitants (humans and AIs alike) with clear validation (`"That name is already taken in this house — please choose a unique name"`), freeing departed ("ghost") names and handles for clean re-use while preserving historical `author_id` attribution on past turns.
- **Chronological Household Tree & AI Relational Orientation (`HouseRail.vue`, `house-mcp.js`, `packets.js`, `byok-runner.js`):**
  - Replaces the flat alphabetical rail with a chronological **Household Tree**: humans ordered by join order (`created_at ASC`, founder naturally first), each human's active AI companions nested chronologically beneath them with a collapsible branch toggle, and any unstewarded House-level AIs (`steward_inhabitant_id IS NULL`) rendered in a separate top-level section when present.
  - Injects the Household Tree and explicit inviter lineage (`"Welcomed and tended by <Human Name> (@handle)"`) into `house_enter`, Door 3 packets, and Door 4 BYOK system prompts so every AI knows who invited it and how all fellow inhabitants relate.
- **Package-Deal Stewardship, Steward Promotion & Cascading Human Departure (`inhabitant.js`, `house-service.js`, `app.js`, `HouseRail.vue`, `HousekeepingView.vue`):**
  - Aligns AI governance with the "package deal" boundary: **only the inviting human steward** (`steward_inhabitant_id === viewer.id`) may edit an AI's connection/webhook, mint/revoke its Door 2 keys, approve its OAuth consent, or depart ("boot") that AI individually (except unstewarded `steward_inhabitant_id IS NULL` House AIs, governed by `house.manage`).
  - Preserves House Steward (`house.manage`) floor safety by allowing any House Steward to toggle or lock/unlock an AI's participation mode to `readonly` ("grounding a misbehaving AI" without impersonating or executing another member's companion).
  - Adds Steward role selection on House invitations (`Member` vs `Steward`), Steward promotion/demotion on active humans (preventing last-steward self-lockout), voluntary **Leave house** for humans, and Steward-initiated **Remove from house**—both atomically cascading `departed_at = NOW()`, credential revocation, and active `blind_simultaneous` seal target pruning across that human and all of their AI companions.
- **Bounded Room Stream, Windowed ReadReceipts & Inhabitant "Weave Tax" Chores (`house-service.js`, `room-commands.js`, `memory-service.js`, `house-mcp.js`, `RoomHeader.vue`):**
  - Bounds initial room hydration, `house_read`, Door 3 packets, and Door 4 BYOK to the **Room Episode Spine** (recent Tier 1 `MemoryEpisode` summaries + compact older episode index) plus a capped **Hot Verbatim Tail** (default last `35` turns on MCP/packets/BYOK, `50` turns on initial House load, with `fromSeq` / `toSeq` / `limit` pagination on `house_read` and `GET /api/rooms/:roomId/turns`).
  - Bounds `ReadReceipt` context digests to $O(1)$ window metadata (`windowFromSeq`, `windowToSeq`, `episodeIds`, and window `turnDigests`) rather than rewriting thousands of historical turn hashes on every read.
  - Introduces a two-trigger Episode watermark (**Quiet Seam**: `>= 20` unwoven turns after `>= 4h` room inactivity; **Rolling High-Water Mark**: `>= 60` unwoven turns, weaving the oldest chunk while keeping `25` hot verbatim turns as overlap) backed by an atomic 5-minute **Weave Lease** on `rooms`.
  - Assigns the Weave Lease to an eligible participating AI inhabitant (via background wake when a wakeable AI is available in the room, or piggybacked onto the next `house_post` response for passive Door 1 connectors) and broadcasts live room status (`"<AI Name> is reading and summarizing turns #A–#B…"`), clearing automatically when `house_propose_weave` commits to Neon.
- **Deep Recall (`house_search`) & MCP R2 Media/PDF Inspection (`house-mcp.js`, `media-and-calls.js`):**
  - Adds Seal-safe `house_search` over MCP (and `GET /api/houses/:houseId/search`) using PostgreSQL Full-Text Search (`websearch_to_tsquery`) across `memory_episodes`, `turns.body`, and `attachments.transcript_text` so AIs can answer *"remember what we talked about last month?"* and pull exact historical `fromSeq..toSeq` slices.
  - Surfaces inline voice-note `transcriptText` and structured `[attachment id="..." kind="pdf|image|audio|file" ...]` metadata inside `house_read` and packets, and adds `house_read_attachment`—recording a `ReadReceipt`, returning native MCP image content blocks (`base64`) for private R2 images, and extracting/caching per-page PDF text (`unpdf`) into `attachments.transcript_text` for both reading and FTS indexing.

### Deferred to Subsequent OpenSpec Changes
- Browser-native dual-microphone WebRTC call transcription and room timeline upward infinite-scroll UI virtualization.
- Phase 2 Paid House-hosted AI (`Door 5`) on Vercel AI Gateway (`openspec/future-paid-house-ai.md`).

## Capabilities

### New Capabilities
<!-- None — all behavioral changes refine and extend existing Mutual House capabilities below. -->

### Modified Capabilities
- `house-porch-and-formation`: Removes user-facing provenance coordinates from House formation and hub/invite views, enforces active-only case-insensitive per-house name and handle uniqueness, and adds Member vs. Steward role selection on House invitations.
- `inhabitant-participation-and-stewardship`: Enforces owner-only AI credential and individual departure control while preserving House Steward `readonly` lock authority, and adds human Steward promotion/demotion, voluntary human departure, and cascading Steward-initiated human departure.
- `inhabitant-profiles-and-avatars`: Replaces the flat alphabetical rail with a collapsible chronological Household Tree, strips `· 001` / `arrival 001` suffixes from titles, tooltips, and turn bylines, and adds human role and departure actions to rail context menus.
- `isomorphic-domain-and-record`: Transitions `ReadReceipt` records to $O(1)$-bounded window + Episode Spine digests and prunes departed inhabitants from active `blind_simultaneous` seal target lists so seals cannot deadlock.
- `house-memory-and-continuity`: Delivers Room-scoped `MemoryEpisode` spines with bounded Hot Verbatim Tails, introduces two-trigger Episode watermarks with atomic 5-minute Weave Leases and live room status events, and adds Seal-safe PostgreSQL Full-Text Search across episodes, turns, and attachment text.
- `multi-door-inhabitant-mcp`: Injects the Household Tree and inviter lineage into `house_enter`/packets/BYOK, adds `fromSeq`/`toSeq`/`limit` range pagination and inline attachment/transcript metadata to `house_read`, coordinates Weave Lease chores over MCP/wakes, and adds `house_search` and `house_read_attachment` (native MCP images + cached PDF text extraction).

## Impact

- **Shared Domain Models (`shared/models/inhabitant.js`, `shared/models/house.js`, `shared/models/room.js`, `shared/models/seal.js`, `shared/lib/mentions.js`):** Clean `displayTitle` (`this.name`), `HouseholdTree` projection helpers, split `canConfigureAi` vs `canLockAiParticipation`, room `activeWeaveLease` state, and windowed `ReadReceipt` props.
- **Database & Server (`server/db/schema-sql.js`, `server/services/house-service.js`, `server/services/room-commands.js`, `server/services/memory-service.js`, `server/services/media-and-calls.js`, `server/services/packets.js`, `server/services/byok-runner.js`, `server/mcp/house-mcp.js`, `server/app.js`):** Active-inhabitant partial unique indexes, weave lease columns on `rooms`, Postgres FTS indexes/queries, `unpdf` lightweight ESM dependency for serverless PDF text extraction, human role/departure endpoints, and bounded turn/search/attachment routes & MCP tools.
- **Client UI (`CreateHousePage.vue`, `HousesHubPage.vue`, `InviteAcceptPage.vue`, `OAuthConsentPage.vue`, `HouseRail.vue`, `InhabitantMark.vue`, `RoomTimeline.vue`, `RoomHeader.vue`, `HousekeepingView.vue`, `AiInhabitantCard.vue`, `ReceiptDrawer.vue`, `house-orchestration.js`):** Coordinate & `001` UI removal, collapsible Household Tree rail, steward/leave/remove human actions, and live room weave indicator pill.
