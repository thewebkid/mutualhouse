<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { globalState } from '../lib/state.js';
import { startRoomCall } from '../lib/webrtc-peer.js';
import { weaveLabel } from '../lib/turn-display.js';
import AppIcon from './AppIcon.vue';

/**
 * What a room lets you do besides talk: start a call, and an "About this room" button whose flyout
 * holds the rest (the room's purpose, the copy & paste packet, quick House Memory). Used in the room
 * strip on tablet and desktop and, `compact`, in the phone topbar. The flyout is a popover beside the
 * button, and a bottom sheet on a phone.
 *
 * This is about the *room*. How the house looks to you (theme, text size, density, turn numbers) is
 * personal, not the room's, and lives behind the gear in the rail's foot (DisplaySettings.vue).
 *
 * Rooms are always on authorized auto: every turn is offered to the AIs, and the room stops itself
 * after a few AI turns in a row until a person speaks. There is nothing to choose, so the only
 * pacing the room ever shows is that it is waiting for someone.
 */
const props = defineProps({
  house: { type: Object, required: true },
  room: { type: Object, required: true },
  compact: { type: Boolean, default: false }, // the topbar already says whether the room is waiting
});

const ui = globalState.ui;
const open = ref(false);
const pos = ref(null);
const pop = ref(null);
let trigger = null;

const hasAi = computed(() => props.house.aiInhabitants.length > 0);
const inCallHere = computed(
  () => globalState.call.status !== 'idle' && globalState.call.roomId === props.room.id
);

// Someone who owes the room an episode summary, while their claim is live. The clock tick lets the line
// disappear on its own if the summary never comes, without waiting for another room event.
const clock = ref(Date.now());
let clockTimer = null;
onMounted(() => {
  clockTimer = setInterval(() => (clock.value = Date.now()), 15000);
});
const weavingLine = computed(() => {
  clock.value; // re-evaluate as time passes
  const lease = props.room.activeWeaveLease;
  if (!lease) return '';
  const name = lease.inhabitant?.name ?? lease.inhabitantName ?? 'Someone';
  // Turn numbers are only quoted when the reader has chosen to see them
  return weaveLabel({ name, fromSeq: lease.fromSeq, toSeq: lease.toSeq, showNumbers: ui.turnNumbers });
});
const waitingLine = computed(() => (props.room.paused ? 'The AIs are waiting for a person to speak' : ''));

function joinCall() {
  startRoomCall();
}

function openInspector(tab) {
  ui.inspectorTab = ui.inspectorTab === tab ? null : tab;
  close();
}

function toggle(ev) {
  if (open.value) {
    close();
    return;
  }
  trigger = ev.currentTarget;
  const phone = window.matchMedia('(max-width: 767px)').matches;
  if (!phone && trigger) {
    const rect = trigger.getBoundingClientRect();
    const width = Math.min(344, window.innerWidth - 16);
    // The cog sits at the right edge, so the card hugs the trigger's right side when it would overflow
    let left = rect.left;
    if (left + width > window.innerWidth - 8) left = rect.right - width;
    left = Math.max(8, left);
    pos.value = { top: `${rect.bottom + 8}px`, left: `${left}px`, width: `${width}px` };
  } else {
    pos.value = null;
  }
  open.value = true;
}

function close(returnFocus = false) {
  open.value = false;
  if (returnFocus === true) nextTick(() => trigger?.focus());
}

function onKeydown(ev) {
  if (ev.key === 'Escape') close(true);
}

function onDocPointer(ev) {
  if (pop.value?.contains(ev.target) || trigger?.contains(ev.target)) return;
  close();
}

// Scrolling the timeline folds the flyout away; scrolling inside the flyout must not
function onScroll(ev) {
  if (pop.value?.contains(ev.target)) return;
  close();
}

watch(open, (isOpen) => {
  const on = isOpen ? 'addEventListener' : 'removeEventListener';
  document[on]('keydown', onKeydown);
  document[on]('pointerdown', onDocPointer);
  window[on]('scroll', onScroll, { capture: true });
});

watch(() => props.room.id, () => close());

onBeforeUnmount(() => {
  clearInterval(clockTimer);
  document.removeEventListener('keydown', onKeydown);
  document.removeEventListener('pointerdown', onDocPointer);
  window.removeEventListener('scroll', onScroll, { capture: true });
});
</script>

<template>
  <div class="room-controls" :class="{ 'room-controls--compact': compact }">
    <template v-if="!compact">
      <span v-if="waitingLine" class="room-note is-held" aria-live="polite">{{ waitingLine }}</span>
      <span v-if="weavingLine" class="room-note" aria-live="polite">{{ weavingLine }}</span>
    </template>

    <div class="room-controls-buttons">
      <button
        v-if="!inCallHere"
        type="button"
        class="icon-btn icon-btn--outline"
        :disabled="globalState.call.status === 'joining'"
        title="Join an audio or video call"
        aria-label="Join an audio or video call"
        @click="joinCall"
      >
        <AppIcon name="video" />
      </button>
      <button
        type="button"
        class="icon-btn icon-btn--outline"
        :class="{ 'is-active': open }"
        aria-haspopup="dialog"
        :aria-expanded="open"
        title="About this room"
        aria-label="About this room"
        @click="toggle"
      >
        <AppIcon name="info" />
      </button>
    </div>

    <Teleport to="body">
      <span v-if="open" class="room-flyout-scrim" aria-hidden="true" @click="close()"></span>
      <div
        v-if="open"
        ref="pop"
        class="room-flyout"
        :style="pos ? { top: pos.top, left: pos.left, width: pos.width } : undefined"
        role="dialog"
        :aria-label="`About ${room.name}`"
      >
        <div class="room-flyout-head">
          <div class="room-flyout-who">
            <p class="room-flyout-title">#{{ room.slug }}</p>
            <p v-if="room.purpose" class="meta">{{ room.purpose }}</p>
            <p v-if="waitingLine" class="meta is-held" aria-live="polite">{{ waitingLine }}</p>
            <p v-if="weavingLine" class="meta" aria-live="polite">{{ weavingLine }}</p>
          </div>
          <button type="button" class="icon-btn" aria-label="Close" @click="close(true)">
            <AppIcon name="close" />
          </button>
        </div>

        <section class="room-flyout-section context-menu" aria-label="Room tools">
          <button v-if="hasAi" type="button" @click="openInspector('packet')">
            <AppIcon name="packet" /> Copy &amp; paste packet
          </button>
          <button type="button" @click="openInspector('memory')">
            <AppIcon name="memory" /> Quick House Memory
          </button>
        </section>
      </div>
    </Teleport>
  </div>
</template>
