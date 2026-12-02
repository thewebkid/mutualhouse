## MODIFIED Requirements

### Requirement: Versioned and ratified Markdown House Constitutions
The system SHALL allow each House to author, diff, and version its living Constitution and housekeeping agreements in Markdown using a WYSIWYG Markdown document editor (with formatting controls for headings, emphasis, lists, quotes, and links, plus an optional raw Markdown source toggle) that persists canonical Markdown in the database and renders ratified and draft views via `marked` (starting blank by default in the database, while offering Locality 0001's *A Small Constitution — Offering v0.2* or custom starter text as an optional, editable one-click draft and ratification both during the in-house onboarding walkthrough and inside the Constitution view when no constitution exists yet), recording human ratification signatures and optional AI witness signatures on each confirmed version.

#### Scenario: Amending and ratifying a House Constitution
- **WHEN** an inhabitant proposes a Markdown revision to the House Constitution in the WYSIWYG editor and authorized human inhabitants ratify the revision
- **THEN** the system serializes the revision to canonical Markdown, increments the Constitution version, preserves the prior version and line-level LCS diff history, and includes the ratified text in future Arrival Packets

#### Scenario: Starting from A Small Constitution (Offering v0.2) in Constitution view or onboarding
- **WHEN** a House has no ratified Constitution yet and an authorized human chooses **Start from "A Small Constitution" (v0.2)** in the onboarding walkthrough or the Constitution view
- **THEN** the WYSIWYG Markdown editor pre-fills the complete content of *A Small Constitution (Offering v0.2)* (adapting the example human name to the viewer's name while keeping every line editable as formatted prose or raw Markdown) and allows the human to propose and ratify it as `Constitution v1`
