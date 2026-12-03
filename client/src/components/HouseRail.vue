<script setup>
import { computed, nextTick, onBeforeUnmount, reactive, ref } from 'vue';
import { RouterLink, useRouter } from 'vue-router';
import { slugify } from '@shared/lib/model-util.js';
import { canConfigureAi, canInviteAi, canModerateAiParticipation } from '@shared/models/inhabitant.js';
import { globalState, openHouseOnboarding, showError, showNotice, toggleTheme } from '../lib/state.js';
import {
  createRoomInHouse,
  setHumanRole,
  setInhabitantParticipation,
  wakeInhabitantInRoom,
} from '../lib/mut/house-orchestration.js';
import { signatureStyle } from '../lib/signature.js';
import AppIcon from './AppIcon.vue';
import HelpTip from './HelpTip.vue';
import InhabitantMark from './InhabitantMark.vue';
import DepartAiModal from './DepartAiModal.vue';
import DisplaySettings from './DisplaySettings.vue';
import InhabitantProfileModal from './InhabitantProfileModal.vue';
import WelcomeAiModal from './WelcomeAiModal.vue';

const props = defineProps({
  house: { type: Object, required: true },
});

const router = useRouter();
const ui = globalState.ui;

const VIEWS = [
  { id: 'room', label: 'Rooms', icon: 'home' },
  { id: 'memory', label: 'House Memory', icon: 'memory' },
  { id: 'constitution', label: 'Constitution', icon: 'scroll' },
  { id: 'housekeeping', label: 'Housekeeping', icon: 'sliders' },
];

const viewer = computed(() => props.house.viewer);
const rooms = computed(() => props.house.activeRooms);
const ais = computed(() => props.house.aiInhabitants);

// The household as a tree: each human in the order they joined, the AIs they welcomed beneath them.
// Nesting shows whose companion is whose; it is not a ranking.
const collapsed = reactive({}); // human id -> true when their AIs are folded away
const tree = computed(() => props.house.householdTree);
const treeRows = computed(() => {
  const rows = [];
  for (const { human, companions } of tree.value.branches) {
    const folded = Boolean(collapsed[human.id]);
    rows.push({ key: human.id, inh: human, depth: 0, foldable: companions.length > 0, folded });
    if (!folded) for (const ai of companions) rows.push({ key: ai.id, inh: ai, depth: 1 });
  }
  if (tree.value.houseCompanions.length) {
    rows.push({ key: 'house-companions', heading: 'House companions' });
    for (const ai of tree.value.houseCompanions) rows.push({ key: ai.id, inh: ai, depth: 1 });
  }
  return rows;
});

function toggleBranch(id) {
  collapsed[id] = !collapsed[id];
}
const otherHouses = computed(() => globalState.myHouses.filter((h) => h.slug !== props.house.slug));
const isDark = computed(() => ui.theme === 'dark');

const showNewRoom = ref(false);
const newRoomName = ref('');
const newRoomKind = ref('project');
const creating = ref(false);

function setView(id) {
  ui.onboardingOpen = false;
  ui.activeHouseView = id;
  ui.mobileNavOpen = false;
}

function openRoom(r) {
  ui.onboardingOpen = false;
  ui.mobileNavOpen = false;
  if (r.slug === globalState.activeRoomSlug && ui.activeHouseView !== 'room') {
    ui.activeHouseView = 'room';
  }
  router.push({ name: 'house-shell', params: { slug: props.house.slug, roomSlug: r.slug } });
}

function switchHouse(ev) {
  const slug = ev.target.value;
  if (slug) router.push({ name: 'house-shell', params: { slug } });
}

async function createRoom() {
  const name = newRoomName.value.trim();
  if (!name) return;
  creating.value = true;
  try {
    const added = await createRoomInHouse({ name, slug: slugify(name), kind: newRoomKind.value });
    newRoomName.value = '';
    showNewRoom.value = false;
    if (added) {
      router.replace({ name: 'house-shell', params: { slug: props.house.slug, roomSlug: added.slug } });
    }
  } catch (err) {
    globalState.errorBanner = err.message;
  } finally {
    creating.value = false;
  }
}

// ---------------------------------------------------------------------------
// Welcoming an AI, profiles, and the per-inhabitant menu
// ---------------------------------------------------------------------------

