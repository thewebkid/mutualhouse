<script setup>
import { computed, nextTick, reactive, ref, watch } from 'vue';
import {
  HOUSE_STARTER_KITS,
  SMALL_CONSTITUTION_TITLE,
  buildSmallConstitutionMarkdown,
  cloneKitSections,
  firstTurnStartersFor,
  getStarterKit,
} from '@shared/lib/starter-kits.js';
import {
  closeHouseOnboarding,
  globalState,
  openHousekeeping,
  openWelcomeAiModal,
  prefillRoomComposer,
  showError,
} from '../lib/state.js';
import {
  applyHouseStarterKit,
  createHouseInvitation,
  proposeAndRatifyHouseConstitution,
} from '../lib/mut/house-orchestration.js';
import { GROUP_MENTION_OPTIONS } from '@shared/lib/mentions.js';
import AppIcon from './AppIcon.vue';
import CopyButton from './CopyButton.vue';
import RichMarkdownEditor from './RichMarkdownEditor.vue';

const props = defineProps({
  house: { type: Object, required: true },
});

const TOTAL = 4;
const ui = globalState.ui;

const viewer = computed(() => props.house.viewer);
const canManage = computed(() => Boolean(viewer.value?.isHuman && viewer.value.can('house.manage')));
const canRatify = computed(() => Boolean(viewer.value?.isHuman && viewer.value.can('constitution.ratify')));
const firstName = computed(() => (viewer.value?.name || '').split(/\s+/)[0] || '');
const hasAi = computed(() => props.house.aiInhabitants.length > 0);
const activeConstitution = computed(() => props.house.activeConstitution);

const step = computed({
  get: () => Math.min(TOTAL, Math.max(1, Number(ui.onboardingStep) || 1)),
  set: (n) => {
    ui.onboardingStep = n;
  },
});

const busy = ref(false);
const root = ref(null);

// ---------------------------------------------------------------------------
// Step 1 · starting point
// ---------------------------------------------------------------------------

const kitId = ref(getStarterKit(ui.selectedStarterKitId).id);
const kit = computed(() => getStarterKit(kitId.value));

const draft = reactive({ purpose: '', authorship: '', provenance: '', categories: '', housekeepingNotes: '' });

function loadKitIntoDraft(k, { keepPurpose = false } = {}) {
  const s = cloneKitSections(k);
  if (!keepPurpose) draft.purpose = k.purpose;
  draft.authorship = s.authorship;
  draft.provenance = s.provenance;
  draft.categories = s.categories.join(', ');
  draft.housekeepingNotes = s.housekeepingNotes;
}

function houseHasContent() {
  const h = props.house;
  const f = h.fourSections ?? {};
  return Boolean(f.authorship || f.provenance || (f.categories ?? []).length || f.housekeepingNotes);
}

// Coming back through "House guide" must never replace what the house has since written
function seedDraft() {
  const h = props.house;
  if (houseHasContent()) {
    const f = h.fourSections;
    draft.purpose = h.purpose ?? '';
    draft.authorship = f.authorship ?? '';
    draft.provenance = f.provenance ?? '';
    draft.categories = (f.categories ?? []).join(', ');
    draft.housekeepingNotes = f.housekeepingNotes ?? '';
  } else {
    loadKitIntoDraft(kit.value, { keepPurpose: Boolean(h.purpose) });
    if (h.purpose) draft.purpose = h.purpose;
  }
}
seedDraft();

function chooseKit(id) {
  if (kitId.value === id) return;
  const previous = kit.value;
  kitId.value = id;
  ui.selectedStarterKitId = id;
  const next = getStarterKit(id);
  // Words the person wrote themselves stay; a kit's own suggestion gives way to the next kit's
  const purposeIsTheirs = draft.purpose.trim() && draft.purpose.trim() !== previous.purpose.trim();
  loadKitIntoDraft(next, { keepPurpose: Boolean(purposeIsTheirs) });
  if (!constitutionTouched.value) constitutionChoice.value = next.constitution ? 'small' : 'blank';
}

