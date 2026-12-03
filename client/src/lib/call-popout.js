import { shallowRef, watch } from 'vue';
import { globalState } from './state.js';
import { applyDisplayAttributes } from './prefs.js';

/**
 * Desktop pop-out for the Call Theater.
 *
 * The popup is a blank same-origin window. We do not boot a second app in it: Vue `<Teleport>` moves the
 * live call UI into `popoutTarget`, so the one `RTCPeerConnection` and the same `MediaStream`s keep running
 * in this tab's JS heap. Nothing is renegotiated and nobody is asked for the camera again.
 *
 * `openCallPopout()` MUST be called synchronously from the click handler, before any `await`. Browsers
 * only grant a popup while the click's user activation is alive, and an `await` gives it away.
 */

const TAB_ID = Math.random().toString(36).slice(2, 8);
const FEATURES = 'popup,width=1200,height=780';

/** The element inside the popup that the call is teleported into, or null while docked */
export const popoutTarget = shallowRef(null);
/** The popup window itself (also needed to ask for screen capture from the window the click happened in) */
export const popoutWindow = shallowRef(null);

let _win = null;
let _closing = false;
let _watchTimer = null;

/** Opens the popup and moves the call into it. Returns false, and flags `popupBlocked`, when refused. */
export function openCallPopout() {
  if (typeof window === 'undefined') return false;
  const call = globalState.call;

  if (_win && !_win.closed) {
    _win.focus();
    return true;
  }

  let win = null;
  try {
    // Unique per tab, so a second Mutual House tab can never grab this tab's call window by name
    win = window.open('', `mh-call-theater-${TAB_ID}`, FEATURES);
  } catch {
    win = null;
  }
  if (!win || win.closed) {
    call.popupBlocked = true;
    return false;
  }

  let root;
  try {
    root = prepareDocument(win);
  } catch {
    try {
      win.close();
    } catch {
      // nothing to close
    }
    call.popupBlocked = true;
    return false;
  }

  _win = win;
  _closing = false;
  win.addEventListener('pagehide', onPopupGone);
  // `pagehide` is not reliable for every way a window can go away, so keep an eye on `closed` too
  clearInterval(_watchTimer);
  _watchTimer = setInterval(() => {
    if (!_win || _win.closed) onPopupGone();
  }, 1000);

  popoutWindow.value = win;
  popoutTarget.value = root;
  call.popupBlocked = false;
  call.viewMode = 'popout';
  return true;
}

/** Brings the call window forward (call from a click). */
export function focusCallPopout() {
  if (_win && !_win.closed) _win.focus();
}

/** Puts the call back in this tab. It stays connected; this is what the popup's own close button does. */
export function dockCallPopout() {
  closeCallPopout();
  if (globalState.call.status !== 'idle') globalState.call.viewMode = 'theater';
}

/** Closes the popup and clears it. Does not touch the call itself. */
export function closeCallPopout() {
  clearInterval(_watchTimer);
  _watchTimer = null;
  const win = _win;
  _win = null;
  popoutTarget.value = null;
  popoutWindow.value = null;
  if (win && !win.closed) {
    _closing = true;
    try {
      win.removeEventListener('pagehide', onPopupGone);
      win.close();
    } catch {
      // the window is already gone
    }
  }
}

function onPopupGone() {
  if (_closing) {
    _closing = false;
    return;
  }
  // The OS close button is not "hang up": dock the live call back into this tab
  closeCallPopout();
  if (globalState.call.status !== 'idle') globalState.call.viewMode = 'theater';
}

/** Gives the blank window our look: stylesheets, theme, and a full-size root for the call. */
function prepareDocument(win) {
  const doc = win.document;
  doc.title = 'Call · Mutual House';
  applyDisplayAttributes(doc.documentElement, globalState.ui);
  doc.documentElement.lang = document.documentElement.lang || 'en';

  const viewport = doc.createElement('meta');
  viewport.name = 'viewport';
  viewport.content = 'width=device-width,initial-scale=1';
  doc.head.appendChild(viewport);

  for (const el of document.head.querySelectorAll('link[rel="stylesheet"], style')) {
    const copy = el.cloneNode(true);
    // An about:blank window has no useful base URL of its own, so make every href absolute
    if (copy.tagName === 'LINK' && el.href) copy.href = el.href;
    doc.head.appendChild(copy);
  }

  doc.body.className = document.body.className;
  doc.body.style.margin = '0';
  const root = doc.createElement('div');
  root.id = 'mh-call-popout-root';
  root.style.cssText = 'position:fixed;inset:0;';
  doc.body.appendChild(root);
  return root;
}

// Keep the popup's look (theme, text size, density) in step with the main window's. Its chat drawer is
// the same timeline, so it should read the way the person asked for it to.
watch(
  () => [globalState.ui.theme, globalState.ui.textSize, globalState.ui.density],
  () => {
    if (_win && !_win.closed) applyDisplayAttributes(_win.document.documentElement, globalState.ui);
  }
);

// Closing or reloading this tab must not strand an orphaned blank window
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', closeCallPopout);
}
