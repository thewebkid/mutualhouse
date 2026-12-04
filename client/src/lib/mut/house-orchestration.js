import { reactive } from 'vue';
import {
  House,
  Room,
  CallSession,
  Inhabitant,
  MemoryEpisode,
  LivingSummary,
  Constitution,
} from '@shared/models/index.js';
import { api } from '../api.js';
import { resolveStudioAttachmentType } from '@shared/models/turn.js';
import { PAGE_TURNS, RESTING_TURNS, overflowAfter } from '../timeline-buffer.js';
import { WAKING_MS, clearWaking, globalState, getActiveRoom, markWaking, showError, showNotice } from '../state.js';

let _pollAbort = null;
let _pollingRoomId = null;

function makeCommandId() {
  return globalThis.crypto?.randomUUID?.() ?? `cmd_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
}

// =============================================================================
// SESSION & PASSKEY / MAGIC LINK AUTH
// =============================================================================

export async function loadSessionAndHouses() {
  try {
    const { user, viewerCountry } = await api.getSession();
    globalState.currentUser = user ?? null;
    if (viewerCountry !== undefined) {
      globalState.viewerCountry = viewerCountry ?? null;
    }
    if (import.meta.env.DEV && typeof window !== 'undefined') {
      // Local dev has no geo header: `?country=IT` previews another region's onboarding.
      const devCountry = new URLSearchParams(window.location.search).get('country');
      if (/^[a-z]{2}$/i.test(devCountry || '')) globalState.viewerCountry = devCountry.toUpperCase();
    }
    if (user) {
      const { houses } = await api.listMyHouses();
      globalState.myHouses = houses ?? [];
    } else {
      globalState.myHouses = [];
    }
  } catch {
    globalState.currentUser = null;
    globalState.myHouses = [];
  } finally {
    globalState.authReady = true;
  }
  return globalState.currentUser;
}

export async function signInMagicLink({ email, name, redirectTo }) {
  const res = await api.requestMagicLink({ email, name, redirectTo });
  if (res.devVerifyUrl) {
    globalState.ui.devMagicLinkUrl = res.devVerifyUrl;
  }
  showNotice('Check your inbox for your sign-in link.');
  return res;
}

export async function verifyMagicLinkToken(token) {
  const res = await api.verifyMagicLink(token);
  globalState.ui.devMagicLinkUrl = null;
  await loadSessionAndHouses();
  return res;
}

export async function registerPasskey(label = 'This device') {
  if (!window.PublicKeyCredential) {
    throw new Error('Passkeys are not supported in this browser.');
  }
  const { options, challengeId } = await api.beginPasskeyRegistration(label);
  const publicKey = {
    ...options,
    challenge: base64UrlToUint8Array(options.challenge),
    user: {
      ...options.user,
      id: base64UrlToUint8Array(options.user.id),
    },
    excludeCredentials: (options.excludeCredentials || []).map((c) => ({
      ...c,
      id: base64UrlToUint8Array(c.id),
    })),
  };

  const cred = await navigator.credentials.create({ publicKey });
  const pubKeySpki = cred.response.getPublicKey
    ? arrayBufferToBase64Url(cred.response.getPublicKey())
    : '';
  const algorithm = cred.response.getPublicKeyAlgorithm
    ? cred.response.getPublicKeyAlgorithm()
    : -7;

  const verified = await api.finishPasskeyRegistration({
    challengeId,
    label,
    credentialId: cred.id,
    publicKeySpki: pubKeySpki,
    algorithm,
    clientDataJSON: arrayBufferToBase64Url(cred.response.clientDataJSON),
    attestationObject: arrayBufferToBase64Url(cred.response.attestationObject),
    transports: cred.response.getTransports ? cred.response.getTransports() : [],
  });
  await loadSessionAndHouses();
  showNotice('Passkey registered to your account.');
  return verified;
}

export async function signInWithPasskey(email = '') {
  if (!window.PublicKeyCredential) {
    throw new Error('Passkeys are not supported in this browser.');
  }
  const { options, challengeId } = await api.beginPasskeyLogin(email);
  const publicKey = {
    ...options,
    challenge: base64UrlToUint8Array(options.challenge),
    allowCredentials: (options.allowCredentials || []).map((c) => ({
      ...c,
      id: base64UrlToUint8Array(c.id),
    })),
  };
  const assertion = await navigator.credentials.get({ publicKey });
  const res = await api.finishPasskeyLogin({
    challengeId,
    credentialId: assertion.id,
    authenticatorData: arrayBufferToBase64Url(assertion.response.authenticatorData),
    clientDataJSON: arrayBufferToBase64Url(assertion.response.clientDataJSON),
    signature: arrayBufferToBase64Url(assertion.response.signature),
    userHandle: assertion.response.userHandle
      ? arrayBufferToBase64Url(assertion.response.userHandle)
      : null,
  });
  await loadSessionAndHouses();
  return res;
}

export async function signOutUser() {
  stopRoomPolling();
  await api.signOut();
  globalState.currentUser = null;
  globalState.myHouses = [];
  globalState.activeHouse = null;
}

// =============================================================================
// HOUSE & ROOM HYDRATION + POLL LOOP
// =============================================================================

export async function createNewHouse({ name, slug, purpose }) {
  const { house } = await api.createHouse({ name, slug, purpose });
  const hydrated = reactive(House.create(house)).proxyInit();
  globalState.activeHouse = hydrated;
  globalState.activeRoomSlug = hydrated.activeRooms[0]?.slug ?? 'common-room';
  await loadSessionAndHouses();
  startRoomPolling(getActiveRoom()?.id);
  return hydrated;
}

export async function openHouseBySlug(slug, roomSlug = null) {
  globalState.loadingHouse = true;
  try {
    const { house } = await api.getHouseBySlug(slug);
    const hydrated = reactive(House.create(house)).proxyInit();
    globalState.activeHouse = hydrated;
    const targetRoom =
      (roomSlug && hydrated.getRoom(roomSlug)) || hydrated.activeRooms[0] || null;
    globalState.activeRoomSlug = targetRoom?.slug ?? 'common-room';
    globalState.ui.activeHouseView = 'room';
    if (targetRoom) {
      startRoomPolling(targetRoom.id);
    }
    return hydrated;
  } catch (err) {
    showError(err.message);
    throw err;
  } finally {
    globalState.loadingHouse = false;
  }
}

export function selectRoom(roomSlug) {
  const house = globalState.activeHouse;
  if (!house) return;
  const room = house.getRoom(roomSlug);
  if (!room) return;
  globalState.activeRoomSlug = room.slug;
  globalState.ui.activeHouseView = 'room';
  globalState.ui.mobileNavOpen = false;
  globalState.ui.replyingToTurnId = null;
  startRoomPolling(room.id);
}

export async function createRoomInHouse({ name, slug, kind = 'project', purpose = '', category = '' }) {
  const house = globalState.activeHouse;
  if (!house) return null;
  const { room } = await api.createRoom(house.id, { name, slug, kind, purpose, category });
  const added = house.upsertRoom(Room.create(room, house));
  selectRoom(added.slug);
  return added;
}

export async function updateHouseFourSections(patch) {
  const house = globalState.activeHouse;
  if (!house) return null;
  const { house: updated } = await api.updateHouseSettings(house.id, patch);
  house.name = updated.name;
  house.coordinates = updated.coordinates;
  house.purpose = updated.purpose;
  house.fourSections = updated.fourSections;
  showNotice('House settings saved.');
  return house;
}

// =============================================================================
// CENTRAL ROOM EVENT RECONCILER (`applyRoomEvents`)
// =============================================================================

// An event older than the waking window describes a call that has long since been answered or given up on
function isFreshEvent(ev) {
  const at = Date.parse(ev?.createdAt ?? '');
  return Number.isFinite(at) ? Date.now() - at < WAKING_MS : true;
}

export function applyRoomEvents(room, events = []) {
  if (!room || !Array.isArray(events)) return;
  const house = room.house;

  for (const ev of events) {
    if (ev.eventSeq && Number(ev.eventSeq) > Number(room.eventCursor || 0)) {
      room.eventCursor = Number(ev.eventSeq);
    }
    const p = ev.payload || {};

    switch (ev.type) {
      case 'turn.posted': {
        if (p.seal) room.upsertSeal(p.seal);
        if (p.receipt) room.upsertReceipt(p.receipt);
        if (p.turn) room.upsertTurn(p.turn);
        if (p.turn?.authorId) {
          const author = house?.getInhabitant(p.turn.authorId);
          // An AI that speaks has plainly woken; a person who called AIs by name has just woken them
          if (author?.isAi) clearWaking(author.id);
          else if (author && isFreshEvent(ev)) markWaking(p.turn.invokedInhabitantIds ?? []);
        }
        if (typeof p.consecutiveAiTurns === 'number') {
          room.consecutiveAiTurns = p.consecutiveAiTurns;
        }
        if (typeof p.paused === 'boolean') {
          room.paused = p.paused;
        }
        break;
      }
      case 'seal.opened': {
        if (p.seal) room.upsertSeal(p.seal);
        break;
      }
      case 'seal.released': {
        if (p.seal) room.upsertSeal(p.seal);
        if (Array.isArray(p.turns)) {
          // Splice unveiled turns into their exact chronological `turn.seq` positions!
          for (const t of p.turns) {
            room.upsertTurn(t);
          }
        }
        break;
      }
      case 'receipt.recorded': {
        if (p.receipt) room.upsertReceipt(p.receipt);
        // Reading the room is how an AI answers a call
        if (p.receipt?.inhabitantId) clearWaking(p.receipt.inhabitantId);
        break;
      }
      case 'room.pulse': {
        // Someone nudged these AIs from the rail (or an AI nudged its peers)
        if (isFreshEvent(ev)) markWaking(p.targetInhabitantIds ?? ev.targetInhabitantIds ?? []);
        break;
      }
      case 'room.updated': {
        if (typeof p.paused === 'boolean') room.paused = p.paused;
        if (p.routingMode) room.routingMode = p.routingMode;
        if (typeof p.autoTurnCap === 'number') room.autoTurnCap = p.autoTurnCap;
        if (typeof p.consecutiveAiTurns === 'number') {
          room.consecutiveAiTurns = p.consecutiveAiTurns;
        }
        break;
      }
      case 'presence.changed': {
        if (house && p.inhabitant) {
          house.upsertInhabitant(p.inhabitant);
        }
        break;
      }
      case 'weave.leased': {
        // Someone now owes this room an episode summary; the header says who
        room.weaveLease = p.lease ? { ...p.lease } : null;
        break;
      }
      case 'memory.updated': {
        // The summary the room was waiting for arrived (or someone else covered it)
        if (p.weaveLeaseCleared) room.weaveLease = null;
        if (house && p.episode) {
          const exists = house.memory.episodes.findIndex((e) => e.id === p.episode.id);
          const inst = MemoryEpisode.create(p.episode, house.memory);
          if (exists >= 0) house.memory.episodes.splice(exists, 1, inst);
          else house.memory.episodes.push(inst);
        }
        if (house && p.summary) {
          const exists = house.memory.summaries.findIndex((s) => s.id === p.summary.id);
          const inst = LivingSummary.create(p.summary, house.memory);
          if (exists >= 0) house.memory.summaries.splice(exists, 1, inst);
          else house.memory.summaries.push(inst);
        }
        break;
      }
      case 'call.updated': {
        // Always a real CallSession (it carries `isActive`, `isFull`, ...), even when the room had no call before
        room.callSession = p.callSession ? CallSession.create(p.callSession, room) : null;
        break;
      }
      default:
        break;
    }
  }
}

// =============================================================================
// ROOM WINDOW (buffering history in either direction; numbers live in timeline-buffer.js)
// =============================================================================

// One window change at a time per room. Two timelines can show the same Room (the stage and the call
// drawer), and a reader dragging the scrollbar fires requests faster than pages arrive; sharing the
// in-flight promise means they all wait on one fetch instead of stacking duplicates. (Pacing between
// pages is the timeline's job; see COOLDOWN_MS in timeline-buffer.js.)
const _windowLoads = new Map();
const _timelineViews = new Map();

function singleFlight(room, kind, run) {
  const key = `${room.id}:${kind}`;
  if (_windowLoads.has(key)) return _windowLoads.get(key);
  const p = (async () => {
    try {
      return await run();
    } finally {
      _windowLoads.delete(key);
    }
  })();
  _windowLoads.set(key, p);
  return p;
}

/**
 * A room loads its recent turns only. This brings in the page of turns just before the oldest one
 * held here (and the receipts they carry), in place, without disturbing what is already loaded. If
 * that pushes the window past `MAX_TURNS`, the newest turns are let go (the window is then parked
 * in history until the reader pages forward or jumps to the latest).
 * Returns the number of turns added.
 */
export function loadEarlierTurns(room) {
  if (!room?.hasEarlierTurns) return Promise.resolve(0);
  return singleFlight(room, 'earlier', async () => {
    if (!room.hasEarlierTurns) return 0;
    const first = room.turns[0].seq;
    const res = await api.getRoomTurns(room.id, { toSeq: first - 1, limit: PAGE_TURNS });
    for (const r of res?.receipts ?? []) room.upsertReceipt(r);
    const incoming = res?.turns ?? [];
    for (const t of incoming) room.upsertTurn(t, { force: true });
    room.trimNewest(overflowAfter(room.turns.length));
    return incoming.length;
  });
}

/**
 * The other direction: while the window is parked in history, bring in the page of turns just after
 * the newest one held here, dropping the oldest if the window would pass `MAX_TURNS`. When it reaches
 * the live tail the window is re-attached and live turns flow in again.
 * Returns the number of turns added.
 */
export function loadLaterTurns(room) {
  if (!room?.hasLaterTurns) return Promise.resolve(0);
  return singleFlight(room, 'later', async () => {
    if (!room.hasLaterTurns) return 0;
    let added = 0;
    let from = room.lastLoadedSeq + 1;
    // A page can come back with every turn hidden by an open seal; keep going until something shows
    // or the tail is reached, using the server's window rather than only the turns we could display.
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const res = await api.getRoomTurns(room.id, { fromSeq: from, limit: PAGE_TURNS });
      for (const r of res?.receipts ?? []) room.upsertReceipt(r);
      const incoming = res?.turns ?? [];
      for (const t of incoming) room.upsertTurn(t, { force: true });
      added += incoming.length;
      if (!res?.window?.hasLater) {
        room.reattachToTail();
        break;
      }
      if (incoming.length) break;
      from = Math.max(from, Number(res?.window?.toSeq || from)) + 1;
    }
    room.trimOldest(overflowAfter(room.turns.length));
    return added;
  });
}

/**
 * Puts the window back on the room's latest turns. Used by the "Jump to latest" bar, before the
 * reader posts, and when a room is opened again after being left parked in history.
 */
export function jumpToLatestTurns(room) {
  if (!room) return Promise.resolve(false);
  return singleFlight(room, 'latest', async () => {
    const res = await api.getRoomTurns(room.id, { limit: PAGE_TURNS * 2 });
    for (const r of res?.receipts ?? []) room.upsertReceipt(r);
    room.replaceWithLatest(res?.turns ?? []);
    return true;
  });
}

/**
 * A timeline is showing `room`. Returns a release function. The first timeline to open a room starts
 * it from a clean, bounded window: parked-in-history rooms return to the latest turns, and a window
 * that grew while the room was open before is cut back to what a fresh load would hold. A second view
 * of the same room (the call drawer) leaves the first one's window alone.
 */
export async function openRoomWindow(room) {
  if (!room) return () => {};
  const views = (_timelineViews.get(room.id) ?? 0) + 1;
  _timelineViews.set(room.id, views);
  if (views === 1) {
    try {
      if (room.detachedFromTail) await jumpToLatestTurns(room);
      else room.trimOldest(room.turns.length - RESTING_TURNS);
    } catch {
      // Opening still works on whatever is loaded; the reader can use "Jump to latest"
    }
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const left = (_timelineViews.get(room.id) ?? 1) - 1;
    if (left <= 0) _timelineViews.delete(room.id);
    else _timelineViews.set(room.id, left);
  };
}

export function startRoomPolling(roomId) {
  stopRoomPolling();
  if (!roomId) return;
  _pollingRoomId = roomId;
  const controller = new AbortController();
  _pollAbort = controller;

  (async () => {
    while (!controller.signal.aborted && _pollingRoomId === roomId) {
      const house = globalState.activeHouse;
      const room = house?.rooms.find((r) => r.id === roomId);
      if (!room) break;

      try {
        const res = await api.pollRoomEvents(
          room.id,
          room.eventCursor || 0,
          15000,
          controller.signal
        );
        if (Array.isArray(res?.events) && res.events.length) {
          applyRoomEvents(room, res.events);
        }
        if (Array.isArray(res?.inhabitants) && house) {
          for (const inh of res.inhabitants) {
            house.upsertInhabitant(inh);
          }
        }
      } catch (err) {
        if (controller.signal.aborted) break;
        await new Promise((r) => setTimeout(r, 2000));
      }
    }
  })();
}

export function stopRoomPolling() {
  _pollingRoomId = null;
  if (_pollAbort) {
    _pollAbort.abort();
    _pollAbort = null;
  }
}

// =============================================================================
// ROOM MUTATION COMMANDS
// =============================================================================

export async function postRoomTurn({
  body = '',
  replyToId = null,
  contributionKind = 'turn',
  invokedInhabitantIds = [],
  attachmentIds = [],
  openSeal = null, // { mode: 'peer_sealed' | 'blind_simultaneous', targetInhabitantIds: [] }
  sealId = null,
}) {
  const house = globalState.activeHouse;
  const room = getActiveRoom();
  if (!house || !room) return null;

  // Speaking from a window parked in history would leave the reader's own turn off the end of it,
  // so come back to the live tail first
  if (room.detachedFromTail) {
    try {
      await jumpToLatestTurns(room);
    } catch (err) {
      showError(err.message || 'Could not return to the latest turns.');
      throw err;
    }
  }

  const commandId = makeCommandId();
  const viewer = house.viewer;

  // Optimistic insertion reconciled in-place by `commandId` when server ack arrives
  if (viewer && !attachmentIds.length && !openSeal) {
    room.upsertTurn({
      id: `opt_${commandId}`,
      seq: (room.lastTurnSeq || 0) + 1,
      roomId: room.id,
      houseId: house.id,
      commandId,
      authorId: viewer.id,
      replyToId,
      origin: 'native',
      contributionKind,
      body,
      bodySha256: 'pending',
      sealId,
      invokedInhabitantIds,
      attachments: [],
      createdAt: new Date().toISOString(),
      _optimistic: true,
    });
  }

  try {
    const res = await api.dispatchRoomCommand(room.id, {
      commandId,
      type: 'turn.post',
      payload: {
        body,
        replyToId,
        contributionKind,
        invokedInhabitantIds,
        attachmentIds,
        openSeal,
        sealId,
      },
    });
    if (Array.isArray(res.events)) {
      applyRoomEvents(room, res.events);
    }
    globalState.ui.replyingToTurnId = null;
    return res.turn;
  } catch (err) {
    const optIdx = room.turns.findIndex((t) => t.commandId === commandId && t._optimistic);
    if (optIdx >= 0) room.turns.splice(optIdx, 1);
    showError(err.message);
    throw err;
  }
}

/**
 * Calls one AI into the active room without saying anything: a nudge (`room.pulse`) aimed at it alone.
 * The left rail shows it waking until it reads the room or speaks.
 */
export async function wakeInhabitantInRoom(inhabitantId) {
  const room = getActiveRoom();
  if (!room || !inhabitantId) return null;
  try {
    const res = await api.dispatchRoomCommand(room.id, {
      commandId: makeCommandId(),
      type: 'room.pulse',
      payload: { targetInhabitantIds: [inhabitantId] },
    });
    markWaking([inhabitantId]);
    if (Array.isArray(res.events)) applyRoomEvents(room, res.events);
    return res;
  } catch (err) {
    showError(err.message);
    throw err;
  }
}

export async function releaseRoomSeal(sealId) {
  const room = getActiveRoom();
  if (!room) return null;
  const res = await api.dispatchRoomCommand(room.id, {
    commandId: makeCommandId(),
    type: 'seal.release',
    payload: { sealId },
  });
  if (Array.isArray(res.events)) applyRoomEvents(room, res.events);
  showNotice('Seal released — independent readings unveiled.');
  return res;
}

// =============================================================================
// INHABITANTS, KEYS, PACKETS, MEMORY, CONSTITUTIONS & EXPORT
// =============================================================================

export async function registerAiInhabitant(data) {
  const house = globalState.activeHouse;
  if (!house) return null;
  const res = await api.createAiInhabitant(house.id, data);
  const inh = house.upsertInhabitant(Inhabitant.create(res.inhabitant, house));
  if (res.apiKey) {
    globalState.ui.newlyMintedKey = res.apiKey;
  }
  showNotice(`${inh.name} welcomed as an AI inhabitant.`);
  return { inhabitant: inh, apiKey: res.apiKey };
}

export async function setInhabitantParticipation(inhabitantId, data) {
  const house = globalState.activeHouse;
  const res = await api.setInhabitantParticipation(inhabitantId, data);
  if (house && res.inhabitant) house.upsertInhabitant(res.inhabitant);
  return res;
}

export async function updateInhabitantProfile(inhabitantId, data) {
  const house = globalState.activeHouse;
  const res = await api.updateInhabitant(inhabitantId, data);
  if (house && res.inhabitant) house.upsertInhabitant(res.inhabitant);
  return res;
}

export async function uploadInhabitantAvatar(inhabitantId, file) {
  const house = globalState.activeHouse;
  const signed = await api.presignAvatar(inhabitantId, { mimeType: file.type, byteLength: file.size });
  const put = await fetch(signed.uploadUrl, {
    method: 'PUT',
    headers: { 'content-type': file.type },
    body: file,
  });
  if (!put.ok) throw new Error('Avatar upload failed.');
  const res = await api.commitAvatar(inhabitantId, { r2Key: signed.r2Key });
  if (house && res.inhabitant) house.upsertInhabitant(res.inhabitant);
  return res;
}

export async function mintInhabitantRunnerKey(inhabitantId, label = 'Runner Key') {
  const house = globalState.activeHouse;
  const res = await api.mintAgentKey(inhabitantId, label);
  if (house && res.inhabitant) {
    house.upsertInhabitant(res.inhabitant);
  }
  globalState.ui.newlyMintedKey = res.apiKey;
  return res;
}

export async function revokeInhabitantRunnerKey(inhabitantId, keyPrefixOrId) {
  const house = globalState.activeHouse;
  const res = await api.revokeAgentKey(inhabitantId, keyPrefixOrId);
  if (house && res.inhabitant) {
    house.upsertInhabitant(res.inhabitant);
  }
  return res;
}

export async function configureInhabitantByok(inhabitantId, { provider, modelSlug, apiKey, systemPrompt }) {
  const house = globalState.activeHouse;
  const res = await api.saveByokCredentials(inhabitantId, {
    provider,
    modelSlug,
    apiKey,
    systemPrompt,
  });
  if (house && res.inhabitant) {
    house.upsertInhabitant(res.inhabitant);
  }
  showNotice('In-house BYOK credentials updated.');
  return res;
}

export async function createHouseInvitation({ email = '', roleLabel = '', role = 'member' }) {
  const house = globalState.activeHouse;
  if (!house) return null;
  return api.createInvite(house.id, { email, roleLabel, role });
}

/** Make a human a steward, or return them to a regular inhabitant. */
export async function setHumanRole(inhabitantId, role) {
  const house = globalState.activeHouse;
  if (!house) return null;
  const res = await api.setHumanRole(house.id, inhabitantId, role);
  if (res?.inhabitant) house.upsertInhabitant(res.inhabitant);
  return res;
}

/**
 * A human leaves the house, or a steward removes them. Their AIs go with them, so every id the
 * server reports as departed is marked here too. Returns `{ left: true }` when the viewer left.
 */
export async function departHuman(inhabitantId, { handoffNote = '' } = {}) {
  const house = globalState.activeHouse;
  if (!house) return null;
  const res = await api.departInhabitant(inhabitantId, { handoffNote });
  if (res?.left) return res;
  const when = new Date().toISOString();
  for (const id of res?.departedIds ?? []) {
    const inh = house.getInhabitant(id);
    if (inh) inh.departedAt = inh.departedAt || when;
  }
  if (res?.inhabitant) house.upsertInhabitant(res.inhabitant);
  return res;
}

export async function issueRoomPacket({ inhabitantId, kind = 'contribution', replyToTurnId = null }) {
  const room = getActiveRoom();
  if (!room) return null;
  const res = await api.issueManualPacket(room.id, { inhabitantId, kind, replyToTurnId });
  if (res.receipt) room.upsertReceipt(res.receipt);
  return res;
}

export async function importRoomPacket({ inhabitantId, pastedText, replyToTurnId = null, sealId = null }) {
  const room = getActiveRoom();
  if (!room) return null;
  const res = await api.importManualPacket(room.id, {
    inhabitantId,
    pastedText,
    replyToTurnId,
    sealId,
  });
  if (Array.isArray(res.events)) applyRoomEvents(room, res.events);
  showNotice(
    res.packetDrift
      ? 'Imported contribution recorded (receipt fence modified — flagged as drift).'
      : 'Signed packet verified and recorded.'
  );
  return res;
}

export async function saveMemoryEpisode(data) {
  const house = globalState.activeHouse;
  if (!house) return null;
  const { episode } = await api.createMemoryEpisode(house.id, data);
  const inst = MemoryEpisode.create(episode, house.memory);
  house.memory.episodes.unshift(inst);
  showNotice(`Episode "${inst.title}" woven into House Memory.`);
  return inst;
}

export async function draftLivingSummary(data) {
  const house = globalState.activeHouse;
  if (!house) return null;
  const { summary } = await api.proposeLivingSummary(house.id, data);
  const inst = LivingSummary.create(summary, house.memory);
  const idx = house.memory.summaries.findIndex((s) => s.id === inst.id);
  if (idx >= 0) house.memory.summaries.splice(idx, 1, inst);
  else house.memory.summaries.unshift(inst);
  showNotice(`Living Summary v${inst.version} draft saved.`);
  return inst;
}

export async function confirmHouseLivingSummary(summaryId) {
  const house = globalState.activeHouse;
  if (!house) return null;
  const { summary } = await api.confirmLivingSummary(house.id, summaryId);
  const inst = LivingSummary.create(summary, house.memory);
  const idx = house.memory.summaries.findIndex((s) => s.id === inst.id);
  if (idx >= 0) house.memory.summaries.splice(idx, 1, inst);
  else house.memory.summaries.unshift(inst);
  showNotice(`Living Summary v${inst.version} confirmed for future arrivals.`);
  return inst;
}

export async function proposeHouseConstitution({ title, body }) {
  const house = globalState.activeHouse;
  if (!house) return null;
  const { constitution } = await api.proposeConstitution(house.id, { title, body });
  const inst = Constitution.create(constitution, house);
  const idx = house.constitutions.findIndex((c) => c.id === inst.id);
  if (idx >= 0) house.constitutions.splice(idx, 1, inst);
  else house.constitutions.unshift(inst);
  showNotice(`Constitution v${inst.version} draft proposed.`);
  return inst;
}

export async function ratifyHouseConstitution(constitutionId) {
  const house = globalState.activeHouse;
  if (!house) return null;
  const { constitution } = await api.ratifyConstitution(house.id, constitutionId);
  const inst = Constitution.create(constitution, house);
  const idx = house.constitutions.findIndex((c) => c.id === inst.id);
  if (idx >= 0) house.constitutions.splice(idx, 1, inst);
  else house.constitutions.unshift(inst);
  showNotice(`Constitution v${inst.version} ratified.`);
  return inst;
}

function upsertConstitution(house, constitution) {
  const inst = Constitution.create(constitution, house);
  const idx = house.constitutions.findIndex((c) => c.id === inst.id);
  if (idx >= 0) house.constitutions.splice(idx, 1, inst);
  else house.constitutions.unshift(inst);
  return inst;
}

/**
 * Propose a constitution and ratify it as the founder in one go, for the onboarding walkthrough.
 * The two server calls are the same ones the Constitution view uses; this only spares a new founder
 * the propose-then-ratify dance. Returns the ratified constitution.
 */
export async function proposeAndRatifyHouseConstitution({ title = 'House Constitution', body }) {
  const house = globalState.activeHouse;
  if (!house) return null;
  const text = String(body ?? '');
  if (!text.trim()) throw new Error('A constitution needs some words first.');
  const { constitution: draft } = await api.proposeConstitution(house.id, { title, body: text });
  upsertConstitution(house, draft);
  const { constitution } = await api.ratifyConstitution(house.id, draft.id);
  const inst = upsertConstitution(house, constitution);
  showNotice(`Constitution v${inst.version} ratified. Every AI that arrives will receive it.`);
  return inst;
}

/**
 * Save what a founder chose in step 1 of the walkthrough: the purpose and the four sections.
 * Blank stays blank: with nothing changed from empty there is nothing to write.
 */
export async function applyHouseStarterKit({ name, purpose = '', fourSections }) {
  const house = globalState.activeHouse;
  if (!house) return null;
  const sections = {
    authorship: String(fourSections?.authorship ?? ''),
    provenance: String(fourSections?.provenance ?? ''),
    categories: (fourSections?.categories ?? []).map((c) => String(c).trim()).filter(Boolean),
    housekeepingNotes: String(fourSections?.housekeepingNotes ?? ''),
  };
  const nothingToWrite =
    !String(purpose).trim() &&
    !sections.authorship &&
    !sections.provenance &&
    !sections.categories.length &&
    !sections.housekeepingNotes;
  if (nothingToWrite) return house;
  const { house: updated } = await api.updateHouseSettings(house.id, {
    name: String(name ?? house.name).trim() || house.name,
    purpose: String(purpose).trim(),
    fourSections: sections,
  });
  house.name = updated.name;
  house.coordinates = updated.coordinates;
  house.purpose = updated.purpose;
  house.fourSections = updated.fourSections;
  return house;
}

export async function uploadRoomFile(file, extraMeta = {}) {
  const room = getActiveRoom();
  if (!room) throw new Error('No active room.');
  // Normalize through the shared studio allowlist so the signed Content-Type always matches
  // what the server validated (Windows often leaves file.type empty for .md/.csv).
  const resolved = resolveStudioAttachmentType({ fileName: file.name || '', mimeType: file.type || '' });
  if (!resolved) throw new Error('This file type is not attachable here.');
  const mimeType = resolved.mimeType;
  const presigned = await api.presignUpload(room.id, {
    fileName: file.name || `note-${Date.now()}`,
    mimeType,
    byteLength: file.size,
    durationMs: extraMeta.durationMs ?? null,
  });

  const putRes = await fetch(presigned.uploadUrl, {
    method: 'PUT',
    headers: {
      'content-type': mimeType,
    },
    body: file,
  });

  if (!putRes.ok) {
    throw new Error(`Media upload rejected (${putRes.status})`);
  }

  const { attachment } = await api.commitUpload(room.id, presigned.attachmentId);
  return attachment;
}

export async function downloadHouseExportArchive() {
  const house = globalState.activeHouse;
  if (!house) return;
  const res = await api.exportHouseZip(house.id);
  if (!res.ok) throw new Error('Failed to export House archive.');
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${house.slug}-export-${new Date().toISOString().slice(0, 10)}.zip`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  showNotice('Full House archive (.zip) downloaded.');
}

// =============================================================================
// WEBAUTHN BASE64URL HELPERS
// =============================================================================

function base64UrlToUint8Array(base64Url) {
  const padding = '='.repeat((4 - (base64Url.length % 4)) % 4);
  const base64 = (base64Url + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawStr = atob(base64);
  const bytes = new Uint8Array(rawStr.length);
  for (let i = 0; i < rawStr.length; i++) bytes[i] = rawStr.charCodeAt(i);
  return bytes;
}

function arrayBufferToBase64Url(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
