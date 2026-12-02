## Context

Mutual House already stores every `Turn.body`, `Constitution.body`, `MemoryEpisode` section, and `LivingSummary` section as plain Markdown in PostgreSQL, hashes `turns.body` into `body_sha256` for cryptographic `ReadReceipt` provenance, diffs constitutions line-by-line via LCS, and renders read surfaces through `marked` (`^17.0.1`) + `DOMPurify` (`client/src/lib/markdown.js`). Media attachments (images, PDFs, voice notes) already flow through private Cloudflare R2 (or `.data/r2-local` in dev) with presigned `PUT` and 15-minute signed `GET` URLs.

However, all authoring surfaces (`TurnComposer.vue`, `HouseOnboardingWizard.vue` Step 2, `ConstitutionView.vue`, and `HouseMemoryView.vue`) currently bind to raw `<textarea>` elements, and `TurnComposer.vue` dedicates a full horizontal row above the composer to static `@Inhabitant` chips. See `proposal.md` for full motivation.

## Goals / Non-Goals

**Goals:**
- Provide a single reusable Vue 3 WYSIWYG Markdown editor component (`RichMarkdownEditor.vue`) built on headless ProseMirror (`@tiptap/vue-3` + `@tiptap/starter-kit` + `@tiptap/extension-link` + `@tiptap/extension-placeholder` + `@tiptap/extension-mention`) with two modes (`composer` and `document`).
- Guarantee 100% canonical Markdown input/output (`v-model` is always a Markdown string, never stored HTML) using `marked` for Markdown-to-HTML hydration/paste and a deterministic ProseMirror-to-Markdown serializer.
- Reclaim composer screen real estate by removing the static `@chip-row` and replacing it with an inline `@mention` magic flyout + signature-hued atomic pills (`@Doc`, `@ai`, `@all`, `@here`).
- Support `@ai`, `@all`, and `@here` as explicit group mention tokens in `shared/lib/mentions.js`, and reserve `all`, `here`, `ai`, `ais`, and `everyone` against inhabitant names/handles.
- Move manual AI waking/nudging and live waking feedback into `HouseRail.vue`.
- Mimic Slack's composer ergonomics across desktop and phone (`Aa` formatting toggle collapsed by default on `< 768px`, inline link popover, clipboard Markdown & media paste).

**Non-Goals:**
- Changing the database schema (`turns.body` and `constitutions.body` remain `TEXT` storing Markdown).
- Storing HTML in Postgres or sending HTML over MCP / Door 2 / Door 3 / Door 4.
- Embedding expiring R2 signed URLs inside permanent Markdown text (media pasted into the composer attaches via `turn.attachments` using `uploadRoomFile`).

## Decisions

### 1. Headless ProseMirror via Tiptap + Deterministic Markdown Round-Tripping (`client/src/lib/markdown-editor.js`)
- **Decision:** Use `@tiptap/vue-3` (headless ProseMirror) with a dedicated Markdown bridge (`markdownToHtml` via `marked` + `DOMPurify` on load/paste, and `prosemirrorDocToMarkdown` walking the ProseMirror document AST on update) rather than TinyMCE, Quill, or a raw HTML editor.
- **Rationale:**
  - Headless ProseMirror renders directly into `.prose` / `.composer-input` DOM without iframes or opinionated third-party stylesheets, inheriting `--font-read` (`DM Sans`), `--font-display` (`Outfit`), `--primary` (clay), and dark/light theme tokens natively.
  - Walking the ProseMirror document tree to emit Markdown (`# `, `**`, `*`, `~~`, `` ` ``, ``` ``` ```, `> `, `- `, `1. `, `[text](url)`, and `@mention` nodes as `@label`) is tiny (~120 lines of pure JS), zero-config, and deterministic—avoiding heavy third-party HTML-to-Markdown DOM scrapers while preserving exact `@mention` tokens.
  - When pasting clipboard text: if `clipboardData` contains plain text that looks like Markdown (headings, bold/italic markers, lists, blockquotes, code fences, or links) and no rich HTML is present, `handlePaste` parses it through `marked` (`renderMarkdown`) into a ProseMirror slice so pasted Markdown immediately becomes WYSIWYG.

