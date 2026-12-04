<script setup>
import { computed, onBeforeUnmount, onMounted, watch } from 'vue';
import { RouterLink, useRoute, useRouter } from 'vue-router';
import { isStarterKitId } from '@shared/lib/starter-kits.js';
import { globalState, getActiveRoom, openHouseOnboarding } from '../lib/state.js';
import { openHouseBySlug, selectRoom, stopRoomPolling } from '../lib/mut/house-orchestration.js';
import { leaveActiveRoomCall } from '../lib/webrtc-peer.js';
import AppIcon from '../components/AppIcon.vue';
import HouseRail from '../components/HouseRail.vue';
import RoomHeader from '../components/RoomHeader.vue';
import RoomControls from '../components/RoomControls.vue';
import CallStage from '../components/CallStage.vue';
import CallBar from '../components/CallBar.vue';
import SealControls from '../components/SealControls.vue';
import RoomTimeline from '../components/RoomTimeline.vue';
import TurnComposer from '../components/TurnComposer.vue';
import ReceiptDrawer from '../components/ReceiptDrawer.vue';
import AttachmentModal from '../components/AttachmentModal.vue';
import HouseMemoryView from '../components/HouseMemoryView.vue';
import ConstitutionView from '../components/ConstitutionView.vue';
import HousekeepingView from '../components/HousekeepingView.vue';
import HouseOnboardingWizard from '../components/HouseOnboardingWizard.vue';

const route = useRoute();
const router = useRouter();
const ui = globalState.ui;

const house = computed(() => {
  const h = globalState.activeHouse;
  return h && h.slug === route.params.slug ? h : null;
});
const room = computed(() => (house.value ? getActiveRoom() : null));
const view = computed(() => ui.activeHouseView);
const inspectorOpen = computed(() => Boolean(ui.inspectorTab));
// The Reader needs more width than a receipt: widen the drawer while a document is open in it.
const readerMode = computed(() => ui.inspectorTab === 'reader');

const VIEW_TITLES = {
  memory: 'House Memory',
  constitution: 'Constitution',
  housekeeping: 'Housekeeping',
};

const topbarTitle = computed(() => {
  if (ui.onboardingOpen) return 'House guide';
  if (view.value !== 'room') return VIEW_TITLES[view.value];
  return room.value ? room.value.name : house.value?.name ?? '';
});

// A room that has stopped to wait for a person says so on the topbar, since the phone has no room strip
const inRoomView = computed(() => view.value === 'room' && Boolean(room.value) && !ui.onboardingOpen);
const topbarSubtitle = computed(() =>
  inRoomView.value && room.value.paused ? 'The AIs are waiting for you' : house.value?.name ?? ''
);

async function load(slug, roomSlug) {
  if (!slug) return;
  ui.inspectorTab = null;
  ui.mobileNavOpen = false;
  try {
    await openHouseBySlug(slug, roomSlug || null);
  } catch {
    // openHouseBySlug already surfaces the error banner
  }
}

// Arriving from the formation page (?welcome=1) opens the walkthrough once the house is in hand.
// The marker is removed from the address right away so a refresh does not start it over.
function consumeWelcomeQuery() {
  if (route.query.welcome !== '1' || !house.value) return;
  const kit = typeof route.query.kit === 'string' && isStarterKitId(route.query.kit) ? route.query.kit : null;
  openHouseOnboarding(kit, 1);
  const { welcome, kit: _kit, ...rest } = route.query;
  router.replace({ query: rest });
}

onMounted(async () => {
  await load(route.params.slug, route.params.roomSlug);
  consumeWelcomeQuery();
});

watch(
  () => route.params.slug,
  (slug, prev) => {
    if (slug && slug !== prev) {
      ui.onboardingOpen = false;
      load(slug, route.params.roomSlug);
    }
  }
);

watch(
  () => route.params.roomSlug,
  (roomSlug) => {
    if (!house.value || !roomSlug) return;
    if (roomSlug === globalState.activeRoomSlug && ui.activeHouseView === 'room') return;
    selectRoom(roomSlug);
  }
);

