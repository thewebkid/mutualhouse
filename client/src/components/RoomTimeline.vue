<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { firstTurnStartersFor } from '@shared/lib/starter-kits.js';
import { canInviteAi } from '@shared/models/inhabitant.js';
import {
  globalState,
  openHouseOnboarding,
  openHousekeeping,
  openWelcomeAiModal,
  prefillRoomComposer,
  showError,
} from '../lib/state.js';
import {
  jumpToLatestTurns,
  loadEarlierTurns,
  loadLaterTurns,
  openRoomWindow,
} from '../lib/mut/house-orchestration.js';
import { COOLDOWN_MS, MAX_TURNS, RESTING_TURNS, sentinelIndex } from '../lib/timeline-buffer.js';
import { renderMarkdown, formatShortDate, formatShortTime } from '../lib/markdown.js';
import { attachmentFileUrl, downloadAttachment } from '../lib/attachment-links.js';
import { signatureStyle } from '../lib/signature.js';
import { createSwipeReply } from '../lib/swipe-reply.js';
import { canInspectTurn, unmentionedNames } from '../lib/turn-display.js';
import AppIcon from './AppIcon.vue';
import InhabitantMark from './InhabitantMark.vue';

const props = defineProps({
  house: { type: Object, required: true },
  room: { type: Object, required: true },
});

const ui = globalState.ui;
const scroller = ref(null);
const list = ref(null);
const highlightedId = ref(null);
const lightbox = ref(null);
let highlightTimer = null;
let stuckToBottom = true;
let resizeObserver = null;
let releaseWindow = null;
let unmounted = false;

const viewer = computed(() => props.house.viewer);

// The empty room's hearth: a welcome and the doorways a new founder would otherwise have to hunt for
const greeting = computed(() => {
  const first = (viewer.value?.name || '').split(/\s+/)[0];
  return first ? `Welcome home, ${first}.` : 'Welcome home.';
});
const canAdd = computed(() => Boolean(viewer.value && canInviteAi(viewer.value, props.house)));
const starters = computed(() => firstTurnStartersFor({ hasAi: props.house.aiInhabitants.length > 0 }));

function openConstitution() {
  ui.activeHouseView = 'constitution';
}

function openMemory() {
  ui.activeHouseView = 'memory';
}

const visibleTurns = computed(() => {
  const all = props.room.visibleTurnsFor(viewer.value);
  const ids = new Set(all.map((t) => t.id));
  // Transcript turns render nested beneath the voice note they transcribe
  return all.filter((t) => !(t.transcriptOfTurnId && ids.has(t.transcriptOfTurnId)));
});

const entries = computed(() => {
  const out = [];
  let lastDay = '';
  for (const turn of visibleTurns.value) {
    const day = String(turn.createdAt || '').slice(0, 10);
    if (day && day !== lastDay) {
      out.push({ key: `day-${day}`, day: formatShortDate(turn.createdAt) });
      lastDay = day;
    }
    out.push({ key: turn.id, turn });
  }
  return out;
});

function authorLabel(turn) {
  return turn.author?.name ?? 'Unknown inhabitant';
}

