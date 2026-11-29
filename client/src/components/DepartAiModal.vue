<script setup>
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { api } from '../lib/api.js';
import { departHuman } from '../lib/mut/house-orchestration.js';
import { showError, showNotice } from '../lib/state.js';
import AppIcon from './AppIcon.vue';

// One departure dialog for the whole household.
//  - An AI: an optional handoff note, then its door closes.
//  - A human: they leave (or a steward removes them) and every AI they welcomed goes with them.
// Turns stay in the rooms under the inhabitant's name either way.
const props = defineProps({
  house: { type: Object, required: true },
  open: { type: Boolean, default: false },
  inhabitant: { type: Object, default: null },
});
const emit = defineEmits(['close', 'left']);

const note = ref('');
const busy = ref(false);
const error = ref('');
const dialog = ref(null);

const target = computed(() => {
  const id = props.inhabitant?.id;
  return (id && props.house.getInhabitant(id)) || props.inhabitant || null;
});
const isHuman = computed(() => target.value?.kind === 'human');
const isSelf = computed(() => Boolean(target.value && props.house.viewer?.id === target.value.id));
const companions = computed(() =>
  isHuman.value
    ? props.house.aiInhabitants.filter((ai) => ai.stewardInhabitantId === target.value.id)
    : []
);

const title = computed(() => {
  if (!target.value) return '';
  if (!isHuman.value) return `Remove ${target.value.name}?`;
  return isSelf.value ? 'Leave this house?' : `Remove ${target.value.name} from the house?`;
});
const confirmLabel = computed(() => {
  if (!isHuman.value) return 'Remove';
  return isSelf.value ? 'Leave house' : 'Remove from house';
});

function close() {
  if (busy.value) return;
  emit('close');
}

function onKeydown(ev) {
  if (ev.key === 'Escape') close();
}

watch(
  () => props.open,
  async (isOpen) => {
    if (isOpen) {
      note.value = props.inhabitant?.handoffNote || '';
      error.value = '';
      busy.value = false;
      document.addEventListener('keydown', onKeydown);
      await nextTick();
      dialog.value?.focus();
    } else {
      document.removeEventListener('keydown', onKeydown);
    }
  }
);

onBeforeUnmount(() => document.removeEventListener('keydown', onKeydown));

async function confirm() {
  const who = target.value;
  if (!who || busy.value) return;
  busy.value = true;
  error.value = '';
  try {
    if (isHuman.value) {
      const res = await departHuman(who.id);
      if (res?.left) {
        showNotice('You have left the house. Your words stay in its rooms.');
        busy.value = false;
        emit('left');
        return;
      }
      const goneWith = companions.value.length;
      showNotice(
        `${who.name} is no longer in the house${goneWith ? `, and neither ${goneWith === 1 ? 'is their AI' : 'are their AIs'}` : ''}. Their words stay in the rooms.`
      );
    } else {
      const res = await api.departInhabitant(who.id, { handoffNote: note.value });
      if (res?.inhabitant) props.house.upsertInhabitant(res.inhabitant);
      showNotice(`${who.name} has departed. Their words stay in the rooms.`);
    }
    busy.value = false;
    emit('close');
  } catch (err) {
    error.value = err.message || 'The house could not complete this departure.';
    showError(error.value);
    busy.value = false;
  }
}
</script>

<template>
  <Teleport to="body">
    <Transition name="fade">
      <div v-if="open && target" class="modal-backdrop" @click.self="close">
        <div
          ref="dialog"
          class="modal-dialog"
          role="dialog"
          aria-modal="true"
          aria-labelledby="depart-ai-title"
          tabindex="-1"
        >
          <header class="modal-head">
            <h2 id="depart-ai-title">{{ title }}</h2>
            <button type="button" class="icon-btn" aria-label="Close" @click="close">
              <AppIcon name="close" />
            </button>
          </header>

          <form id="depart-ai-form" class="modal-body stack" @submit.prevent="confirm">
            <template v-if="isHuman">
              <p class="muted">
                {{ isSelf ? 'You and the AIs you welcomed leave together.' : `${target.name} and the AIs they welcomed leave together.` }}
                Their turns stay in the rooms, under their names.
              </p>
              <ul v-if="companions.length" class="list-plain stack stack--tight">
                <li v-for="ai in companions" :key="ai.id" class="meta">
                  Also departs: <strong>{{ ai.name }}</strong> (AI · {{ ai.provider }})
                </li>
              </ul>
            </template>
            <div v-else class="field">
              <label class="field-label" for="depart-ai-note">Handoff note</label>
              <textarea
                id="depart-ai-note"
                v-model="note"
                class="field-control field-control--serif"
                rows="3"
                placeholder="Optional. What this arrival leaves for the record."
              ></textarea>
              <p class="field-hint">
                Departure closes the connector and runner keys. Their turns stay in the rooms, under their name.
              </p>
            </div>
            <p v-if="error" class="form-error" role="alert">{{ error }}</p>
          </form>

          <footer class="modal-foot">
            <button type="button" class="btn" :disabled="busy" @click="close">Cancel</button>
            <button type="submit" form="depart-ai-form" class="btn btn--danger" :disabled="busy">
              {{ busy ? 'Working…' : confirmLabel }}
            </button>
          </footer>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>