function closeOverlays() {
  ui.mobileNavOpen = false;
  ui.inspectorTab = null;
}

function onKeydown(ev) {
  if (ev.key === 'Escape' && (ui.mobileNavOpen || ui.inspectorTab)) closeOverlays();
}

onMounted(() => window.addEventListener('keydown', onKeydown));

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown);
  ui.onboardingOpen = false;
  stopRoomPolling();
  if (globalState.call.status !== 'idle') leaveActiveRoomCall();
  closeOverlays();
  ui.replyingToTurnId = null;
});

function openQuickMemory() {
  ui.inspectorTab = ui.inspectorTab === 'memory' ? null : 'memory';
}
</script>

<template>
  <div class="shell" :class="{ 'is-nav-open': ui.mobileNavOpen, 'has-drawer': inspectorOpen && house, 'reader-open': readerMode && house }">
    <header class="topbar">
      <button
        type="button"
        class="icon-btn"
        aria-label="Open rooms and inhabitants"
        :aria-expanded="ui.mobileNavOpen"
        @click="ui.mobileNavOpen = true"
      >
        <AppIcon name="menu" />
      </button>
      <div class="topbar-title">
        <strong>{{ topbarTitle }}</strong>
        <span v-if="house">{{ topbarSubtitle }}</span>
      </div>
      <RoomControls v-if="house && inRoomView" compact :house="house" :room="room" />
      <button
        v-else-if="house"
        type="button"
        class="icon-btn"
        :class="{ 'is-active': ui.inspectorTab === 'memory' }"
        aria-label="Quick House Memory"
        @click="openQuickMemory"
      >
        <AppIcon name="memory" />
      </button>
    </header>

    <div class="scrim scrim--nav" :class="{ 'is-visible': ui.mobileNavOpen }" @click="ui.mobileNavOpen = false"></div>

    <aside class="rail" aria-label="House navigation">
      <HouseRail v-if="house" :house="house" />
    </aside>

    <main class="stage">
      <!-- The way into, or back to, a call: shown above every room and House page -->
      <CallBar v-if="house" :house="house" :room="room" />

      <div v-if="!house" class="loading-veil">
        <div v-if="globalState.loadingHouse || !globalState.errorBanner">
          <p class="serif-line">Opening the house…</p>
        </div>
        <div v-else class="stack">
          <p class="serif-line">This house couldn't be opened.</p>
          <RouterLink to="/houses" class="btn">Your houses</RouterLink>
        </div>
      </div>

      <!-- The walkthrough takes the stage when asked for; closing it returns to whatever was open -->
      <div v-else-if="ui.onboardingOpen" class="stage-scroll">
        <div class="view-body leaf">
          <HouseOnboardingWizard :house="house" />
        </div>
      </div>

      <template v-else-if="view === 'room'">
        <template v-if="room">
          <RoomHeader :house="house" :room="room" />
          <div class="stage-bands">
            <SealControls :house="house" :room="room" />
          </div>
          <RoomTimeline :house="house" :room="room" />
          <TurnComposer :house="house" :room="room" />
        </template>
        <div v-else class="loading-veil">
          <p class="serif-line">This house has no rooms yet. Begin one from the rail.</p>
        </div>
      </template>

      <div v-else class="stage-scroll">
        <div class="view-body leaf">
          <HouseMemoryView v-if="view === 'memory'" :house="house" :room="room" />
          <ConstitutionView v-else-if="view === 'constitution'" :house="house" />
          <HousekeepingView v-else-if="view === 'housekeeping'" :house="house" />
        </div>
      </div>
    </main>

    <div class="scrim" :class="{ 'is-visible': inspectorOpen && house }" @click="ui.inspectorTab = null"></div>

    <aside class="drawer" aria-label="Inspector">
      <ReceiptDrawer v-if="house" :house="house" :room="room" />
    </aside>

    <!-- Center attachment previewer (PDF, CSV, image, expanded reader) -->
    <AttachmentModal v-if="house && room" :house="house" :room="room" />

    <!-- The Call Theater: a full-viewport overlay (or its own window) while you are in a call -->
    <CallStage v-if="house" :house="house" />
  </div>
</template>
