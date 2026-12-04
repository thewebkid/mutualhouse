<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { resolveMentionedInhabitantIds } from '@shared/lib/mentions.js';
import {
  canInsertKindIntoTurn,
  resolveStudioAttachmentType,
  STUDIO_ATTACHMENT_ACCEPT,
} from '@shared/models/turn.js';
import { api } from '../lib/api.js';
import { getActiveRoom, globalState, showError } from '../lib/state.js';
import { postRoomTurn, uploadRoomFile } from '../lib/mut/house-orchestration.js';
import {
  cancelVoiceRecording,
  finishAndSendVoiceRecording,
  startVoiceRecording,
} from '../lib/media-recorder.js';
import AppIcon from './AppIcon.vue';
import HelpTip from './HelpTip.vue';
import RichMarkdownEditor from './RichMarkdownEditor.vue';

const props = defineProps({
  house: { type: Object, required: true },
  room: { type: Object, required: true },
});

// The unmarked kind is stored as `turn` and shown as nothing. The word itself stays out of the bar.
const MARKS = [
  { id: 'turn', label: 'Leave unmarked' },
  { id: 'proposal', label: 'Proposal' },
  { id: 'draft', label: 'Draft' },
  { id: 'critique', label: 'Critique' },
  { id: 'decision', label: 'Decision' },
];
const ui = globalState.ui;
const voice = globalState.voice;

const editor = ref(null);
const fileInput = ref(null);
const body = ref(''); // Markdown, always: what the editor shows is rich, what is sent is this
const kind = ref('turn');
const sealMode = ref('none');
const showSeal = ref(false);
const pending = ref([]);
// Source File for each pending attachment, kept so .md/.txt can flow into the editor on demand.
const pendingFiles = new Map();
const uploading = ref(false);
const sending = ref(false);

// The formatting bar: open by default where there is room, folded away on a phone until Aa is tapped
// (so the keyboard keeps its space). What a person chose is remembered.
function initialFormatting() {
  try {
    const saved = localStorage.getItem('mh-composer-formatting');
    if (saved === '1' || saved === '0') return saved === '1';
  } catch {
    // storage may be off; fall back to the screen
  }
  return typeof window !== 'undefined' && window.matchMedia?.('(min-width: 768px)').matches;
}
const showFormatting = ref(initialFormatting());
const kindOpen = ref(false);
const kindBtn = ref(null);
const kindPop = ref(null);
const kindPos = ref(null);

function toggleFormatting() {
  showFormatting.value = !showFormatting.value;
  try {
    localStorage.setItem('mh-composer-formatting', showFormatting.value ? '1' : '0');
  } catch {
    // not remembered; still works
  }
}

const ais = computed(() => props.house.aiInhabitants);
const people = computed(() => props.house.inhabitants.filter((i) => !i.departedAt));
const activeSeal = computed(() => props.room.latestActiveSeal);
const replyTarget = computed(() => (ui.replyingToTurnId ? props.room.getTurn(ui.replyingToTurnId) : null));
const canSend = computed(
  () => !sending.value && !uploading.value && (body.value.trim().length > 0 || pending.value.length > 0)
);
const voiceBusy = computed(() => voice.recording || voice.uploading);
const voiceTime = computed(() => {
  const total = Math.floor((voice.durationMs || 0) / 1000);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
});
const kindLabel = computed(() => (kind.value === 'turn' ? '' : MARKS.find((m) => m.id === kind.value)?.label || ''));
// The mark stays out of a plain message. It appears once there is a file, the formatting bar is open,
// or a mark is already chosen (so it can be cleared again).
const showKind = computed(() => showFormatting.value || pending.value.length > 0 || kind.value !== 'turn');
const sealSummary = computed(() => {
  if (sealMode.value === 'peer_sealed') return 'Peer-sealed';
  if (sealMode.value === 'blind_simultaneous') return 'Blind simultaneous';
  if (sealMode.value === 'attach') return 'Inside open seal';
  return '';
});

// Who the words call, by name or by group word (@ai, @all, @here). The server reads them the same way.
const addressed = computed(() => resolveMentionedInhabitantIds(body.value, ais.value));

watch(
  () => ui.replyingToTurnId,
  async (id) => {
    if (!id) return;
    await nextTick();
    editor.value?.focus();
  }
);

// A starter button elsewhere hands words over: they land in the box, ready to edit, and the box takes focus.
// Existing words are kept, with the starter added after them, so nothing a person was typing is lost.
async function takeComposerDraft() {
  const text = ui.composerDraft;
  if (!text) return;
  body.value = body.value.trim() ? `${body.value.replace(/\s+$/, '')}\n\n${text}` : text;
  ui.composerDraft = '';
  await nextTick();
  editor.value?.focus('end');
}

