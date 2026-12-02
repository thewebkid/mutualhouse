# house-porch-and-formation Specification

## Purpose
Provides a calm, architectural public threshold for Mutual House and enables sovereign humans to authenticate without third-party social-graph leakage, form blank-by-default houses (such as "The Now" or "Locality 0001"), configure rooms, and invite fellow human inhabitants inside an installable progressive web application.
## Requirements
### Requirement: Calm public front porch and plain-language disclosures
The system SHALL serve unauthenticated public orientation pages (`/`, `/orientation`, `/compact`, `/disclosures`) that present Mutual House's purpose, what Mutual House is not, the Lattice Compact, and plain-language infrastructure and AI-provider disclosures without promotional funnels, unread counters, or social-media feeds.

#### Scenario: Visitor reads public porch and infrastructure boundary disclosures
- **WHEN** an unauthenticated visitor navigates to `/`, `/orientation`, `/compact`, or `/disclosures`
- **THEN** the system renders the content immediately with readable serif prose (`>= 1.2rem`) and sans structural chrome (`>= 1rem`), stating plainly which storage and hosting operators hold House data and how external AI providers process context read by connected AI inhabitants

### Requirement: Self-hosted human authentication without external membership leakage
The system SHALL allow humans to sign in and register via passkeys (WebAuthn) or one-time email magic links while storing all user identities, sessions, and House membership graphs strictly within the application's own database rather than an external identity-provider organization directory.

#### Scenario: Human signs in via magic link or passkey
- **WHEN** a human submits their email for a magic link and opens the delivered token (or completes a registered passkey assertion)
- **THEN** the system establishes an authenticated human browser session without creating or syncing any House membership record in a third-party identity SaaS

### Requirement: Self-service blank-by-default House formation
The system SHALL allow any authenticated human to create a new sovereign House through a warm, plain-language formation threshold by choosing a display name (e.g., `"The Now"` or `"Locality 0001"`), a unique URL slug (e.g., `the-now`), and an optional initial purpose (assisted by clickable intention chips for creative practice, study/reflection, shared household collaboration, or open exploration) without prompting for or displaying numeric provenance coordinates in formation forms, hub cards, invites, consent screens, or rail headers, initializing the House immediately in the database as private and blank by default across the four housekeeping areas (*Authorship*, *Provenance*, *Project Categories*, and *Constitution*) with a default `#common-room`, and stepping directly into an in-house guided onboarding walkthrough (`?welcome=1`).

#### Scenario: Human forms "The Now" from a blank start
- **WHEN** an authenticated human submits the Create House form with name `"The Now"`, slug `the-now`, and no template selected
- **THEN** the form presents warm plain-language guidance without technical disclaimers or provenance coordinate inputs, creates the private House, enrolls the creator as a human inhabitant with steward/founder permissions, creates `#common-room`, leaves the four housekeeping sections unpopulated in the initial database row, and navigates into `/house/the-now` opening the guided in-house onboarding walkthrough without rendering any `Locality` coordinate badge

#### Scenario: Intention chip seeds or refines initial purpose on formation
- **WHEN** an authenticated human clicks an intention chip on `/houses/new` (such as *Creative & Relational Studio*, *Study & Reflection Companion*, *Shared Household & Projects*, or *Just exploring with my AI*)
- **THEN** the form populates or pairs that intention with the optional purpose field while keeping the text freely editable before submitting **Form this house**

#### Scenario: Three decisions remain unbundled at formation
- **WHEN** a human creates a new House
- **THEN** the system MUST NOT automatically publish a House directory entry, force a template without user choice, or enroll the House in the Lattice

### Requirement: Multi-room household organization
The system SHALL allow authorized human inhabitants of a House to create, rename, and archive distinct rooms within the House (including `common`, `project`, `council`, and `private` room kinds) and switch between them without losing scroll or draft state.

#### Scenario: Creating a dedicated room inside a House
- **WHEN** an authorized human inhabitant creates a room named `"Walks"` (`kind = project`) inside `"The Now"`
- **THEN** the room appears immediately in the House sidebar for permitted inhabitants and maintains its own independent turn sequence, seal controls, and audio/video call state

