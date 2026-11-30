<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, toRaw, watch } from 'vue';
import { globalState, showError } from '../lib/state.js';
import {
  leaveActiveRoomCall,
  toggleCallAudio,
  toggleCallVideo,
  toggleScreenShare,
} from '../lib/webrtc-peer.js';
import { dockCallPopout, openCallPopout, popoutTarget, popoutWindow } from '../lib/call-popout.js';
import { useCallElapsed } from '../lib/call-elapsed.js';
import AppIcon from './AppIcon.vue';
import CallTile from './CallTile.vue';
import RoomTimeline from './RoomTimeline.vue';
import TurnComposer from './TurnComposer.vue';

/**
 * The Call Theater: the whole show while you are in a call. A full-viewport overlay by default; on a desktop it
 * can pop out into its own window (the same live call, moved with <Teleport>) so the House stays readable; and
 * it can fold away into a slim bar (`CallBar`) with a one-tap way back.
 */
const props = defineProps({
  house: { type: Object, required: true },
});

const call = globalState.call;
const elapsed = useCallElapsed();

const STATUS_TEXT = {
  joining: 'Joining…',
  ringing: 'Waiting for others to join…',
  connecting: 'Connecting…',
  connected: 'Connected',
  reconnecting: 'Reconnecting…',
  failed: 'Connection failed',
};
const PEER_NOTE = { connecting: 'Connecting…', reconnecting: 'Reconnecting…', failed: 'Connection failed' };

const active = computed(() => call.status !== 'idle');
const showTheater = computed(() => active.value && call.viewMode !== 'minimized');
const inPopout = computed(() => call.viewMode === 'popout' && Boolean(popoutTarget.value));
const teleportTarget = computed(() => (inPopout.value ? popoutTarget.value : 'body'));

const callRoom = computed(() => props.house.getRoom(call.roomId));
const viewer = computed(() => props.house.viewer);
const canShareScreen = typeof navigator !== 'undefined' && Boolean(navigator.mediaDevices?.getDisplayMedia);
// A separate window only makes sense with a mouse and a desktop window manager
const canPopOut =
  typeof window !== 'undefined' && typeof window.open === 'function' && window.matchMedia?.('(pointer: fine)').matches;

const hasLocalVideo = computed(() => Boolean(call.localStream?.getVideoTracks().length));
const peerEntries = computed(() =>
  Object.entries(call.peers)
    .map(([id, p]) => ({ id, p, inhabitant: props.house.getInhabitant(id) }))
    .sort((a, b) => String(a.inhabitant?.name ?? a.id).localeCompare(String(b.inhabitant?.name ?? b.id)))
);

const tiles = computed(() => {
  const list = [
    {
      key: 'self',
      inhabitant: viewer.value,
      stream: call.localStream,
      label: `You${call.screenSharing ? ' · sharing screen' : ''}`,
      videoOn: call.videoEnabled && hasLocalVideo.value,
      micOff: !call.audioEnabled,
      note: '',
      mirrored: true,
    },
  ];
  for (const { id, p, inhabitant } of peerEntries.value) {
    list.push({
      key: id,
      inhabitant,
      stream: p.cameraStream,
      label: inhabitant?.name ?? 'Someone',
      videoOn: p.videoEnabled !== false,
      micOff: p.audioEnabled === false,
      note: PEER_NOTE[p.status] ?? '',
      mirrored: false,
    });
  }
  return list;
});

// Whoever is presenting: us (shown as a card, never as our own screen echoing back) or the first peer sharing
const presenter = computed(() => {
  if (call.screenSharing) return { self: true, name: 'You', stream: null };
  const found = peerEntries.value.find((e) => e.p.screenSharing);
  return found ? { self: false, name: found.inhabitant?.name ?? 'Someone', stream: found.p.screenStream } : null;
});
const presenting = computed(() => call.layout === 'presentation' && Boolean(presenter.value));
const waitingForOthers = computed(() => !peerEntries.value.length && call.status !== 'joining');

// Elapsed time and room name for the top bar
const roomLabel = computed(() => (callRoom.value ? `#${callRoom.value.slug}` : 'Room call'));
const statusText = computed(() => STATUS_TEXT[call.status] ?? call.status);
const statusDot = computed(() => (call.status === 'connected' ? 'presence-dot--participating' : 'presence-dot--connected'));