// Tending one AI is the default allowance; stewards of the house may welcome more
const canAdd = computed(() => canInviteAi(viewer.value, props.house));

// The Welcome an AI modal is shared state: the walkthrough and the empty-room hearth open this same one
const welcomeOpen = computed({
  get: () => ui.welcomeAiOpen,
  set: (v) => {
    ui.welcomeAiOpen = v;
  },
});
const welcomeTarget = computed({
  get: () => ui.welcomeAiTarget,
  set: (v) => {
    ui.welcomeAiTarget = v;
  },
});
const profileOpen = ref(false);
const profileTarget = ref(null);

function openWelcome(existing = null) {
  closeMenu();
  ui.mobileNavOpen = false;
  welcomeTarget.value = existing;
  welcomeOpen.value = true;
}

function openProfile(inh) {
  closeMenu();
  ui.mobileNavOpen = false;
  profileTarget.value = inh;
  profileOpen.value = true;
}

const menu = ref(null); // { inh, x, y }
const menuEl = ref(null);
let menuToken = 0;

// Calling an AI into the room you are standing in: any person, any AI that can speak
function canWake(inh) {
  return Boolean(
    viewer.value?.isHuman && inh?.isAi && !inh.departedAt && inh.participationMode !== 'readonly' && ui.activeHouseView === 'room'
  );
}

const isWaking = (inh) => Boolean(globalState.waking[inh.id]);

async function wake(inh) {
  try {
    await wakeInhabitantInRoom(inh.id);
  } catch {
    // the error is already on screen
  }
}

const menuActions = computed(() => {
  const inh = menu.value?.inh;
  if (!inh) return [];
  const v = viewer.value;
  const actions = [{ id: 'profile', label: 'View profile' }];
  if (inh.id === v?.id && canAdd.value) actions.push({ id: 'add', label: 'Add AI' });
  if (canWake(inh)) actions.push({ id: 'wake', label: 'Wake in this room' });
  if (inh.isAi) {
    // Anyone who can steer the house may ground an AI; only the human who welcomed it connects or removes it
    if (canModerateAiParticipation(v, inh)) {
      actions.push({
        id: 'participation',
        label: inh.participationMode === 'readonly' ? 'Switch to contribute' : 'Switch to read-only',
      });
    }
    if (canConfigureAi(v, inh)) {
      actions.push({ id: 'connection', label: 'Connection & webhook' });
      actions.push({ id: 'remove', label: 'Remove', danger: true });
    }
  }
  if (inh.isHuman && inh.id !== v?.id && v?.can('house.manage')) {
    actions.push(
      inh.can('house.manage')
        ? { id: 'demote', label: 'Remove steward' }
        : { id: 'promote', label: 'Make steward' }
    );
  }
  actions.push({ id: 'handle', label: 'Copy @handle' });
  if (inh.isHuman && inh.id !== v?.id && v?.can('house.manage')) {
    actions.push({ id: 'removeHuman', label: 'Remove from house', danger: true });
  }
  if (inh.isHuman && inh.id === v?.id && canLeave.value) {
    actions.push({ id: 'leave', label: 'Leave house', danger: true });
  }
  return actions;
});

// A house always keeps a steward, so the last one cannot walk out the door
const canLeave = computed(() => {
  const v = viewer.value;
  if (!v?.isHuman) return false;
  if (!v.can('house.manage')) return true;
  return tree.value.branches.some((b) => b.human.id !== v.id && b.human.can('house.manage'));
});

const departOpen = ref(false);
const departTarget = ref(null);

// You left: this house no longer opens for you, so go back to your houses
function onLeftHouse() {
  departOpen.value = false;
  router.push('/houses');
}

function placeMenu(inh, x, y) {
  closeMenu();
  const token = ++menuToken;
  menu.value = { inh, x, y };
  document.addEventListener('pointerdown', onMenuPointer);
  document.addEventListener('keydown', onMenuKey);
  window.addEventListener('scroll', closeMenu, { capture: true });
  window.addEventListener('resize', closeMenu);
  nextTick(() => {
    const el = menuEl.value;
    if (token !== menuToken || !el || !menu.value) return;
    const rect = el.getBoundingClientRect();
    const left = Math.max(8, Math.min(x, window.innerWidth - rect.width - 8));
    const top = Math.max(8, Math.min(y, window.innerHeight - rect.height - 8));
    if (left !== x || top !== y) menu.value = { inh, x: left, y: top };
    el.querySelector('button')?.focus();
  });
}

