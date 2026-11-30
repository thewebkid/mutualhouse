<script setup>
import { computed } from 'vue';
import { globalState } from '../lib/state.js';
import { leaveActiveRoomCall, startRoomCall } from '../lib/webrtc-peer.js';
import { dockCallPopout, focusCallPopout } from '../lib/call-popout.js';
import { useCallElapsed } from '../lib/call-elapsed.js';
import AppIcon from './AppIcon.vue';

/**
 * The call, out of the way. Shows above whichever room or House page you are on:
 *  - someone has opened a call in this room (a way in),
 *  - you are in a call and have folded the theater away (a way back),
 *  - the call is in its own window (a way to bring it forward, or dock it).
 * While the theater overlay is up it covers everything, so no bar is shown.
 */
const props = defineProps({
  house: { type: Object, required: true },
  room: { type: Object, default: null },
});

const call = globalState.call;
const elapsed = useCallElapsed();

const inCall = computed(() => call.status !== 'idle');
const callRoom = computed(() => props.house.getRoom(call.roomId));
const where = computed(() => (callRoom.value ? `#${callRoom.value.slug}` : 'a room'));
const elsewhere = computed(() => inCall.value && call.roomId !== props.room?.id);

const canPopOut =
  typeof window !== 'undefined' && typeof window.open === 'function' && window.matchMedia?.('(pointer: fine)').matches;

// Someone else has a call open in the room being viewed and we are not in any call
const openByOther = computed(() => !inCall.value && Boolean(props.room?.callSession?.isActive));
const roomIsFull = computed(() => Boolean(props.room?.callSession?.isFull));
const otherNames = computed(() => {
  const viewerId = props.house.viewer?.id;
  const names = (props.room?.callSession?.participants ?? [])
    .filter((p) => p.inhabitantId !== viewerId)
    .map((p) => props.house.getInhabitant(p.inhabitantId)?.name ?? 'Someone');
  return names.length ? names.join(', ') : 'Someone';
});

const mode = computed(() => {
  if (inCall.value && call.viewMode === 'minimized') return 'minimized';
  if (inCall.value && call.viewMode === 'popout') return 'popout';
  if (openByOther.value) return 'invite';
  return null;
});

// These two run straight from the click, so a pop-up window is still allowed to open
function join() {
  startRoomCall();
}
function joinInWindow() {
  startRoomCall({ popout: true });
}
</script>

<template>
  <section v-if="mode" class="call-strip" :aria-label="mode === 'invite' ? 'Call in this room' : 'Your call'">
    <span class="presence-dot" :class="mode === 'invite' ? 'presence-dot--connected' : 'presence-dot--participating'"></span>

    <template v-if="mode === 'invite'">
      <span class="label row-grow">
        {{ roomIsFull ? 'A call is in progress in this room.' : `${otherNames} has opened a call in this room.` }}
      </span>
      <button v-if="!roomIsFull && canPopOut" type="button" class="btn btn--sm" @click="joinInWindow">
        <AppIcon name="external" /> Join in a window
      </button>
      <button v-if="!roomIsFull" type="button" class="btn btn--sm btn--primary" @click="join">
        <AppIcon name="video" /> Join
      </button>
    </template>

    <template v-else-if="mode === 'minimized'">
      <span class="label row-grow">
        In a call in {{ where }}<template v-if="elapsed"> · {{ elapsed }}</template>
        <template v-if="elsewhere"> (you're looking at another room)</template>
      </span>
      <button type="button" class="btn btn--sm btn--primary" @click="call.viewMode = 'theater'">
        <AppIcon name="video" /> Return to call
      </button>
      <button type="button" class="btn btn--sm btn--danger" @click="leaveActiveRoomCall">
        <AppIcon name="phone-off" /> Leave
      </button>
    </template>

    <template v-else>
      <span class="label row-grow">
        In a call in {{ where }}, in its own window<template v-if="elapsed"> · {{ elapsed }}</template>
      </span>
      <button type="button" class="btn btn--sm btn--primary" @click="focusCallPopout">
        <AppIcon name="external" /> Bring call to front
      </button>
      <button type="button" class="btn btn--sm" @click="dockCallPopout">
        <AppIcon name="dock" /> Dock here
      </button>
      <button type="button" class="btn btn--sm btn--danger" @click="leaveActiveRoomCall">
        <AppIcon name="phone-off" /> Leave
      </button>
    </template>
  </section>
</template>
