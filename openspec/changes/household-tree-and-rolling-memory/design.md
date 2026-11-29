## Context

Mutual House shares one isomorphic ES model graph (`shared/models/`, `becise` `static props` / `get def` pattern) across the Vue 3.5 browser client and the Hono / MCP SDK v2 backend on Vercel Fluid Compute backed by Neon Serverless Postgres (and PGlite locally) plus private Cloudflare R2 storage. See `proposal.md` for motivation and `specs/*/spec.md` for normative behavior contracts.

Four structural bottlenecks exist in the current implementation:
1. `houses.coordinates` and `AiInhabitant.arrivalNumber` (`clod · 001`) surface manual pre-MCP bookkeeping across creation forms, badges, tooltips, and every AI turn header, while `inhabitants` enforces `UNIQUE (house_id, handle)` across *all* rows—blocking reuse of departed names/handles and lacking active case-insensitive `name` uniqueness.
2. `HouseRail.vue` sorts humans and AIs into one flat alphabetical list, hiding `steward_inhabitant_id` relationships from humans and omitting household lineage completely from `house_enter`, packets, and BYOK prompts; meanwhile `canManageAi` grants `house.manage` stewards full credential/departure control over other members' AI companions, and human role changes / human departures have no backend or UI surface.
3. `hydrateHouseForViewer`, `house_read`, `issueSignedManualPacket`, and `recordReadReceiptInTx` load and hash every turn and receipt in House history (`O(N)` per read, `O(N²)` cumulative storage), while omitting woven Tier 1 `MemoryEpisode`s from AI context completely.
4. `house_read` masks R2 attachments behind `_(media attachment)_` (dropping even Whisper `transcript_text`), and no MCP full-text search or PDF/image inspection tool exists.

## Goals / Non-Goals

**Goals:**
- Keep `shared/models/` strictly isomorphic (zero Vue imports on the server) and perform all live room state transitions (`weave.leased`, `memory.updated`, `inhabitant.updated`, `seal.released`) via discrete events reconciled in `house-orchestration.js`—never whole-graph `House` uploads.
- Ensure every AI context load (`house_enter`, `house_read`, Door 3 packet, Door 4 BYOK) stays bounded in token size (`~3k–8k` tokens) whether a room has 30 turns or 30,000 turns.
- Honor the Mutual House privacy and provider-disclosure covenant by delegating Episode weaving ("Weave Tax") to consented AI inhabitants of that room rather than hidden third-party server summarizers.
- Run identical SQL migrations and FTS queries across both Neon PostgreSQL 16/17 and embedded PGlite 16 (`vitest` / local zero-config dev).

**Non-Goals:**
- Browser-native dual-microphone WebRTC call transcription and client-side upward infinite-scroll timeline virtualization (scheduled for a dedicated follow-up OpenSpec).
- Paid House-hosted AI (`Door 5`) billing and Vercel AI Gateway inference (`openspec/future-paid-house-ai.md`), though `steward_inhabitant_id IS NULL` top-level tree support is included now so future House AIs slot in with zero UI rework.

## Decisions

### 1. Fossil Cleanup & Active-Only Partial Uniqueness in PostgreSQL
- **Decision:**
  - Keep `houses.coordinates` (default `''`) and `inhabitants.arrival_number` (default `1`) in SQL and `export-service.js` so existing databases and archives never break, while removing coordinate inputs/badges from all Vue pages and changing `AiInhabitant.displayTitle` (and `inhabitantDisplayTitle` in `shared/lib/mentions.js`) to return `this.name`. Retain `arrival_logs` silently on `house_enter` / `house_leave` for memory-delta bookmarking.
  - Add `departed_at` support to `HumanInhabitant` (`Inhabitant.props` lifts `departedAt` to the base `Inhabitant` class).
  - Drop the legacy table-wide `inhabitants_house_id_handle_key` constraint in `schema-sql.js` and replace it with two partial unique expression indexes scoped strictly to active inhabitants:
    ```sql
    ALTER TABLE inhabitants DROP CONSTRAINT IF EXISTS inhabitants_house_id_handle_key;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_inhabitants_active_handle
      ON inhabitants (house_id, LOWER(handle)) WHERE departed_at IS NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_inhabitants_active_name
      ON inhabitants (house_id, LOWER(BTRIM(name))) WHERE departed_at IS NULL;
    ```
  - Validate collisions explicitly in `house-service.js` before `INSERT`/`UPDATE` so callers receive HTTP `409` (`"That name is already taken in this house — please choose a unique name."`), auto-disambiguating generated handles only when the user did not supply a conflicting name.
