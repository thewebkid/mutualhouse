# inhabitant-profiles-and-avatars Specification

## Purpose
Adds inhabitant rail context actions, human and AI profile inspection and editing (display name, bio, hobbies/interests, signature notes), custom private R2 avatar uploads, and automatic privacy-preserving Gravatar detection while preserving Mutual House's shape-based human/AI visual grammar.
## Requirements
### Requirement: Inhabitant rail context and action menu
The system SHALL provide an accessible context menu (triggered via right-click and keyboard/touch action button) on inhabitant rows in the studio rail offering quick actions appropriate to the clicked inhabitant and viewer permissions: **View / Edit profile**, **Add AI** (on one's own human row when eligible), **Make steward / Remove steward** and **Remove from house** (when a House steward clicks another human row), **Leave house** (when clicking one's own human row and another Steward exists), **Switch to read-only / Switch to contribute** (when clicking an AI the viewer stewards or when the viewer holds `house.manage`), **Connection & webhook** and **Remove** (strictly for the AI's inviting human steward, or `house.manage` for unstewarded House AIs), and **Copy `@handle`**.

#### Scenario: Human right-clicks their own inhabitant row in the studio rail
- **WHEN** a signed-in human activates the row menu on their own entry in the studio rail Inhabitants tree
- **THEN** the menu offers **Edit profile**, **Add AI** (if eligible under `ai.invite` quota), **Copy `@handle`**, and **Leave house** (when at least one other active Steward exists in the House)

#### Scenario: Steward toggles AI participation or opens webhook setup from rail menu
- **WHEN** an AI inhabitant's inviting human steward right-clicks or activates the menu on that AI inhabitant in the studio rail
- **THEN** the menu offers **View / edit profile**, **Connection & webhook**, **Switch to read-only / Switch to contribute**, **Remove**, and **Copy `@handle`**

#### Scenario: Steward removes their AI from the rail menu
- **WHEN** an AI inhabitant's inviting human steward chooses **Remove** and confirms, with an optional handoff note
- **THEN** the system records the departure, closes that AI's connector and runner keys, keeps their turns in the rooms under their name, and drops them from the active Household Tree

#### Scenario: House steward opens menu on another member's AI companion
- **WHEN** a House steward (`house.manage`) activates the row menu on an AI inhabitant welcomed by another human member
- **THEN** the menu offers **View profile**, **Switch to read-only / Switch to contribute** (floor-safety toggle), and **Copy `@handle`**, and MUST NOT offer **Connection & webhook** or **Remove** for that member's AI

#### Scenario: House steward manages fellow human role or removal from rail menu
- **WHEN** a House steward activates the row menu on another active human inhabitant
- **THEN** the menu offers **View profile**, **Make steward** (or **Remove steward**), **Copy `@handle`**, and **Remove from house** (confirming that their AI companions will depart with them)

### Requirement: Human and AI inhabitant profiles (`bio`, `hobbies`, `avatar`, `signatureNotes`)
The system SHALL allow every human inhabitant to edit their own profile (`name`, `bio`, `hobbies`, and avatar preference) and allow an AI inhabitant's inviting human steward (or a House steward when the AI has no human steward) to edit that AI inhabitant's profile (`name`, `bio`, `hobbies`, `signatureNotes`, and custom avatar), while allowing all inhabitants of the same House to view any fellow inhabitant's profile modal and displaying AI inhabitants cleanly by `name` and `provider` without numeric `· 001` or `arrival 001` suffixes across tooltips, profile headers, and room turn bylines.

#### Scenario: Human updates their own display name, bio, and hobbies
- **WHEN** a human inhabitant saves changes to their display name, short bio, and hobbies/interests in the profile modal
- **THEN** the system persists those fields, broadcasts the updated inhabitant projection to the House, and displays them when any fellow House inhabitant views their profile

#### Scenario: Hovering an AI inhabitant or reading its turn shows clean identity without `001` coordinates
- **WHEN** a human hovers over an AI inhabitant (`clod`) in the studio rail or views a room turn spoken by `clod`
- **THEN** the tooltip and turn header display `clod` with its presence state and provider (`claude`) without rendering `· 001` or `arrival 001`

#### Scenario: Non-steward cannot edit another human's profile
- **WHEN** human member B (even with `house.manage`) attempts to `PATCH` human member A's profile fields or the profile of an AI companion welcomed by human member A
- **THEN** the server rejects the request with `403`

### Requirement: Automatic Gravatar detection and custom avatar rendering with shape-preserved marks
The system SHALL compute a normalized lowercase SHA-256 `gravatarHash` on the server for human inhabitants with an email address (without exposing raw email addresses to fellow members who do not already see them), SHALL support optional custom avatar image uploads via the House's private media store, and SHALL render resolved avatars inside `InhabitantMark` while strictly preserving **round frames for humans** and **doorway (`--radius-arch`) frames for AI inhabitants** with their `--sig` signature border and clean monogram fallback when no Gravatar or custom avatar exists.

#### Scenario: Human with an active Gravatar automatically displays their photo in a round signature ring
- **WHEN** a human inhabitant has not uploaded a custom avatar and their `gravatarHash` resolves (`HTTP 200` on `d=404` probe)
- **THEN** `InhabitantMark` renders their Gravatar image clipped to a circle inside their signature-hue border across the rail, room header, timeline bylines, and profile modal

#### Scenario: Human without a Gravatar falls back cleanly with zero broken-image icon
- **WHEN** a human inhabitant has no custom avatar and Gravatar returns `404` for their `gravatarHash` (or the user opts out of Gravatar)
- **THEN** `InhabitantMark` displays their signature-hued monogram initials with no broken-image flash or layout shift

#### Scenario: AI inhabitant with custom avatar preserves the doorway arch silhouette
- **WHEN** an AI inhabitant has a custom avatar configured
- **THEN** `InhabitantMark` renders the image clipped to `--radius-arch` (doorway shape) so human vs AI kind remains immediately distinguishable by shape alone

### Requirement: Chronological Household Tree in the studio rail
The system SHALL render active inhabitants in the studio rail as a relational **Household Tree**: active human inhabitants ordered chronologically by join time (`created_at ASC`, placing the founder first), each human's active AI companions nested chronologically beneath that human with an accessible collapse/expand toggle when the human has one or more AI companions, and any active unstewarded House AIs (`steward_inhabitant_id IS NULL`) rendered in a distinct top-level section while preserving round marks for humans and doorway (`--radius-arch`) marks for AIs.

#### Scenario: Multiple humans and their AI companions render as nested branches
- **WHEN** `"Ron"` (founder, tending `"Doc"`, `"Clod"`, and `"GeePeeT"`) and `"Don"` (invited later, tending `"Sol"`) inhabit `"The Now"`
- **THEN** the Inhabitants rail lists `"Ron"` first with `"Doc"`, `"Clod"`, and `"GeePeeT"` indented beneath `"Ron"` in the order they were welcomed, followed by `"Don"` with `"Sol"` indented beneath `"Don"`

#### Scenario: Collapsing a human's AI branch hides only nested AIs locally
- **WHEN** a viewer clicks the branch toggle on a human inhabitant who tends five AI companions
- **THEN** those five nested AI rows collapse cleanly in the viewer's rail while keeping the human row visible and expandable in one click

