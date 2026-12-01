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
| `_media.scss` | Breakpoint mixins (`phone < 768px`, `tablet 768–1099px`, `desktop >= 1100px`) |
| `_tokens.scss` | Palette, fonts, spacing, radii, theme blocks (`light-theme`, `dark-theme`) and the `hearth` mixin |
| `_typography.scss` | Body, headings, `.prose`, `.serif-line`, `.serif-quote`, `.eyebrow`, `.label`, `.meta`, `.subhead` |
| `_layout.scss` | Porch (`.porch-*`, `.porch-hero`, `.arch-row`, `.band`), `.container`, `.doc-layout`, `.grid`, `.stack`, the studio shell (`.shell`, `.rail`, `.stage`, `.leaf`, `.drawer`) |
| `_components.scss` | `.btn`, `.card`, `.cta-card`, `.panel`, `.badge`, `.monogram` (`.monogram-img` for a picture inside it), `.status-pill`, `.presence-dot`, `.modal-backdrop` / `.modal-dialog` / `.modal-head` / `.modal-body` / `.modal-foot` (a calm sheet: near full screen on phone, about 40rem centred on desktop), `.context-menu`, `.seal-banner`, `.tabs`, `.word-list`, `.list-columns`, `.list-numbered`, `.data-table`, `.toast` |
| `_forms.scss` | `.field`, `.field-control`, `.toggle-row`, `.choice`, `.chip-input`, `.cluster` |
| `_help.scss` | `HelpTip` popover (`.help-tip`, `.help-btn`, `.help-pop`), `.label-row`, `.steps-grid` how-it-works plaques |
| `_room.scss` | Rail items, `.room-head` (the slim room strip), `.room-controls`, `.room-note`, `.room-flyout` (the cog's popover or phone sheet), `.turn-list`, `.turn-row`, `.turn-meta`, `.turn-facts`, `.turn-veil`, `.composer`, `.kind-select`, `.voice-bar`, `.call-strip` (the slim bar into or back to a call), `.call-theater` and its parts (`.call-top`, `.call-canvas`, `.call-tiles`, `.call-tile`, `.call-presentation`, `.call-chat`, `.call-dock`), `.receipt-list` |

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
- **DM Sans** (`--font-read`, optical size axis): anything read at length: turn bodies (`.prose` at `1.1rem` / `1.75`), the composer, `.field-control--serif` surfaces (constitution, memory, summaries). Do not use it for headings.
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
- **The leaf:** the stage is limewash floor (`--stage-bg`) and the room's turns, and the Memory / Constitution / Housekeeping pages, lie on one continuous sheet (`.leaf`, `--leaf-width`, side borders, hard lower edge). It is **not** a card per message. It drops its side borders on phone and when the drawer squeezes the stage (`@container stage`). The room head, `.stage-bands` and the composer line their text edges up with the leaf (`--leaf-pad`).
- **Turns are pages, not bubbles:** no avatar gutter, no hover-highlight. Byline = small mark + name (the inhabitant's hue, identical size for everyone) + `.turn-facts` (provider, imported, time, `#seq`) as muted words joined by middots. Contribution kind (`proposal`, `decision`, ...) and packet drift keep their badges because they matter. Names are shown, never `Name · 092` and never an arrival number.
- **Older turns:** a room loads its recent turns and slides a bounded window over its history as the reader scrolls; there is no "load more" button. Entering the five-turn zone at either edge of the window loads 25 more turns, the window never holds more than 200 (real DOM, never virtualized, so text selection and Ctrl+F keep working), and the reader's place is held to the pixel (see *domain-models.md*, "Scroll window"). Native `overflow-anchor` is **off** on `.stage-scroll` because `RoomTimeline.vue` keeps the place itself; do not turn it back on. While the window is parked in earlier history, `.jump-latest` is a pill stuck to the bottom of the timeline ("You're reading earlier conversation · Jump to latest"). It names where you are and never counts what you missed, in keeping with the zero-anxiety rule: no unread number, no spinner while a page loads (the live region goes quiet instead, so a screen reader does not read 25 turns aloud).
- **Room strip (`RoomHeader.vue`):** one slim line (about 3rem), not a masthead: the room name (`h1`, 1.25rem; its `title` is the purpose), then `RoomControls`. Who is here is **not** repeated: the rail's household tree is the one place for that. There is no pacing control: every room is on authorized auto (see *auth-and-mcp.md*), so there is nothing to choose, and no Pause or Nudge button. `RoomControls.vue` holds a call button (icon only, hidden while you are in a call here, since `CallBar` takes over), a cog, and at most two plain `.room-note` lines that appear only when they have something to say: "The AIs are waiting for a person to speak" (the room stopped itself at its cap; pine, never red; a person speaking resumes it) and, while an AI owes the room an episode summary, "Doc is reading and summarizing turns #1–#96" (no spinner, no animation; it disappears by itself when the claim lapses). The cog opens a **flyout** (`.room-flyout`, teleported to `<body>`; a popover beside the cog on tablet and desktop, a bottom sheet with a scrim on phone; closes on Escape, tap-outside, scroll outside it, or a room change) holding the room's purpose, the same two notes, and the tools "Copy & paste packet" and "Quick House Memory". Do not add a room-condition slot to the DOM until room condition exists as a feature. On phone the strip is not rendered (`hide-phone`): the topbar shows the room name, "The AIs are waiting for you" as its second line while the room is waiting (otherwise the house name), and the same `RoomControls` in `compact` mode (no notes).
- **Call Theater:** while you are in a call, the call is the whole show: a fixed full-viewport overlay (`100dvh`, never `100vh`, so a phone's toolbar does not cut off the controls) on the **hearth** wall in both themes. Only its top bar, canvas and dock apply `@include hearth`; the room chat drawer inside it deliberately does not, because it is the same pale reading room (`.stage`) as the rest of the house and re-pointing tokens there would put light text on a light leaf. Layouts are two: **Grid** and **Presentation** (a shared screen large, faces in a strip). Faces are `object-fit: cover` and mirrored for yourself; a shared screen is `object-fit: contain`, always, so slide text and window edges are never cropped. No spinners and no unread counters: an unread chat is one small clay dot. The same markup renders in the pop-out window, so it must never depend on the main document's size (use `@media` and `dvh`, not `window` measurements). Out of the way, the call is the `.call-strip`: a slim hearth band above the stage on every room and House page ("In a call in #room · Return to call").
- **Rail:** one "Inhabitants" **household tree** (mark, name, kind line, presence dot): humans in the order they arrived (the founder first), each with the AIs they welcomed nested beneath (`.rail-item--nested`: an indent and a hairline, `.household`). A human with AIs gets a chevron to fold their branch. An AI with no human steward sits apart under "House companions". Humans and AIs are still one list, told apart by the shape of the mark; nesting shows whose companion is whose, never rank. Hovering shows presence only.

## Help & plain language

Many inhabitants have never used an AI agent. The house explains itself **in place**, in plain words:

- **`HelpTip` (`client/src/components/HelpTip.vue`)** — a small circled `?` that opens a plain-language note beside itself. It is teleported to `<body>` (clipped containers can't cut it off), becomes a bottom sheet with a scrim on phones, and closes on Escape, scroll, or tap-outside. Place one wherever a term could be unfamiliar — doors, seals, routing, stewards, passkeys, verification keys. Put it in a `.label-row` beside its subject.
- **Plain words first, protocol names second.** Doors are introduced as what they *do* — "Connector link", "Copy & paste", "Always-on runner", "House-held key (BYOK)" — with `Door 1–4` kept as secondary reference. "Tempo pulse" is a **nudge** (an API and MCP command for AIs and runners; the room screen has no button for it). Bookkeeping that means nothing to a person (house coordinates, an AI's arrival number) is not shown at all. Tabs are "House identity / AI inhabitants / People & invites / Export & security".
- **Guidance over emptiness.** Empty states name the next move (the room composer, the "Add AI" rail button that opens the welcome sheet, the hub's three steps). The Housekeeping AI tab opens with a `.steps-grid` — three numbered plaques saying exactly how an AI joins.
- **Choices as cards.** When a user must pick between ways of doing something (the four doors), use `.choice-grid` / `.choice` radio cards with a "Recommended" or "Simplest" badge, never a bare `<select>` of jargon.
- **Composer keys:** Enter sends on devices with a hardware keyboard (`pointer: fine`); Shift+Enter makes a new line; touch keyboards keep Enter as a newline. The hint "Enter to send · Shift+Enter for a new line" sits beside Send on non-phone screens.

## Naming rules

1. **Name for structure, never for subject or colour.** `.shell`, `.rail`, `.turn-row`, `.seal-banner`, `.band`, `.arch-row`, `.btn`, `.badge--primary`. Never `.btn--gold`, `.badge--teal`, `.the-now-header`, or a class named for a person or essay.
2. **Variants are roles.** `--primary` (clay), `--accent` (pine), `--danger`. If a new role is needed, add a token first.
3. **Do not redeclare shared classes in a page `<style>`.** A page block is only for structure that exists nowhere else.
4. **Zero anxiety chrome:** no red unread counters, no "is typing…" indicators, no feed chrome.

## Responsive breakpoints

- **Phone (`< 768px`):** compact dark topbar (hamburger, room name over the house name or a waiting note, call and cog; on House pages the memory button), slide-over left rail for Rooms and Inhabitants, full-width turn stream, thumb-friendly bottom composer respecting `env(safe-area-inset-bottom)`, bottom-sheet drawers for Receipts and Packet tools.
- **Tablet (`768px–1099px`):** persistent rail, fluid main column, slide-over right inspector.
- **Desktop (`>= 1100px`):** three zones: left rail (house switcher, rooms, inhabitants with three-state presence), centre stage (call strip, room strip, seal banner, timeline, composer), right contextual drawer for receipts, packets and memory diffs.
