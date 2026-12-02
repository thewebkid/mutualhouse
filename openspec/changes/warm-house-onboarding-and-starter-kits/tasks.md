## 1. Isomorphic Starter Kits & *A Small Constitution (Offering v0.2)*

- [x] 1.1 Create `shared/lib/starter-kits.js` exporting `SMALL_CONSTITUTION_V02` (Mark Hempel / James Mahu's *A Small Constitution — Offering v0.2*), `buildSmallConstitutionMarkdown()`, `HOUSE_INTENTION_CHIPS`, `HOUSE_STARTER_KITS` (*Creative & Relational Studio*, *Study & Reflection Companion*, *Shared Household & Projects*, *Blank by Default*), and `FIRST_TURN_STARTERS`
- [x] 1.2 Re-export starter kit helpers from `shared/models/index.js` so both client and server/tests can import them cleanly

## 2. State & Orchestration for Walkthrough, Constitution Seeding, and Composer Starters

- [x] 2.1 Extend `client/src/lib/state.js` (`globalState.ui`) with `onboardingOpen`, `selectedStarterKitId`, `welcomeAiOpen`, `welcomeAiTarget`, `composerDraft`, and `housekeepingTab`, plus helper functions `openWelcomeAiModal(inhabitant)`, `openHouseOnboarding(kitId)`, and `prefillRoomComposer(text)`
- [x] 2.2 Add `proposeAndRatifyHouseConstitution({ title, body })` and `applyHouseStarterKit({ kitId, name, purpose, fourSections, constitutionBody, constitutionTitle })` in `client/src/lib/mut/house-orchestration.js`
- [x] 2.3 Update `client/src/components/ConstitutionView.vue` so houses without an active constitution can click **Start from "A Small Constitution" (v0.2)** to pre-fill and customize *A Small Constitution (Offering v0.2)* in the editor

## 3. Warm Formation Threshold & In-House Guided Walkthrough

- [x] 3.1 Update `client/src/pages/CreateHousePage.vue` with warm holding copy (*"A place of your own"*), clickable intention chips (`HOUSE_INTENTION_CHIPS`) that seed the editable purpose field and remember the chosen starter kit, and navigation to `/house/:slug?welcome=1&kit=<kitId>` upon house creation
- [x] 3.2 Build `client/src/components/HouseOnboardingWizard.vue` implementing the 4-step in-house walkthrough (Step 1: Starter Kit & Four Sections; Step 2: Customize & Ratify *A Small Constitution v0.2* or leave blank; Step 3: Visual *How Memory Works Here* guide; Step 4: Welcome an AI, Invite a Person, or pick a First Turn Starter) with a persistent **Skip for now — take me to the Common Room** action
- [x] 3.3 Wire `HouseOnboardingWizard.vue` into `client/src/pages/HouseShellPage.vue` (opening automatically when `?welcome=1` is present in the route query) and add a **House guide** trigger in `client/src/components/HouseRail.vue`

## 4. Interactive Empty-Room Warm Hearth & First Turn Starters

- [x] 4.1 Replace the static *"This room is quiet — for now"* block in `client/src/components/RoomTimeline.vue` with an interactive **Warm Hearth Card** featuring direct action buttons (**Modify my constitution**, **Add an AI**, **How memory works**, **Adjust house settings**, and **House guide**) and clickable **First Turn Starters**
- [x] 4.2 Update `client/src/components/TurnComposer.vue` to watch `globalState.ui.composerDraft` so clicking any First Turn Starter populates the composer input, adjusts height, and focuses the textarea
- [x] 4.3 Add unit and integration tests covering `shared/lib/starter-kits.js`, starter kit application, *A Small Constitution v0.2* ratification, and empty-room Hearth Card actions
