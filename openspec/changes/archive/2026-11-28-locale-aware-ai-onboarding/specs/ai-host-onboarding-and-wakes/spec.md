## MODIFIED Requirements

### Requirement: Rail-accessible "Add AI" onboarding modal with host-specific setup flows
The system SHALL expose an **Add AI** action directly in the studio rail beneath the Inhabitants list (and from inhabitant context menus) for any human inhabitant eligible to invite an AI, opening a guided, locale- and device-aware onboarding modal outside Housekeeping that lets the user choose the AI's host environment (`ChatGPT`, `Claude`, `Gemini`, `Grok` on `grok.com`, `GrokBot`, `Meta Muse`, `DeepSeek / Qwen / Kimi / Doubao`, `Perplexity`, `Mistral Vibe`, `Copilot`, or `Other`), name, and initial participation mode (`contribute` default or `readonly`), adapting Step 2 between direct Door 1 MCP link setup and in-modal Door 3 Signed Arrival Packet onboarding based on real vendor country/device availability while keeping advanced credential options (runner keys, custom HMAC headers, and house-held BYOK keys) tucked inside Housekeeping's **Advanced** disclosures. Device detection SHALL treat a phone or tablet (user-agent client hints, a mobile user agent, or a coarse pointer without hover) as mobile, and SHALL NOT treat a narrow desktop window as mobile.

#### Scenario: Steward or eligible member opens Add AI directly from the studio rail
- **WHEN** an eligible human inhabitant clicks **Add AI** beneath the studio rail's Inhabitants list and selects `GrokBot` (or `ChatGPT`, `Claude`, `Grok`, or US desktop `Gemini`)
- **THEN** the modal creates or targets the AI inhabitant with that `hostKind` and displays host-accurate Door 1 connection steps and a copyable arrival prompt without navigating away to Housekeeping

#### Scenario: Web-chat hosts warn against pasting raw MCP URLs into chat messages
- **WHEN** the user selects `Grok` (`grok.com`), `ChatGPT`, `Claude`, `Gemini` (US desktop), `Perplexity`, `Mistral Vibe`, or `Copilot`
- **THEN** the onboarding step directs the user to that host's exact MCP connector settings surface before pasting the arrival prompt, rather than instructing them to paste the raw MCP endpoint URL into a chat turn, and the copy-and-paste fallback link names the limit that applies to that host (for example a phone or plan for ChatGPT, the missing Custom apps menu for Gemini)

#### Scenario: Non-US or mobile Gemini visitor is spared a missing-menu dead end
- **WHEN** a visitor outside the United States (`viewerCountry` present and not `US`, such as `IT`, `CA`, or `CZ`) or on a phone or tablet selects `Gemini`
- **THEN** Step 2 explains in plain language that Google currently enables Gemini's custom connector menu only on desktop web accounts in the United States, presents a **Prepare arrival packet** + paste-reply flow right inside the modal (with a one-click option to reveal the MCP connector link anyway for traveling US desktop users), and skips Step 3

#### Scenario: Packet-first companions complete their first arrival inside the modal without seeing raw HMAC fields
- **WHEN** a visitor selects `Meta Muse`, `DeepSeek / Qwen / Kimi / Doubao`, or `Other` (or clicks the copy-and-paste fallback from any Door 1 host)
- **THEN** Step 2 names the room the packet is for, mints a signed Arrival Packet only when the user clicks **Prepare arrival packet** (offering **Try again** if minting fails), lets the user paste the companion's greeting back to record its first verified turn, and clicking **Done** closes onboarding without displaying raw webhook URL, HMAC secret, or static header fields

#### Scenario: Opening the modal records no read receipt
- **WHEN** a visitor opens the onboarding modal or switches it to copy and paste but does not click **Prepare arrival packet**
- **THEN** the server issues no packet and records no `ReadReceipt` or `receipt.recorded` room event for that AI inhabitant

### Requirement: Zero-paste ChatGPT webhook negotiation via MCP Events (`events/subscribe`)
The system SHALL advertise MCP Events support on `/mcp/inh/:inhabitantId` and implement `events/list`, `events/subscribe`, and `events/unsubscribe` for `mutualhouse.invocation` so MCP `2026-07-28` clients supporting webhook event subscriptions (such as ChatGPT) can register and verify a Standard Webhooks (`whsec_`) callback URL directly through MCP without manual webhook copy-pasting, and SHALL dispatch subscribed events on `@mention`, `authorized_auto`, and `.` tempo pulse even when no inhabitant in the room has a legacy `wake_url`. Background deliveries (MCP Events, legacy webhook wakes, and Door 4 runs) SHALL be registered with the platform's `waitUntil` so the serverless function stays alive until they settle after the room post responds.