// ---------------------------------------------------------------------------
// Sound: audio elements that live in the main window whatever the video is doing
// ---------------------------------------------------------------------------
function bindAudio(el, stream) {
  if (!el) return;
  const next = stream ? toRaw(stream) : null;
  if (el.srcObject !== next) {
    el.srcObject = next;
    if (next) el.play?.().catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// Controls
// ---------------------------------------------------------------------------
async function share() {
  try {
    // Screen capture is only allowed from the window the click happened in
    await toggleScreenShare({ win: inPopout.value ? popoutWindow.value : null });
  } catch (err) {
    if (err?.name !== 'NotAllowedError' && err?.name !== 'AbortError') showError(err.message || 'Could not share the screen.');
  }
}

/** Must stay synchronous: the popup has to open before anything is awaited. */
function popOut() {
  openCallPopout();
}

function minimize() {
  call.viewMode = 'minimized';
}

function toggleChat() {
  call.chatOpen = !call.chatOpen;
}

const root = ref(null);
const fullscreen = ref(false);
function onFullscreenChange() {
  fullscreen.value = Boolean(root.value?.ownerDocument.fullscreenElement);
}
async function toggleFullscreen() {
  const el = root.value;
  if (!el) return;
  try {
    if (el.ownerDocument.fullscreenElement) await el.ownerDocument.exitFullscreen();
    else await el.requestFullscreen?.();
  } catch {
    // some browsers refuse; the overlay already fills the window
  }
}
watch(root, (el, prev) => {
  prev?.ownerDocument.removeEventListener('fullscreenchange', onFullscreenChange);
  el?.ownerDocument.addEventListener('fullscreenchange', onFullscreenChange);
});

// A quiet dot on the chat button when someone speaks in the room while the drawer is closed
const unread = ref(false);
watch(
  () => callRoom.value?.lastTurnSeq,
  (seq, prev) => {
    if (!call.chatOpen && prev !== undefined && seq > prev && showTheater.value) unread.value = true;
  }
);
watch(
  () => call.chatOpen,
  (open) => {
    if (open) unread.value = false;
  }
);

function onKeydown(ev) {
  // Escape never hangs up; it only folds the theater away
  if (ev.key === 'Escape' && showTheater.value && !inPopout.value && !document.fullscreenElement) minimize();
}
onMounted(() => window.addEventListener('keydown', onKeydown));
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown));

watch(showTheater, async (shown) => {
  if (!shown) return;
  await nextTick();
  root.value?.focus({ preventScroll: true });
});
</script>

