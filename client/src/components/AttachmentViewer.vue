<script setup>
import { computed, ref, watch } from 'vue';
import { api } from '../lib/api.js';
import { attachmentFileUrl } from '../lib/attachment-links.js';
import { renderMarkdown } from '../lib/markdown.js';

const props = defineProps({
  house: { type: Object, required: true },
  room: { type: Object, required: true },
  attachment: { type: Object, required: true },
  // 'compact' fits the right-rail drawer; 'full' is the center modal.
  density: { type: String, default: 'full' },
});

const CSV_PREVIEW_ROWS = 500;

const content = ref(null);
const loading = ref(false);
const loadError = ref(null);
// HTML documents can be read rendered (sandboxed) or as source/text.
const htmlMode = ref('rendered');
// A PDF the browser's viewer cannot show (some phones show page one only) can be read as text.
const pdfAsText = ref(false);

const att = computed(() => props.attachment);
const kind = computed(() => att.value?.kind ?? 'file');
const isHtml = computed(() => kind.value === 'html');
const isProse = computed(() => ['markdown', 'text'].includes(kind.value));
const isCsv = computed(() => kind.value === 'csv');
const isPdf = computed(() => kind.value === 'pdf');
const isImage = computed(() => kind.value === 'image');

// A fresh signed URL on every open: the one the attachment carries expires after 15 minutes.
const fileUrl = computed(() => attachmentFileUrl(props.room.id, att.value.id));
const downloadUrl = computed(() => attachmentFileUrl(props.room.id, att.value.id, { download: true }));

// Markdown renders through the House's pipeline (marked + DOMPurify); plain text shows as-is in a pre.
const renderedProse = computed(() => {
  if (!content.value?.textContent) return '';
  if (kind.value === 'markdown') return renderMarkdown(content.value.textContent, { mentions: props.house?.inhabitants });
  return '';
});

// ---------------------------------------------------------------------------
// CSV / TSV: RFC 4180 parsing (quoted fields, doubled quotes, newlines inside quotes), BOM stripped
// ---------------------------------------------------------------------------

// The server marks a cut-off file with this line; it is a notice, not a row.
const TRUNCATION_MARK = /\n\n…\(truncated\)$/;

function parseDelimited(text, delimiter, maxRows) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 2;
          continue;
        }
        quoted = false;
      } else {
        cell += ch;
      }
      i += 1;
      continue;
    }
    if (ch === '"' && cell === '') {
      quoted = true;
    } else if (ch === delimiter) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      row.push(cell);
      cell = '';
      rows.push(row);
      row = [];
      if (rows.length > maxRows) return { rows, more: true };
    } else {
      cell += ch;
    }
    i += 1;
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return { rows, more: false };
}

const csvTable = computed(() => {
  if (!isCsv.value || content.value?.textContent == null) return null;
  const text = content.value.textContent.replace(/^\uFEFF/, '').replace(TRUNCATION_MARK, '');
  const isTsv = (att.value?.mimeType || '').includes('tab-separated') || /\.tsv$/i.test(att.value?.fileName || '');
  // The header plus the first CSV_PREVIEW_ROWS data rows.
  const { rows, more } = parseDelimited(text, isTsv ? '\t' : ',', CSV_PREVIEW_ROWS);
  const nonEmpty = rows.filter((r) => !(r.length === 1 && r[0] === ''));
  return { header: nonEmpty[0] ?? [], rows: nonEmpty.slice(1, CSV_PREVIEW_ROWS + 1), more };
});

// ---------------------------------------------------------------------------
// HTML: sandboxed, and inert even for what a sandbox allows (no network, no external resources)
// ---------------------------------------------------------------------------

const HTML_POLICY = "default-src 'none'; style-src 'unsafe-inline'; img-src data:";
const POLICY_META = `<meta http-equiv="Content-Security-Policy" content="${HTML_POLICY}">`;

// `sandbox=""` stops script, but a sandboxed page can still fetch images and styles: that would let a
// document phone home when someone merely reads it. The policy goes after <head> / the doctype so it
// does not push the document into quirks mode.
function withPolicy(html) {
  const head = /<head[^>]*>/i.exec(html);
  if (head) return html.slice(0, head.index + head[0].length) + POLICY_META + html.slice(head.index + head[0].length);
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html);
  if (doctype) return doctype[0] + POLICY_META + html.slice(doctype[0].length);
  return POLICY_META + html;
}

const htmlSrcdoc = computed(() => withPolicy(content.value?.textContent || ''));

// ---------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------

async function loadContent() {
  if (content.value || loading.value) return;
  loading.value = true;
  loadError.value = null;
  try {
    content.value = await api.getAttachmentContent(props.room.id, att.value.id);
  } catch (err) {
    loadError.value = err.message || 'This document could not be read.';
  } finally {
    loading.value = false;
  }
}

function reset() {
  content.value = null;
  loadError.value = null;
  loading.value = false;
  htmlMode.value = 'rendered';
  pdfAsText.value = false;
  // Images and PDFs render from the file link and need no text until a PDF is read as text.
  if (!isImage.value && !isPdf.value) loadContent();
}

function readPdfAsText() {
  pdfAsText.value = true;
  loadContent();
}

watch(() => att.value?.id, reset, { immediate: true });
</script>

