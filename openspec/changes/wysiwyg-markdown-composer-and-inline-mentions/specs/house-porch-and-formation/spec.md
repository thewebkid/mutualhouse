## MODIFIED Requirements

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