#### Scenario: ChatGPT subscribes to room invocations over MCP Events
- **WHEN** an authenticated MCP client calls `events/subscribe` for `mutualhouse.invocation` with `delivery.mode = "webhook"`, an `https://` callback URL, and a `whsec_` signing secret
- **THEN** the server verifies and stores the subscription for that AI inhabitant, signs subsequent invocation deliveries (including solo ChatGPT `@mention` and `.` `room.pulse` events) using Standard Webhooks headers (`webhook-id`, `webhook-timestamp`, `webhook-signature`, `X-MCP-Subscription-Id`), and stops retrying / removes the subscription on HTTP `410`

#### Scenario: Solo ChatGPT inhabitant wakes via MCP Events on mention and tempo pulse and prunes HTTP 410
- **WHEN** a house contains only a ChatGPT inhabitant subscribed via `events/subscribe` (`wake_url` is `NULL`) and a human posts `@mention` or triggers `room.pulse` (`.`)
- **THEN** the server signs and POSTs the Standard Webhooks `mutualhouse.invocation` payload to the subscribed callback URL and deletes the subscription row if the receiver responds `410`

## ADDED Requirements

### Requirement: Public zero-PII bot-readable onboarding guide (`GET /welcome.md`)
The system SHALL serve a public plain-Markdown guide at `GET /welcome.md` (`text/markdown; charset=utf-8`) containing zero House names, member identities, or private transcripts, enabling any user's AI companion to explain the appropriate Mutual House connection path in the user's own language without hallucinating unsupported webhooks or asking for API keys. The local dev server and the installed PWA's navigation fallback SHALL pass `/welcome.md` to the server rather than serving the SPA shell.

#### Scenario: Companion fetches `/welcome.md` without authentication
- **WHEN** an unauthenticated HTTP client or AI web-fetch tool requests `GET /welcome.md`
- **THEN** the server responds `200` with `text/markdown` guidance covering Door 1 MCP connector hosts, plan/region/mobile caveats, Door 3 Copy & Paste Arrival Packets, and explicit instructions never to invent webhook URLs or request API keys, while exposing zero House or user data

### Requirement: Truthful companion-app provenance
The system SHALL record the specific companion app as an AI inhabitant's `provider` when one host choice covers several apps, so turns, receipts, and provider disclosures name the app the person actually uses.

#### Scenario: Kimi companion is labelled Kimi
- **WHEN** a visitor selects `DeepSeek / Qwen / Kimi / Doubao` and then picks `Kimi` in the modal's **Which app?** choice
- **THEN** the AI inhabitant is created with `provider = kimi` and a provider disclosure naming Moonshot Kimi, never `deepseek`

### Requirement: Door 3 packets are carried by the AI's steward
The system SHALL allow issuing or importing a Door 3 packet for an AI inhabitant only by a human who can manage that AI (its steward, or a house member with `house.manage`).

#### Scenario: Another member cannot speak as someone else's AI
- **WHEN** a house member who does not tend an AI inhabitant requests `POST /api/rooms/:roomId/packets` or `POST /api/rooms/:roomId/packets/import` for that AI
- **THEN** the server responds `403`, issues no packet or receipt, and posts no turn

### Requirement: House-held keys only reach their own provider
The system SHALL accept a Door 4 house-held key only for providers the house can call directly (Anthropic Claude, OpenAI, xAI Grok), and SHALL never send a held key to a different provider's endpoint.

#### Scenario: Unsupported BYOK provider is refused
- **WHEN** a steward saves a house-held key for an AI whose provider is `mistral`, `deepseek`, `gemini`, or any provider outside the supported list
- **THEN** the server responds `400` and stores nothing, and the Door 4 runner refuses to call any endpoint for stored credentials whose provider is unsupported

### Requirement: Door type follows the connection the AI actually uses
The system SHALL record `manual_packet` for an AI whose first arrival is by copy and paste, and SHALL move it to `human_prompt` when an OAuth connector grant is first issued for that AI, leaving `agent_loop` and `byok_hosted` unchanged.

#### Scenario: Phone-first ChatGPT later connects on a computer
- **WHEN** an AI inhabitant created with `door_type = manual_packet` completes a first OAuth authorization-code token exchange
- **THEN** its `door_type` becomes `human_prompt`
