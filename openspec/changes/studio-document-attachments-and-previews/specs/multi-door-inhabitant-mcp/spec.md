## MODIFIED Requirements

### Requirement: MCP `house_search` and receipted `house_read_attachment` for private R2 media and PDFs
The system SHALL expose a `house_search` MCP tool for Seal-safe full-text queries across episodes, turns, and attachment transcripts/extracted text, and a `house_read_attachment` MCP tool allowing an AI inhabitant with `room.read` on the attachment's room (and visibility on its parent turn) to inspect private room attachments—atomically recording a `ReadReceipt`, returning native MCP image content (`{ type: "image", data, mimeType }`) for raster images, extracting, caching, and returning per-page text (with optional `fromPage` / `toPage` pagination) for PDF documents, and extracting, caching, and returning UTF-8 text for Studio & Hearth documents (`.md`, `.markdown`, `.txt`, `.csv`, `.tsv`, `.html`, `.svg`, and OpenXML `.docx`, `.pptx`, `.xlsx`) without exposing permanent public storage URLs.

#### Scenario: AI inhabitant reads an uploaded PDF and searches it later
- **WHEN** a human uploads a PDF into `#common-room` and an AI inhabitant calls `house_read_attachment({ attachmentId })`
- **THEN** the server verifies room and Seal visibility, extracts and caches the PDF's text on the attachment record, records a `ReadReceipt` referencing that `attachmentId`, returns the requested page text to the AI, and makes the extracted PDF text discoverable via subsequent `house_search` queries

#### Scenario: AI inhabitant inspects a room image via native MCP multimodal content
- **WHEN** an AI inhabitant calls `house_read_attachment({ attachmentId })` for a committed room image on an unsealed turn
- **THEN** the server records a `ReadReceipt` and returns the image bytes from private storage as a native MCP `image` content block without minting an unauthenticated public URL

#### Scenario: AI inhabitant reads and searches an attached Markdown, CSV, HTML, or Office document
- **WHEN** a human attaches a `.md`, `.txt`, `.csv`, `.html`, or `.docx` file to a turn in `#common-room` and an AI inhabitant calls `house_read_attachment({ attachmentId })` or `house_search`
- **THEN** the server extracts and caches the document's readable text in `attachments.transcript_text`, records a `ReadReceipt` referencing `attachmentId` upon `house_read_attachment`, returns the text content to the AI inhabitant, and indexes the text for Seal-safe `house_search` queries
