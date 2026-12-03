<script setup>
import { nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { globalState, resetDisplayPrefs, setDisplayPref } from '../lib/state.js';
import AppIcon from './AppIcon.vue';

/**
 * How the house looks to *you*: theme, chat text size, spacing and turn numbers. It sits in the rail's
 * foot beside your name (the one place that is already about you), not in the room strip, because
 * none of this is the room's: it is per person, per device, and changes nothing for anyone else.
 * The room's own tools are behind "About this room" (RoomControls.vue).
 *
 * A popover that opens upward from the gear on tablet and desktop (so the chat stays visible behind it
 * and each change previews live), a bottom sheet with a scrim on a phone. Choices apply the moment
 * they are made; there is no Save.
 */
const ui = globalState.ui;
const open = ref(false);
const pos = ref(null);
const pop = ref(null);
const trigger = ref(null);

const GROUPS = [
  {
    key: 'themeMode',
    label: 'Theme',
    options: [
      ['light', 'Light'],
      ['dark', 'Dark'],
      ['system', 'Match my device'],
    ],
  },
  {
    key: 'textSize',
    label: 'Chat text size',
    options: [
      ['sm', 'Small'],
      ['md', 'Medium'],
      ['lg', 'Large'],
    ],
  },
  {
    key: 'density',
    label: 'Spacing',
    options: [
      ['comfortable', 'Comfortable'],
      ['compact', 'Compact'],
    ],
  },
];

function toggle() {
  if (open.value) return close();
  const phone = window.matchMedia('(max-width: 767px)').matches;
  const el = trigger.value;
  if (!phone && el) {
    const rect = el.getBoundingClientRect();
    const width = Math.min(320, window.innerWidth - 16);
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
    // The gear is at the bottom of the rail, so the card opens upward from it
    pos.value = { left: `${left}px`, bottom: `${window.innerHeight - rect.top + 8}px`, width: `${width}px` };
  } else {
    pos.value = null;
  }
  open.value = true;
}

function close(returnFocus = false) {
  open.value = false;
  if (returnFocus === true) nextTick(() => trigger.value?.focus());
}

function onKeydown(ev) {
  if (ev.key === 'Escape') close(true);
}

function onDocPointer(ev) {
  if (pop.value?.contains(ev.target) || trigger.value?.contains(ev.target)) return;
  close();
}

watch(open, (isOpen) => {
  const on = isOpen ? 'addEventListener' : 'removeEventListener';
  document[on]('keydown', onKeydown);
  document[on]('pointerdown', onDocPointer);
  // Move into the dialog so a keyboard user lands on the first choice
  if (isOpen) nextTick(() => pop.value?.querySelector('input:checked')?.focus());
});

onBeforeUnmount(() => {
  document.removeEventListener('keydown', onKeydown);
  document.removeEventListener('pointerdown', onDocPointer);
});
</script>

<template>
  <button
    ref="trigger"
    type="button"
    class="icon-btn"
    :class="{ 'is-active': open }"
    aria-haspopup="dialog"
    :aria-expanded="open"
    title="Display settings"
    aria-label="Display settings"
    @click="toggle"
  >
    <AppIcon name="cog" />
  </button>

  <Teleport to="body">
    <span v-if="open" class="prefs-scrim" aria-hidden="true" @click="close()"></span>
    <div
      v-if="open"
      ref="pop"
      class="prefs-flyout"
      :style="pos ?? undefined"
      role="dialog"
      aria-label="Display settings"
    >
      <div class="prefs-head">
        <div>
          <p class="prefs-title">Display</p>
          <p class="meta">Just for you, on this device.</p>
        </div>
        <button type="button" class="icon-btn" aria-label="Close" @click="close(true)">
          <AppIcon name="close" />
        </button>
      </div>

      <!-- Native radios, so arrow keys move between choices; the chip is just their face -->
      <div v-for="group in GROUPS" :key="group.key" class="prefs-group">
        <fieldset class="prefs-fieldset">
          <legend class="prefs-label">{{ group.label }}</legend>
          <div class="prefs-options">
            <label
              v-for="[value, label] in group.options"
              :key="value"
              class="chip"
              :class="{ 'is-active': ui[group.key] === value }"
            >
              <input
                type="radio"
                class="visually-hidden"
                :name="`display-${group.key}`"
                :value="value"
                :checked="ui[group.key] === value"
                @change="setDisplayPref(group.key, value)"
              />
              {{ label }}
            </label>
          </div>
        </fieldset>
      </div>

      <div class="prefs-group">
        <label class="toggle-row">
          <input
            type="checkbox"
            :checked="ui.turnNumbers"
            @change="setDisplayPref('turnNumbers', $event.target.checked)"
          />
          <span class="toggle-text">
            Show turn numbers
            <small>A #42 beside every turn. Off, you can still hover a turn to see its number.</small>
          </span>
        </label>
      </div>

      <div class="prefs-foot">
        <button type="button" class="quiet-btn" @click="resetDisplayPrefs()">Reset to defaults</button>
      </div>
    </div>
  </Teleport>
</template>
