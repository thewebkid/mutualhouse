import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PREFS,
  LEGACY_THEME_KEY,
  PREFS_KEY,
  applyDisplayAttributes,
  loadPrefs,
  normalizePrefs,
  resolveTheme,
  savePrefs,
} from '../client/src/lib/prefs.js';

// A Storage stand-in: just the two calls the module makes
function fakeStorage(initial = {}) {
  const data = { ...initial };
  return {
    data,
    getItem: (k) => (k in data ? data[k] : null),
    setItem: (k, v) => {
      data[k] = String(v);
    },
  };
}

describe('normalizePrefs', () => {
  it('fills every missing key with its default', () => {
    expect(normalizePrefs(null)).toEqual(DEFAULT_PREFS);
    expect(normalizePrefs({})).toEqual(DEFAULT_PREFS);
  });

  it('defaults to medium, comfortable, system theme and no turn numbers', () => {
    expect(DEFAULT_PREFS).toEqual({
      themeMode: 'system',
      textSize: 'md',
      density: 'comfortable',
      turnNumbers: false,
    });
  });

  it('keeps valid values and drops unknown ones per key', () => {
    expect(
      normalizePrefs({ themeMode: 'dark', textSize: 'huge', density: 'compact', turnNumbers: 'yes', extra: 1 })
    ).toEqual({ themeMode: 'dark', textSize: 'md', density: 'compact', turnNumbers: false });
  });

  it('accepts every documented value', () => {
    for (const themeMode of ['light', 'dark', 'system']) expect(normalizePrefs({ themeMode }).themeMode).toBe(themeMode);
    for (const textSize of ['sm', 'md', 'lg']) expect(normalizePrefs({ textSize }).textSize).toBe(textSize);
    for (const density of ['comfortable', 'compact']) expect(normalizePrefs({ density }).density).toBe(density);
    expect(normalizePrefs({ turnNumbers: true }).turnNumbers).toBe(true);
  });
});

describe('loadPrefs / savePrefs', () => {
  it('round-trips through storage', () => {
    const storage = fakeStorage();
    savePrefs(storage, { themeMode: 'dark', textSize: 'lg', density: 'compact', turnNumbers: true });
    expect(loadPrefs(storage)).toEqual({ themeMode: 'dark', textSize: 'lg', density: 'compact', turnNumbers: true });
  });

  it('migrates the old single mh-theme value when there are no prefs yet', () => {
    expect(loadPrefs(fakeStorage({ [LEGACY_THEME_KEY]: 'dark' }))).toEqual({ ...DEFAULT_PREFS, themeMode: 'dark' });
    expect(loadPrefs(fakeStorage({ [LEGACY_THEME_KEY]: 'light' }))).toEqual({ ...DEFAULT_PREFS, themeMode: 'light' });
  });

  it('prefers mh-prefs over the legacy key, and ignores a junk legacy value', () => {
    const both = fakeStorage({ [PREFS_KEY]: JSON.stringify({ themeMode: 'light' }), [LEGACY_THEME_KEY]: 'dark' });
    expect(loadPrefs(both).themeMode).toBe('light');
    expect(loadPrefs(fakeStorage({ [LEGACY_THEME_KEY]: 'sepia' }))).toEqual(DEFAULT_PREFS);
  });

  it('survives corrupt JSON and missing storage', () => {
    expect(loadPrefs(fakeStorage({ [PREFS_KEY]: '{not json' }))).toEqual(DEFAULT_PREFS);
    expect(loadPrefs(null)).toEqual(DEFAULT_PREFS);
  });

  it('never throws when storage refuses a write', () => {
    const full = {
      getItem: () => null,
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    };
    expect(() => savePrefs(full, DEFAULT_PREFS)).not.toThrow();
    expect(() => savePrefs(null, DEFAULT_PREFS)).not.toThrow();
  });

  it('writes only valid values, even if handed garbage', () => {
    const storage = fakeStorage();
    savePrefs(storage, { themeMode: 'neon', textSize: 'lg' });
    expect(JSON.parse(storage.data[PREFS_KEY])).toEqual({ ...DEFAULT_PREFS, textSize: 'lg' });
  });
});

describe('resolveTheme', () => {
  it('lets an explicit choice win over the device', () => {
    expect(resolveTheme('light', true)).toBe('light');
    expect(resolveTheme('dark', false)).toBe('dark');
  });

  it('follows the device for system', () => {
    expect(resolveTheme('system', true)).toBe('dark');
    expect(resolveTheme('system', false)).toBe('light');
    expect(resolveTheme('system', undefined)).toBe('light');
  });
});

describe('applyDisplayAttributes', () => {
  it('puts theme, text size and density on the element', () => {
    const attrs = {};
    applyDisplayAttributes({ setAttribute: (k, v) => (attrs[k] = v) }, { theme: 'dark', textSize: 'sm', density: 'compact' });
    expect(attrs).toEqual({ 'data-theme': 'dark', 'data-text-size': 'sm', 'data-density': 'compact' });
  });

  it('tolerates a missing element (a pop-out that has closed)', () => {
    expect(() => applyDisplayAttributes(null, { theme: 'light', textSize: 'md', density: 'comfortable' })).not.toThrow();
  });
});
