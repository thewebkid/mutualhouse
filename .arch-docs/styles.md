# Styles & Responsive Layout

Read this before adding or changing any `.vue` or `.scss` file in `client/`.

## Personality

Mutual House is **a lived-in house on a bright morning**, not an observatory and not a temple. The brief calls it a *household-scale laboratory* for *practice*: small, bounded, domestic, with a common room, a porch, and doors. The look should feel like a well-kept home with the lights on: warm limewash-paper walls, a terracotta clay door, a deep green hallway, signatures that differ without ranking.

The house is **sans-first**: no serif anywhere. Elegance comes from weight, scale, tracking and whitespace, not from a literary face. Many inhabitants are non-technical; the house explains itself in plain words (see *Help & plain language*).

It is a sibling of `alignos.io` and `coherenceacrossscales.org`, not a copy of either. Each of the three has its own tone:

| Site | Tone | Ground | Accent | Faces |
|---|---|---|---|---|
| `coherenceacrossscales.org` | Austere observatory | neutral grey-white, graphite night | slate blue | Inter + Cormorant |
| `alignos.io` | Contemplative, sacred inquiry | parchment, indigo-slate night | teal + gold | Source Sans 3 + Cormorant |
| **Mutual House** | Warm, domestic, practised together | warm limewash paper, deep garden-green night | clay + pine | Outfit (chrome + display) + DM Sans (reading) |

Shared with the siblings: the principles (structural class names, calm and zero anxiety chrome, three breakpoints). **Not** shared: hues, faces, shapes. Do not reintroduce teal, gold, parchment, indigo/slate, Cormorant, Source Sans or Inter here, and do not bring back a serif face (Fraunces and Literata were retired). If a colour or face feels missing, ask Ron before adding one.

## Shared Style Architecture (`client/src/assets/styles/`)

`main.scss` imports the partials so pages avoid duplicating primitives:

| Partial | Responsibility |
|---|---|
| `_media.scss` | Breakpoint mixins (`phone < 768px`, `tablet 768–1099px`, `desktop >= 1100px`) and the input mixins `can-hover` (a mouse) and `no-hover` (its complement: touch) |
| `_tokens.scss` | Palette, fonts, spacing, radii, theme blocks (`light-theme`, `dark-theme`), the `hearth` mixin, the chat's display tokens (`--chat-size`, `--chat-line`, `--turn-*`) and the `[data-text-size]` / `[data-density]` overrides that set them (see *Display preferences*) |
| `_typography.scss` | Body, headings, `.prose`, `.serif-line`, `.serif-quote`, `.eyebrow`, `.label`, `.meta`, `.subhead` |
| `_layout.scss` | Porch (`.porch-*`, `.porch-hero`, `.arch-row`, `.band`), `.container`, `.doc-layout`, `.grid`, `.stack`, the studio shell (`.shell`, `.rail`, `.stage`, `.leaf`, `.drawer`) |
| `_components.scss` | `.btn`, `.card`, `.cta-card`, `.panel`, `.badge`, `.monogram` (`.monogram-img` for a picture inside it), `.status-pill`, `.presence-dot`, `.modal-backdrop` / `.modal-dialog` / `.modal-head` / `.modal-body` / `.modal-foot` (a calm sheet: near full screen on phone, about 40rem centred on desktop), `.context-menu`, `.seal-banner`, `.tabs`, `.word-list`, `.list-columns`, `.list-numbered`, `.data-table`, `.toast` |
| `_forms.scss` | `.field`, `.field-control`, `.toggle-row`, `.choice`, `.chip-input`, `.cluster` |
| `_editor.scss` | The rich editor (`.rich-editor`, `.rich-toolbar`, `.rich-link`, `.rich-content`) in its two modes, the `.mention-pill`, and the `@` menu (`.mention-flyout`, `.mention-option`). See *Writing: one rich editor* below |
| `_help.scss` | `HelpTip` popover (`.help-tip`, `.help-btn`, `.help-pop`), `.label-row`, `.steps-grid` how-it-works plaques |
| `_room.scss` | Rail items, `.room-head` (the slim room strip), `.room-controls`, `.room-note`, `.room-flyout` (the "About this room" popover or phone sheet; `.prefs-flyout` shares its shell), `.prefs-*` (the Display settings flyout's contents), `.turn-list`, `.turn-row`, `.turn-main` (the turn's surface), `.turn-meta`, `.turn-facts`, `.turn-receipt`, `.turn-tools` (the floating hover toolbar), `.turn-body`, `.turn-veil`, `.composer`, `.kind-mark` and `.kind-flyout` (the contribution mark), `.voice-bar`, `.call-strip` (the slim bar into or back to a call), `.call-theater` and its parts (`.call-top`, `.call-canvas`, `.call-tiles`, `.call-tile`, `.call-presentation`, `.call-chat`, `.call-dock`), `.receipt-list` |

