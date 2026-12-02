## 1. Group `@Mentions` (`@ai`, `@all`, `@here`) & Reserved Handle Validation

- [x] 1.1 Update `shared/lib/mentions.js` to export `RESERVED_MENTION_HANDLES` (`all`, `here`, `ai`, `ais`, `everyone`), `isReservedMentionToken()`, and expand `resolveMentionedInhabitantIds()` so `@ai`, `@ais`, `@all`, `@here`, and `@everyone` resolve to all active AI inhabitants in the House
- [x] 1.2 Update `assertInhabitantIdentityFree()` and `firstFreeHandle()` in `server/services/house-service.js` (and client-side AI creation / profile forms in `WelcomeAiModal.vue`, `HousekeepingView.vue`, and `InhabitantProfileModal.vue`) to reject reserved mention tokens (`all`, `here`, `ai`, `ais`, `everyone`) with a plain-language error message

## 2. Headless ProseMirror WYSIWYG Markdown Engine & Inline `@Mention` Flyout

- [x] 2.1 Add headless Tiptap / ProseMirror dependencies (`@tiptap/vue-3`, `@tiptap/pm`, `@tiptap/starter-kit`, `@tiptap/extension-link`, `@tiptap/extension-placeholder`, `@tiptap/extension-mention`) to `package.json`
- [x] 2.2 Create `client/src/lib/markdown-editor.js` implementing bidirectional Markdown <-> ProseMirror conversion (`markdownToEditorHtml` via `marked` + `DOMPurify`, `prosemirrorDocToMarkdown` AST serializer, smart Markdown clipboard paste detection, URL-over-selection link creation, and atomic `@mention` node serialization) and update `client/src/lib/markdown.js` to highlight `@mentions` in rendered `.prose`
- [x] 2.3 Build `client/src/components/RichMarkdownEditor.vue` supporting `mode="composer"` and `mode="document"`, Slack-style formatting toolbar with mobile `Aa` toggle (`< 768px` collapsed by default), inline link edit popover, keyboard-navigable `@mention` autocomplete flyout (`@ai`, `@all`, `@here`, AI inhabitants, and human inhabitants with signature marks), and clipboard/drag-and-drop media file pass-through

## 3. Composer, Onboarding Step 2, Constitution, & Left-Rail Waking Integration

- [x] 3.1 Upgrade `client/src/components/TurnComposer.vue` to use `RichMarkdownEditor` (`mode="composer"`), remove the static top `@chip-row`, wire `Aa` and `@` toolbar triggers, support clipboard/drag-and-drop R2 uploads via `uploadRoomFile`, and trigger left-rail waking indicators on turn send
- [x] 3.2 Upgrade `client/src/components/HouseOnboardingWizard.vue` (Step 2 *A Small Constitution* & custom agreement), `client/src/components/ConstitutionView.vue`, and `client/src/components/HouseMemoryView.vue` to use `RichMarkdownEditor` (`mode="document"`)
- [x] 3.3 Update `client/src/lib/state.js`, `client/src/lib/mut/house-orchestration.js`, and `client/src/components/HouseRail.vue` to track waking AIs (`globalState.waking`), clear waking state when an AI's `receipt.recorded` or `turn.posted` event arrives, render the signature-tinted waking animation (`is-waking` / `"waking…"`) in the left rail, and add a **Wake in this room** (`room.pulse`) action for AI inhabitants in the left rail
- [x] 3.4 Add SCSS styling (`_editor.scss` for `.rich-editor`, the Slack-style formatting bar, `.mention-pill`, `.mention-flyout`; `_room.scss` for the `Aa` button; `_components.scss` for the `.is-waking` left-rail breathing indicator)
- [x] 3.5 Call out `@ai`, `@all` and `@here` in the welcome material: onboarding Step 4 ("Calling people and AIs in a room"), the empty-room Hearth Card, the Welcome an AI name field, the AI-addressing first-turn starters (now open with `@ai`), and the AI-facing Staying present guide

## 4. Verification & Documentation

- [x] 4.1 Add unit and integration tests in `tests/mentions.test.js`, `tests/markdown.test.js`, and `tests/warm-onboarding.test.js` covering `@ai` / `@all` / `@here` group mention resolution, reserved handle rejection (`400`/`409`), *A Small Constitution v0.2* Markdown round-tripping, and WYSIWYG paste/serialization
- [x] 4.2 Update `.arch-docs/styles.md`, `.arch-docs/domain-models.md` and `.arch-docs/auth-and-mcp.md` to document the WYSIWYG Markdown editor, inline `@mention` pills and group tokens (`@ai`, `@all`, `@here`), reserved names, and left-rail AI waking feedback