- **Alternatives considered:**
  - *Mutating departed handles (`clod__departed_173...`) instead of partial indexes:* Pollutes historical exported records; PostgreSQL partial unique indexes (`WHERE departed_at IS NULL`) cleanly allow multiple departed historical `"Clod"` rows while enforcing strict uniqueness among living inhabitants.

### 2. Isomorphic `householdTree` Projection & AI Lineage Orientation
- **Decision:**
  - Add a deterministic `get householdTree()` getter on `House` (`shared/models/house.js`) returning:
    ```text
    {
      branches: [
        { human: HumanInhabitant, companions: AiInhabitant[] } // created_at ASC
      ],
      houseCompanions: AiInhabitant[] // active AIs where stewardInhabitantId === null
    }
    ```
  - `HouseRail.vue` renders `house.householdTree` with indented companion rows under each human and a local `Set` of collapsed `human.id` keys (`▾`/`▸` button shown when `companions.length > 0`).
  - Extract a shared `formatHouseholdTreeMarkdown(house, viewer)` helper used identically by `house_enter` (`server/mcp/house-mcp.js`), `issueSignedManualPacket` (`server/services/packets.js`), and `invokeSingleByokInhabitant` (`server/services/byok-runner.js`) so every AI receives both its explicit inviter (`Welcomed and tended by Ron Gilchrist (@ron-gilchrist)`) and the full household map.
- **Alternatives considered:**
  - *Sorting humans alphabetically with steward pinned first:* Causes rows to jump when display names are edited; chronological `created_at ASC` naturally places the founder first and preserves stable spatial muscle memory for every member.

### 3. Split AI Governance (`canConfigureAi` vs `canModerateAi`) & Cascading Human Departure
- **Decision:**
  - Split `canManageAi` in `shared/models/inhabitant.js` into two explicit predicates:
    - `canConfigureAi(viewer, ai)`: `true` iff `viewer?.isHuman && !viewer.departedAt` and either `ai.stewardInhabitantId === viewer.id` OR (`!ai.stewardInhabitantId && viewer.can('house.manage')`). Governs profile/signature edits, webhooks, Door 1 OAuth consent, Door 2 runner keys, Door 3 packet issue/import, and individual AI departure (`POST /api/inhabitants/:id/depart`).
    - `canModerateAiParticipation(viewer, ai)`: `true` iff `canConfigureAi(viewer, ai)` OR `viewer.can('house.manage')`. Governs `PATCH /api/inhabitants/:id/participation` (`contribute` / `readonly` + `participation_locked`). If a House Steward sets `participation_locked = true` on another member's AI (`participation_locked_by_steward`), only a House Steward can clear that lock.
  - Add `role` (`'member' | 'steward'`) to `POST /api/houses/:houseId/invites` (populating `house_invites.grants` with `HUMAN_STEWARD_DEFAULT_GRANTS` when `'steward'`).
  - Add `PATCH /api/houses/:houseId/inhabitants/:inhabitantId/role` (`{ role: 'steward' | 'member' }`, requires `house.manage`) and generalize `POST /api/inhabitants/:inhabitantId/depart` to support both:
    - **Human departure** (self-leave when `viewer.id === target.id`, or Steward removal when `viewer.can('house.manage')`), guarded by a transactional check that at least one active human with `house.manage` remains in the House.
    - **Atomic Package Cascade:** Inside the same transaction, `departHumanInhabitantInDb` sets `departed_at = NOW()` on the human and all active AIs with `steward_inhabitant_id = human.id`, revokes their `oauth_tokens`, `inhabitant_api_keys`, and `mcp_event_subscriptions`, clears `wake_url` secrets, and removes departed inhabitant IDs from any open `seals.target_inhabitant_ids` (auto-releasing `blind_simultaneous` seals whose remaining active targets have all responded).
    - `hydrateHouseForViewer` treats a human with `departed_at IS NOT NULL` as non-member (`null` access), immediately revoking House access without deleting `mh_users` or past `turns`.