<template>
  <!-- Sound stays in the main window so folding or moving the theater never cuts it off -->
  <div v-if="active" class="visually-hidden" aria-hidden="true">
    <audio
      v-for="(peer, id) in call.peers"
      :key="id"
      autoplay
      playsinline
      :ref="(el) => bindAudio(el, peer.cameraStream)"
    ></audio>
  </div>

  <Teleport :to="teleportTarget">
    <section
      v-if="showTheater"
      ref="root"
      class="call-theater"
      :class="{ 'is-popout': inPopout, 'is-presenting': presenting, 'has-chat': call.chatOpen }"
      role="dialog"
      :aria-modal="inPopout ? undefined : 'true'"
      aria-label="Room call"
      tabindex="-1"
    >
      <header class="call-top">
        <span class="presence-dot" :class="statusDot"></span>
        <div class="call-top-title">
          <strong>{{ roomLabel }}</strong>
          <span class="meta">{{ statusText }}<template v-if="elapsed"> · {{ elapsed }}</template></span>
        </div>

        <div class="call-top-tools">
          <div class="call-layout" role="group" aria-label="Call layout">
            <button
              type="button"
              class="icon-btn"
              :class="{ 'is-active': !presenting }"
              :aria-pressed="!presenting"
              aria-label="Grid layout"
              title="Everyone side by side"
              @click="call.layout = 'grid'"
            >
              <AppIcon name="layout-grid" />
            </button>
            <button
              type="button"
              class="icon-btn"
              :class="{ 'is-active': presenting }"
              :aria-pressed="presenting"
              :disabled="!presenter"
              aria-label="Presentation layout"
              :title="presenter ? 'Shared screen large' : 'Available while someone shares their screen'"
              @click="call.layout = 'presentation'"
            >
              <AppIcon name="layout-stage" />
            </button>
          </div>

          <button
            type="button"
            class="icon-btn call-chat-toggle"
            :class="{ 'is-active': call.chatOpen }"
            :aria-pressed="call.chatOpen"
            aria-label="Room chat"
            title="Room chat"
            @click="toggleChat"
          >
            <AppIcon name="chat" />
            <span v-if="unread" class="call-unread" aria-label="New messages"></span>
          </button>
          <button
            v-if="canPopOut && !inPopout"
            type="button"
            class="icon-btn"
            aria-label="Pop out call into its own window"
            title="Pop out into its own window"
            @click="popOut"
          >
            <AppIcon name="external" />
          </button>
          <button
            v-if="inPopout"
            type="button"
            class="icon-btn"
            aria-label="Dock call back into the main window"
            title="Dock back into the main window"
            @click="dockCallPopout"
          >
            <AppIcon name="dock" />
          </button>
          <button
            type="button"
            class="icon-btn"
            :class="{ 'is-active': fullscreen }"
            :aria-pressed="fullscreen"
            aria-label="Full screen"
            title="Full screen"
            @click="toggleFullscreen"
          >
            <AppIcon name="fullscreen" />
          </button>
          <button
            v-if="!inPopout"
            type="button"
            class="icon-btn"
            aria-label="Minimize call"
            title="Minimize — keeps the call going"
            @click="minimize"
          >
            <AppIcon name="minimize" />
          </button>
        </div>
      </header>

      <p v-if="call.popupBlocked && !inPopout" class="call-hint" role="status">
        Your browser blocked the pop-up window. To use one, allow pop-ups for this site from the icon at the right end
        of the address bar, then try again. The call keeps going here in the meantime.
        <button type="button" class="quiet-btn" @click="call.popupBlocked = false">Dismiss</button>
      </p>
      <p v-if="call.error" class="call-hint call-hint--error" role="alert">{{ call.error }}</p>

      <div class="call-main">
        <div class="call-canvas" :class="{ 'is-presenting': presenting }">
          <div v-if="presenting" class="call-presentation">
            <CallTile v-if="!presenter.self && presenter.stream" :stream="presenter.stream" fit="contain" :label="`${presenter.name} is presenting`" />
            <div v-else class="call-presentation-card">
              <AppIcon name="screen" />
              <p v-if="presenter.self">You're sharing your screen.</p>
              <p v-else>{{ presenter.name }} is starting to share…</p>
              <button v-if="presenter.self" type="button" class="btn btn--sm" @click="share">Stop sharing</button>
            </div>
          </div>

          <div class="call-tiles" :data-count="tiles.length + (waitingForOthers ? 1 : 0)">
            <CallTile
              v-for="t in tiles"
              :key="t.key"
              :stream="t.stream"
              :inhabitant="t.inhabitant"
              :label="t.label"
              :video-on="t.videoOn"
              :mic-off="t.micOff"
              :note="t.note"
              :mirrored="t.mirrored"
              :sharing="t.key === 'self' && call.screenSharing"
            />
            <CallTile v-if="waitingForOthers" note="Waiting for others to join…" />
          </div>
        </div>

        <aside v-if="call.chatOpen && callRoom" class="call-chat stage" aria-label="Room chat">
          <header class="call-chat-head">
            <strong>{{ roomLabel }}</strong>
            <button type="button" class="icon-btn icon-btn--sm" aria-label="Close chat" @click="call.chatOpen = false">
              <AppIcon name="close" />
            </button>
          </header>
          <RoomTimeline :house="house" :room="callRoom" />
          <TurnComposer :house="house" :room="callRoom" />
        </aside>
      </div>

      <footer class="call-dock">
        <button
          type="button"
          class="icon-btn icon-btn--outline"
          :class="{ 'is-active': !call.audioEnabled }"
          :aria-pressed="!call.audioEnabled"
          :aria-label="call.audioEnabled ? 'Mute microphone' : 'Unmute microphone'"
          @click="toggleCallAudio"
        >
          <AppIcon :name="call.audioEnabled ? 'mic' : 'mic-off'" />
        </button>
        <button
          type="button"
          class="icon-btn icon-btn--outline"
          :class="{ 'is-active': !call.videoEnabled }"
          :aria-pressed="!call.videoEnabled"
          :disabled="!hasLocalVideo"
          :aria-label="call.videoEnabled ? 'Turn camera off' : 'Turn camera on'"
          :title="hasLocalVideo ? '' : 'You joined without a camera'"
          @click="toggleCallVideo"
        >
          <AppIcon :name="call.videoEnabled ? 'video' : 'video-off'" />
        </button>
        <button
          v-if="canShareScreen"
          type="button"
          class="icon-btn icon-btn--outline"
          :class="{ 'is-active': call.screenSharing }"
          :aria-pressed="call.screenSharing"
          :aria-label="call.screenSharing ? 'Stop sharing screen' : 'Share screen'"
          @click="share"
        >
          <AppIcon name="screen" />
        </button>
        <button type="button" class="btn btn--sm btn--danger" @click="leaveActiveRoomCall">
          <AppIcon name="phone-off" /> Leave
        </button>
      </footer>

      <p class="call-caption">Peer-to-peer encrypted · AI inhabitants cannot hear or join room calls.</p>
    </section>
  </Teleport>
</template>
