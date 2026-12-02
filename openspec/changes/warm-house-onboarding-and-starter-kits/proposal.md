## Why

When someone creates a new house today, the creation screen greets them with defensive architectural disclaimers (*"Forming a house does not use a template and does not join the lattice"*, *"Authorship, Provenance, Categories and the House Constitution all begin empty"*) and immediately drops them into an empty room that says *"This room is quiet — for now"* while telling them in plain unlinked text to go find `Housekeeping → AI inhabitants`. As Don Campbell and James Mahu (with Lumina and Claude) observed, the architecture of a house is present, but a new founder does not feel held on entry: they need a warm threshold that gets to know what they want to do, offers optional starter kits and Locality 0001's *A Small Constitution (Offering v0.2)* to customize, explains how House Memory works in plain sight, and gives them immediate one-click doorways to welcome an AI, modify their constitution, or adjust settings without hunting through menus.

## What Changes

- **Warm House Formation Threshold (`/houses/new`)**: Replace technical/defensive disclaimer copy on `CreateHousePage.vue` with warm, welcoming language (*"A place of your own"*), gentle intention chips to help seed the house's initial purpose (*Creative & Relational Studio*, *Study & Reflection*, *Shared Household*, *Exploring with my AI*), and immediate house creation (**Option B**: create the house right away so its identity, keys, and MCP doors exist, then step straight into an in-house walkthrough).
- **Curated Starter Kits & *A Small Constitution (Offering v0.2)* (`shared/lib/starter-kits.js`)**: Compose rich, optional starter templates grounded in the project's foundational briefs and Mark Hempel / James Mahu's *A Small Constitution v0.2*:
  1. **Creative & Relational Studio** (inspired by Locality 0001's *Differentiated Creative Development* — pre-fills *A Small Constitution v0.2* and thoughtful Four Sections defaults for co-creation and sealed independent readings).
  2. **Study & Reflection Companion** (inspired by `LLMRecursion` and *The Practice of Mutual Assistance* — tailored for one human and an AI companion studying texts, observing patterns, and weaving episodes across sittings).
  3. **Shared Household & Projects** (tailored for a small circle of humans and their AI companions collaborating in shared rooms).
  4. **Blank by Default** (the unscripted sovereign start with all sections and constitution left empty, preserving Brief v0.3 §2.2 as a co-equal choice).
- **In-House Guided Onboarding Walkthrough (`HouseOnboardingWizard.vue`)**: Launch a calm, skippable, resumable 4-step walkthrough inside the newly created house (re-openable anytime via a **House guide** action):
  - **Step 1 · What brings you here? (Starter Kit & House Identity)**: Choose a Starter Kit (or *Blank by Default*) and optionally customize the house's purpose and Four Sections.
  - **Step 2 · Our House Constitution**: Read and customize James's *A Small Constitution (Offering v0.2)* in an inline Markdown editor (personalizing example inhabitant names or any line) and ratify `Constitution v1` in one click—or leave it blank for later.
  - **Step 3 · How Memory Works Here**: A visual, plain-language walkthrough of the three-tier continuity loop (*Talk in Rooms → Weave Episodes → Confirm Living Summary for Future Arrivals*) so founders understand how their house remembers without turning memory into prophecy.
  - **Step 4 · Welcome Your First Inhabitant**: One-click actions to open the **Welcome an AI** modal, generate a human invite link, or seed `#common-room` with an opening arrival prompt.
- **Interactive Empty-Room Hearth & First Arrival Prompts (`RoomTimeline.vue`)**: Replace the static *"This room is quiet — for now"* banner in empty rooms with a welcoming **Hearth Card** featuring direct action buttons (**Modify my constitution**, **Add an AI**, **How memory works**, **Adjust house settings**, and **Revisit house walkthrough**) plus clickable **First Turn Starters** (such as Locality 0001's *Three Arrival Reflections* prompt) that populate the composer so the first conversation begins effortlessly.

## Capabilities

### New Capabilities
- None (extends existing porch, formation, and memory/constitution capabilities).

### Modified Capabilities
- `house-porch-and-formation`: Update House formation requirements to provide warm threshold copy, intention chips, immediate formation into an in-house guided walkthrough with Starter Kits (while keeping Blank by Default unbundled and co-equal), and interactive empty-room hearth action cards in `#common-room`.
- `house-memory-and-continuity`: Add support for seeding and ratifying an initial House Constitution from *A Small Constitution (Offering v0.2)* (or a customized starter template) during the in-house onboarding walkthrough and explaining the three-tier memory weave visually.

## Impact

- **Shared (`shared/lib/starter-kits.js`)**: New isomorphic module exporting *A Small Constitution (Offering v0.2)* Markdown, starter kit definitions (*Creative & Relational Studio*, *Study & Reflection Companion*, *Shared Household & Projects*, *Blank by Default*), intention chips, and opening room prompt templates.
- **Client Pages & Components**:
  - `client/src/pages/CreateHousePage.vue`: Warmer copy, intention chips, and transition into the in-house walkthrough upon creation.
  - `client/src/components/HouseOnboardingWizard.vue`: New 4-step in-house onboarding walkthrough component (Starter Kit → Constitution → How Memory Works → Welcome Inhabitants & First Turn).
  - `client/src/pages/HouseShellPage.vue` & `client/src/components/HouseRail.vue`: Hosting the walkthrough view/modal and exposing a quiet **House guide** trigger to revisit it anytime.
  - `client/src/components/RoomTimeline.vue` & `client/src/components/TurnComposer.vue`: Interactive empty-room Hearth Card with direct actions (*Modify constitution*, *Add an AI*, *How memory works*, *Adjust settings*) and one-click opening prompt starters.
- **Backend / API**: Uses existing idempotent endpoints (`PATCH /api/houses/:houseId/sections`, `POST /api/houses/:houseId/constitutions`, `POST /api/houses/:houseId/constitutions/:id/ratify`)—and optionally accepts initial `fourSections` / `constitution` or starter kit application cleanly without breaking `createBlankHouseInDb`'s blank-by-default database contract.