function excerpt(text = '', n = 120) {
  const clean = String(text).replace(/[#>*_`~\[\]]/g, '').replace(/\s+/g, ' ').trim();
  return clean.length > n ? `${clean.slice(0, n)}…` : clean || '(attachment)';
}

// Only the names the body does not already show as a mention pill
function invokedNames(turn) {
  const names = turn.invokedInhabitantIds.map((id) => props.house.getInhabitant(id)?.name).filter(Boolean);
  return unmentionedNames(names, turn.body)
    .map((n) => `@${n}`)
    .join(' ');
}

function sealLabel(turn) {
  const seal = turn.seal;
  if (!seal) return '';
  if (turn.id === seal.promptTurnId) return seal.isSealed ? 'Opened a seal' : 'Seal released';
  return seal.isSealed ? 'Sealed reading' : 'Unveiled reading';
}

function transcriptFor(turn) {
  const audio = turn.attachments.find((a) => a.isAudio && a.transcriptText);
  if (audio) return null;
  return turn.siblingTranscriptTurn?.body || null;
}

function reply(turn) {
  ui.replyingToTurnId = turn.id;
  toolsOpenId.value = null;
}

// Touch: swipe a turn to the right to reply; tap one to bring up its tools (a desktop has hover for that)
const swipe = createSwipeReply({
  onReply(turnId) {
    const turn = visibleTurns.value.find((t) => t.id === turnId);
    if (turn && !turn._optimistic) reply(turn);
  },
});

const toolsOpenId = ref(null);

function onListClick(ev) {
  if (window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;
  const row = ev.target.closest?.('.turn-row[data-turn-id]');
  if (!row) {
    toolsOpenId.value = null;
    return;
  }
  // Links, buttons, players and a text selection keep their own taps
  if (ev.target.closest('a, button, audio, video, input, textarea, .turn-tools')) return;
  if (window.getSelection?.()?.toString()) return;
  toolsOpenId.value = toolsOpenId.value === row.dataset.turnId ? null : row.dataset.turnId;
}

function inspect(turn) {
  ui.inspectedTurnId = turn.id;
  ui.inspectedReceiptId = turn.readReceiptId ?? null;
  ui.inspectorTab = 'receipt';
}

function jumpTo(turnId) {
  const el = scroller.value?.querySelector(`#turn-${CSS.escape(turnId)}`);
  if (!el) return;
  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  highlightedId.value = turnId;
  clearTimeout(highlightTimer);
  highlightTimer = setTimeout(() => (highlightedId.value = null), 1800);
}

function openImage(att) {
  lightbox.value = { src: att.signedUrl, alt: att.alt || att.fileName || 'Image attachment' };
}

// An attachment card's primary click routes by its studio previewMode: prose/markup to the
// right-rail Reader, spatial artifacts to the center modal, office files straight to download.
function openAttachment(att) {
  if (!att) return;
  let mode = att.previewMode;
  // The right-rail Reader sits behind the call theater, so while a call fills the screen (this
  // timeline is also the call's chat drawer) a reading opens in the modal, which sits above it.
  const call = globalState.call;
  if (mode === 'drawer' && call.status !== 'idle' && call.viewMode !== 'minimized') mode = 'modal';

  if (mode === 'drawer') {
    ui.inspectedAttachmentId = att.id;
    ui.inspectorTab = 'reader';
  } else if (mode === 'modal') {
    ui.modalAttachmentId = att.id;
  } else {
    downloadAttachment(props.room.id, att);
  }
}

function fileHref(att, opts) {
  return attachmentFileUrl(props.room.id, att.id, opts);
}

function attachmentActionLabel(att) {
  switch (att.previewMode) {
    case 'drawer': return 'Read beside the room';
    case 'modal': return 'Click to preview';
    default: return 'Download to open';
  }
}

function isNearBottom() {
  const el = scroller.value;
  if (!el) return true;
  return el.scrollHeight - el.scrollTop - el.clientHeight < 180;
}

// ---------------------------------------------------------------------------------------------------
// Buffering history. The window of turns this room holds slides as the reader scrolls (the numbers and
// the reasoning are in lib/timeline-buffer.js). Four things make it feel like nothing happens:
//
//   1. Edge sentinels. The 5th turn from each end of what is rendered marks the "near the edge" zone.
//      The reader is in the top zone while the viewport's top edge is at or above that turn's bottom,
//      and in the bottom zone while the viewport's bottom edge is at or below that turn's top. Entering
//      a zone fetches the next page, so history is already arriving before the reader hits the real
//      edge. This is a position test on every scroll frame, not an IntersectionObserver: turns can be
//      taller than a fifth of the viewport, in which case the 5th turn is never "visible" at the very
//      top and an intersection would never fire. After a page lands, the new sentinel is ~25 turns
//      away, so the zone is empty again and nothing loads until the reader gets there.
//   2. Anchoring. Before any change to the window, the first visible turn and its offset from the top
//      of the viewport are recorded; afterwards the scroll position is moved to put that turn back
//      exactly where it was. Prepending 25 turns, or dropping 25 from the far end, is invisible.
//      Native `overflow-anchor` is switched off in CSS so there is exactly one mechanism.
//   3. A ResizeObserver re-applies that anchor when late media (images, audio cards) changes the
//      list's height, and keeps a reader at the live tail pinned to it.
//   4. Pacing. One load per direction at a time (shared by every timeline showing this Room), and a
//      short cooldown after each, so dragging the scrollbar thumb to the top pulls page after page,
//      the thumb easing down as each lands, without a burst of requests.
// ---------------------------------------------------------------------------------------------------

/** Parked in history: newer turns exist that are not loaded, so the live tail is not on screen. */
const parkedInHistory = computed(() => props.room.detachedFromTail);

// True while a page is being placed, so the live region does not read 25 turns aloud as they appear
const paging = ref(false);

let lastAnchor = null;
let armed = false; // sentinels do nothing until the first scroll-to-bottom has happened
let topSentinel = null;
let bottomSentinel = null;
let cooldownTimer = null;
const busy = { top: false, bottom: false };

/** The reader is pinned to the live tail: at the bottom, and the window actually reaches the tail. */
function pinned() {
  return stuckToBottom && !props.room.detachedFromTail;
}

function captureAnchor() {
  const el = scroller.value;
  if (!el) return null;
  const top = el.getBoundingClientRect().top;
  for (const row of el.querySelectorAll('.turn-row')) {
    const rect = row.getBoundingClientRect();
    if (rect.bottom > top + 1) return { id: row.id, offset: rect.top - top };
  }
  return null;
}

function restoreAnchor(anchor) {
  const el = scroller.value;
  if (!el || !anchor) return;
  const row = el.querySelector(`#${CSS.escape(anchor.id)}`);
  if (!row) return;
  const delta = row.getBoundingClientRect().top - el.getBoundingClientRect().top - anchor.offset;
  if (Math.abs(delta) > 0.5) el.scrollTop += delta;
}

let anchorFrame = 0;
function onScroll() {
  stuckToBottom = isNearBottom();
  if (anchorFrame) return;
  anchorFrame = requestAnimationFrame(() => {
    anchorFrame = 0;
    lastAnchor = captureAnchor();
    checkEdges();
  });
}

/** The viewport has reached the first-five-turns zone at the top of the window. */
function inTopZone() {
  const root = scroller.value;
  if (!topSentinel?.isConnected || !root) return false;
  return topSentinel.getBoundingClientRect().bottom > root.getBoundingClientRect().top;
}

/** The viewport has reached the last-five-turns zone at the bottom of the window. */
function inBottomZone() {
  const root = scroller.value;
  if (!bottomSentinel?.isConnected || !root) return false;
  return bottomSentinel.getBoundingClientRect().top < root.getBoundingClientRect().bottom;
}

/** Fetches the next page at one edge, keeping the reader exactly where they were. */
async function pull(side) {
  const room = props.room;
  if (!armed || busy[side]) return;
  if (side === 'top' ? !room.hasEarlierTurns : !room.hasLaterTurns) return;
  busy[side] = true;
  paging.value = true;
  if (side === 'top') stuckToBottom = false;
  const anchor = captureAnchor();
  lastAnchor = anchor;
  try {
    await (side === 'top' ? loadEarlierTurns(room) : loadLaterTurns(room));
    await nextTick();
    restoreAnchor(anchor);
  } catch (err) {
    showError(err.message || 'Earlier turns could not be loaded.');
  } finally {
    busy[side] = false;
    paging.value = busy.top || busy.bottom;
    // Still at an edge after the cooldown (the thumb is still being dragged)? Take the next page.
    clearTimeout(cooldownTimer);
    cooldownTimer = setTimeout(checkEdges, COOLDOWN_MS);
  }
}

function checkEdges() {
  if (!armed || unmounted) return;
  if (inTopZone()) pull('top');
  if (inBottomZone()) pull('bottom');
}

/** Marks the turns that are now 5th from each end of what is rendered. */
function bindSentinels() {
  topSentinel = bottomSentinel = null;
  const rows = list.value ? [...list.value.querySelectorAll('.turn-row')] : [];
  if (!rows.length) return;
  topSentinel = rows[sentinelIndex(rows.length, 'top')] ?? null;
  bottomSentinel = rows[sentinelIndex(rows.length, 'bottom')] ?? null;
}

function scrollToBottom(smooth = true) {
  const el = scroller.value;
  if (!el) return;
  el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
}

/** Back to the room's latest turns: the bar's action. */
const returning = ref(false);
async function jumpToLatest() {
  if (returning.value) return;
  returning.value = true;
  try {
    await jumpToLatestTurns(props.room);
    stuckToBottom = true;
    await nextTick();
    scrollToBottom(false);
  } catch (err) {
    showError(err.message || 'Could not return to the latest turns.');
  } finally {
    returning.value = false;
  }
}

watch(
  () => visibleTurns.value.length,
  async () => {
    const last = visibleTurns.value[visibleTurns.value.length - 1];
    if (last && last.authorId === viewer.value?.id && !props.room.detachedFromTail) stuckToBottom = true;
    // A room left open at the tail keeps receiving live turns; let the oldest go so it stays bounded
    if (pinned() && props.room.turns.length > MAX_TURNS) props.room.trimOldest(props.room.turns.length - RESTING_TURNS);
    await nextTick();
    if (pinned()) scrollToBottom();
  }
);

// Whenever the ends of the window change, the sentinels move with them
watch(
  () => [entries.value.length, entries.value[0]?.key, entries.value[entries.value.length - 1]?.key],
  () => bindSentinels(),
  { flush: 'post' }
);

// A different room: open it from a clean window, land on its latest turn, then let the edges act
async function openRoom(room, previousRelease) {
  armed = false;
  previousRelease?.();
  stuckToBottom = true;
  lastAnchor = null;
  const release = await openRoomWindow(room);
  if (unmounted || props.room !== room) {
    release();
    return;
  }
  releaseWindow = release;
  await nextTick();
  scrollToBottom(false);
  bindSentinels();
  // Arm after the jump to the bottom has painted; before that the top of the list is "in view"
  requestAnimationFrame(() => {
    armed = true;
    checkEdges();
  });
}

watch(
  () => props.room,
  (room) => {
    const previous = releaseWindow;
    releaseWindow = null;
    toolsOpenId.value = null;
    openRoom(room, previous);
  }
);

// Late-loading media grows the list after the first scroll: a reader at the tail stays pinned to it,
// and anyone else keeps the turn they were looking at where it was
watch(list, (el, prev) => {
  if (prev) resizeObserver?.unobserve(prev);
  if (el) resizeObserver?.observe(el);
});

function onKeydown(ev) {
  if (ev.key === 'Escape' && lightbox.value) lightbox.value = null;
}

onMounted(() => {
  window.addEventListener('keydown', onKeydown);
  resizeObserver = new ResizeObserver(() => {
    if (pinned()) scrollToBottom(false);
    else if (!busy.top && !busy.bottom) restoreAnchor(lastAnchor);
  });
  if (list.value) resizeObserver.observe(list.value);
  openRoom(props.room, null);
});

onBeforeUnmount(() => {
  unmounted = true;
  window.removeEventListener('keydown', onKeydown);
  resizeObserver?.disconnect();
  cancelAnimationFrame(anchorFrame);
  clearTimeout(cooldownTimer);
  clearTimeout(highlightTimer);
  releaseWindow?.();
  releaseWindow = null;
});
</script>

<template>
  <div
    ref="scroller"
    class="stage-scroll"
    role="log"
    :aria-live="paging ? 'off' : 'polite'"
    :aria-busy="paging"
    :aria-label="`#${room.slug} timeline`"
    @scroll.passive="onScroll"
  >
    <div v-if="!entries.length" class="empty hearth">
      <p class="serif-line">{{ greeting }}</p>
      <p class="meta">
        Everything spoken in this room stays inside the house unless the house chooses to release it. Say the first
        thing in the composer below, or start from one of these. Type <code>@</code> to call someone by name, or
        <code>@ai</code>, <code>@all</code> and <code>@here</code> to call the whole house.
      </p>

      <div class="hearth-actions">
        <button type="button" class="hearth-action" @click="openConstitution">
          <AppIcon name="scroll" />
          <span>
            <strong>Modify my constitution</strong>
            <small>{{ house.activeConstitution ? 'Read it or amend it.' : 'Begin one, or leave it blank.' }}</small>
          </span>
        </button>
        <button v-if="canAdd" type="button" class="hearth-action" @click="openWelcomeAiModal()">
          <AppIcon name="plus" />
          <span>
            <strong>Add an AI</strong>
            <small>Bring Claude, ChatGPT, Grok or another into the house.</small>
          </span>
        </button>
        <button type="button" class="hearth-action" @click="openMemory">
          <AppIcon name="memory" />
          <span>
            <strong>How memory works</strong>
            <small>What the house carries from one sitting to the next.</small>
          </span>
        </button>
        <button type="button" class="hearth-action" @click="openHousekeeping('house')">
          <AppIcon name="sliders" />
          <span>
            <strong>Adjust house settings</strong>
            <small>Purpose, people, invitations and leaving freely.</small>
          </span>
        </button>
      </div>

      <div v-if="starters.length" class="hearth-starters">
        <p class="eyebrow">First words</p>
        <div class="chip-row" role="group" aria-label="First turn starters">
          <button v-for="s in starters" :key="s.id" type="button" class="chip" @click="prefillRoomComposer(s.text)">
            {{ s.label }}
          </button>
        </div>
      </div>

      <button type="button" class="quiet-btn" @click="openHouseOnboarding()">Walk me through the house</button>
    </div>

    <ol
      v-if="entries.length"
      ref="list"
      class="turn-list leaf"
      @pointerdown="swipe.down"
      @pointermove="swipe.move"
      @pointerup="swipe.up"
      @pointercancel="swipe.cancel"
      @click="onListClick"
    >
      <template v-for="entry in entries" :key="entry.key">
        <li v-if="entry.day" class="divider-label turn-day" role="separator">
          <span class="doorway" aria-hidden="true"></span>{{ entry.day }}
        </li>

        <li
          v-else
          :id="`turn-${entry.turn.id}`"
          :data-turn-id="entry.turn.id"
          class="turn-row"
          :style="signatureStyle(entry.turn.author)"
          :class="{
            'is-ai': entry.turn.author?.isAi,
            'is-optimistic': entry.turn._optimistic,
            'is-highlighted': highlightedId === entry.turn.id,
            'is-tools-open': toolsOpenId === entry.turn.id,
          }"
        >
          <article class="turn-main">
            <header class="turn-meta">
              <InhabitantMark small :inhabitant="entry.turn.author" />
              <span class="turn-author">{{ authorLabel(entry.turn) }}</span>
              <span v-if="entry.turn.contributionKind && entry.turn.contributionKind !== 'turn'" class="badge badge--primary">
                {{ entry.turn.contributionKind }}
              </span>
              <span v-if="entry.turn.packetDrift" class="badge badge--warn" title="The pasted receipt fence was modified">drift</span>
              <span v-if="entry.turn.sealId" class="badge badge--accent">
                <AppIcon name="seal" /> {{ sealLabel(entry.turn) }}
              </span>
              <span class="turn-facts">
                <span v-if="entry.turn.author?.isAi">{{ entry.turn.author.provider }}</span>
                <span v-if="entry.turn.origin === 'imported'">imported</span>
                <time :datetime="entry.turn.createdAt" :title="entry.turn.createdAt">
                  {{ formatShortTime(entry.turn.createdAt) }}
                </time>
                <span v-if="ui.turnNumbers" class="turn-seq">#{{ entry.turn.seq }}</span>
              </span>
              <button
                v-if="!entry.turn._optimistic && canInspectTurn(entry.turn)"
                type="button"
                class="quiet-btn turn-receipt"
                title="Inspect this turn's receipt"
                @click="inspect(entry.turn)"
              >
                <AppIcon name="receipt" /> Receipt
              </button>
            </header>

            <a
              v-if="entry.turn.replyTo"
              :href="`#turn-${entry.turn.replyToId}`"
              class="turn-reply-anchor"
              @click.prevent="jumpTo(entry.turn.replyToId)"
            >
              <strong>↳ {{ entry.turn.replyTo.author?.name ?? 'Turn' }}</strong>
              <span>{{ entry.turn.replyTo.sealedStub ? 'Sealed reading' : excerpt(entry.turn.replyTo.body) }}</span>
            </a>

            <div v-if="entry.turn.sealedStub" class="turn-veil">
              <span class="seal-mark"><AppIcon name="seal" /></span>
              <div>
                <p class="serif-line">Sealed independent first reading — hidden until unveiled</p>
                <span class="meta">Its digest is recorded; the words arrive when the seal is released.</span>
              </div>
            </div>

            <template v-else>
              <div
                v-if="entry.turn.body"
                class="prose turn-body"
                v-html="renderMarkdown(entry.turn.body, { mentions: house.inhabitants })"
              ></div>

              <div v-if="entry.turn.attachments.length" class="turn-attachments">
                <template v-for="att in entry.turn.attachments" :key="att.id">
                  <div v-if="att.isAudio" class="media-card">
                    <div class="row row--between">
                      <span class="meta">Voice note<template v-if="att.formattedDuration"> · {{ att.formattedDuration }}</template></span>
                    </div>
                    <audio controls preload="metadata" :src="att.signedUrl"></audio>
                    <div v-if="att.transcriptText" class="transcript-block">
                      <p class="eyebrow">Transcript</p>
                      <div class="prose" v-html="renderMarkdown(att.transcriptText)"></div>
                    </div>
                  </div>

                  <button v-else-if="att.isImage" type="button" class="media-image" @click="openImage(att)">
                    <img :src="att.signedUrl" :alt="att.alt || att.fileName || 'Image attachment'" loading="lazy" :width="att.width || undefined" :height="att.height || undefined" />
                  </button>

                  <div v-else class="file-card">
                    <button type="button" class="file-card-main" @click="openAttachment(att)">
                      <span class="file-glyph">{{ att.badgeLabel || 'FILE' }}</span>
                      <span class="row-grow file-card-text">
                        <span class="label">{{ att.fileName || 'Attachment' }}</span><br />
                        <span class="meta">
                          <template v-if="att.pageCount">{{ att.pageCount }} pages · </template>{{ attachmentActionLabel(att) }}
                        </span>
                      </span>
                    </button>
                    <span class="file-card-actions">
                      <a
                        v-if="att.canOpenInNewTab"
                        :href="fileHref(att)"
                        target="_blank"
                        rel="noopener"
                        class="icon-btn icon-btn--sm"
                        title="Open in a new tab"
                        aria-label="Open in a new tab"
                        @click.stop
                      >
                        <AppIcon name="external" />
                      </a>
                      <a
                        :href="fileHref(att, { download: true })"
                        :download="att.fileName"
                        class="icon-btn icon-btn--sm"
                        title="Download"
                        aria-label="Download"
                        @click.stop
                      >
                        <AppIcon name="download" />
                      </a>
                    </span>
                  </div>
                </template>
              </div>

              <div v-if="transcriptFor(entry.turn)" class="transcript-block turn-attachments">
                <p class="eyebrow">Transcript</p>
                <div class="prose" v-html="renderMarkdown(transcriptFor(entry.turn))"></div>
              </div>
            </template>

            <p v-if="entry.turn.invokedInhabitantIds.length && invokedNames(entry.turn)" class="turn-invoked">
              → {{ invokedNames(entry.turn) }}
            </p>
          </article>

          <!-- Floats over the row's top edge: no layout space. Hover or focus (desktop), tap (touch). -->
          <div v-if="!entry.turn._optimistic" class="turn-tools" role="group" aria-label="Turn actions">
            <span v-if="!ui.turnNumbers" class="turn-tools-meta">
              <span class="turn-tools-seq" title="Turn number">#{{ entry.turn.seq }}</span>
            </span>
            <button
              type="button"
              class="icon-btn icon-btn--sm"
              :title="`Reply to ${authorLabel(entry.turn)}`"
              :aria-label="`Reply to ${authorLabel(entry.turn)}`"
              @click="reply(entry.turn)"
            >
              <AppIcon name="reply" />
            </button>
          </div>
        </li>
      </template>
    </ol>

    <!-- While the window is parked in earlier history the live tail is not on screen, and new turns are
         not placed under the reader. One quiet way back; no count of what was missed. -->
    <div v-if="parkedInHistory" class="jump-latest">
      <button type="button" class="jump-latest-btn" :disabled="returning" @click="jumpToLatest">
        <span>You're reading earlier conversation</span>
        <strong>Jump to latest</strong>
      </button>
    </div>

    <Teleport to="body">
      <Transition name="fade">
        <div v-if="lightbox" class="lightbox" role="dialog" aria-modal="true" :aria-label="lightbox.alt" @click="lightbox = null">
          <img :src="lightbox.src" :alt="lightbox.alt" />
        </div>
      </Transition>
    </Teleport>
  </div>
</template>

<style lang="scss" scoped>
.hearth {
  max-width: 44rem;
  margin-inline: auto;

  .meta {
    margin-bottom: var(--space-4);
  }
}

.hearth-actions {
  display: grid;
  gap: var(--space-2);
  margin-bottom: var(--space-4);
  text-align: left;

  @media (min-width: 40rem) {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

.hearth-action {
  display: flex;
  align-items: flex-start;
  gap: var(--space-3);
  padding: var(--space-3) var(--space-4);
  font: inherit;
  color: var(--text);
  text-align: left;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  cursor: pointer;
  transition: border-color var(--duration) var(--ease), background-color var(--duration) var(--ease);

  &:hover,
  &:focus-visible {
    border-color: var(--primary);
    background: var(--primary-soft);
  }

  span {
    display: flex;
    flex-direction: column;
    gap: 0.1rem;
  }

  small {
    font-size: 0.8125rem;
    color: var(--text-muted);
  }
}

.hearth-starters {
  margin-bottom: var(--space-3);

  .chip-row {
    justify-content: center;
  }
}
</style>