async function saveStep1() {
  if (!canManage.value) return true;
  try {
    await applyHouseStarterKit({
      name: props.house.name,
      purpose: draft.purpose,
      fourSections: {
        authorship: draft.authorship,
        provenance: draft.provenance,
        categories: draft.categories.split(',').map((c) => c.trim()).filter(Boolean),
        housekeepingNotes: draft.housekeepingNotes,
      },
    });
    return true;
  } catch (err) {
    showError(err.message || 'The house could not save that just now.');
    return false;
  }
}

// ---------------------------------------------------------------------------
// Step 2 · constitution
// ---------------------------------------------------------------------------

const constitutionTouched = ref(false);
const constitutionChoice = ref(kit.value.constitution ? 'small' : 'blank'); // 'small' | 'own' | 'blank'
const smallBody = ref(
  buildSmallConstitutionMarkdown({
    founderName: viewer.value?.isHuman ? viewer.value.name : '',
    aiNames: props.house.aiInhabitants.map((a) => a.name),
  })
);
const ownBody = ref('');
const ownTitle = ref('House Constitution');

function chooseConstitution(choice) {
  constitutionTouched.value = true;
  constitutionChoice.value = choice;
}

const constitutionText = computed(() => {
  if (constitutionChoice.value === 'small') return smallBody.value;
  if (constitutionChoice.value === 'own') return ownBody.value;
  return '';
});

async function saveStep2() {
  if (activeConstitution.value || constitutionChoice.value === 'blank' || !canRatify.value) return true;
  if (!constitutionText.value.trim()) return true;
  try {
    await proposeAndRatifyHouseConstitution({
      title: constitutionChoice.value === 'small' ? SMALL_CONSTITUTION_TITLE : ownTitle.value.trim() || 'House Constitution',
      body: constitutionText.value,
    });
    return true;
  } catch (err) {
    showError(err.message || 'The constitution could not be saved just now.');
    return false;
  }
}

// ---------------------------------------------------------------------------
// Step 4 · first inhabitants and first words
// ---------------------------------------------------------------------------

const starters = computed(() => firstTurnStartersFor({ hasAi: hasAi.value }));
const inviteUrl = ref('');
const inviting = ref(false);
const origin = typeof window !== 'undefined' ? window.location.origin : '';

async function makeInvite() {
  inviting.value = true;
  try {
    const res = await createHouseInvitation({ role: 'member', roleLabel: 'Inhabitant' });
    inviteUrl.value =
      res?.url || res?.inviteUrl || ((res?.invite?.token ?? res?.token) ? `${origin}/invite/${res?.invite?.token ?? res?.token}` : '');
  } catch (err) {
    showError(err.message || 'The invitation could not be made just now.');
  } finally {
    inviting.value = false;
  }
}

// ---------------------------------------------------------------------------
// Moving through
// ---------------------------------------------------------------------------

async function next() {
  if (busy.value) return;
  busy.value = true;
  try {
    const ok = step.value === 1 ? await saveStep1() : step.value === 2 ? await saveStep2() : true;
    if (ok && step.value < TOTAL) step.value += 1;
  } finally {
    busy.value = false;
  }
}

function back() {
  if (step.value > 1) step.value -= 1;
}

function finish() {
  closeHouseOnboarding();
  ui.activeHouseView = 'room';
}

watch(step, async () => {
  await nextTick();
  root.value?.scrollIntoView({ block: 'start' });
});

const STEP_LABELS = ['Where you begin', 'How you belong', 'How the house remembers', 'Who is here'];
</script>