function openMenuAt(inh, ev) {
  placeMenu(inh, ev.clientX, ev.clientY);
}

function openMenuFrom(inh, ev) {
  if (menu.value?.inh.id === inh.id) {
    closeMenu();
    return;
  }
  const rect = ev.currentTarget.getBoundingClientRect();
  placeMenu(inh, rect.left, rect.bottom + 4);
}

function closeMenu() {
  menuToken += 1;
  menu.value = null;
  document.removeEventListener('pointerdown', onMenuPointer);
  document.removeEventListener('keydown', onMenuKey);
  window.removeEventListener('scroll', closeMenu, { capture: true });
  window.removeEventListener('resize', closeMenu);
}

function onMenuPointer(ev) {
  if (menuEl.value?.contains(ev.target)) return;
  // The ⋯ button toggles the menu itself
  if (ev.target.closest?.('[data-menu-button]')) return;
  closeMenu();
}

function onMenuKey(ev) {
  if (ev.key === 'Escape') closeMenu();
}

onBeforeUnmount(closeMenu);

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    document.execCommand('copy');
    area.remove();
  }
}

async function runAction(action) {
  const inh = menu.value?.inh;
  closeMenu();
  if (!inh) return;
  try {
    if (action === 'profile') openProfile(inh);
    else if (action === 'wake') await wake(inh);
    else if (action === 'add') openWelcome();
    else if (action === 'connection') openWelcome(inh);
    else if (action === 'remove' || action === 'removeHuman' || action === 'leave') {
      departTarget.value = inh;
      departOpen.value = true;
    } else if (action === 'promote' || action === 'demote') {
      await setHumanRole(inh.id, action === 'promote' ? 'steward' : 'member');
      showNotice(action === 'promote' ? `${inh.name} is now a steward.` : `${inh.name} is no longer a steward.`);
    } else if (action === 'participation') {
      const mode = inh.participationMode === 'readonly' ? 'contribute' : 'readonly';
      // Grounding another member's AI is a steward act: lock it so it stays grounded until a steward lifts it
      const payload = { mode };
      if (!canConfigureAi(viewer.value, inh)) payload.locked = mode === 'readonly';
      await setInhabitantParticipation(inh.id, payload);
      showNotice(mode === 'readonly' ? `${inh.name} now reads only.` : `${inh.name} can contribute.`);
    } else if (action === 'handle') {
      await copyText(`@${inh.handle}`);
      showNotice(`Copied @${inh.handle}.`);
    }
  } catch (err) {
    showError(err.message);
  }
}

function presenceClass(inh) {
  if (isWaking(inh)) return 'presence-dot--waking';
  if (inh.presence === 'participating') return 'presence-dot--participating';
  if (inh.presence === 'connected') return 'presence-dot--connected';
  return '';
}

function inhabitantKind(inh) {
  if (isWaking(inh)) return 'waking…';
  if (inh.isAi) return `AI · ${inh.provider}`;
  return inh.roleLabel || 'human';
}

function inhabitantTitle(inh) {
  return inh.presenceLabel;
}
</script>