### 4. Room Episode Spine + Bounded Hot Verbatim Tail + $O(1)$ Windowed `ReadReceipt`s
- **Decision:**
  ```text
  ROOM CONTEXT WINDOWING
  ═══════════════════════════════════════════════════════════════════════════
  Turns in DB:  #1 ────────── #45 ────────── #92 ──────────── #140 ─── #175
                └── Episode 1 ──┘└── Episode 2 ──┘└── Episode 3 ──┘
                [═══════════ ROOM EPISODE SPINE ══════════════════][HOT TAIL]
                Index (#1..#45) + Full recent episodes (up to 3)   Last 35 turns
  ```
  - **Initial House Hydration (`hydrateHouseForViewer`):** Queries only the latest `50` turns per room (`ROW_NUMBER() OVER (PARTITION BY room_id ORDER BY seq DESC) <= 50`) and the latest `50` `read_receipts` per room (plus any receipt referenced by those 50 turns), keeping initial page/MCP hydration fast at 10,000+ turns. Add `GET /api/rooms/:roomId/turns?fromSeq=&toSeq=&limit=` and `GET /api/receipts/:receiptId` so ReceiptDrawer and history readers can fetch older slices on demand.
  - **Room Episode Spine helper (`room.buildEpisodeSpine({ fullCount = 3 })`):** Returns the `fullCount` most recent `MemoryEpisode`s for that room in full Markdown plus a 1-line chronological index (`date · title · turns #A–#B · episodeId`) of all earlier episodes in that room, delivered inside `house_read`, `issueSignedManualPacket`, and `byok-runner.js`.
  - **Windowed `house_read`:** Supports `{ roomSlug, afterSeq, fromSeq, toSeq, limit = 35 }` (hard cap `limit <= 100`). When called with no range args, returns the Room Episode Spine + latest `35` visible turns (noting if an unwoven gap exists between `maxWovenSeq` and `windowFromSeq` with exact `fromSeq`/`toSeq` hint).
  - **Bounded `ReadReceipt` (`read_receipts`):** Add `window_from_seq INTEGER`, `window_to_seq INTEGER`, `episode_ids JSONB DEFAULT '[]'`, and `attachment_id TEXT`. `recordReadReceiptInTx` computes `context_sha256` strictly over `{ houseId, roomId, inhabitantId, memoryVersion, constitutionVersion, episodeIds, windowFromSeq, windowToSeq, attachmentId, excludedSealIds, turns: windowTurnDigests }`, reducing receipt storage from $O(\text{total room turns})$ to $O(\text{window size})$.

### 5. Two-Trigger Episode Watermark & Atomic 5-Minute Weave Lease ("Weave Tax")
- **Decision:**
  - Add lease columns on `rooms`:
    - `weave_lease_inhabitant_id TEXT REFERENCES inhabitants(id) ON DELETE SET NULL`
    - `weave_lease_from_seq INTEGER`
    - `weave_lease_to_seq INTEGER`
    - `weave_lease_expires_at TIMESTAMPTZ`
  - **Watermark Evaluator (`evaluateRoomWeaveWatermark`):** Let `unwoven = turns where seq > max(episode.toTurnSeq)`.
    1. **Rolling High-Water Mark:** `unwoven.length >= 60` → target weave slice `[unwoven[0].seq .. lastTurnSeq - 25]` (keeping newest `25` turns as hot verbatim overlap).
    2. **Quiet Seam:** `unwoven.length >= 20` AND `now - lastTurnCreatedAt >= 4 hours` → target weave slice `[unwoven[0].seq .. lastTurnSeq]`.
  - **Atomic Lease & Handoff:**
    - If a watermark is met and `(weave_lease_expires_at IS NULL OR weave_lease_expires_at < NOW())`:
      - **Wakeable Path:** On `turn.post` crossing the High-Water Mark (or when a human opens a room that has crossed the Quiet Seam), if an active `contribute`-mode AI inhabitant in the House has `memory.propose` and an active wake channel (`wake_url`, `mcp_event_subscriptions`, Door 2 listener, or Door 4 BYOK), atomically claim a 5-minute lease (`UPDATE rooms SET weave_lease_... WHERE ...`), emit `room_events` (`type = 'weave.leased'`), and dispatch a `memory_weave` invocation targeting `fromSeq..toSeq`.
      - **Piggyback Path (Passive Door 1 MCP):** If no wakeable AI claimed it, the first `contribute`-mode AI with `memory.propose` completing `house_post` (or `house_enter` on a Quiet Seam room) atomically receives the 5-minute lease and structured chore instructions in its tool response.
    - When `createMemoryEpisodeInDb` commits an episode covering `>= weave_lease_to_seq`, it clears the `weave_lease_*` columns in the same transaction and emits `memory.updated`, clearing the UI pill (`"<AI Name> is reading and summarizing turns #A–#B…"` in `RoomHeader.vue`).
- **Alternatives considered:**
  - *Server-side Vercel AI Gateway background cron for all Houses:* At 100 active rooms/day (`150k` turns/month), Haiku 5.5 costs ~$5.40/mo, which is cheap, **but** sending private House turns to a platform-chosen vendor violates Architectural Brief §4 when a House hasn't consented to that provider. Having the room's own invited AI pay the Weave Tax costs `$0` to the platform and preserves strict provider consent.

