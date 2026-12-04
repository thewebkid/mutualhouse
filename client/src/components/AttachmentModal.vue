<script setup>
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { globalState } from '../lib/state.js';
import { attachmentFileUrl } from '../lib/attachment-links.js';
import AppIcon from './AppIcon.vue';
import AttachmentViewer from './AttachmentViewer.vue';

const props = defineProps({
  house: { type: Object, required: true },
  room: { type: Object, required: true },
});

const ui = globalState.ui;
const dialog = ref(null);

// The attachment open in the modal, resolved live from the room's turns.
const att = computed(() => {
  if (!ui.modalAttachmentId || !props.room) return null;
  for (const turn of props.room.turns) {
    const found = turn.attachments?.find((a) => a.id === ui.modalAttachmentId);
    if (found) return found;
  }
  return null;
});

function close() {
  ui.modalAttachmentId = null;
}

function fileHref(a, opts) {
  return attachmentFileUrl(props.room.id, a.id, opts);
}

// Escape closes this and nothing else. Captured on the window so it wins over the call theater's
// own Escape (which minimizes the call) when the modal is open above it.
function onKeydown(ev) {
  if (ev.key !== 'Escape') return;
  ev.stopImmediatePropagation();
  ev.preventDefault();
  close();
}

const FOCUSABLE = 'a[href], button:not([disabled]), iframe, [tabindex]:not([tabindex="-1"])';

// Keep Tab inside the dialog while it is open.
function trapTab(ev) {
  const items = [...(dialog.value?.querySelectorAll(FOCUSABLE) ?? [])];
  if (!items.length) {
    ev.preventDefault();
    return;
  }
  const first = items[0];
  const last = items[items.length - 1];
  if (ev.shiftKey && (document.activeElement === first || document.activeElement === dialog.value)) {
    ev.preventDefault();
    last.focus();
  } else if (!ev.shiftKey && document.activeElement === last) {
    ev.preventDefault();
    first.focus();
  }
}

let returnFocusTo = null;
let previousOverflow = '';

function onOpen() {
  returnFocusTo = document.activeElement;
  previousOverflow = document.body.style.overflow;
  document.body.style.overflow = 'hidden';
  window.addEventListener('keydown', onKeydown, true);
  nextTick(() => dialog.value?.focus());
}

function onClose() {
  window.removeEventListener('keydown', onKeydown, true);
  document.body.style.overflow = previousOverflow;
  if (returnFocusTo && document.contains(returnFocusTo)) returnFocusTo.focus?.();
  returnFocusTo = null;
}

watch(
  () => Boolean(att.value),
  (open, wasOpen) => {
    if (open && !wasOpen) onOpen();
    else if (!open && wasOpen) onClose();
  }
);

onBeforeUnmount(() => {
  if (att.value) onClose();
});
</script>

<template>
  <Teleport to="body">
    <Transition name="fade">
      <div v-if="att" class="att-modal-scrim" @click.self="close">
        <div
          ref="dialog"
          class="att-modal"
          role="dialog"
          aria-modal="true"
          :aria-label="att.fileName"
          tabindex="-1"
          @keydown.tab="trapTab"
        >
          <header class="att-modal-head">
            <div class="att-modal-title">
              <span class="file-glyph file-glyph--sm">{{ att.badgeLabel || 'FILE' }}</span>
              <div class="att-modal-name">
                <strong>{{ att.fileName }}</strong>
                <span class="meta" v-if="att.pageCount">{{ att.pageCount }} pages</span>
              </div>
            </div>
            <div class="att-modal-actions">
              <a
                v-if="att.canOpenInNewTab"
                :href="fileHref(att)"
                target="_blank"
                rel="noopener"
                class="icon-btn"
                title="Open in a new tab"
                aria-label="Open in a new tab"
              >
                <AppIcon name="external" />
              </a>
              <a
                :href="fileHref(att, { download: true })"
                :download="att.fileName"
                class="icon-btn"
                title="Download"
                aria-label="Download"
              >
                <AppIcon name="download" />
              </a>
              <button type="button" class="icon-btn" aria-label="Close" @click="close">
                <AppIcon name="close" />
              </button>
            </div>
          </header>
          <div class="att-modal-body">
            <AttachmentViewer :house="house" :room="room" :attachment="att" density="full" />
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style lang="scss" scoped>
.att-modal-scrim {
  position: fixed;
  inset: 0;
  // Above the call theater (110): this modal also opens from the call's chat drawer.
  z-index: 120;
  display: grid;
  place-items: center;
  padding: var(--space-4);
  background: var(--overlay);
}

.att-modal {
  display: flex;
  flex-direction: column;
  width: min(64rem, 100%);
  max-height: calc(100dvh - 2 * var(--space-4));
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  border-radius: var(--radius-xl);
  box-shadow: 0 24px 64px var(--shadow-lg);
  overflow: hidden;

  &:focus {
    outline: none;
  }
}

.att-modal-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  padding: var(--space-3) var(--space-4);
  border-bottom: 1px solid var(--border-light);
}

.att-modal-title {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  min-width: 0;
}

.att-modal-name {
  display: flex;
  flex-direction: column;
  min-width: 0;

  strong {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--text-heading);
  }
}

.att-modal-actions {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  flex: none;
}

.att-modal-body {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: var(--space-4);
}

.fade-enter-active,
.fade-leave-active {
  transition: opacity var(--duration) var(--ease);
}
.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}

.file-glyph--sm {
  width: 2rem;
  height: 2.5rem;
  font-size: 0.6rem;
}
</style>
