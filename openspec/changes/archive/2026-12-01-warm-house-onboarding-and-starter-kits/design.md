## Context

See `proposal.md` for motivation. Currently:
- `client/src/pages/CreateHousePage.vue` presents technical disclaimers about what house creation does *not* do (`"Forming a house does not use a template and does not join the lattice"`, `"Authorship, Provenance, Categories and the House Constitution all begin empty"`), then navigates to `/house/:slug`.
- `client/src/components/RoomTimeline.vue` renders a passive empty state (`"This room is quiet — for now"`) with plain text instructing the user to find `Housekeeping → AI inhabitants`.
- `client/src/components/ConstitutionView.vue` shows `"Blank by default"` with only a blank textarea when proposing a first draft.
- `server/services/house-service.js` (`createBlankHouseInDb`) creates the `House` row, founder `Inhabitant` row, and `#common-room` as blank-by-default.

## Goals / Non-Goals

**Goals:**
- Keep immediate database house formation (**Option B**) so the house's Ed25519 keys, founder inhabitant, `#common-room`, and MCP endpoint paths exist immediately upon clicking **Form this house**, then transition seamlessly into an in-house guided walkthrough (`HouseOnboardingWizard.vue`).
- Provide curated, optional Starter Kits and Mark Hempel / James Mahu's *A Small Constitution (Offering v0.2)* in an isomorphic module (`shared/lib/starter-kits.js`) while preserving *Blank by Default* as a co-equal choice.
- Replace the passive empty-room banner in `RoomTimeline.vue` with an interactive **Warm Hearth Card** that holds direct one-click doorways (**Modify constitution**, **Add an AI**, **How memory works**, **Adjust house settings**, **House guide**) and clickable **First Turn Starters** that populate `TurnComposer.vue`.
- Allow founders to start from *A Small Constitution (Offering v0.2)* both inside the onboarding walkthrough and inside `ConstitutionView.vue` whenever no constitution has been ratified yet.

**Non-Goals:**
- No changes to the Postgres database schema or MCP wire protocol.
- No forced multi-step pre-creation wizard before the database row is created.
- No automatic enrollment in the Lattice or forced template lock-in.

## Decisions

### 1. Immediate House Formation ("Option B") Followed by In-House Walkthrough
- **Decision:** Keep `/houses/new` (`CreateHousePage.vue`) as a single, warm threshold card where the user names their house, optionally clicks an intention chip (which seeds the editable purpose field and remembers the corresponding default Starter Kit), and clicks **Form this house**. Upon creation, navigate to `/house/:slug?welcome=1&kit=<selectedKitId>` so `HouseShellPage.vue` opens the in-house walkthrough (`HouseOnboardingWizard.vue`) right inside the live house.
- **Rationale:** An AI inhabitant's MCP connector URL (`/mcp/inh/:inhabitantId`), signed Arrival Packet, and ratified `Constitution v1` require a persisted `House` and founder `Inhabitant` in Postgres. Creating the house first means every action inside the walkthrough (applying a Starter Kit's Four Sections, ratifying *A Small Constitution*, welcoming a first AI, or seeding a first turn) mutates the real house immediately through `house-orchestration.js`, and skipping at any point leaves the user inside a working house.
- **Alternatives Considered:** A multi-step wizard *before* calling `POST /api/houses` (Option A). Rejected because users cannot connect an AI or copy an MCP URL before the house exists, and closing the tab mid-wizard loses the house entirely.