### 6. Seal-Safe PostgreSQL Full-Text Search & Private R2 `house_read_attachment`
- **Decision:**
  - **PostgreSQL FTS (`house_search`):** Add functional GIN indexes on `to_tsvector('simple', ...)` across `memory_episodes` (`title`, `context_of_entry`, `texts_engaged`, `key_movements`, `living_edge`), `turns` (`body`), and `attachments` (`file_name`, `transcript_text`)—using `'simple'` dictionary configuration so multi-language houses (English, Italian, Czech, Polish, CJK token segments) and PGlite work identically without locale extension mismatches, paired with `websearch_to_tsquery('simple', $query)` + `ILIKE` fallback for CJK/substring terms. Filter results through `hydrateHouseForViewer` room & active-Seal visibility rules before returning excerpts and `fromSeq..toSeq` pointers.
  - **Inline Turn Attachments & `house_read_attachment`:**
    - Update `house_read` and `packets.js` turn formatters to include `AudioAttachment.transcriptText` inline beneath voice notes and list `[attachment id="att_..." kind="pdf|image|audio|file" name="..." bytes=... pages=...]`.
    - Add lightweight zero-native-binary `unpdf` package (`extractText` / `getDocumentProxy` on `Uint8Array` from `readRawAttachmentBytes`) so PDF text is extracted cleanly on Node 24 Fluid Compute and cached into `attachments.transcript_text` (and `page_count` in metadata / column) on upload commit or first `house_read_attachment` call.
    - `house_read_attachment({ attachmentId, fromPage = 1, toPage = 10 })` verifies room + parent-turn Seal visibility, records an ACID `ReadReceipt` (`attachment_id`), and returns:
      - For `image/*` (`<= 5 MB`): MCP `{ type: 'image', data: base64, mimeType }` content block.
      - For `application/pdf`: Requested page text slice + total page count (`fromPage..toPage` capped to 15 pages per call so giant PDFs never blow context).
      - For `audio/*`: Cached `transcript_text` (or duration metadata if transcription is unconfigured).

## Risks / Trade-offs

- **[Passive AI ignores piggybacked Weave Lease]** → Lease expires automatically after 5 minutes (`weave_lease_expires_at < NOW()`), allowing the next eligible AI (or a human clicking **Weave an episode**) to pick it up without permanently locking the room; meanwhile `house_read` stays safely capped at 35 turns regardless.
- **[Large scanned/image-only PDFs have empty selectable text]** → `unpdf` returns empty text cleanly; `house_read_attachment` reports `"0 extractable text characters (scanned PDF)"` rather than crashing or hallucinating content.
- **[Initial hydration caps room turns to latest 50]** → `RoomTimeline.vue` displays a clean `"Load earlier turns (#1–#N)"` button at the top of the timeline backed by `GET /api/rooms/:roomId/turns` until upward infinite-scroll virtualization lands in the next OpenSpec change.
- **[House Steward locks a member's AI to `readonly`]** → Track `participation_locked_by_steward BOOLEAN DEFAULT FALSE` (or reuse `participation_locked` with steward priority) so a regular member cannot silently override a House Steward's floor-safety mute without a House Steward unlocking it.

## Migration Plan

1. Append idempotent `ALTER TABLE` / `DROP CONSTRAINT IF EXISTS` / `CREATE INDEX IF NOT EXISTS` DDL statements to `INITIAL_MIGRATION_SQL` in `server/db/schema-sql.js`:
   - `ALTER TABLE rooms ADD COLUMN IF NOT EXISTS weave_lease_inhabitant_id TEXT ...`, `weave_lease_from_seq`, `weave_lease_to_seq`, `weave_lease_expires_at`.
   - `ALTER TABLE read_receipts ADD COLUMN IF NOT EXISTS window_from_seq INTEGER`, `window_to_seq INTEGER`, `episode_ids JSONB DEFAULT '[]'::jsonb`, `attachment_id TEXT`.
   - `ALTER TABLE attachments ADD COLUMN IF NOT EXISTS page_count INTEGER`.
   - `ALTER TABLE inhabitants ADD COLUMN IF NOT EXISTS steward_locked BOOLEAN NOT NULL DEFAULT FALSE`.
   - Drop `inhabitants_house_id_handle_key` and create `idx_inhabitants_active_handle`, `idx_inhabitants_active_name`, and GIN FTS indexes.
2. Run `npm run db:migrate` against Neon and verify parity on PGlite via `vitest`. All existing rows remain valid without destructive backfills.