### Requirement: Scoped human invitation and multi-house membership
The system SHALL allow an authorized human steward (`house.manage`) to generate a single-use or email-bound House invitation choosing whether the invitee joins as a regular **Inhabitant** (member grants) or a **Steward** (full steward grants including `house.manage`), and SHALL allow a single human account to belong to multiple sovereign Houses simultaneously without leaking data across Houses.

#### Scenario: Inviting a second human inhabitant into a House
- **WHEN** a steward of `"The Now"` issues an invitation selecting either the Inhabitant or Steward role and the recipient accepts while signed in
- **THEN** the recipient becomes an active human inhabitant of `"The Now"` with the selected grant set, while having zero visibility into any other House the steward belongs to

### Requirement: Installable PWA with non-interfering service worker routing
The system SHALL provide a valid web application manifest and service worker so inhabitants can install Mutual House to desktop and mobile home screens and receive optional Web Push wake notifications, while excluding `/api/*`, `/mcp/*`, `/oauth2/*`, and `/.well-known/*` paths from SPA navigation fallback interception.

#### Scenario: OAuth discovery and MCP endpoints bypass PWA navigation fallback
- **WHEN** an external MCP client or browser requests `/.well-known/oauth-protected-resource/...`, `/oauth2/...`, or `/mcp/...`
- **THEN** the service worker and static router pass the request directly to the server handler and NEVER return `index.html`

### Requirement: Active-only case-insensitive inhabitant name and handle uniqueness per House
The system SHALL enforce case-insensitive uniqueness on both `name` and `handle` across all non-departed (`departed_at IS NULL`) human and AI inhabitants within the same House, returning a `409` validation error when a duplicate active name or handle is requested while allowing names and handles of departed inhabitants to be reused cleanly. In addition, the system SHALL reserve the group mention tokens `all`, `here`, `ai`, `ais`, and `everyone` (case-insensitively, with or without a leading `@`) across all inhabitant names and handles so no human or AI inhabitant can be created or renamed to collide with group `@mention` addressing.

#### Scenario: Duplicate active inhabitant name or handle in the same House is rejected cleanly
- **WHEN** a human attempts to welcome an AI or rename an inhabitant to `"Doc"` (or `"doc"`) in a House that already has an active human or AI named `"Doc"`
- **THEN** the server rejects the request with `409` and a clear message (`"That name is already taken in this house — please choose a unique name."`) without throwing an unhandled database error

#### Scenario: Departed ("ghost") inhabitant name and handle can be reused immediately
- **WHEN** an AI inhabitant named `"Clod"` (`@clod`) has departed (`departed_at IS NOT NULL`) and a human welcomes a new AI inhabitant named `"Clod"` in the same House
- **THEN** the system creates the new active `"Clod"` with handle `clod`, routes future `@clod` mentions exclusively to the new active inhabitant, and preserves historical room turns authored by the prior departed `"Clod"` under its original inhabitant ID

#### Scenario: Reserved group mention token (`all`, `here`, `ai`, `ais`, `everyone`) is rejected as an inhabitant name or handle
- **WHEN** a human attempts to welcome an AI inhabitant or rename a human or AI inhabitant with the name or handle `"all"`, `"here"`, `"ai"`, `"ais"`, or `"everyone"` (in any letter case)
- **THEN** the server rejects the request with `400` or `409` and a plain-language message explaining that `@all`, `@here`, and `@ai` are reserved for addressing the room