<template>
  <div class="att-viewer" :class="`att-viewer--${density}`">
    <div v-if="loading" class="att-viewer-loading">
      <p class="meta">Opening {{ att.fileName }}…</p>
    </div>

    <div v-else-if="loadError" class="att-viewer-error">
      <p class="meta">{{ loadError }}</p>
    </div>

    <template v-else>
      <!-- Raster + SVG images (an <img> never runs an SVG's script) -->
      <div v-if="isImage" class="att-viewer-image">
        <img :src="fileUrl" :alt="att.alt || att.fileName" loading="lazy" />
      </div>

      <!-- PDF: the browser's own viewer inside a frame, with the extracted text as a fallback -->
      <div v-else-if="isPdf" class="att-viewer-pdf">
        <template v-if="!pdfAsText">
          <iframe :src="fileUrl" :title="att.fileName" class="att-viewer-frame"></iframe>
          <p class="meta att-viewer-note">
            Not showing?
            <button type="button" class="link-btn" @click="readPdfAsText">Read the extracted text</button>
            or <a :href="downloadUrl" :download="att.fileName">download the file</a>.
          </p>
        </template>
        <template v-else>
          <pre v-if="content?.textContent" class="att-viewer-source">{{ content.textContent }}</pre>
          <p v-else class="meta att-viewer-note">This PDF has no selectable text (it may be a scan).</p>
          <p v-if="content?.truncated" class="meta att-viewer-note">
            Showing the start of the text. <a :href="downloadUrl" :download="att.fileName">Download the full file</a>.
          </p>
        </template>
      </div>

      <!-- CSV / TSV tables -->
      <div v-else-if="isCsv && csvTable" class="att-viewer-csv">
        <div class="att-viewer-csv-scroll">
          <table>
            <thead>
              <tr><th v-for="(h, i) in csvTable.header" :key="i">{{ h }}</th></tr>
            </thead>
            <tbody>
              <tr v-for="(row, r) in csvTable.rows" :key="r">
                <td v-for="(cell, c) in row" :key="c">{{ cell }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p v-if="csvTable.more || content?.truncated" class="meta att-viewer-note">
          Showing the first {{ csvTable.rows.length }} rows.
          <a :href="downloadUrl" :download="att.fileName">Download the full file</a>.
        </p>
      </div>

      <!-- HTML: sandboxed render or source -->
      <div v-else-if="isHtml" class="att-viewer-html">
        <div class="att-viewer-html-bar">
          <button
            type="button"
            class="tab"
            :class="{ 'is-active': htmlMode === 'rendered' }"
            @click="htmlMode = 'rendered'"
          >Rendered</button>
          <button
            type="button"
            class="tab"
            :class="{ 'is-active': htmlMode === 'source' }"
            @click="htmlMode = 'source'"
          >Source</button>
        </div>
        <iframe
          v-if="htmlMode === 'rendered'"
          sandbox=""
          referrerpolicy="no-referrer"
          csp="default-src 'none'; style-src 'unsafe-inline'; img-src data:"
          :srcdoc="htmlSrcdoc"
          :title="att.fileName"
          class="att-viewer-frame"
        ></iframe>
        <pre v-else class="att-viewer-source">{{ content?.textContent }}</pre>
        <p v-if="content?.truncated" class="meta att-viewer-note">
          Showing the start of the file. <a :href="downloadUrl" :download="att.fileName">Download the full file</a>.
        </p>
      </div>

      <!-- Markdown / plain text prose -->
      <div v-else-if="isProse" class="att-viewer-prose">
        <div v-if="kind === 'markdown'" class="prose" v-html="renderedProse"></div>
        <pre v-else class="att-viewer-source">{{ content?.textContent }}</pre>
        <p v-if="content?.truncated" class="meta att-viewer-note">
          Showing the start of the file. <a :href="downloadUrl" :download="att.fileName">Download the full file</a>.
        </p>
      </div>

      <!-- Anything else: nothing to preview inline -->
      <div v-else class="att-viewer-empty">
        <p class="meta">This file downloads to your computer to open.</p>
      </div>
    </template>
  </div>
</template>

<style lang="scss" scoped>
.att-viewer {
  display: flex;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
  height: 100%;
}

.att-viewer-loading,
.att-viewer-error,
.att-viewer-empty {
  display: grid;
  place-items: center;
  padding: var(--space-6);
  text-align: center;
  min-height: 8rem;
}

.att-viewer-frame {
  width: 100%;
  height: 100%;
  min-height: 20rem;
  border: 1px solid var(--border-light);
  border-radius: var(--radius);
  background: var(--surface);
}

.att-viewer--full .att-viewer-frame {
  min-height: 60vh;
}

.att-viewer-image {
  display: grid;
  place-items: center;
  padding: var(--space-3);

  img {
    max-width: 100%;
    max-height: 70vh;
    height: auto;
    border-radius: var(--radius);
    border: 1px solid var(--border-light);
  }
}

.att-viewer-csv-scroll {
  overflow: auto;
  max-height: 100%;
  border: 1px solid var(--border-light);
  border-radius: var(--radius);

  table {
    border-collapse: collapse;
    width: 100%;
    font-size: 0.875rem;
  }

  th,
  td {
    padding: 0.35rem 0.6rem;
    text-align: left;
    border-bottom: 1px solid var(--border-light);
    white-space: nowrap;
  }

  th {
    position: sticky;
    top: 0;
    background: var(--bg-elevated);
    font-weight: 600;
  }
}

.att-viewer-note {
  margin-top: var(--space-2);
}

.link-btn {
  padding: 0;
  font: inherit;
  color: var(--primary);
  text-decoration: underline;
  background: none;
  border: 0;
  cursor: pointer;
}

.att-viewer-html-bar {
  display: flex;
  gap: var(--space-1);
  margin-bottom: var(--space-2);
}

.att-viewer-source {
  overflow: auto;
  max-height: 100%;
  padding: var(--space-3);
  font-family: var(--font-mono);
  font-size: 0.82rem;
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-word;
  background: var(--surface);
  border: 1px solid var(--border-light);
  border-radius: var(--radius);
}

.att-viewer-prose {
  overflow: auto;
  min-height: 0;

  .prose {
    font-size: 0.95rem;
  }
}
</style>