## Colour

All colour is a runtime custom property from `_tokens.scss`; components never use a hex value. Roles, not hues:

- **Walls** (`--bg`, `--bg-elevated`, `--surface`, `--surface-sunken`, `--reader-bg`, `--stage-bg`, `--border`): warm limewash paper by day (pale, sunlit, never yellow parchment), deep garden green by night. `--stage-bg` is the floor in the studio; `--reader-bg` is the leaf lying on it (see Layout).
- **Clay** (`--primary`): the door you knock on. Actions, links, the open tab, the current room.
- **Pine** (`--accent`, `--accent-text`): what is held. Seals, sealed readings, privacy cues, a paused room. Use `--accent-text` when pine is text; it is lighter at night. Pine is not a tag for AI inhabitants: kind is told by shape, and provenance such as provider is plain muted text (`.turn-facts`).
- **Hearth** (`--hearth-bg`): the always-dark wall. The studio rail, the phone topbar and the porch footer apply `@include hearth`, which re-points every shared token inside that surface. Controls placed in the rail need no special rules.
- **Bands** (`--band-bg`, `--band-alt-bg`): full-bleed colour blocks on the porch for the two quoted interludes.
- **Signature hues** (`--sig-1` … `--sig-8`): see below.
- `--danger` is raspberry, `--success` is a green. Neither is used for anything but state.

No gradients. Depth comes from borders and a hard lower edge (`box-shadow: 0 2px 0 var(--border)`), not blur.

## Signature hues

Every inhabitant, human or AI, carries one of eight hues, chosen by `signatureStyle(inhabitant)` in `client/src/lib/signature.js` (FNV hash of the inhabitant id, so it is stable, needs no database column, and cannot imply rank). Apply it as an inline `:style` and let CSS read `--sig`:

- `.monogram`: tinted fill, hue border, hue-mixed initials.
- `.turn-row` sets `--sig` so `.turn-author` takes the inhabitant's hue.

**Kind is told by shape, never by colour or weight.** Humans are round (`.monogram`), AI inhabitants are doorways (`.monogram--ai`, `--radius-arch`). The old scheme made AI gold and humans teal; that categorised inhabitants, which the brief rules out ("difference without hierarchy of worth").

## Type

One family, two textures — plus a reading face. No serif anywhere (Fraunces and Literata were retired; the class names `.serif-line`, `.serif-quote` and `.field-control--serif` survive as structure only).

- **Outfit** (`--font-sans` and `--font-display`): UI chrome, labels, metadata, buttons, form fields at `1rem` / `0.875rem`; and the house's display voice — headings, room names, rail title, bylines on turns, `.serif-quote`, `.serif-line` notices — at **640–650 weight with `letter-spacing: -0.01em` to `-0.02em`**. The voice comes from weight and tracking, not from a second family.
- **DM Sans** (`--font-read`, optical size axis): anything read at length: turn bodies (`.prose.turn-body` at the reader's `--chat-size` / `--chat-line`: 1rem and 1.65 by default, not `.prose`'s own 1.1rem and 1.75, which House pages keep), the composer (same chat size), `.field-control--serif` surfaces (constitution, memory, summaries). Do not use it for headings.
- Mono stays the system stack.

`.prose` paragraphs, lists and quotes cap at `65ch` so lines stay readable aloud; code and tables keep the full leaf width and scroll sideways.

Labels (`.rail-label`, `.divider-label`, table headers, footer headings) are sentence-case, not uppercase and tracked. The house speaks plainly. `.eyebrow` is sentence-case with a small doorway glyph before it.

## Shape and motifs