watch(() => ui.composerDraftNonce, takeComposerDraft);
// The walkthrough hands words over while the composer is not on screen; it collects them on arrival
onMounted(takeComposerDraft);

function closeKind(returnFocus = false) {
  kindOpen.value = false;
  if (returnFocus === true) nextTick(() => kindBtn.value?.focus());
}

function toggleKind() {
  if (kindOpen.value) {
    closeKind();
    return;
  }
  const rect = kindBtn.value?.getBoundingClientRect();
  if (rect) {
    const width = 196;
    let left = rect.left;
    if (left + width > window.innerWidth - 8) left = Math.max(8, window.innerWidth - width - 8);
    kindPos.value = { left: `${left}px`, bottom: `${window.innerHeight - rect.top + 6}px` };
  }
  kindOpen.value = true;
}

function chooseKind(id) {
  kind.value = id;
  closeKind(true);
}

function onKindKey(ev) {
  if (ev.key === 'Escape') closeKind(true);
}

function onKindPointer(ev) {
  if (kindPop.value?.contains(ev.target) || kindBtn.value?.contains(ev.target)) return;
  closeKind();
}

function onKindScroll(ev) {
  if (kindPop.value?.contains(ev.target)) return;
  closeKind();
}

watch(kindOpen, (isOpen) => {
  const on = isOpen ? 'addEventListener' : 'removeEventListener';
  document[on]('keydown', onKindKey);
  document[on]('pointerdown', onKindPointer);
  window[on]('scroll', onKindScroll, { capture: true });
});

watch(showKind, (visible) => {
  if (!visible) closeKind();
});

watch(
  () => props.room.id,
  () => {
    body.value = '';
    kind.value = 'turn';
    sealMode.value = 'none';
    pending.value = [];
    closeKind();
  }
);

onBeforeUnmount(() => {
  document.removeEventListener('keydown', onKindKey);
  document.removeEventListener('pointerdown', onKindPointer);
  window.removeEventListener('scroll', onKindScroll, { capture: true });
});

function buildRouting() {
  const aiIds = ais.value.map((a) => a.id);
  const called = addressed.value;
  let openSeal = null;
  let sealId = null;
  if (sealMode.value === 'peer_sealed' || sealMode.value === 'blind_simultaneous') {
    openSeal = {
      mode: sealMode.value,
      targetInhabitantIds: called.length ? [...called] : aiIds,
    };
  } else if (sealMode.value === 'attach' && activeSeal.value) {
    sealId = activeSeal.value.id;
  }
  const invokedInhabitantIds = openSeal && !called.length ? openSeal.targetInhabitantIds : [...called];
  return { openSeal, sealId, invokedInhabitantIds };
}

function resetAfterSend() {
  body.value = '';
  kind.value = 'turn';
  sealMode.value = 'none';
  showSeal.value = false;
  pending.value = [];
  pendingFiles.clear();
}

async function send() {
  if (!canSend.value) return;
  const draft = {
    body: body.value.trim(),
    kind: kind.value,
    pending: [...pending.value],
  };
  const routing = buildRouting();
  sending.value = true;
  resetAfterSend();
  try {
    await postRoomTurn({
      body: draft.body,
      replyToId: ui.replyingToTurnId,
      contributionKind: draft.kind,
      attachmentIds: draft.pending.map((a) => a.id),
      ...routing,
    });
  } catch {
    body.value = draft.body;
    kind.value = draft.kind;
    pending.value = draft.pending;
  } finally {
    sending.value = false;
  }
}

function startRecording() {
  startVoiceRecording();
}

async function finishRecording() {
  const caption = body.value.trim();
  const routing = buildRouting();
  try {
    await finishAndSendVoiceRecording({
      caption,
      replyToId: ui.replyingToTurnId,
      ...routing,
    });
    resetAfterSend();
    ui.replyingToTurnId = null;
  } catch (err) {
    showError(err.message || 'The voice note could not be sent.');
  }
}

function pickFiles() {
  fileInput.value?.click();
}

async function uploadFiles(files) {
  const list = Array.from(files || []);
  if (!list.length) return;
  // Resolve against the shared studio allowlist (extension fallback for empty/generic MIME).
  const accepted = [];
  const rejected = [];
  for (const f of list) {
    if (resolveStudioAttachmentType({ fileName: f.name, mimeType: f.type || '' })) accepted.push(f);
    else rejected.push(f.name || 'a file');
  }
  if (rejected.length) {
    // Name what was left out, whether or not anything else could be attached.
    showError(
      `${rejected.join(', ')} can't be attached here. Documents, spreadsheets, PDFs, images and audio can; code, data configs, video and programs can't.`
    );
  }
  if (!accepted.length) return;
  uploading.value = true;
  try {
    for (const file of accepted) {
      // Remember the room the file went to: that is where an unposted file is taken back from.
      const roomId = getActiveRoom()?.id ?? props.room.id;
      const att = await uploadRoomFile(file);
      pendingFiles.set(att.id, { file, roomId });
      pending.value.push(att);
    }
  } catch (err) {
    showError(err.message || 'Upload failed.');
  } finally {
    uploading.value = false;
  }
}