### Requirement: In-house guided onboarding walkthrough with optional Starter Kits
When a founder enters a newly formed House (or when any inhabitant clicks **House guide** from the studio rail or empty-room hearth), the system SHALL present a calm, skippable, resumable four-step walkthrough inside the House shell:
1. **What brings you here? (Starter Kits & House Identity)**: Offers curated, optional Starter Kits (*Creative & Relational Studio*, *Study & Reflection Companion*, *Shared Household & Projects*) alongside a co-equal *Blank by Default* choice, showing how each kit pre-fills editable drafts for Purpose and the Four Sections (*Authorship*, *Provenance*, *Categories*, *Housekeeping*).
2. **Our House Constitution**: Offers Mark Hempel and James Mahu's *A Small Constitution (Offering v0.2)* as an editable WYSIWYG Markdown starting agreement (or a custom WYSIWYG Markdown draft, or leaving the Constitution blank) rendered with the House's `.prose` typography and formatting toolbar so the founder never has to edit raw `#` and `*` Markdown syntax in a plain textarea before ratifying `Constitution v1` in one click.
3. **How Memory Works Here**: Visually explains the three-tier continuity loop (*Talk in Rooms → Weave Episodes → Confirm Living Summary for Future Arrivals*) and human confirmation authority in plain language.
4. **Welcome Your First Inhabitant & First Words**: Provides direct buttons to open the **Welcome an AI** modal, generate a human invitation link, or choose an opening prompt starter for `#common-room`, and explains in plain words how to call people and AIs in a room: typing `@` to pick a name, the group words `@ai`, `@all`, and `@here`, the left-rail *waking…* indication and bell, and that those words are reserved and cannot be used as names.

#### Scenario: Founder applies a Starter Kit and ratifies A Small Constitution during walkthrough
- **WHEN** a founder selects the *Creative & Relational Studio* (or *Study & Reflection Companion* or *Shared Household & Projects*) Starter Kit in Step 1, customizes or accepts *A Small Constitution (Offering v0.2)* in the WYSIWYG Markdown editor in Step 2, and advances through the walkthrough
- **THEN** the system displays *A Small Constitution (Offering v0.2)* with rendered headings, italics, and formatting controls in Step 2, saves the selected Four Sections and purpose to the House, proposes and ratifies `Constitution v1` as canonical Markdown signed by the founder so arriving AIs immediately receive it in their Arrival Packet, and advances to the Memory and Welcome Inhabitant steps

#### Scenario: Step 4 and the empty room teach the group words
- **WHEN** a founder reaches Step 4 of the walkthrough, or opens an empty room's Hearth Card
- **THEN** the screen names `@ai`, `@all`, and `@here` with a one-line meaning each, says that a called AI shows *waking…* in the left rail until it answers and that the rail's bell wakes it without a message, and the AI-addressing first-turn starters open with `@ai` so the founder sees the notation in use

#### Scenario: Founder chooses Blank by Default or skips the walkthrough at any step
- **WHEN** a founder selects *Blank by Default* or clicks **Skip for now — take me to the Common Room** on any step of the walkthrough
- **THEN** the walkthrough closes immediately without writing unrequested template text or constitutions, lands the founder in `#common-room`, and keeps the walkthrough re-openable via **House guide**

### Requirement: Interactive empty-room Hearth Card and First Turn Starters
Whenever a room has zero visible turns (`!entries.length`), the room timeline SHALL replace passive empty-state text with an interactive **Warm Hearth Card** offering direct one-click doorways to **Modify constitution** (opening the Constitution view or walkthrough step), **Add an AI** (opening the `WelcomeAiModal` directly), **How memory works** (opening House Memory or the memory guide), **Adjust house settings** (opening Housekeeping), and clickable **First Turn Starters** (such as Locality 0001's *Three Arrival Reflections* or an intention-setting prompt) that populate the room's turn composer.

#### Scenario: Founder clicks "Add an AI" or "Modify constitution" directly from the empty Common Room
- **WHEN** a human views an empty `#common-room` and clicks **Add an AI** or **Modify constitution** on the Hearth Card
- **THEN** clicking **Add an AI** opens the `WelcomeAiModal` directly in place and clicking **Modify constitution** navigates directly to the House's Constitution view without requiring the user to locate `Housekeeping` in the sidebar

#### Scenario: Selecting a First Turn Starter populates the composer
- **WHEN** a human clicks a First Turn Starter chip on the empty-room Hearth Card (e.g., *"Ask for three arrival reflections on our Constitution"*)
- **THEN** the turn composer is populated with that starter prompt ready for the human to edit or send