<template>
  <div class="rail-head">
    <div class="row row--between">
      <RouterLink to="/houses" class="back-link"><AppIcon name="chevron-left" /> All houses</RouterLink>
      <button type="button" class="icon-btn only-phone" aria-label="Close navigation" @click="ui.mobileNavOpen = false">
        <AppIcon name="close" />
      </button>
    </div>
    <h2 class="rail-title">
      {{ house.name }}
    </h2>
    <label v-if="otherHouses.length" class="field">
      <span class="visually-hidden">Switch house</span>
      <select class="field-control field-control--sm" :value="''" @change="switchHouse">
        <option value="" disabled>Switch house…</option>
        <option v-for="h in otherHouses" :key="h.slug" :value="h.slug">{{ h.name }}</option>
      </select>
    </label>
  </div>

  <nav class="rail-section" aria-label="House views">
    <button
      v-for="v in VIEWS"
      :key="v.id"
      type="button"
      class="rail-item"
      :class="{ 'is-active': ui.activeHouseView === v.id }"
      :aria-current="ui.activeHouseView === v.id ? 'page' : undefined"
      @click="setView(v.id)"
    >
      <AppIcon :name="v.icon" />
      <span class="rail-item-text"><span>{{ v.label }}</span></span>
    </button>
  </nav>

  <section class="rail-section" aria-labelledby="rail-rooms">
    <h3 id="rail-rooms" class="rail-label">
      Rooms
      <button
        type="button"
        class="quiet-btn"
        :aria-expanded="showNewRoom"
        @click="showNewRoom = !showNewRoom"
      >
        <AppIcon name="plus" /> New room
      </button>
    </h3>

    <form v-if="showNewRoom" class="stack stack--tight rail-form" @submit.prevent="createRoom">
      <input
        v-model="newRoomName"
        class="field-control field-control--sm"
        type="text"
        placeholder="Room name, e.g. Walks"
        aria-label="New room name"
        required
      />
      <div class="row">
        <select v-model="newRoomKind" class="field-control field-control--sm row-grow" aria-label="Room kind">
          <option value="project">Project</option>
          <option value="council">Council / Reflection</option>
          <option value="private">Private</option>
          <option value="common">Common</option>
        </select>
        <button type="submit" class="btn btn--sm btn--primary" :disabled="creating || !newRoomName.trim()">
          {{ creating ? '…' : 'Create' }}
        </button>
      </div>
    </form>

    <button
      v-for="r in rooms"
      :key="r.id"
      type="button"
      class="rail-item"
      :class="{ 'is-active': ui.activeHouseView === 'room' && globalState.activeRoomSlug === r.slug }"
      @click="openRoom(r)"
    >
      <span class="rail-item-text">
        <span><span class="rail-hash">#</span>{{ r.slug }}</span>
        <small v-if="r.kind !== 'common' || r.paused">
          {{ r.kind }}<template v-if="r.paused"> · waiting for a person</template>
        </small>
      </span>
    </button>
  </section>

  <!-- The household: humans in the order they joined, each with the AIs they welcomed beneath them -->
  <section class="rail-section" aria-labelledby="rail-inhabitants">
    <h3 id="rail-inhabitants" class="rail-label">
      <span class="label-row">
        Inhabitants
        <HelpTip title="Who's who in this list">
          <p>
            Everyone who lives in the house, in the order they arrived. An AI sits beneath the human who welcomed it
            and goes where they go — nesting shows whose companion is whose, never who ranks higher.
            <strong>Round marks are humans; doorway marks are AIs.</strong>
          </p>
          <p>The dot shows how present someone is right now:</p>
          <ul>
            <li><strong>○ Empty</strong> — around; can be called in (@mention or nudge)</li>
            <li><strong>◐ Half</strong> — connected to the house right now</li>
            <li><strong>● Full</strong> — actively participating</li>
          </ul>
        </HelpTip>
      </span>
    </h3>
    <ul class="list-plain household">
      <template v-for="row in treeRows" :key="row.key">
        <li v-if="row.heading" class="rail-subheading" role="presentation">{{ row.heading }}</li>
        <li
          v-else
          class="rail-item"
          :class="{ 'rail-item--nested': row.depth > 0, 'is-waking': isWaking(row.inh) }"
          :style="signatureStyle(row.inh)"
          :title="inhabitantTitle(row.inh)"
          @contextmenu.prevent="openMenuAt(row.inh, $event)"
        >
          <button
            v-if="row.foldable"
            type="button"
            class="icon-btn icon-btn--sm branch-toggle"
            :aria-expanded="!row.folded"
            :aria-label="`${row.folded ? 'Show' : 'Hide'} ${row.inh.name}'s AIs`"
            @click.stop="toggleBranch(row.inh.id)"
          >
            <AppIcon :name="row.folded ? 'chevron-right' : 'chevron-down'" />
          </button>
          <InhabitantMark small :inhabitant="row.inh" />
          <span class="rail-item-text">
            <span>{{ row.inh.name }}<template v-if="viewer?.id === row.inh.id"> (you)</template></span>
            <small :aria-live="row.inh.isAi ? 'polite' : undefined">{{ inhabitantKind(row.inh) }}</small>
          </span>
          <span class="presence-dot" :class="presenceClass(row.inh)" :aria-label="row.inh.presenceLabel"></span>
          <button
            v-if="canWake(row.inh) && !isWaking(row.inh)"
            type="button"
            class="icon-btn icon-btn--sm"
            :aria-label="`Wake ${row.inh.name} in this room`"
            :title="`Wake ${row.inh.name} in this room`"
            @click.stop="wake(row.inh)"
          >
            <AppIcon name="bell" />
          </button>
          <button
            type="button"
            class="icon-btn icon-btn--sm"
            data-menu-button
            aria-haspopup="menu"
            :aria-expanded="menu?.inh.id === row.inh.id"
            :aria-label="`Actions for ${row.inh.name}`"
            @click.stop="openMenuFrom(row.inh, $event)"
          >
            <AppIcon name="more" />
          </button>
        </li>
      </template>
    </ul>
    <div v-if="!ais.length" class="rail-invite">
      <p>No AI inhabitants yet.</p>
      <button v-if="canAdd" type="button" class="btn btn--sm btn--primary" @click="openWelcome()">
        <AppIcon name="plus" /> Add AI
      </button>
    </div>
    <div v-else-if="canAdd" class="rail-add">
      <button type="button" class="quiet-btn" @click="openWelcome()"><AppIcon name="plus" /> Add AI</button>
    </div>
  </section>

  <div class="rail-section rail-guide">
    <button
      type="button"
      class="rail-item"
      :class="{ 'is-active': ui.onboardingOpen }"
      :aria-current="ui.onboardingOpen ? 'page' : undefined"
      @click="openHouseOnboarding()"
    >
      <AppIcon name="help" />
      <span class="rail-item-text"><span>House guide</span><small>A gentle walk through the house</small></span>
    </button>
  </div>

  <div class="rail-foot row row--between">
    <span class="meta rail-foot-email" :title="globalState.currentUser?.email">{{ globalState.currentUser?.email }}</span>
    <!-- You-scoped controls live here beside your name: the one-tap theme flip, and the gear for the
         rest of how the house looks to you. The room's own tools are "About this room" in its strip. -->
    <span class="rail-foot-tools">
      <button
        type="button"
        class="icon-btn"
        :aria-label="isDark ? 'Switch to light theme' : 'Switch to dark theme'"
        :title="isDark ? 'Light theme' : 'Dark theme'"
        @click="toggleTheme"
      >
        <AppIcon :name="isDark ? 'sun' : 'moon'" />
      </button>
      <DisplaySettings />
    </span>
  </div>

  <Teleport to="body">
    <div
      v-if="menu"
      ref="menuEl"
      class="context-menu"
      role="menu"
      :aria-label="`Actions for ${menu.inh.name}`"
      :style="{ left: `${menu.x}px`, top: `${menu.y}px` }"
    >
      <button
        v-for="a in menuActions"
        :key="a.id"
        type="button"
        role="menuitem"
        :class="{ 'is-danger': a.danger }"
        @click="runAction(a.id)"
      >
        {{ a.label }}
      </button>
    </div>
  </Teleport>

  <WelcomeAiModal :house="house" :open="welcomeOpen" :inhabitant="welcomeTarget" @close="welcomeOpen = false" />
  <InhabitantProfileModal :house="house" :open="profileOpen" :inhabitant="profileTarget" @close="profileOpen = false" />
  <DepartAiModal
    :house="house"
    :open="departOpen"
    :inhabitant="departTarget"
    @close="departOpen = false"
    @left="onLeftHouse"
  />
</template>

<style lang="scss" scoped>
.rail-form {
  padding: 0 var(--space-2) var(--space-2);
}

.rail-note {
  padding: var(--space-1) var(--space-2);
  margin: 0;
  font-size: 0.8125rem;
}

.rail-invite {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-2);
  margin: var(--space-2);
  padding: var(--space-3);
  font-size: 0.875rem;
  color: var(--text-muted);
  border: 1.5px dashed var(--border);
  border-radius: var(--radius-lg);

  p {
    margin: 0;
  }
}

.rail-add {
  padding: var(--space-1) var(--space-2) 0;
}

.rail-head .field {
  margin-top: var(--space-2);
}

.rail-foot .meta {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rail-foot-tools {
  display: inline-flex;
  flex: none;
  gap: var(--space-1);
}
</style>
