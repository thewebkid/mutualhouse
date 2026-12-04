<script setup>
import { computed, onBeforeUnmount, watch } from 'vue';
import { globalState } from '../lib/state.js';
import AppIcon from './AppIcon.vue';
import AttachmentViewer from './AttachmentViewer.vue';

const props = defineProps({
  house: { type: Object, required: true },
  room: { type: Object, required: true },
});

const ui = globalState.ui;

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

function downloadUrl(a) {
  if (!a?.signedUrl) return null;
  const sep = a.signedUrl.includes('?') ? '&' : '?';
  return `${a.signedUrl}${sep}download=1`;
}

function onKeydown(ev) {
  if (ev.key === 'Escape') close();
}

watch(att, (a) => {
  if (a) window.addEventListener('keydown', onKeydown);
  else window.removeEventListener('keydown', onKeydown);
});

onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown));
</script>

<template>
  <Teleport to="body">
    <Transition name="fade">
      <div v-if="att" class="att-modal-scrim" @click.self="close">
        <div class="att-modal" role="dialog" aria-modal="true" :aria-label="att.fileName">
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
                :href="att.signedUrl"
                target="_blank"
                rel="noopener"
                class="icon-btn"
                title="Open in a new tab"
                aria-label="Open in a new tab"
              >
                <AppIcon name="external" />
              </a>
              <a
                v-if="downloadUrl(att)"
                :href="downloadUrl(att)"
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
  z-index: 90;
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
