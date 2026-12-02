## Why

Currently, onboarding Step 2 (`HouseOnboardingWizard.vue`), the Constitution editor (`ConstitutionView.vue`), House Memory forms (`HouseMemoryView.vue`), and the room message composer (`TurnComposer.vue`) all use plain `<textarea>` elements—exposing raw `#` and `*` Markdown syntax to non-technical inhabitants while a static row of `@Inhabitant` chips above the composer consumes valuable vertical screen real estate. Inhabitants need a Slack-style WYSIWYG editing experience that accepts pasted Markdown, formats rich text and links visually, stores clean canonical Markdown in Postgres (for deterministic SHA-256 read receipts, LCS diffs, and AI doors), and replaces the static `@` chip row with inline `@mention` autocomplete pills (`@Doc`, `@ai`, `@all`, `@here`) paired with left-rail waking feedback.

## What Changes

- **WYSIWYG Markdown Editor (`client/src/components/RichMarkdownEditor.vue`)**:
  - Introduce a headless ProseMirror-based WYSIWYG editor that edits rich text in place while round-tripping strictly to/from canonical Markdown strings (`v-model`) and rendering read views via `marked` + `DOMPurify`.
  - Support two modes:
    1. **`composer` mode (`TurnComposer.vue`)**: Single-line-to-40vh auto-expanding room composer with Slack-style keyboard behavior (`Enter` sends on desktop, `Shift+Enter` inserts newline; touch keyboards keep `Enter` as newline), inline `@mention` autocomplete flyout and signature-hued pills, clipboard/drag-and-drop image/PDF/audio upload to private R2 (`uploadRoomFile`), and a Slack-style formatting toolbar (persistent or toggleable via `Aa`, collapsing cleanly behind `Aa` on phone screens `< 768px` to preserve viewport height).
    2. **`document` mode (`HouseOnboardingWizard.vue` Step 2, `ConstitutionView.vue`, `HouseMemoryView.vue`)**: Full `.prose` reading-sheet WYSIWYG editor for *A Small Constitution (Offering v0.2)*, custom constitutions, and memory summaries/episodes—with headings (`H1`–`H3`), bold, italic, strikethrough, blockquotes, bullet/numbered lists, code blocks, links, and an optional raw Markdown source toggle.
  - **Smart Markdown Paste**: Pasting raw Markdown text (`# Heading`, `**bold**`, `*italic*`, lists, links, fenced code) into the WYSIWYG surface parses via `marked` into rich formatted ProseMirror nodes automatically; pasting a URL over selected text turns the selection into a Markdown link.
- **Inline `@Mention` Magic Flyout, Group Mentions (`@ai`, `@all`, `@here`), & Reserved Handles**:
  - Remove the static horizontal `@chip-row` above `TurnComposer.vue`, reclaiming vertical screen real estate for the formatting toolbar.
  - Typing `@` or clicking the `@` toolbar button opens a keyboard-navigable autocomplete flyout listing group tokens (`@ai` — wake all contributing AIs, `@all` / `@here` — address everyone and wake all contributing AIs) followed by active AI inhabitants and human inhabitants with their signature marks and presence status.
  - Selecting an entry inserts an atomic, signature-tinted inline mention pill (`@Doc`, `@ai`, `@all`, `@here`) that serializes to plain `@Name` / `@ai` / `@all` / `@here` in Markdown.
  - Update `resolveMentionedInhabitantIds()` in `shared/lib/mentions.js` so `@ai`, `@ais`, `@all`, `@here`, and `@everyone` explicitly resolve to all active AI inhabitants in the house, ensuring explicit `invoked` wakes (including `claude_routine` and `grok_bot` webhooks and Sealed Readings) fire for all AIs when addressed as a group.
  - Reserve `all`, `here`, `ai`, `ais`, and `everyone` (case-insensitively) in `shared/lib/mentions.js` and `assertInhabitantIdentityFree()` (`server/services/house-service.js`) so no human or AI inhabitant can be created or renamed with a name or handle that collides with group mention tokens.
- **Left-Rail AI Waking Animation & Room Nudge (`HouseRail.vue`)**:
  - When a turn is sent that invokes one or more AI inhabitants (or when an AI is nudged), display a calm, signature-tinted waking pulse animation (`is-waking` breathing ring + `"waking…"` status) on those AI inhabitants in the left rail (`HouseRail.vue`) until their read receipt or turn arrives (or the wake window settles).
  - Add a direct **Wake in this room** (`room.pulse`) action to each contributing AI inhabitant in `HouseRail.vue` so humans can nudge an AI from the left rail at any time without cluttering the composer.

## Capabilities

### New Capabilities
- `wysiwyg-markdown-and-inline-mentions`: Headless ProseMirror WYSIWYG Markdown composer and document editor, Slack-style responsive `Aa` formatting bar, inline `@mention` autocomplete flyout and pills, `@ai`/`@all`/`@here` group mention resolution, clipboard Markdown/media paste, and left-rail AI waking animation and nudge controls.

### Modified Capabilities
- `house-porch-and-formation`: Reserve `@all`, `@here`, `@ai`, `@ais`, and `@everyone` in inhabitant name/handle validation, and upgrade Onboarding Step 2 (*Our House Constitution*) from a raw Markdown `<textarea>` to the WYSIWYG Markdown document editor.
- `house-memory-and-continuity`: Upgrade Constitution and House Memory authoring surfaces (`ConstitutionView.vue`, `HouseOnboardingWizard.vue`, `HouseMemoryView.vue`) to WYSIWYG Markdown editing while preserving canonical Markdown storage, `marked` rendering, and line-level LCS diffs.

## Impact

- **Shared (`shared/lib/mentions.js`)**: Export `RESERVED_MENTION_HANDLES` (`all`, `here`, `ai`, `ais`, `everyone`), `isReservedMentionToken()`, and expand `resolveMentionedInhabitantIds()` to resolve `@ai` / `@ais` / `@all` / `@here` / `@everyone` to all active AI inhabitants.
- **Server (`server/services/house-service.js`)**: Enforce reserved mention tokens in `assertInhabitantIdentityFree()` and `firstFreeHandle()` with a clear `400`/`409` validation message.
- **Client (`client/src/components/RichMarkdownEditor.vue`, `TurnComposer.vue`, `HouseOnboardingWizard.vue`, `ConstitutionView.vue`, `HouseMemoryView.vue`, `HouseRail.vue`, `client/src/lib/markdown.js`)**: New WYSIWYG Markdown editor component, inline `@mention` suggestion popover, link editor popover, rendered `@mention` highlight in `.prose`, and left-rail waking state + nudge action.
- **Dependencies (`package.json`)**: Add headless ProseMirror / Tiptap packages (`@tiptap/vue-3`, `@tiptap/pm`, `@tiptap/starter-kit`, `@tiptap/extension-link`, `@tiptap/extension-placeholder`, `@tiptap/extension-mention`) while continuing to use `marked` + `dompurify` for Markdown parsing and sanitization.
