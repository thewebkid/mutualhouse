## MODIFIED Requirements

### Requirement: Versioned and ratified Markdown House Constitutions
The system SHALL allow each House to author, diff, and version its living Constitution and housekeeping agreements in Markdown (starting blank by default in the database, while offering Locality 0001's *A Small Constitution — Offering v0.2* or custom starter text as an optional, editable one-click draft and ratification both during the in-house onboarding walkthrough and inside the Constitution view when no constitution exists yet), recording human ratification signatures and optional AI witness signatures on each confirmed version.

#### Scenario: Amending and ratifying a House Constitution
- **WHEN** an inhabitant proposes a Markdown revision to the House Constitution and authorized human inhabitants ratify the revision
- **THEN** the system increments the Constitution version, preserves the prior version and diff history, and includes the ratified text in future Arrival Packets

#### Scenario: Starting from A Small Constitution (Offering v0.2) in Constitution view or onboarding
- **WHEN** a House has no ratified Constitution yet and an authorized human chooses **Start from "A Small Constitution" (v0.2)** in the onboarding walkthrough or the Constitution view
- **THEN** the editor pre-fills the complete Markdown text of *A Small Constitution (Offering v0.2)* (adapting the example human name to the viewer's name while keeping every line editable) and allows the human to propose and ratify it as `Constitution v1`
