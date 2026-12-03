// Display preferences: how the house looks to *this person on this device*.
//
// These are deliberately not room settings and not synced to the server: text size on a phone is not
// text size on a monitor, and nothing here changes what anyone else sees. They live in one
// localStorage object (`mh-prefs`), are applied as `data-*` attributes on <html> (so CSS can react
// with no JavaScript in the render path), and are re-applied before first paint by the inline script
// in client/index.html. Keep that script's reading of this object in step with `normalizePrefs`.
//
// Everything here is pure (storage and elements are passed in) so it is covered by
// tests/display-prefs.test.js without a browser.

export const PREFS_KEY = 'mh-prefs';
// The theme used to live alone under this key. Read once for migration, never written again.
export const LEGACY_THEME_KEY = 'mh-theme';

export const THEME_MODES = Object.freeze(['light', 'dark', 'system']);
export const TEXT_SIZES = Object.freeze(['sm', 'md', 'lg']);
export const DENSITIES = Object.freeze(['comfortable', 'compact']);

export const DEFAULT_PREFS = Object.freeze({
  themeMode: 'system',
  textSize: 'md',
  density: 'comfortable',
  turnNumbers: false,
});

/** Anything unrecognised falls back to the default for that key; extra keys are dropped. */
export function normalizePrefs(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    themeMode: THEME_MODES.includes(src.themeMode) ? src.themeMode : DEFAULT_PREFS.themeMode,
    textSize: TEXT_SIZES.includes(src.textSize) ? src.textSize : DEFAULT_PREFS.textSize,
    density: DENSITIES.includes(src.density) ? src.density : DEFAULT_PREFS.density,
    turnNumbers: typeof src.turnNumbers === 'boolean' ? src.turnNumbers : DEFAULT_PREFS.turnNumbers,
  };
}

/** Reads saved prefs, migrating the old single `mh-theme` value when there is no `mh-prefs` yet. */
export function loadPrefs(storage) {
  if (!storage) return normalizePrefs(null);
  try {
    const saved = storage.getItem(PREFS_KEY);
    if (saved) return normalizePrefs(JSON.parse(saved));
    const legacy = storage.getItem(LEGACY_THEME_KEY);
    if (legacy === 'light' || legacy === 'dark') return normalizePrefs({ themeMode: legacy });
  } catch {
    // corrupt JSON or blocked storage: start from the defaults
  }
  return normalizePrefs(null);
}

export function savePrefs(storage, prefs) {
  if (!storage) return;
  try {
    storage.setItem(PREFS_KEY, JSON.stringify(normalizePrefs(prefs)));
  } catch {
    // storage full or blocked (private mode): the preference still applies for this session
  }
}

/** `system` follows the device; light and dark are an explicit choice. */
export function resolveTheme(mode, systemPrefersDark) {
  if (mode === 'light' || mode === 'dark') return mode;
  return systemPrefersDark ? 'dark' : 'light';
}

/**
 * Puts the look on an element (the document root, or a pop-out window's). `turnNumbers` is not an
 * attribute: it changes what is rendered, not how it is styled, so components read it from state.
 */
export function applyDisplayAttributes(el, { theme, textSize, density }) {
  if (!el) return;
  el.setAttribute('data-theme', theme);
  el.setAttribute('data-text-size', textSize);
  el.setAttribute('data-density', density);
}