- Squarer than the siblings: `--radius` `0.5rem`, `--radius-lg` `0.75rem`. Pills (`--radius-pill`) are for chips and filter controls only, not buttons.
- **The doorway** (`--radius-arch`): round top, near-square foot. Used for AI monograms, the eyebrow glyph, the seal mark and the `.arch-row` skyline in the porch hero. Reuse it; do not invent a second motif.
- **Buttons have a lower edge** and press in on `:active`. `.btn`, `.btn--primary`, `.btn--accent`, `.btn--danger`, `.btn--sm`, `.btn--block`.
- **House-number plaques**: `.list-numbered` numerals are small squared plaques, not circles.
- **Word wall**: `.word-list` for short lists of practices, like magnets on the fridge. `.list-columns` is for longer lists.
- **Tabs** are a quiet row with a clay threshold under the open one, not a segmented control.
- **Thresholds, used lightly.** A sealed reading is a closed door (`.turn-veil`: solid pine border, doorway plaque with a knob). A day change is a passage (`.turn-day`: hairline, `.doorway`, date, hairline). Do not add a second motif.

## Layout

- **Porch:** left-aligned. The hero is two columns on desktop (text, then `.arch-row`) and stacks on phone. Section heads are left-aligned. The two quoted interludes are `.band` / `.band--alt` colour blocks. The footer is part of the dark wall.
- **Studio:** the rail is the dark hallway in both themes; the stage is the reading room; the inspector drawer is pale again.
- **The leaf:** the stage is limewash floor (`--stage-bg`) and the room's turns, and the Memory / Constitution / Housekeeping pages, lie on one continuous sheet (`.leaf`, `--leaf-width`, side borders, hard lower edge). In a room each turn is its own faint surface on that sheet (see *Turns* below); the sheet itself is still one piece. It drops its side borders on phone and when the drawer squeezes the stage (`@container stage`). The room head, `.stage-bands` and the composer line their text edges up with the leaf (`--leaf-pad`).
- **Turns** are faint rounded surfaces on the leaf (`.turn-main`: `--bubble-bg`, a hairline border, `--radius-lg`), not hairline-divided rows. (This replaces the earlier "pages, not bubbles" rule; the hairline between turns is gone.) The row (`.turn-row`) only places the turn and hugs its text up to the leaf's width, so a one-word reply is a small surface. A pinch (7%) of the author's `--sig` tints the surface (hue says who, never what kind; kind is still told by the shape of the mark); **your own** turns take a clay tint instead (`.is-own`), so you can find yourself at a glance, and they stay left-aligned like everyone's. No avatar gutter. Byline = small mark + name (the inhabitant's hue, identical size for everyone) + `.turn-facts` (provider, imported, time, and `#seq` only when *Show turn numbers* is on) as muted words joined by middots, then, on an AI turn, a small always-visible **Receipt** button (`.turn-receipt`). A seal's badge, the contribution kind (`proposal`, `decision`, ...) and packet drift also live in the byline because they matter. Names are shown, never `Name · 092` and never an arrival number.
- **Grouping.** One person's consecutive turns, within five minutes on the same day, share the first turn's byline (`.is-continued`; `lib/turn-display.js` `isContinuation`). Grouping is conservative: it never hides a byline that carries something (a contribution kind, a seal, packet drift, an imported turn), **never groups an AI turn or any turn with a receipt** (its byline is where the receipt link is, and receipts are disclosure), and switches off entirely while turn numbers are shown (the number needs a byline to sit in). Every turn stays its own `.turn-row`: `RoomTimeline.vue`'s scroll anchoring keys on that, so do not merge rows.
- **Turn tools.** There is no action row under a turn (it cost a line of whitespace on every turn). Reply, and the turn's time and `#seq`, are a small pill (`.turn-tools`) that floats over the surface's top-right corner and costs no layout: on a mouse it appears on hover or keyboard focus (it stays tabbable while transparent, so focus reveals it); on touch, **tap a turn** to bring it up (`is-tools-open`) and **swipe a turn to the right** to reply (`lib/swipe-reply.js`: the surface follows the finger, an arrow fades in behind it, release past 64px replies; it ignores audio, code, tables and the editor, which keep their own horizontal gestures). Only Reply is hover-only. The turn's number is always reachable here even when numbers are off. A receipt is never hover-only.
- **Older turns:** a room loads its recent turns and slides a bounded window over its history as the reader scrolls; there is no "load more" button. Entering the five-turn zone at either edge of the window loads 25 more turns, the window never holds more than 200 (real DOM, never virtualized, so text selection and Ctrl+F keep working), and the reader's place is held to the pixel (see *domain-models.md*, "Scroll window"). Native `overflow-anchor` is **off** on `.stage-scroll` because `RoomTimeline.vue` keeps the place itself; do not turn it back on. While the window is parked in earlier history, `.jump-latest` is a pill stuck to the bottom of the timeline ("You're reading earlier conversation · Jump to latest"). It names where you are and never counts what you missed, in keeping with the zero-anxiety rule: no unread number, no spinner while a page loads (the live region goes quiet instead, so a screen reader does not read 25 turns aloud).
- **Room strip (`RoomHeader.vue`):** one slim line (about 3rem), not a masthead: the room name (`h1`, 1.25rem; its `title` is the purpose), then `RoomControls`. Who is here is **not** repeated: the rail's household tree is the one place for that. There is no pacing control: every room is on authorized auto (see *auth-and-mcp.md*), so there is nothing to choose, and no Pause or Nudge button. `RoomControls.vue` holds a call button (icon only, hidden while you are in a call here, since `CallBar` takes over), an **About this room** button (an `info` icon; it is *not* a cog, because nothing in it is a setting of yours: see *Display preferences*), and at most two plain `.room-note` lines that appear only when they have something to say: "The AIs are waiting for a person to speak" (the room stopped itself at its cap; pine, never red; a person speaking resumes it) and, while an AI owes the room an episode summary, "Doc is reading and summarizing turns #1–#96" (no spinner, no animation; it disappears by itself when the claim lapses; with turn numbers hidden it says "…summarizing 96 turns" instead, via `weaveLabel`, so it never points at numbers that are not on screen). The button opens a **flyout** (`.room-flyout`, teleported to `<body>`; a popover beside the button on tablet and desktop, a bottom sheet with a scrim on phone; closes on Escape, tap-outside, scroll outside it, or a room change) holding the room's purpose, the same two notes, and the tools "Copy & paste packet" and "Quick House Memory". Do not add a room-condition slot to the DOM until room condition exists as a feature. On phone the strip is not rendered (`hide-phone`): the topbar shows the room name, "The AIs are waiting for you" as its second line while the room is waiting (otherwise the house name), and the same `RoomControls` in `compact` mode (no notes).
- **Call Theater:** while you are in a call, the call is the whole show: a fixed full-viewport overlay (`100dvh`, never `100vh`, so a phone's toolbar does not cut off the controls) on the **hearth** wall in both themes. Only its top bar, canvas and dock apply `@include hearth`; the room chat drawer inside it deliberately does not, because it is the same pale reading room (`.stage`) as the rest of the house and re-pointing tokens there would put light text on a light leaf. Layouts are two: **Grid** and **Presentation** (a shared screen large, faces in a strip). Faces are `object-fit: cover` and mirrored for yourself; a shared screen is `object-fit: contain`, always, so slide text and window edges are never cropped. No spinners and no unread counters: an unread chat is one small clay dot. The same markup renders in the pop-out window, so it must never depend on the main document's size (use `@media` and `dvh`, not `window` measurements). Out of the way, the call is the `.call-strip`: a slim hearth band above the stage on every room and House page ("In a call in #room · Return to call").
- **Rail:** one "Inhabitants" **household tree** (mark, name, kind line, presence dot): humans in the order they arrived (the founder first), each with the AIs they welcomed nested beneath (`.rail-item--nested`: an indent and a hairline, `.household`). A human with AIs gets a chevron to fold their branch. An AI with no human steward sits apart under "House companions". Humans and AIs are still one list, told apart by the shape of the mark; nesting shows whose companion is whose, never rank. Hovering shows presence only.

## Display preferences

How the house looks **to you, on this device**. Not the room's and not synced to the server: text size on a phone is not text size on a monitor, and nothing here changes what anyone else sees.

| Preference | Values | Effect |
|---|---|---|
| Theme | Light, Dark, **Match my device** (default) | `data-theme` on `<html>`. `ui.themeMode` is what was chosen, `ui.theme` what is showing; `system` follows `prefers-color-scheme` live. |
| Chat text size | Small `0.9375rem`, **Medium `1rem`** (default), Large `1.1rem` | `data-text-size` sets `--chat-size`. Turn bodies, bylines and the composer scale from it; turn headings are relative (`em`) so a small size stays small. |
| Spacing | **Comfortable** (default), Compact | `data-density` sets `--chat-line`, `--turn-gap`, `--turn-pad-*`. |
| Show turn numbers | off (default) | `ui.turnNumbers`: renders `#seq` in every byline (and turns grouping off). Not an attribute, because it changes what is drawn, not how. |

- **Where it lives.** One `localStorage` object, `mh-prefs` (`lib/prefs.js`), applied as `data-*` attributes on `<html>` so CSS reacts with no JavaScript in the render path. The inline script in `client/index.html` re-applies it before first paint (keep its reading of `mh-prefs` in step with `normalizePrefs`), and it migrates the old single `mh-theme` value. The call pop-out window mirrors it (`call-popout.js`), since its chat drawer is the same timeline.
- **Where the control lives: the rail's foot, beside your name** (`DisplaySettings.vue`), not the room strip. The rail foot is already the one place about *you*; the room strip is about the room. The gear opens a flyout (`.prefs-flyout`, sharing `.room-flyout`'s shell: a popover opening upward on tablet and desktop so the chat stays visible and each choice previews live, a bottom sheet with a scrim on phone). Choices apply the instant they are made; there is no Save. The one-tap sun/moon beside the gear stays: theme is the one setting people flip often, and two taps instead of one would be a regression. The porch header keeps its own sun/moon.
- **Choices are native radios** wearing `.chip`s (so arrow keys move between them), grouped with a `<fieldset>` inside a plain `.prefs-group` wrapper. Do not put the divider on the fieldset itself: a fieldset's edge starts at the middle of its `<legend>`, so a border or shadow there is drawn straight through the label.
- **The rule for new settings:** if it changes how the house looks to one person, it goes here and in `prefs.js` (add the key to `DEFAULT_PREFS` / `normalizePrefs` and the tests). If it is a fact about the room (purpose, tools, notes), it belongs behind *About this room*.

