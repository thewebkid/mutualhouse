import { api } from './api.js';
import { globalState, getActiveRoom, showError } from './state.js';
import { P2PCallTransport } from './call-transport.js';
import { closeCallPopout, openCallPopout } from './call-popout.js';

/**
 * Call controller: the glue between the server's view of the call (join, poll, heartbeat, leave) and
 * `P2PCallTransport`, which owns the peer connections. It writes everything the UI needs to
 * `globalState.call`; components never touch a connection.
 */

const POLL_MS = 900;
const HEARTBEAT_MS = 5000;

const NAT_FAILURE = 'Peer connection failed across NAT/firewall.';
const NO_RELAY_FAILURE =
  'Could not connect. This house has no relay server (TURN) configured, so strict networks and firewalls can block the call.';

let _transport = null;
let _pollTimer = null;
let _heartbeatTimer = null;
let _polling = false; // single flight: one poll at a time, however slow ICE gathering is
let _rejoining = false;
let _signalCursor = 0;
let _someoneSharing = false;

const call = globalState.call;

// ---------------------------------------------------------------------------
// Join
// ---------------------------------------------------------------------------

/**
 * Start a call from a click. When `popout` is set the window is opened FIRST, synchronously, because an
 * `await` (like asking for the camera) would use up the click's permission to open a popup.
 */
export function startRoomCall({ popout = false, video = true, audio = true } = {}) {
  if (popout) openCallPopout();
  return joinActiveRoomCall({ video, audio });
}

export async function joinActiveRoomCall({ video = true, audio = true } = {}) {
  const room = getActiveRoom();
  if (!room) return;
  if (call.status !== 'idle') {
    await leaveActiveRoomCall();
  }

  call.error = null;
  call.status = 'joining';
  call.roomId = room.id;
  call.audioEnabled = audio;
  call.videoEnabled = video;
  call.startedAt = Date.now();

  try {
    // Acquire user media first, inside the tap gesture
    const localStream = await navigator.mediaDevices.getUserMedia({
      audio: audio ? { echoCancellation: true, noiseSuppression: true } : false,
      video: video ? { width: { ideal: 1280 }, height: { ideal: 720 } } : false,
    });
    call.localStream = localStream;

    const joinRes = await api.joinRoomCall(room.id, { audioEnabled: audio, videoEnabled: video });
    attachTransport(joinRes);

    _heartbeatTimer = setInterval(sendHeartbeat, HEARTBEAT_MS);
    _pollTimer = setInterval(() => {
      pollSignalsOnce().catch(() => {});
    }, POLL_MS);
    // Say straight away which of our streams is the camera, so peers can tell it from a later screen share
    sendHeartbeat();
    await pollSignalsOnce();
  } catch (err) {
    await leaveActiveRoomCall();
    call.error = err?.message || 'Could not start call.';
    showError(call.error);
  }
}

function selfInhabitantId() {
  return globalState.activeHouse?.viewer?.id ?? null;
}

/** Builds the transport for one join. A rejoin builds a fresh one and keeps our camera and microphone. */
function attachTransport(joinRes) {
  call.sessionId = joinRes.session.id;
  call.participantSessionId = joinRes.participantSessionId;
  call.turnConfigured = joinRes.turnConfigured ?? null;
  _signalCursor = joinRes.lastSignalSeq ?? 0;

  const roomId = call.roomId;
  _transport = new P2PCallTransport({
    selfId: selfInhabitantId(),
    selfSessionId: joinRes.participantSessionId,
    iceServers: joinRes.iceServers,
    localCameraStream: call.localStream,
    sendSignal: (payload) => api.sendCallSignal(roomId, payload),
    onPeerChange,
    onPeerGone: (peerId) => {
      delete call.peers[peerId];
      updateOverallStatus();
    },
  });
  if (call.localScreenStream) _transport.setLocalScreenStream(call.localScreenStream);

  // We are in: leave 'joining' (which holds peer updates back) before the status is worked out from the peers
  if (call.status === 'joining') call.status = 'ringing';
  applyPeerMeta(joinRes.peers ?? []);
  _transport.syncPeers(joinRes.peers ?? []);
  updateOverallStatus();
}

// ---------------------------------------------------------------------------
// What the server says about the room's call
// ---------------------------------------------------------------------------