async function onFiles(ev) {
  const files = Array.from(ev.target.files || []);
  ev.target.value = '';
  await uploadFiles(files);
}

function canInsertIntoTurn(att) {
  return canInsertKindIntoTurn(att?.kind);
}

// Fold a .md/.txt attachment's words into the editor and drop it from the pending strip.
async function insertIntoMessage(attachmentId) {
  const entry = pendingFiles.get(attachmentId);
  if (!entry) return;
  let text;
  try {
    text = await entry.file.text();
  } catch (err) {
    showError(err.message || 'That file could not be read.');
    return;
  }
  editor.value?.insertMarkdown(text);
  removePending(attachmentId);
}

// Drop a chip. The file was already uploaded, so take it back too: an unposted upload would otherwise
// sit in storage (and, without R2, in the database) forever. Best effort; the chip goes either way.
function removePending(id) {
  const entry = pendingFiles.get(id);
  pendingFiles.delete(id);
  pending.value = pending.value.filter((a) => a.id !== id);
  if (entry?.roomId) api.discardUpload(entry.roomId, id).catch(() => {});
}

function excerpt(text = '') {
  const clean = String(text).replace(/\s+/g, ' ').trim();
  return clean.length > 90 ? `${clean.slice(0, 90)}…` : clean || '(attachment)';
}
</script>

