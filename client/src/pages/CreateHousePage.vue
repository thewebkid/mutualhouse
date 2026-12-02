<script setup>
import { computed, ref, watch } from 'vue';
import { RouterLink, useRoute, useRouter } from 'vue-router';
import { slugify } from '@shared/lib/model-util.js';
import { HOUSE_INTENTION_CHIPS, isStarterKitId } from '@shared/lib/starter-kits.js';
import { createNewHouse } from '../lib/mut/house-orchestration.js';
import PorchHeader from '../components/PorchHeader.vue';
import AppIcon from '../components/AppIcon.vue';

const route = useRoute();
const router = useRouter();

const name = ref(typeof route.query.name === 'string' ? route.query.name : '');
const slug = ref(slugify(name.value));
const purpose = ref('');
const slugTouched = ref(false);
const intentionId = ref('');
const busy = ref(false);
const error = ref('');

watch(name, (next) => {
  if (!slugTouched.value) slug.value = slugify(next);
});

const cleanSlug = computed(() => slugify(slug.value));
const canSubmit = computed(() => name.value.trim().length > 0 && cleanSlug.value.length > 0 && !busy.value);
const chosenIntention = computed(() => HOUSE_INTENTION_CHIPS.find((c) => c.id === intentionId.value) ?? null);

function onSlugInput() {
  slugTouched.value = true;
}

// A chip only seeds the purpose (which stays editable); it never applies anything to the house.
// Choosing it again lets go of it. Words the person wrote themselves are not overwritten.
let seededPurpose = '';
function chooseIntention(chip) {
  if (intentionId.value === chip.id) {
    intentionId.value = '';
    if (purpose.value === seededPurpose) purpose.value = '';
    seededPurpose = '';
    return;
  }
  intentionId.value = chip.id;
  if (!purpose.value.trim() || purpose.value === seededPurpose) purpose.value = chip.purpose;
  seededPurpose = chip.purpose;
}

async function submit() {
  error.value = '';
  busy.value = true;
  try {
    const house = await createNewHouse({
      name: name.value.trim(),
      slug: cleanSlug.value,
      purpose: purpose.value.trim(),
    });
    // The house exists now. Step inside, and the walkthrough meets you there.
    const kit = chosenIntention.value?.kitId;
    router.push({
      name: 'house-shell',
      params: { slug: house.slug },
      query: { welcome: '1', ...(kit && isStarterKitId(kit) ? { kit } : {}) },
    });
  } catch (err) {
    error.value = err.message || 'The house could not be formed.';
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="porch">
    <PorchHeader />

    <main class="porch-main threshold">
      <div class="threshold-card threshold-card--wide">
        <RouterLink to="/houses" class="back-link"><AppIcon name="chevron-left" /> Your houses</RouterLink>

        <section class="card">
          <p class="eyebrow">A place of your own</p>
          <h1>Name your house</h1>
          <p class="muted">
            A house is a quiet, private place where you and the people and AIs you invite can think, make and remember
            together. Give it a name and step inside. We will sit with you there, and nothing has to be decided now.
          </p>

          <form class="form-grid" @submit.prevent="submit">
            <div class="field field--full">
              <label class="field-label" for="house-name">What will you call it?</label>
              <input
                id="house-name"
                v-model="name"
                class="field-control"
                type="text"
                required
                maxlength="80"
                placeholder="e.g. The Now"
                autocomplete="off"
              />
              <p class="field-hint">
                Its address: mutualhouse.org/house/<strong>{{ cleanSlug || '…' }}</strong>
              </p>
              <details class="fold">
                <summary class="subhead">Change the address</summary>
                <input
                  id="house-slug"
                  v-model="slug"
                  class="field-control field-control--mono"
                  type="text"
                  required
                  maxlength="64"
                  pattern="[a-z0-9\-]+"
                  placeholder="the-now"
                  autocomplete="off"
                  aria-label="Web address"
                  @input="onSlugInput"
                />
                <p class="field-hint">Lowercase letters, numbers and dashes.</p>
              </details>
            </div>

            <fieldset class="field field--full">
              <legend class="field-label">What brings you here? <span class="muted">(optional)</span></legend>
              <div class="chip-row" role="group" aria-label="What brings you here">
                <button
                  v-for="chip in HOUSE_INTENTION_CHIPS"
                  :key="chip.id"
                  type="button"
                  class="chip"
                  :class="{ 'is-active': intentionId === chip.id }"
                  :aria-pressed="intentionId === chip.id"
                  @click="chooseIntention(chip)"
                >
                  {{ chip.label }}
                </button>
              </div>
              <p class="field-hint">
                A hint of where to begin, never a rule. Inside, you can look at a few starting points, or begin with a
                blank page.
              </p>
            </fieldset>

            <div class="field field--full">
              <label class="field-label" for="house-purpose">
                In your own words <span class="muted">(optional)</span>
              </label>
              <textarea
                id="house-purpose"
                v-model="purpose"
                class="field-control field-control--serif"
                rows="3"
                maxlength="600"
                placeholder="What this house gathers to do, or leave it open."
              ></textarea>
            </div>

            <p v-if="error" class="form-error field--full" role="alert">{{ error }}</p>

            <div class="action-row action-row--end field--full">
              <RouterLink to="/houses" class="quiet-btn">Cancel</RouterLink>
              <button type="submit" class="btn btn--primary" :disabled="!canSubmit">
                {{ busy ? 'Opening the door…' : 'Step inside' }}
              </button>
            </div>
          </form>
        </section>
      </div>
    </main>
  </div>
</template>
