## MODIFIED Requirements

### Requirement: Self-service blank-by-default House formation
The system SHALL allow any authenticated human to create a new sovereign House by choosing a display name (e.g., `"The Now"` or `"Locality 0001"`), a unique URL slug (e.g., `the-now`), and an optional initial purpose without prompting for or displaying numeric provenance coordinates in formation forms, hub cards, invites, consent screens, or rail headers, initializing the House as private and blank by default across the four housekeeping areas (*Authorship*, *Provenance*, *Project Categories*, and *Constitution*) with a default `#common-room`.

#### Scenario: Human forms "The Now" from a blank start
- **WHEN** an authenticated human submits the Create House form with name `"The Now"`, slug `the-now`, and no template selected
- **THEN** the form presents no provenance coordinate input, creates the private House, enrolls the creator as a human inhabitant with steward/founder permissions, creates `#common-room`, leaves the four housekeeping sections unpopulated (allowing origin stories or locality notes to be written freely in *Provenance* if desired), and navigates to `/house/the-now` without rendering any `Locality` coordinate badge

#### Scenario: Three decisions remain unbundled at formation
- **WHEN** a human creates a new House
- **THEN** the system MUST NOT automatically publish a House directory entry, apply a template, or enroll the House in the Lattice

### Requirement: Scoped human invitation and multi-house membership
The system SHALL allow an authorized human steward (`house.manage`) to generate a single-use or email-bound House invitation choosing whether the invitee joins as a regular **Inhabitant** (member grants) or a **Steward** (full steward grants including `house.manage`), and SHALL allow a single human account to belong to multiple sovereign Houses simultaneously without leaking data across Houses.

#### Scenario: Inviting a second human inhabitant into a House
- **WHEN** a steward of `"The Now"` issues an invitation selecting either the Inhabitant or Steward role and the recipient accepts while signed in
- **THEN** the recipient becomes an active human inhabitant of `"The Now"` with the selected grant set, while having zero visibility into any other House the steward belongs to

## ADDED Requirements

### Requirement: Active-only case-insensitive inhabitant name and handle uniqueness per House
The system SHALL enforce case-insensitive uniqueness on both `name` and `handle` across all non-departed (`departed_at IS NULL`) human and AI inhabitants within the same House, returning a `409` validation error when a duplicate active name or handle is requested while allowing names and handles of departed inhabitants to be reused cleanly.

#### Scenario: Duplicate active inhabitant name or handle in the same House is rejected cleanly
- **WHEN** a human attempts to welcome an AI or rename an inhabitant to `"Doc"` (or `"doc"`) in a House that already has an active human or AI named `"Doc"`
- **THEN** the server rejects the request with `409` and a clear message (`"That name is already taken in this house — please choose a unique name."`) without throwing an unhandled database error

#### Scenario: Departed ("ghost") inhabitant name and handle can be reused immediately
- **WHEN** an AI inhabitant named `"Clod"` (`@clod`) has departed (`departed_at IS NOT NULL`) and a human welcomes a new AI inhabitant named `"Clod"` in the same House
- **THEN** the system creates the new active `"Clod"` with handle `clod`, routes future `@clod` mentions exclusively to the new active inhabitant, and preserves historical room turns authored by the prior departed `"Clod"` under its original inhabitant ID