<template>
  <section class="composer" aria-label="Compose a turn">
    <div class="composer-inner">
      <div v-if="replyTarget" class="composer-banner">
        <AppIcon name="reply" />
        <span>
          Replying to <strong>{{ replyTarget.author?.name ?? 'turn' }}</strong> ·
          {{ replyTarget.sealedStub ? 'sealed reading' : excerpt(replyTarget.body) }}
        </span>
        <button type="button" class="icon-btn" aria-label="Cancel reply" @click="ui.replyingToTurnId = null">
          <AppIcon name="close" />
        </button>
      </div>

      <fieldset v-if="showSeal && ais.length" class="composer-options">
        <legend class="visually-hidden">Seal this turn</legend>
        <label class="toggle-row">
          <input v-model="sealMode" type="radio" value="none" />
          <span class="toggle-text">No seal — everyone reads it right away</span>
        </label>
        <label class="toggle-row">
          <input v-model="sealMode" type="radio" value="peer_sealed" />
          <span class="toggle-text">
            Sealed first reading
            <small>Each invited AI answers on its own, without seeing the others. You unveil them together when ready.</small>
          </span>
        </label>
        <label class="toggle-row">
          <input v-model="sealMode" type="radio" value="blind_simultaneous" />
          <span class="toggle-text">
            Blind simultaneous
            <small>Answers stay hidden from everyone — humans too — until every invited AI has answered.</small>
          </span>
        </label>
        <label v-if="activeSeal" class="toggle-row">
          <input v-model="sealMode" type="radio" value="attach" />
          <span class="toggle-text">
            Answer inside the open seal
            <small>Your words join the sealed readings and stay hidden with them.</small>
          </span>
        </label>
        <HelpTip title="Why seal a reading?">
          <p>
            Sometimes you want each AI's honest first take — uninfluenced by the others. A seal keeps every answer
            closed until you're ready to unveil them side by side.
          </p>
          <p>
            The house records a fingerprint of each sealed answer when it's written, so you can verify nothing was
            rewritten after the unveiling.
          </p>
        </HelpTip>
        <p v-if="sealMode === 'peer_sealed' || sealMode === 'blind_simultaneous'" class="meta">
          Goes to: {{ addressed.length ? 'the AIs you @mentioned' : 'every AI inhabitant (or type @ to choose)' }}.
        </p>
      </fieldset>

      <div v-if="voiceBusy" class="voice-bar" aria-live="polite">
        <span class="voice-dot" aria-hidden="true"></span>
        <span class="voice-time">{{ voice.uploading ? 'Sending' : voiceTime }}</span>
        <span class="level-meter" aria-hidden="true">
          <span class="level-fill" :style="{ transform: `scaleX(${Math.max(0.03, voice.level)})` }"></span>
        </span>
        <button
          type="button"
          class="icon-btn"
          aria-label="Discard voice note"
          :disabled="voice.uploading"
          @click="cancelVoiceRecording"
        >
          <AppIcon name="trash" />
        </button>
        <button
          type="button"
          class="btn btn--sm btn--primary"
          :disabled="voice.uploading"
          @click="finishRecording"
        >
          {{ voice.uploading ? 'Sending…' : 'Send voice' }}
        </button>
      </div>

      <div v-if="pending.length || uploading" class="attach-strip">
        <span v-for="a in pending" :key="a.id" class="chip is-active">
          {{ a.fileName || a.kind }}
          <button
            v-if="canInsertIntoTurn(a)"
            type="button"
            class="chip-action quiet-btn"
            :title="`Put ${a.fileName}'s words into the message`"
            @click="insertIntoMessage(a.id)"
          >Insert into message</button>
          <button type="button" class="chip-x quiet-btn" :aria-label="`Remove ${a.fileName || 'attachment'}`" @click="removePending(a.id)">×</button>
        </span>
        <span v-if="uploading" class="meta">Uploading…</span>
      </div>

      <div class="composer-box">
        <RichMarkdownEditor
          ref="editor"
          v-model="body"
          mode="composer"
          input-id="composer-input"
          :aria-label="`Your turn in ${room.name}`"
          :placeholder="voice.recording ? 'Add a caption (optional)…' : `Add to ${room.name}…`"
          :inhabitants="people"
          :viewer-id="house.viewer?.id ?? null"
          :formatting="showFormatting"
          @submit="send"
          @files="uploadFiles"
        />

        <div class="composer-tools">
          <input
            ref="fileInput"
            type="file"
            class="visually-hidden"
            :accept="STUDIO_ATTACHMENT_ACCEPT"
            multiple
            tabindex="-1"
            aria-hidden="true"
            @change="onFiles"
          />
          <button type="button" class="icon-btn" aria-label="Attach a file" title="Attach" :disabled="uploading" @click="pickFiles">
            <AppIcon name="paperclip" />
          </button>
          <button
            type="button"
            class="icon-btn"
            :class="{ 'is-active': voice.recording }"
            aria-label="Record a voice note"
            title="Voice note"
            :disabled="voiceBusy"
            @click="startRecording"
          >
            <AppIcon name="mic" />
          </button>
          <button
            type="button"
            class="icon-btn composer-aa"
            :class="{ 'is-active': showFormatting }"
            :aria-pressed="showFormatting"
            aria-label="Formatting"
            title="Formatting"
            @mousedown.prevent
            @click="toggleFormatting"
          >
            <span aria-hidden="true">Aa</span>
          </button>
          <button
            type="button"
            class="icon-btn"
            aria-label="Mention someone (@ai, @all, @here, or a name)"
            title="Mention someone"
            @mousedown.prevent
            @click="editor?.startMention()"
          >
            <AppIcon name="at" />
          </button>
          <button
            v-if="ais.length"
            type="button"
            class="icon-btn"
            :class="{ 'is-active': sealMode !== 'none' }"
            :aria-expanded="showSeal"
            aria-label="Seal options"
            :title="sealSummary || 'Seal options'"
            @click="showSeal = !showSeal"
          >
            <AppIcon name="seal" />
          </button>
          <button
            v-if="showKind"
            ref="kindBtn"
            type="button"
            class="icon-btn kind-mark"
            :class="{ 'is-active': kindOpen || kind !== 'turn' }"
            aria-haspopup="menu"
            :aria-expanded="kindOpen"
            :aria-label="kindLabel ? `Marked as ${kindLabel}` : 'Mark this contribution'"
            :title="kindLabel || 'Mark this contribution'"
            @click="toggleKind"
          >
            <AppIcon name="tag" />
            <span v-if="kindLabel">{{ kindLabel }}</span>
          </button>
          <span v-if="sealSummary" class="badge badge--accent hide-phone">{{ sealSummary }}</span>

          <div class="composer-send">
            <button type="button" class="btn btn--primary" aria-label="Send" title="Send" :disabled="!canSend" @click="send">
              <AppIcon name="send" />
            </button>
          </div>
        </div>
      </div>
    </div>

    <Teleport to="body">
      <div
        v-if="kindOpen"
        ref="kindPop"
        class="context-menu kind-flyout"
        role="menu"
        aria-label="Mark this contribution"
        :style="kindPos || undefined"
      >
        <button
          v-for="mark in MARKS"
          :key="mark.id"
          type="button"
          role="menuitemradio"
          :aria-checked="kind === mark.id"
          :class="{ 'is-active': kind === mark.id }"
          @click="chooseKind(mark.id)"
        >
          <AppIcon v-if="kind === mark.id" name="check" />
          <span v-else class="kind-flyout-gap" aria-hidden="true"></span>
          {{ mark.label }}
        </button>
      </div>
    </Teleport>
  </section>
</template>
