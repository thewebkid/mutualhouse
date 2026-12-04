<script setup>
import { computed, ref, watch } from 'vue';
import { api } from '../lib/api.js';
import { renderMarkdown } from '../lib/markdown.js';

const props = defineProps({
  house: { type: Object, required: true },
  room: { type: Object, required: true },
  attachment: { type: Object, required: true },
  // 'compact' fits the right-rail drawer; 'full' is the center modal.
  density: { type: String, default: 'full' },
});

const content = ref(null);
const loading = ref(true);
const loadError = ref(null);
// HTML documents can be read rendered (sandboxed) or as source/text.
const htmlMode = ref('rendered');

const att = computed(() => props.attachment);
const kind = computed(() => att.value?.kind ?? 'file');
const isHtml = computed(() => kind.value === 'html');
const isProse = computed(() => ['markdown', 'text'].includes(kind.value));
const isCsv = computed(() => kind.value === 'csv');
const isPdf = computed(() => kind.value === 'pdf');
const isImage = computed(() => kind.value === 'image');

// Markdown renders through the House's pipeline; plain text shows as-is in a pre.
const renderedProse = computed(() => {
  if (!content.value?.textContent) return '';
  if (kind.value === 'markdown') return renderMarkdown(content.value.textContent, { mentions: props.house?.inhabitants });
  return '';
});

// A CSV/TSV text body becomes a scrollable table grid (first 500 rows).
const csvTable = computed(() => {
  if (!isCsv.value || !content.value?.textContent) return null;
  const text = content.value.textContent;
  const isTsv = (att.value?.mimeType || '').includes('tab-separated') || (att.value?.fileName || '').endsWith('.tsv');
  const delim = isTsv ? '\t' : ',';
  const rows = text.split(/\r?\n/).slice(0, 500).map((line) => parseCsvLine(line, delim));
  return { header: rows[0] ?? [], rows: rows.slice(1), total: text.split(/\r?\n/).length };
});

function parseCsvLine(line, delim) {
  const out = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') inQuotes = false;
      else cur += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === delim) { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}

async function load() {
  loading.value = true;
  loadError.value = null;
  content.value = null;
  // Images and PDFs don't need the text endpoint; they render from the signed URL.
  if (isImage.value || isPdf.value) {
    loading.value = false;
    return;
  }
  try {
    content.value = await api.getAttachmentContent(props.room.id, att.value.id);
  } catch (err) {
    loadError.value = err.message || 'This document could not be read.';
  } finally {
    loading.value = false;
  }
}

watch(() => att.value?.id, load, { immediate: true });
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
      <!-- Raster + SVG images -->
      <div v-if="isImage" class="att-viewer-image">
        <img :src="att.signedUrl" :alt="att.alt || att.fileName" loading="lazy" />
      </div>

      <!-- PDF: the browser's own viewer inside a frame -->
      <div v-else-if="isPdf" class="att-viewer-pdf">
        <iframe :src="att.signedUrl" :title="att.fileName" class="att-viewer-frame"></iframe>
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
        <p v-if="csvTable.total > 500" class="meta att-viewer-note">Showing first 500 of {{ csvTable.total }} rows.</p>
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
          :srcdoc="content?.textContent || ''"
          :title="att.fileName"
          class="att-viewer-frame"
        ></iframe>
        <pre v-else class="att-viewer-source">{{ content?.textContent }}</pre>
      </div>

      <!-- Markdown / plain text prose -->
      <div v-else-if="isProse" class="att-viewer-prose">
        <div v-if="kind === 'markdown'" class="prose" v-html="renderedProse"></div>
        <pre v-else class="att-viewer-source">{{ content?.textContent }}</pre>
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