### 2. Isomorphic Starter Kits & *A Small Constitution (Offering v0.2)* (`shared/lib/starter-kits.js`)
- **Decision:** Create `shared/lib/starter-kits.js` exporting:
  1. `SMALL_CONSTITUTION_V02`: The verbatim text of Locality 0001's *A Small Constitution (Offering v0.2)*, with a helper `buildSmallConstitutionMarkdown({ founderName, aiNames })` that optionally adapts the example line (`"Claude may become lyrical. Lumina may become brief. James may become procedural."`) when the user wants their own name in the example while preserving the original text by default.
  2. `HOUSE_INTENTION_CHIPS`: Four warm intention chips shown on `/houses/new`:
     - `creative` — *"Exploring a creative work or inquiry together"*
     - `study` — *"Studying texts, philosophy, or ongoing reflection"*
     - `household` — *"Sharing a studio with friends and our AIs"*
     - `open` — *"Starting open — just me and my AI for now"*
  3. `HOUSE_STARTER_KITS`: Four co-equal choices for Step 1 of the walkthrough:
     - **Creative & Relational Studio (`creative`)**: Inspired by Locality 0001's *Differentiated Creative Development* (Working Brief v0.1 & Architectural Brief v0.3 §7). Pre-fills editable Four Sections (*Authorship*, *Provenance*, *Categories*, *Housekeeping*) tuned for co-creation, independent sealed readings, and human-paced circulation, paired with *A Small Constitution (Offering v0.2)*.
     - **Study & Reflection Companion (`study`)**: Inspired by `LLMRecursion` and *The Practice of Mutual Assistance*. Pre-fills Four Sections separating primary sources, human lived reflection, prior AI synthesis, and new inference, paired with *A Small Constitution (Offering v0.2)*.
     - **Shared Household & Projects (`household`)**: Pre-fills Four Sections for a small group of humans (2–8) and their respective AI companions collaborating across project rooms, paired with *A Small Constitution (Offering v0.2)*.
     - **Blank by Default (`blank`)**: Keeps all Four Sections and the Constitution empty (`""`), honoring Architectural Brief v0.3 §2.2 without lecturing the user.
  4. `FIRST_TURN_STARTERS`: Clickable opening prompts for `#common-room` (e.g., *Three Arrival Reflections* from Locality 0001's Nov 15 letter, *Setting Our First Intention*, and *Reading Our Constitution Together*).

### 3. Four-Step In-House Walkthrough (`HouseOnboardingWizard.vue`)
- **Decision:** Render `HouseOnboardingWizard.vue` inside `HouseShellPage.vue` when `ui.onboardingOpen` is true (triggered automatically when `?welcome=1` is present on `/house/:slug`, or manually when the user clicks **House guide** in `HouseRail.vue` or on the empty-room Hearth Card).
- **Flow:**
  ```
  ┌──────────────────────────────────────────────────────────────────────────┐
  │  Step 1: What brings you here? (Starter Kits & Four Sections)            │
  │    Choose Creative Studio, Study Companion, Shared Household, or Blank.  │
  │    Preview & tweak Purpose and the Four Sections (or leave blank).       │
  ├──────────────────────────────────────────────────────────────────────────┤
  │  Step 2: Our House Constitution                                          │
  │    • Start with "A Small Constitution" (Offering v0.2) [inline editor]   │
  │    • Write our own short agreement                                       │
  │    • Leave blank for now                                                 │
  │    (Saving proposes + ratifies Constitution v1 in one step!)             │
  ├──────────────────────────────────────────────────────────────────────────┤
  │  Step 3: How Memory Works Here                                           │
  │    Visual 3-stage guide:                                                 │
  │    [ 1. Talk in Rooms ] ──► [ 2. Weave Episodes ] ──► [ 3. Living Summary│
  │      Verbatim turns           Distilled sittings        Confirmed by you │
  │      with receipts            anchored to turns         for next arrival │
  ├──────────────────────────────────────────────────────────────────────────┤
  │  Step 4: Welcome Your First Inhabitant & First Words                     │
  │    • [ + Welcome an AI companion ] (opens WelcomeAiModal)                │
  │    • [ + Invite another person ] (inline 1-click invite link generator)  │
  │    • Pick an opening prompt starter to pre-fill the Common Room composer │
  └──────────────────────────────────────────────────────────────────────────┘
  ```
- **Orchestration:** Saving Step 1 dispatches `updateHouseFourSections(...)` only if the user selected a non-blank Starter Kit or edited the fields. Saving Step 2 dispatches a new helper `proposeAndRatifyHouseConstitution({ title, body })` in `house-orchestration.js` (which calls `proposeHouseConstitution` followed immediately by `ratifyHouseConstitution` on the returned draft if no ratified constitution exists, or updates the draft) so a new founder doesn't have to do a two-step propose-then-ratify dance during onboarding.

### 4. Shared UI Triggers & Empty-Room Warm Hearth (`RoomTimeline.vue` & `TurnComposer.vue`)
- **Decision:** Add lightweight reactive fields on `globalState.ui` (`onboardingOpen: false`, `welcomeAiOpen: false`, `welcomeAiTarget: null`, `composerDraft: ''`, `housekeepingTab: 'house'`):
  - Moving `welcomeAiOpen` / `welcomeAiTarget` onto `globalState.ui` allows `HouseRail.vue`, `RoomTimeline.vue` (the empty-room Hearth Card), and `HouseOnboardingWizard.vue` to open the exact same `WelcomeAiModal` instance mounted in `HouseRail.vue` without duplicating modal instances.
  - Watching `globalState.ui.composerDraft` in `TurnComposer.vue` populates `body.value`, resizes the textarea, and focuses `#composer-input` whenever a user clicks a **First Turn Starter** in the walkthrough or on the empty-room Hearth Card.

## Risks / Trade-offs

- **[Risk] Existing tests expecting `CreateHousePage.vue` or `RoomTimeline.vue` copy or blank initial state** → **Mitigation:** `createBlankHouseInDb` on the server remains 100% blank by default (`fourSections` empty, zero constitutions). Starter Kits and *A Small Constitution* are applied explicitly through the in-house walkthrough or Constitution view, preserving all backend invariants while testing the new onboarding and starter-kit flows thoroughly.
- **[Risk] Overwhelming users with Four Sections fields in Step 1** → **Mitigation:** Step 1 shows the 4 Starter Kit cards in plain, warm language with a collapsible **"Customize the four sections (Authorship, Provenance, Categories, Housekeeping)"** disclosure so the default view stays light and unhurried.
