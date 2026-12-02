import { reactive } from 'vue';

/**
 * Central reactive application state (`becise` `globalState` heritage).
 *
 * `activeHouse` holds a live `reactive(House.create(def))` domain instance.
 * All mutations to shared room state flow through `house-orchestration.js`.
 */
export const globalState = reactive({
  authReady: false,
  currentUser: null, // { id, email, name, hasPasskey }
  viewerCountry: null, // 2-letter ISO country from x-vercel-ip-country when available
  myHouses: [], // [{ id, slug, name, coordinates, purpose, roleLabel }]
  activeHouse: null, // House domain instance
  activeRoomSlug: 'common-room',
  loadingHouse: false,
  errorBanner: null,
  noticeBanner: null,

  // Responsive UI & Inspector state
  ui: {
    theme: getInitialTheme(), // 'light' | 'dark'
    mobileNavOpen: false,
    inspectorTab: null, // null | 'receipt' | 'packet' | 'memory' | 'inhabitants'
    inspectedTurnId: null,
    inspectedReceiptId: null,
    activeHouseView: 'room', // 'room' | 'memory' | 'constitution' | 'housekeeping'
    replyingToTurnId: null,
    newlyMintedKey: null, // shown once after minting mh_... key
    devMagicLinkUrl: null, // surfaced in local dev when RESEND_API_KEY is unset

    // Warm onboarding: the in-house walkthrough and the doorways that reach into other components
    onboardingOpen: false,
    onboardingStep: 1,
    selectedStarterKitId: 'blank',
    welcomeAiOpen: false, // the one WelcomeAiModal lives in HouseRail; anything can open it
    welcomeAiTarget: null, // an existing AI to reconnect, or null to welcome a new one
    composerDraft: '', // text a starter button hands to the turn composer
    composerDraftNonce: 0, // bumps on every hand-off so the same text can be sent twice
    housekeepingTab: 'house', // 'house' | 'ai' | 'humans' | 'sovereignty'
  },

  // AI inhabitants that have been called and have not yet answered: inhabitantId -> when we stop waiting.
  // The left rail shows a quiet "waking…" on each. See markWaking / clearWaking below.
  waking: {},

  // Inline Peripatetic Voice Recorder state
  voice: {
    recording: false,
    uploading: false,
    durationMs: 0,
    level: 0, // 0..1 live input amplitude from AnalyserNode
    mimeType: '',
    error: null,
  },

  // Room Audio/Video Call state (up to 3 humans in a peer-to-peer mesh)
  call: {
    // 'idle' | 'joining' | 'ringing' (alone) | 'connecting' | 'connected' | 'reconnecting' | 'failed'
    status: 'idle',
    roomId: null,
    sessionId: null,
    participantSessionId: null, // ours for this join; changes on every join
    audioEnabled: true,
    videoEnabled: true,
    screenSharing: false,
    localStream: null, // mic + camera; never swapped for the screen
    localScreenStream: null,
    // inhabitantId -> { status, audioEnabled, videoEnabled, screenSharing, cameraStream, screenStream }
    peers: {},
    turnConfigured: null, // null until the server has said; false means STUN only
    error: null,
    startedAt: null,
    // Where the call lives: the full-viewport overlay, its own window, or a slim bar
    viewMode: 'theater', // 'theater' | 'popout' | 'minimized'
    layout: 'grid', // 'grid' | 'presentation' (switches itself when someone shares)
    chatOpen: false,
    popupBlocked: false,
  },
});

function getInitialTheme() {
  if (typeof localStorage !== 'undefined') {
    const saved = localStorage.getItem('mh-theme');
    if (saved === 'light' || saved === 'dark') return saved;
  }
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
    return 'dark';
  }
  return 'light';
}

export function setTheme(nextTheme) {
  const theme = nextTheme === 'dark' ? 'dark' : 'light';
  globalState.ui.theme = theme;
  if (typeof document !== 'undefined') {
    document.documentElement.setAttribute('data-theme', theme);
  }
  if (typeof localStorage !== 'undefined') {
    localStorage.setItem('mh-theme', theme);
  }
}

export function toggleTheme() {
  setTheme(globalState.ui.theme === 'dark' ? 'light' : 'dark');
}

export function getActiveRoom() {
  if (!globalState.activeHouse) return null;
  return (
    globalState.activeHouse.getRoom(globalState.activeRoomSlug) ??
    globalState.activeHouse.activeRooms[0] ??
    null
  );
}

// ---------------------------------------------------------------------------
// Waking: an AI that was called by name (or nudged) and has not answered yet
// ---------------------------------------------------------------------------

/** How long the rail waits for an AI to show up before it quietly stops saying "waking…". */
export const WAKING_MS = 45_000;
const wakingTimers = new Map();

/** The AIs `ids` were just called. They show as waking until they read the room, speak, or time runs out. */
export function markWaking(ids = [], ms = WAKING_MS) {
  for (const id of ids) {
    if (!id) continue;
    globalState.waking[id] = Date.now() + ms;
    clearTimeout(wakingTimers.get(id));
    wakingTimers.set(
      id,
      setTimeout(() => clearWaking(id), ms + 50)
    );
  }
}

/** This AI answered (it read the room or spoke), or we gave up waiting. */
export function clearWaking(id) {
  clearTimeout(wakingTimers.get(id));
  wakingTimers.delete(id);
  delete globalState.waking[id];
}

export function isWaking(id) {
  return Number(globalState.waking[id] || 0) > Date.now();
}

/** Open the (single) Welcome an AI modal from anywhere, optionally for an AI that already lives here. */
export function openWelcomeAiModal(inhabitant = null) {
  globalState.ui.mobileNavOpen = false;
  globalState.ui.welcomeAiTarget = inhabitant;
  globalState.ui.welcomeAiOpen = true;
}

/** Open the in-house walkthrough, optionally starting from a chosen starter kit and step. */
export function openHouseOnboarding(kitId = null, step = 1) {
  const ui = globalState.ui;
  if (kitId) ui.selectedStarterKitId = kitId;
  ui.onboardingStep = step;
  ui.mobileNavOpen = false;
  ui.onboardingOpen = true;
}

export function closeHouseOnboarding() {
  globalState.ui.onboardingOpen = false;
}

/** Hand some words to the turn composer and bring the person back to the room. */
export function prefillRoomComposer(text) {
  const ui = globalState.ui;
  ui.onboardingOpen = false;
  ui.activeHouseView = 'room';
  ui.composerDraft = String(text ?? '');
  ui.composerDraftNonce += 1;
}

/** Open a Housekeeping tab (the rail's Housekeeping view) directly. */
export function openHousekeeping(tab = 'house') {
  const ui = globalState.ui;
  ui.housekeepingTab = tab;
  ui.onboardingOpen = false;
  ui.activeHouseView = 'housekeeping';
  ui.mobileNavOpen = false;
}

export function showNotice(msg, ms = 4500) {
  globalState.noticeBanner = msg;
  if (ms > 0) {
    setTimeout(() => {
      if (globalState.noticeBanner === msg) globalState.noticeBanner = null;
    }, ms);
  }
}

export function showError(msg) {
  globalState.errorBanner = msg;
}

export function clearBanners() {
  globalState.errorBanner = null;
  globalState.noticeBanner = null;
}

if (typeof window !== 'undefined') {
  window.globalState = globalState;
  document.documentElement.setAttribute('data-theme', globalState.ui.theme);
}