async function pollSignalsOnce() {
  const roomId = call.roomId;
  if (!roomId || !_transport || _polling || _rejoining) return;
  _polling = true;
  try {
    const state = await api.pollCallState(roomId, _signalCursor);
    if (!_transport || call.roomId !== roomId) return; // we left while this was in flight

    if (!state.session || state.session.status === 'ended') {
      await leaveActiveRoomCall({ notifyServer: false });
      return;
    }
    if (state.joined === false) {
      // Our seat lapsed (a sleeping laptop, a long network gap). Take a fresh one; the media is still ours.
      await rejoinCall();
      return;
    }

    call.turnConfigured = state.turnConfigured ?? call.turnConfigured;
    applyPeerMeta(state.peers ?? []);
    // Peers first, then their descriptions: a signal needs its connection to exist
    _transport.syncPeers(state.peers ?? []);

    for (const sig of state.signals ?? []) {
      if (sig.seq > _signalCursor) _signalCursor = sig.seq;
    }
    await _transport?.handleSignals(state.signals ?? []);
    updateOverallStatus();
  } finally {
    _polling = false;
  }
}

async function rejoinCall() {
  if (_rejoining) return;
  _rejoining = true;
  try {
    _transport?.close();
    _transport = null;
    call.peers = {};
    const joinRes = await api.joinRoomCall(call.roomId, {
      audioEnabled: call.audioEnabled,
      videoEnabled: call.videoEnabled,
    });
    attachTransport(joinRes);
    sendHeartbeat();
  } catch (err) {
    await leaveActiveRoomCall({ notifyServer: false });
    call.error = err?.message || 'The call dropped.';
    showError(call.error);
  } finally {
    _rejoining = false;
  }
}

/** Mute, camera and screen-share flags for each peer, and the layout reacting to a share starting or stopping. */
function applyPeerMeta(peers) {
  const present = new Set(peers.map((p) => p.inhabitantId));
  for (const id of Object.keys(call.peers)) {
    if (!present.has(id)) delete call.peers[id];
  }
  for (const p of peers) {
    const current = call.peers[p.inhabitantId] ?? { status: 'connecting', cameraStream: null, screenStream: null };
    call.peers[p.inhabitantId] = {
      ...current,
      audioEnabled: p.audioEnabled,
      videoEnabled: p.videoEnabled,
      screenSharing: p.screenSharing,
    };
  }

  syncShareLayout();
}

/**
 * A share starting (theirs or ours) opens the presentation view; it stopping returns to the grid. Between
 * those the viewer's own layout choice is left alone.
 */
function syncShareLayout() {
  const sharing = call.screenSharing || Object.values(call.peers).some((p) => p.screenSharing);
  if (sharing && !_someoneSharing) call.layout = 'presentation';
  if (!sharing && _someoneSharing) call.layout = 'grid';
  _someoneSharing = sharing;
}

function onPeerChange(peerId, patch) {
  const current = call.peers[peerId] ?? {
    status: 'connecting',
    audioEnabled: true,
    videoEnabled: true,
    screenSharing: false,
    cameraStream: null,
    screenStream: null,
  };
  call.peers[peerId] = { ...current, ...patch };
  updateOverallStatus();
}

/** One status for the call as a whole, from how each peer is doing. */
function updateOverallStatus() {
  if (call.status === 'idle' || call.status === 'joining') return;
  const peers = Object.values(call.peers);
  let status;
  if (!peers.length) status = 'ringing';
  else if (peers.some((p) => p.status === 'connected')) status = 'connected';
  else if (peers.some((p) => p.status === 'reconnecting')) status = 'reconnecting';
  else if (peers.every((p) => p.status === 'failed')) status = 'failed';
  else status = 'connecting';

  call.status = status;
  if (status === 'failed') {
    call.error = call.turnConfigured === false ? NO_RELAY_FAILURE : NAT_FAILURE;
  } else if (call.error === NAT_FAILURE || call.error === NO_RELAY_FAILURE) {
    call.error = null;
  }
}

// ---------------------------------------------------------------------------
// Heartbeat: keeps our seat, and tells everyone our mute / camera / screen state
// ---------------------------------------------------------------------------

