<script setup>
import { nextTick, onMounted, ref, toRaw, watch } from 'vue';
import { globalState } from '../lib/state.js';
import { popoutTarget } from '../lib/call-popout.js';
import AppIcon from './AppIcon.vue';
import InhabitantMark from './InhabitantMark.vue';

/**
 * One participant's picture. Video only: sound comes from separate audio elements that stay in the main
 * window, so moving the call between the overlay, its own window and the minimized bar never cuts the audio.
 */
const props = defineProps({
  stream: { type: Object, default: null },
  inhabitant: { type: Object, default: null },
  label: { type: String, default: '' },
  // `cover` for faces; `contain` for a shared screen, which must never lose its edges
  fit: { type: String, default: 'cover' },
  mirrored: { type: Boolean, default: false },
  videoOn: { type: Boolean, default: true },
  micOff: { type: Boolean, default: false },
  // Text that stands in for the picture ("Connecting…", "Waiting for others to join…")
  note: { type: String, default: '' },
  sharing: { type: Boolean, default: false },
});

const video = ref(null);
const showPicture = () => Boolean(props.stream) && props.videoOn && !props.note;

function bind() {
  const el = video.value;
  if (!el) return;
  const next = props.stream ? toRaw(props.stream) : null;
  if (el.srcObject !== next) el.srcObject = next;
  // Moving a <video> into another window can leave it paused
  if (next) el.play?.().catch(() => {});
}

onMounted(bind);
watch(
  () => [props.stream, popoutTarget.value, globalState.call.viewMode],
  () => nextTick(bind),
  { flush: 'post' }
);
</script>

<template>
  <div class="call-tile" :class="{ 'is-mirrored': mirrored, 'is-contain': fit === 'contain', 'is-sharing': sharing }">
    <video v-show="showPicture()" ref="video" autoplay playsinline muted></video>
    <div v-if="!showPicture()" class="call-tile-empty">
      <InhabitantMark v-if="inhabitant" :inhabitant="inhabitant" large />
      <span v-if="note">{{ note }}</span>
      <span v-else-if="inhabitant && !videoOn">Camera off</span>
    </div>
    <span v-if="label" class="call-tile-label">
      <AppIcon v-if="micOff" name="mic-off" label="Muted" />
      {{ label }}
    </span>
  </div>
</template>