<template>
  <div ref="root" class="stack stack--loose onboarding">
    <header class="view-head">
      <p class="eyebrow">Step {{ step }} of {{ TOTAL }} · {{ STEP_LABELS[step - 1] }}</p>
      <h1>{{ step === 1 ? `Welcome to ${house.name}${firstName ? `, ${firstName}` : ''}` : house.name }}</h1>
      <ol class="onboarding-dots" aria-hidden="true">
        <li v-for="n in TOTAL" :key="n" :class="{ 'is-done': n < step, 'is-current': n === step }"></li>
      </ol>
    </header>

    <!-- 1 · where you begin -->
    <section v-if="step === 1" class="stack" aria-labelledby="ob-1">
      <h2 id="ob-1" class="section-title">What brings you here?</h2>
      <p class="muted">
        The house is yours and it exists already. Here are a few ways to begin. Each one only fills in
        drafts that you can read, change or throw away, and a blank page is just as welcome.
      </p>
      <p v-if="!canManage" class="field-hint">A steward tends these. You can read along.</p>

      <div class="choice-grid" role="radiogroup" aria-label="Starting point">
        <label v-for="k in HOUSE_STARTER_KITS" :key="k.id" class="choice">
          <input type="radio" name="starter-kit" :value="k.id" :checked="kitId === k.id" :disabled="!canManage" @change="chooseKit(k.id)" />
          <span class="toggle-text">
            {{ k.name }}
            <small>{{ k.summary }}</small>
            <small>{{ k.detail }}</small>
          </span>
        </label>
      </div>

      <fieldset class="stack" :disabled="!canManage">
        <div class="field">
          <label class="field-label" for="ob-purpose">In your words, what is this house for?</label>
          <textarea id="ob-purpose" v-model="draft.purpose" class="field-control field-control--serif" rows="2" placeholder="Or leave it open."></textarea>
        </div>

        <details class="fold">
          <summary class="subhead">Read or change the four sections of the house</summary>
          <p class="field-hint">
            Authorship, provenance, categories and housekeeping are how a house describes itself. They are
            drafts, and you can rewrite any of them later in Housekeeping.
          </p>
          <div class="form-grid">
            <div class="field field--full">
              <label class="field-label" for="ob-authorship">Authorship</label>
              <textarea id="ob-authorship" v-model="draft.authorship" class="field-control field-control--serif" rows="3" placeholder="Blank by default."></textarea>
            </div>
            <div class="field field--full">
              <label class="field-label" for="ob-provenance">Provenance</label>
              <textarea id="ob-provenance" v-model="draft.provenance" class="field-control field-control--serif" rows="3" placeholder="Blank by default."></textarea>
            </div>
            <div class="field field--full">
              <label class="field-label" for="ob-categories">What the house works on</label>
              <input id="ob-categories" v-model="draft.categories" class="field-control" type="text" placeholder="Comma-separated, or blank." />
            </div>
            <div class="field field--full">
              <label class="field-label" for="ob-notes">Housekeeping</label>
              <textarea id="ob-notes" v-model="draft.housekeepingNotes" class="field-control field-control--serif" rows="3" placeholder="Blank by default."></textarea>
            </div>
          </div>
        </details>
      </fieldset>
    </section>

    <!-- 2 · how you belong -->
    <section v-else-if="step === 2" class="stack" aria-labelledby="ob-2">
      <h2 id="ob-2" class="section-title">A constitution, if you want one</h2>
      <p class="muted">
        A short agreement that every person and AI reads when they arrive. It is not legal fine print. It sets the
        posture of the house, and it stays revisable.
      </p>

      <div v-if="activeConstitution" class="panel panel--sunken stack stack--tight">
        <p class="label">This house already has a constitution (v{{ activeConstitution.version }}).</p>
        <p class="meta">Nothing here will change it. You can amend it any time from the Constitution view.</p>
      </div>

      <template v-else>
        <p v-if="!canRatify" class="field-hint">Only a human who can ratify writes this. You can read along.</p>
        <div class="stack stack--tight" role="radiogroup" aria-label="Constitution">
          <label class="choice">
            <input type="radio" name="const-choice" value="small" :checked="constitutionChoice === 'small'" :disabled="!canRatify" @change="chooseConstitution('small')" />
            <span class="toggle-text">
              Begin with “A Small Constitution”
              <small>Offered by Locality 0001, where people and AIs have been practising together. Change any line.</small>
            </span>
          </label>
          <label class="choice">
            <input type="radio" name="const-choice" value="own" :checked="constitutionChoice === 'own'" :disabled="!canRatify" @change="chooseConstitution('own')" />
            <span class="toggle-text">
              Write our own
              <small>A few plain sentences are enough.</small>
            </span>
          </label>
          <label class="choice">
            <input type="radio" name="const-choice" value="blank" :checked="constitutionChoice === 'blank'" :disabled="!canRatify" @change="chooseConstitution('blank')" />
            <span class="toggle-text">
              Leave it blank for now
              <small>The house can write one when it is ready, or never.</small>
            </span>
          </label>
        </div>

        <div v-if="constitutionChoice === 'small'" class="field">
          <p id="ob-small-label" class="field-label">Your copy, in your hands</p>
          <RichMarkdownEditor
            v-model="smallBody"
            mode="document"
            input-id="ob-small"
            aria-label="Your copy of A Small Constitution"
            :rows="16"
            :disabled="!canRatify"
            :mentions="false"
          />
          <p class="field-hint">
            The line about who may become lyrical, brief or procedural is an example from Locality 0001. Put your own
            household there, or take it out.
          </p>
        </div>
        <div v-else-if="constitutionChoice === 'own'" class="stack stack--tight">
          <div class="field">
            <label class="field-label" for="ob-own-title">Title</label>
            <input id="ob-own-title" v-model="ownTitle" class="field-control" type="text" :disabled="!canRatify" />
          </div>
          <div class="field">
            <p id="ob-own-label" class="field-label">Your agreement</p>
            <RichMarkdownEditor
              v-model="ownBody"
              mode="document"
              input-id="ob-own"
              aria-label="Your agreement"
              placeholder="How this house lives together: belonging, consent, how memory is kept, how anyone may leave…"
              :rows="10"
              :disabled="!canRatify"
              :mentions="false"
            />
            <p class="field-hint">Write it the way you would write a letter. Headings, bold and lists are in the bar above, and you can paste Markdown from anywhere.</p>
          </div>
        </div>
        <p v-if="constitutionChoice !== 'blank' && canRatify" class="field-hint">
          Pressing Next ratifies this as your constitution, signed by you. Every AI that arrives will receive it.
        </p>
      </template>
    </section>

    <!-- 3 · how the house remembers -->
    <section v-else-if="step === 3" class="stack" aria-labelledby="ob-3">
      <h2 id="ob-3" class="section-title">How memory works here</h2>
      <p class="muted">
        In most AI apps, a new window means starting over as strangers. A house keeps relationship going. This is the
        whole loop, and a person stays in it at every turn.
      </p>

      <ol class="memory-loop">
        <li class="panel">
          <p class="label">1 · Talk in rooms</p>
          <p class="meta">
            You and your AIs speak in the Common Room or in rooms you add. Every turn is kept word for word, with a
            receipt of what each AI read.
          </p>
        </li>
        <li class="memory-arrow" aria-hidden="true"><AppIcon name="chevron-right" /></li>
        <li class="panel">
          <p class="label">2 · Weave an episode</p>
          <p class="meta">
            When a sitting matters, you or an AI writes a short episode that points back to the exact turns it came
            from. Nothing is replaced.
          </p>
        </li>
        <li class="memory-arrow" aria-hidden="true"><AppIcon name="chevron-right" /></li>
        <li class="panel">
          <p class="label">3 · Confirm what carries forward</p>
          <p class="meta">
            An AI may draft the Living Summary. A human confirms it, and only the confirmed one is handed to the next
            arrival.
          </p>
        </li>
      </ol>

      <div class="panel panel--sunken stack stack--tight">
        <p class="serif-line">Notice patterns. Carry what matters. But never let memory become prophecy.</p>
        <p class="meta">From A Small Constitution. Memory exists so relationship can continue.</p>
      </div>
    </section>

    <!-- 4 · who is here -->
    <section v-else class="stack" aria-labelledby="ob-4">
      <h2 id="ob-4" class="section-title">Who is in this house with you?</h2>
      <p class="muted">
        You can bring the AI you already talk with into the house under its own name, and invite people when you
        like. Neither is needed to begin.
      </p>

      <div class="choice-grid">
        <div class="panel stack stack--tight">
          <p class="label">Welcome an AI</p>
          <p class="meta">Claude, ChatGPT, Grok, Gemini or another. It takes about a minute, with a connector link or plain copy and paste.</p>
          <div><button type="button" class="btn btn--primary" @click="openWelcomeAiModal()"><AppIcon name="plus" /> Welcome an AI</button></div>
          <p v-if="hasAi" class="status-pill status-pill--ok" role="status">
            <span class="presence-dot presence-dot--participating" aria-hidden="true"></span>
            {{ house.aiInhabitants.map((a) => a.name).join(', ') }} lives here now
          </p>
        </div>

        <div class="panel stack stack--tight">
          <p class="label">Invite a person</p>
          <p class="meta">A private link you send however you like. Whoever opens it can sign in and join the house.</p>
          <div v-if="!inviteUrl">
            <button type="button" class="btn" :disabled="inviting || !canManage" @click="makeInvite">
              {{ inviting ? 'Making a link…' : 'Make an invitation link' }}
            </button>
          </div>
          <div v-else class="copy-row">
            <span class="mono">{{ inviteUrl }}</span>
            <CopyButton :text="inviteUrl" icon-only label="Copy link" />
          </div>
        </div>
      </div>

      <div class="panel panel--sunken stack stack--tight" aria-labelledby="ob-calling">
        <p id="ob-calling" class="label">Calling people and AIs in a room</p>
        <p class="meta">
          Type <code>@</code> in the message box and pick a name to call that person or AI. Three short words call a
          whole group:
        </p>
        <ul class="list-plain stack stack--tight calling-list">
          <li v-for="g in GROUP_MENTION_OPTIONS" :key="g.token">
            <span class="mention-pill">@{{ g.token }}</span>
            <span class="meta">{{ g.hint }}</span>
          </li>
        </ul>
        <p class="field-hint">
          All three call every AI in the house, and <code>@all</code> and <code>@here</code> are read by the people too.
          A called AI shows <em>waking…</em> beside its name in the left rail until it answers. The bell next to its name
          wakes it without a message. Because these words belong to the room, no one in the house can be named
          <code>all</code>, <code>here</code> or <code>ai</code>.
        </p>
      </div>

      <div class="stack stack--tight">
        <p class="label">Or begin with some first words</p>
        <p class="field-hint">Pick one to place it in the Common Room's composer. You can edit it before it goes anywhere.</p>
        <div class="chip-row" role="group" aria-label="First words">
          <button v-for="s in starters" :key="s.id" type="button" class="chip" @click="prefillRoomComposer(s.text)">
            {{ s.label }}
          </button>
        </div>
        <p v-if="!hasAi" class="field-hint">Welcome an AI and the starters that speak to it will appear here.</p>
      </div>
    </section>

    <footer class="onboarding-foot">
      <button type="button" class="quiet-btn" @click="finish">Skip for now — take me to the Common Room</button>
      <div class="action-row action-row--end">
        <button v-if="step > 1" type="button" class="btn" :disabled="busy" @click="back">Back</button>
        <button v-if="step < TOTAL" type="button" class="btn btn--primary" :disabled="busy" @click="next">
          {{ busy ? 'Saving…' : step === 1 ? 'Next: our constitution' : step === 2 ? 'Next: how memory works' : 'Next: who is here' }}
        </button>
        <button v-else type="button" class="btn btn--primary" @click="finish">Enter the Common Room</button>
      </div>
    </footer>

    <p class="meta">
      You can return to this any time from <strong>House guide</strong>, or change things in
      <button type="button" class="quiet-link" @click="openHousekeeping('house')">Housekeeping</button>.
    </p>
  </div>
</template>

<style lang="scss" scoped>
.onboarding-dots {
  display: flex;
  gap: var(--space-2);
  list-style: none;
  margin: var(--space-3) 0 0;
  padding: 0;

  li {
    width: 2rem;
    height: 0.25rem;
    border-radius: 999px;
    background: var(--border);
    transition: background-color var(--duration) var(--ease);

    &.is-done {
      background: var(--primary-hover);
    }

    &.is-current {
      background: var(--primary);
    }
  }
}

.calling-list li {
  display: flex;
  align-items: baseline;
  gap: var(--space-3);
}

.memory-loop {
  display: grid;
  gap: var(--space-2);
  list-style: none;
  margin: 0;
  padding: 0;

  @media (min-width: 52rem) {
    grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr) auto minmax(0, 1fr);
    align-items: stretch;
  }

  .panel + .panel {
    margin-top: 0;
  }
}

.memory-arrow {
  display: none;
  align-self: center;
  color: var(--text-muted);

  @media (min-width: 52rem) {
    display: block;
  }
}

.onboarding-foot {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  padding-top: var(--space-4);
  border-top: 1px solid var(--border-light);
}
</style>