function sendHeartbeat() {
  if (!call.roomId) return;
  api
    .heartbeatCall(call.roomId, {
      audioEnabled: call.audioEnabled,
      videoEnabled: call.videoEnabled,
      screenSharing: call.screenSharing,
      cameraStreamId: call.localStream?.id ?? null,
      screenStreamId: call.localScreenStream?.id ?? null,
      participantSessionId: call.participantSessionId,
    })
    .then((res) => {
      if (res?.stale && call.roomId) {
        // Another tab of ours joined this call since; it holds the seat now
        leaveActiveRoomCall({ notifyServer: false }).then(() =>
          showError('You joined this call from another window, so this one stepped out.')
        );
      }
    })
    .catch(() => {});
}

// ---------------------------------------------------------------------------
// Controls
// ---------------------------------------------------------------------------

export function toggleCallAudio() {
  const stream = call.localStream;
  if (!stream) return;
  const next = !call.audioEnabled;
  for (const track of stream.getAudioTracks()) track.enabled = next;
  call.audioEnabled = next;
  sendHeartbeat();
}

export function toggleCallVideo() {
  const stream = call.localStream;
  if (!stream) return;
  const next = !call.videoEnabled;
  for (const track of stream.getVideoTracks()) track.enabled = next;
  call.videoEnabled = next;
  sendHeartbeat();
}

/**
 * Share (or stop sharing) the screen on its own stream, so the camera stays live beside it and a person who
 * joined without a camera can still present. Pass `win` when the click came from the popped-out window: browsers
 * only allow screen capture from the window the click happened in.
 */
export async function toggleScreenShare({ win = null } = {}) {
  if (call.status === 'idle' || !_transport) return;
  if (call.screenSharing) {
    stopScreenShare();
    return;
  }
  const media = (win ?? window).navigator.mediaDevices;
  const displayStream = await media.getDisplayMedia({ video: true, audio: false });
  const screenTrack = displayStream.getVideoTracks()[0];
  if (!screenTrack) return;

  call.localScreenStream = displayStream;
  call.screenSharing = true;
  // The browser's own "stop sharing" bar ends the track
  screenTrack.onended = () => stopScreenShare();
  _transport.setLocalScreenStream(displayStream);
  syncShareLayout();
  sendHeartbeat(); // peers learn which incoming stream is the screen
}

function stopScreenShare() {
  const stream = call.localScreenStream;
  if (stream) {
    for (const t of stream.getTracks()) {
      t.onended = null;
      try {
        t.stop();
      } catch {
        // already stopped
      }
    }
  }
  call.localScreenStream = null;
  call.screenSharing = false;
  _transport?.setLocalScreenStream(null);
  syncShareLayout();
  sendHeartbeat();
}

// ---------------------------------------------------------------------------
// Leave
// ---------------------------------------------------------------------------

export async function leaveActiveRoomCall({ notifyServer = true } = {}) {
  const roomId = call.roomId;
  const participantSessionId = call.participantSessionId;

  clearInterval(_pollTimer);
  clearInterval(_heartbeatTimer);
  _pollTimer = null;
  _heartbeatTimer = null;

  _transport?.close();
  _transport = null;

  for (const stream of [call.localStream, call.localScreenStream]) {
    if (!stream) continue;
    for (const t of stream.getTracks()) {
      t.onended = null;
      try {
        t.stop();
      } catch {
        // already stopped
      }
    }
  }
  closeCallPopout();

  call.status = 'idle';
  call.roomId = null;
  call.sessionId = null;
  call.participantSessionId = null;
  call.localStream = null;
  call.localScreenStream = null;
  call.peers = {};
  call.screenSharing = false;
  call.turnConfigured = null;
  call.startedAt = null;
  call.viewMode = 'theater';
  call.layout = 'grid';
  call.chatOpen = false;
  call.popupBlocked = false;
  _someoneSharing = false;
  _polling = false;

  if (roomId && notifyServer) {
    await api.leaveRoomCall(roomId, participantSessionId).catch(() => {});
  }
}

if (typeof document !== 'undefined') {
  // Closing the tab: free the seat, naming our join so a refreshed replacement is not kicked out by this late beacon
  window.addEventListener('pagehide', () => {
    if (call.roomId && navigator.sendBeacon) {
      const psid = call.participantSessionId ? `?psid=${encodeURIComponent(call.participantSessionId)}` : '';
      navigator.sendBeacon(`/api/rooms/${encodeURIComponent(call.roomId)}/call/leave${psid}`);
    }
  });
}
