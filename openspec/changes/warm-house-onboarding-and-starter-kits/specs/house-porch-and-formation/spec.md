## MODIFIED Requirements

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

## ADDED Requirements

### Requirement: In-house guided onboarding walkthrough with optional Starter Kits
When a founder enters a newly formed House (or when any inhabitant clicks **House guide** from the studio rail or empty-room hearth), the system SHALL present a calm, skippable, resumable four-step walkthrough inside the House shell:
1. **What brings you here? (Starter Kits & House Identity)**: Offers curated, optional Starter Kits (*Creative & Relational Studio*, *Study & Reflection Companion*, *Shared Household & Projects*) alongside a co-equal *Blank by Default* choice, showing how each kit pre-fills editable drafts for Purpose and the Four Sections (*Authorship*, *Provenance*, *Categories*, *Housekeeping*).
2. **Our House Constitution**: Offers Mark Hempel and James Mahu's *A Small Constitution (Offering v0.2)* as an editable Markdown starting agreement (or a custom draft, or leaving the Constitution blank) that the founder can personalize and ratify as `Constitution v1` in one click.
3. **How Memory Works Here**: Visually explains the three-tier continuity loop (*Talk in Rooms → Weave Episodes → Confirm Living Summary for Future Arrivals*) and human confirmation authority in plain language.
4. **Welcome Your First Inhabitant & First Words**: Provides direct buttons to open the **Welcome an AI** modal, generate a human invitation link, or choose an opening prompt starter for `#common-room`.

#### Scenario: Founder applies a Starter Kit and ratifies A Small Constitution during walkthrough
- **WHEN** a founder selects the *Creative & Relational Studio* (or *Study & Reflection Companion* or *Shared Household & Projects*) Starter Kit in Step 1, customizes or accepts *A Small Constitution (Offering v0.2)* in Step 2, and advances through the walkthrough
- **THEN** the system saves the selected Four Sections and purpose to the House, proposes and ratifies `Constitution v1` signed by the founder so arriving AIs immediately receive it in their Arrival Packet, and advances to the Memory and Welcome Inhabitant steps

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