### 2. Slack-Style Composer Layout & Mobile `Aa` Formatting Toggle
- **Decision:** Structure `TurnComposer.vue` and `RichMarkdownEditor.vue` (`mode="composer"`) like Slack's message box:
  ```
  ┌──────────────────────────────────────────────────────────────────────┐
  │ [B] [I] [S] │ [🔗] │ [•] [1.] [❝] [</>] [```]   (collapsible via Aa) │
  ├──────────────────────────────────────────────────────────────────────┤
  │ Write or paste Markdown, type @ to mention…                          │
  │                                                                      │
  │ [📎] [🎤] [Aa] [@] [✴] [Turn ▾]         Enter to send      [Send →] │
  └──────────────────────────────────────────────────────────────────────┘
  ```
  - On **Desktop / Tablet (`>= 768px`)**: `showFormatting` defaults to `true` (and can be toggled off/on via `Aa`).
  - On **Phone (`< 768px`)**: `showFormatting` defaults to `false` so the composer stays compact above the mobile keyboard; tapping `Aa` (`@mousedown.prevent` so editor focus/selection is kept) slides the formatting toolbar open.
  - **Document Mode (`mode="document"`)**: Used in `HouseOnboardingWizard.vue` Step 2, `ConstitutionView.vue`, and `HouseMemoryView.vue`. Displays `[H1] [H2] [H3] | [B] [I] [S] | [🔗] | [•] [1.] [❝] [—] | [Markdown source toggle]` at the top of the `.prose` editing surface.

### 3. Inline `@Mention` Suggestion Flyout, Atomic Pills, & Group Tokens (`@ai`, `@all`, `@here`)
- **Decision:**
  - Implement a custom ProseMirror/Tiptap mention node (`mention`) and suggestion plugin triggered by `@`.
  - The flyout lists:
    1. **Group mentions** (when the room has AI inhabitants):
       - `@ai` — *Every AI inhabitant · wakes all contributing AIs*
       - `@all` — *Everyone in this room · wakes all contributing AIs*
       - `@here` — *Everyone present · wakes all contributing AIs*
    2. **AI inhabitants** (`@Doc`, `@GeePeeT`, etc.) with their doorway `InhabitantMark`, provider, and presence.
    3. **Human inhabitants** (`@Ron`, etc.) with their round `InhabitantMark` and role.
  - In the editor DOM, a mention renders as `<span class="mention-pill" data-mention="@Doc" style="--sig: ...">@Doc</span>`. When serialized to Markdown, it outputs `@Doc` (or `@ai`, `@all`, `@here`).
  - In `client/src/lib/markdown.js`, `renderMarkdown(md)` also wraps `@ai`, `@all`, `@here`, and `@<handle>` tokens outside code blocks in `<span class="mention-pill">` so posted turns in `RoomTimeline.vue` highlight mentions consistently.
  - In `shared/lib/mentions.js`:
    - Export `RESERVED_MENTION_HANDLES = Object.freeze(['all', 'here', 'ai', 'ais', 'everyone'])` and `isReservedMentionToken(value)`.
    - When `resolveMentionedInhabitantIds(body, inhabitants)` encounters `@ai`, `@ais`, `@all`, `@here`, or `@everyone` at a valid mention boundary, it adds all active AI inhabitants in `inhabitants` to the returned ID list.
    - Why this matters: `claude_routine` webhooks only fire on `reason === 'invoked'` or `'pulse'` (ignoring `authorized_auto` to save cloud tokens), and Sealed Readings target `addressed` AIs. Resolving `@ai` / `@all` / `@here` as explicit mentions wakes every AI inhabitant cleanly without the old `@chip-row`.

### 4. Left-Rail AI Waking Animation & Room Nudge (`HouseRail.vue` + `globalState`)
- **Decision:**
  - Track recently woken AI inhabitant IDs in `globalState.waking` (a plain reactive object mapping `inhabitantId -> expiresAtMs`, with `markWaking` / `clearWaking` helpers).
  - Whenever a person's `turn.posted` event names AIs (`invokedInhabitantIds`, already resolved server-side from `@mention`, `@ai`/`@all`/`@here`, or an open seal) or a `room.pulse` event targets them (the rail's bell, `wakeInhabitantInRoom`), `applyRoomEvents` marks those AI IDs as waking for 45 seconds (`WAKING_MS`). Only *explicit* calls wake: an AI merely offered a turn by `authorized_auto` is not shown as waking, because nothing has asked it to come and it may never. Marking from the event (rather than from the sender's `postRoomTurn`) means every browser in the house sees the same rail, and events older than the window are ignored so a reconnect does not light it.
  - In `applyRoomEvents` (`house-orchestration.js`), as soon as a `receipt.recorded` or `turn.posted` event arrives from `inhabitantId`, `clearWaking(inhabitantId)`.
  - In `HouseRail.vue`, any AI inhabitant in `wakingAiIds` renders with `.is-waking` (a calm breathing halo on their doorway mark and presence dot in their `--sig` hue, plus `"waking…"` sublabel), and its context menu (plus an inline quick-wake icon button when viewing a room) offers **Wake in this room**, which dispatches `room.pulse` (`targetInhabitantIds: [inh.id]`).

## Risks / Trade-offs

- **[Risk] Markdown round-trip drift on complex documents like *A Small Constitution v0.2*** → **Mitigation:** Test `markdownToHtml` → ProseMirror doc → `prosemirrorDocToMarkdown` directly against `SMALL_CONSTITUTION_V02` in `tests/markdown.test.js` to verify headings (`#`, `##`), italics (`*...*`), horizontal rules (`---`), bullet lists, and paragraphs round-trip cleanly without losing structure, and provide a one-click **Raw Markdown** toggle in `document` mode for power users.
- **[Risk] `Enter` key collision between sending a turn and confirming an `@mention` in the flyout** → **Mitigation:** The `@mention` suggestion plugin runs at higher ProseMirror keymap priority than the composer's `Enter`-to-send handler; when the flyout is open, `Enter` / `Tab` selects the highlighted mention item and consumes the event.
- **[Risk] Existing houses or tests creating inhabitants named `"all"` or `"ai"`** → **Mitigation:** Check existing test fixtures (`tests/*.test.js`)—none use `all`, `here`, `ai`, `ais`, or `everyone` as an inhabitant name or handle—and add dedicated unit/integration tests for reserved mention token rejection and `@ai`/`@all`/`@here` invocation resolution.