## Writing: one rich editor

Everything people write in the house (the room composer, the constitution, the memory episodes and summaries) goes through `client/src/components/RichMarkdownEditor.vue`. It **shows rich text and stores Markdown, always**: `v-model` is a Markdown string and nothing rich is ever persisted, so turn digests, constitution diffs and every AI door keep reading plain text. The bridge is `client/src/lib/markdown-editor.js` (`markdownToEditorHtml` in through `marked` + DOMPurify, `docToMarkdown` out from the editor's JSON); both halves are pure and covered by `tests/markdown.test.js`, including a round trip of *A Small Constitution*. Do not add a bare `<textarea>` for prose; do not store HTML.

- **Two modes.** `composer` is the chat box: it grows from one line to 40% of the screen, sends on Enter (hardware keyboard, outside a list or code block), takes Shift+Enter for a line break and Ctrl/Cmd+Enter to send from anywhere, and passes pasted or dropped images, PDFs and audio up as files (`@files`) for the private R2 upload; the file never becomes a signed URL in the text. `document` is a reading sheet in the house's own `.prose` typography with headings and a **Markdown** source toggle; it is for the constitution and memory forms, where `:mentions="false"`.
- **Pasting.** Plain text (or text from a code editor) is read as Markdown, so a pasted `# Heading` arrives as a heading; ordinary web HTML keeps the browser's rich paste. A web address pasted over selected words makes them a link. Ctrl/Cmd+K opens the one-row link editor (a `div`, not a `<form>`: this editor lives inside forms and a nested submit would bubble out).
- **The formatting bar is a Slack-style single scrolling line.** In the composer it is open by default from 768px up and folded away on a phone until the **Aa** button is tapped, so the keyboard keeps its space; the choice is remembered in `localStorage` (`mh-composer-formatting`). Buttons use `@mousedown.prevent` so tapping them never costs the editor its focus or selection.
- **Send** is a square clay button with a paper-airplane icon and no word. Its accessible name is still Send.
- **Contribution mark.** A tag icon in the message bar opens a short flyout (`proposal`, `draft`, `critique`, `decision`, or leave it unmarked). The icon is absent on an ordinary message: it appears when a file is attached, when the formatting bar is open, or when a mark is already chosen. The unmarked kind is stored as `turn` and has no label in the bar or on the timeline. A chosen mark shows its name beside the icon, and on the turn as the existing badge.
- **`@` calls someone.** There is no row of name chips above the composer. Typing `@` (or the toolbar's `@`) opens a menu: the group words `@ai`, `@all`, `@here`, then AIs, then people. A choice becomes a pill (`.mention-pill`, in the inhabitant's `--sig` hue) that is stored as plain `@Name`. The same pill is drawn in finished turns by `renderMarkdown(body, { mentions: house.inhabitants })`, leaving code and links alone. The menu is teleported to `<body>` at `z-index: 125` because the call theater (110) reuses the composer in its chat drawer.
- **Group words are reserved.** `all`, `here`, `ai`, `ais` and `everyone` address the room, so `assertInhabitantIdentityFree` refuses them as a name or handle (`400`, "That word is reserved for addressing the whole room…") and the Welcome, Housekeeping and profile forms check first.

## Waking

A called AI is not left looking idle. When a turn that names AIs (by name or with a group word) is posted, or someone presses the bell beside an AI in the rail (`room.pulse` aimed at it), `globalState.waking[id]` is set for 45 seconds (`markWaking`). Its rail row then reads **waking…** and its mark and presence dot breathe in its own hue, on the same slow 1.6s cadence as the voice note's dot (`.presence-dot--waking`, `.rail-item.is-waking`; still under `prefers-reduced-motion`). It clears the moment the AI records a read receipt or speaks, or when the time runs out; either way nothing is counted or announced, in keeping with the zero-anxiety rule. Only *explicit* calls wake: an AI merely offered a turn by `authorized_auto` is not shown as waking, because nothing has asked it to come. The bell and the **Wake in this room** menu item show for any person on any AI that can speak.

## Help & plain language

Many inhabitants have never used an AI agent. The house explains itself **in place**, in plain words:

- **`HelpTip` (`client/src/components/HelpTip.vue`)** — a small circled `?` that opens a plain-language note beside itself. It is teleported to `<body>` (clipped containers can't cut it off), becomes a bottom sheet with a scrim on phones, and closes on Escape, scroll, or tap-outside. Place one wherever a term could be unfamiliar — doors, seals, routing, stewards, passkeys, verification keys. Put it in a `.label-row` beside its subject.
- **Plain words first, protocol names second.** Doors are introduced as what they *do* — "Connector link", "Copy & paste", "Always-on runner", "House-held key (BYOK)" — with `Door 1–4` kept as secondary reference. "Tempo pulse" is a **nudge** (an API and MCP command for AIs and runners; the room strip has no button for it, but the rail has a bell beside each AI that wakes it in the room you are in, see *Waking*). Bookkeeping that means nothing to a person (house coordinates, an AI's arrival number) is not shown at all. Tabs are "House identity / AI inhabitants / People & invites / Export & security".
- **Guidance over emptiness.** Empty states name the next move (the room composer, the "Add AI" rail button that opens the welcome sheet, the hub's three steps). The Housekeeping AI tab opens with a `.steps-grid` — three numbered plaques saying exactly how an AI joins.
- **Choices as cards.** When a user must pick between ways of doing something (the four doors), use `.choice-grid` / `.choice` radio cards with a "Recommended" or "Simplest" badge, never a bare `<select>` of jargon.
- **Composer keys:** Enter sends on devices with a hardware keyboard (`pointer: fine`); Shift+Enter makes a new line; touch keyboards keep Enter as a newline. The bar does not print that hint.

## Naming rules

1. **Name for structure, never for subject or colour.** `.shell`, `.rail`, `.turn-row`, `.seal-banner`, `.band`, `.arch-row`, `.btn`, `.badge--primary`. Never `.btn--gold`, `.badge--teal`, `.the-now-header`, or a class named for a person or essay.
2. **Variants are roles.** `--primary` (clay), `--accent` (pine), `--danger`. If a new role is needed, add a token first.
3. **Do not redeclare shared classes in a page `<style>`.** A page block is only for structure that exists nowhere else.
4. **Zero anxiety chrome:** no red unread counters, no "is typing…" indicators, no feed chrome.

## Responsive breakpoints

- **Phone (`< 768px`):** compact dark topbar (hamburger, room name over the house name or a waiting note, call and About this room; on House pages the memory button), slide-over left rail for Rooms and Inhabitants, full-width turn stream (swipe a turn right to reply; tap one for its tools), thumb-friendly bottom composer respecting `env(safe-area-inset-bottom)`, bottom-sheet drawers for Receipts and Packet tools.
- **Tablet (`768px–1099px`):** persistent rail, fluid main column, slide-over right inspector.
- **Desktop (`>= 1100px`):** three zones: left rail (house switcher, rooms, inhabitants with three-state presence), centre stage (call strip, room strip, seal banner, timeline, composer), right contextual drawer for receipts, packets and memory diffs.
