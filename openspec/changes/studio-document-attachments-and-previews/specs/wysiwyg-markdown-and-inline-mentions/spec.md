## MODIFIED Requirements

### Requirement: WYSIWYG Markdown editing with canonical Markdown storage and `marked` rendering
The system SHALL provide a rich-text WYSIWYG editor across room turn composition, Onboarding Step 2 (*Our House Constitution*), the Constitution editor, and House Memory forms that allows inhabitants to format headings, bold, italic, strikethrough, blockquotes, bulleted and numbered lists, inline code, code blocks, and links visually (or via live Markdown input shortcuts such as `# `, `**bold**`, `*italic*`, `- `, `1. `, and `> `), while serializing the authored content strictly as canonical Markdown strings in the database and rendering read views with `marked` and `DOMPurify`.

#### Scenario: Authoring and formatting a turn in WYSIWYG serializes to clean Markdown
- **WHEN** a human formats words in the room composer using the Bold, Italic, Bullet list, or Link controls (or types Markdown shortcuts like `**belonging**`) and submits the turn
- **THEN** the editor displays the formatted text as WYSIWYG while typing, persists canonical Markdown (`**belonging**`, `- item`, `[label](https://...)`) in `turns.body` with its exact SHA-256 digest (`body_sha256`), and renders the posted turn in the timeline via `marked`

#### Scenario: Pasting raw Markdown into the WYSIWYG editor converts immediately to rich formatted blocks
- **WHEN** a human copies raw Markdown text (containing `#` headings, `*italic*` or `**bold**` spans, lists, blockquotes, or links) onto the clipboard and pastes it into the room composer or Constitution editor
- **THEN** the editor parses the pasted Markdown through `marked` and inserts formatted WYSIWYG blocks (headings, emphasis, list items, links) rather than literal unformatted `#` and `*` characters

#### Scenario: Pasting a URL over selected text creates a Markdown link
- **WHEN** a human highlights a phrase in the WYSIWYG editor and pastes an `http://` or `https://` URL (or uses the inline Link button / `Ctrl+K` / `Cmd+K` popover to insert or edit a link)
- **THEN** the selected phrase becomes a clickable link in the editor and serializes to `[phrase](url)` in the stored Markdown

#### Scenario: Pasting or dropping an image, PDF, or audio file in the room composer uploads to private storage
- **WHEN** a human pastes an image from the clipboard or drags, drops, or selects an image (including `.svg`), PDF, audio file, or Studio & Hearth document (`.md`, `.markdown`, `.txt`, `.csv`, `.tsv`, `.html`, `.docx`, `.xlsx`, `.pptx`, `.odt`, `.ods`, `.odp`, `.rtf`, `.epub`) in the room composer
- **THEN** the composer resolves the file's MIME type (falling back to its filename extension when `file.type` is empty), uploads the file directly through the House's presigned private storage pipeline (`R2` or `.data/r2-local` / database fallback), and attaches the committed attachment to the pending turn without embedding expiring signed URLs inside the permanent Markdown text

#### Scenario: Pending Markdown or plain-text attachment chip offers one-click insertion into the composer body
- **WHEN** a human drops or selects a `.md`, `.markdown`, or `.txt` file in the room composer and clicks `Insert into message` on its pending attachment chip instead of sending it as a file attachment
- **THEN** the composer reads the file's UTF-8 text into the WYSIWYG editor as formatted Markdown (preserving headings, lists, links, and `@mentions`) and removes the pending attachment chip from the turn
