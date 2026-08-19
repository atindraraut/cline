/**
 * Task 13 — settings module tests.
 *
 * normaliseSettings is the defensive boundary: storage can contain values
 * written by an older version, hand-edited, or corrupted. A bad value must
 * never be able to break capture, so everything is coerced or defaulted.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  DEFAULT_SETTINGS,
  SETTINGS_KEY,
  HOVER_DWELL_MIN_MS,
  HOVER_DWELL_MAX_MS,
  normaliseSettings,
  getSettings,
  setSettings,
  isBlocked,
} from '../../src/settings.js';
import { createFakeChrome, type FakeChrome } from './fake-chrome.js';

let fakeChrome: FakeChrome;

beforeEach(() => {
  fakeChrome = createFakeChrome();
  (globalThis as Record<string, unknown>)['chrome'] = fakeChrome;
  vi.resetModules();
});

// ─── Defaults ─────────────────────────────────────────────────────────────────

describe('DEFAULT_SETTINGS', () => {
  it('has every optional capture signal OFF', () => {
    expect(DEFAULT_SETTINGS.captureScroll).toBe(false);
    expect(DEFAULT_SETTINGS.captureKeyboard).toBe(false);
    expect(DEFAULT_SETTINGS.captureHover).toBe(false);
  });

  it('has an empty blocklist and no blanket redaction', () => {
    expect(DEFAULT_SETTINGS.blocklist).toEqual([]);
    expect(DEFAULT_SETTINGS.redactAllInputs).toBe(false);
  });
});

// ─── normaliseSettings ────────────────────────────────────────────────────────

describe('normaliseSettings', () => {
  it('returns defaults for undefined / null / non-objects', () => {
    expect(normaliseSettings(undefined)).toEqual(DEFAULT_SETTINGS);
    expect(normaliseSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(normaliseSettings('nonsense')).toEqual(DEFAULT_SETTINGS);
    expect(normaliseSettings(42)).toEqual(DEFAULT_SETTINGS);
  });

  it('keeps valid boolean values', () => {
    const out = normaliseSettings({ captureScroll: true, captureHover: true });
    expect(out.captureScroll).toBe(true);
    expect(out.captureHover).toBe(true);
    expect(out.captureKeyboard).toBe(false); // untouched default
  });

  it('replaces non-boolean flags with the default', () => {
    const out = normaliseSettings({ captureScroll: 'yes', captureKeyboard: 1 });
    expect(out.captureScroll).toBe(false);
    expect(out.captureKeyboard).toBe(false);
  });

  it('clamps hoverDwellMs to the allowed range', () => {
    expect(normaliseSettings({ hoverDwellMs: 10 }).hoverDwellMs).toBe(HOVER_DWELL_MIN_MS);
    expect(normaliseSettings({ hoverDwellMs: 999_999 }).hoverDwellMs).toBe(HOVER_DWELL_MAX_MS);
    expect(normaliseSettings({ hoverDwellMs: 900 }).hoverDwellMs).toBe(900);
  });

  it('falls back to the default dwell for NaN / Infinity / non-numbers', () => {
    expect(normaliseSettings({ hoverDwellMs: NaN }).hoverDwellMs).toBe(
      DEFAULT_SETTINGS.hoverDwellMs,
    );
    expect(normaliseSettings({ hoverDwellMs: Infinity }).hoverDwellMs).toBe(
      DEFAULT_SETTINGS.hoverDwellMs,
    );
    expect(normaliseSettings({ hoverDwellMs: '600' }).hoverDwellMs).toBe(
      DEFAULT_SETTINGS.hoverDwellMs,
    );
  });

  it('lowercases and trims blocklist entries', () => {
    const out = normaliseSettings({ blocklist: ['  Example.COM ', 'Bank.co.uk'] });
    expect(out.blocklist).toEqual(['example.com', 'bank.co.uk']);
  });

  it('drops non-string and empty blocklist entries', () => {
    const out = normaliseSettings({ blocklist: ['a.com', 42, null, '', '   ', {}] });
    expect(out.blocklist).toEqual(['a.com']);
  });

  it('replaces a non-array blocklist with an empty array', () => {
    expect(normaliseSettings({ blocklist: 'a.com' }).blocklist).toEqual([]);
  });
});

// ─── get / set ────────────────────────────────────────────────────────────────

describe('getSettings / setSettings', () => {
  it('returns defaults when nothing is stored', async () => {
    expect(await getSettings()).toEqual(DEFAULT_SETTINGS);
  });

  it('round-trips a saved value', async () => {
    await setSettings({ captureScroll: true });
    expect((await getSettings()).captureScroll).toBe(true);
  });

  it('merges a patch instead of replacing everything', async () => {
    await setSettings({ captureScroll: true, hoverDwellMs: 800 });
    await setSettings({ captureHover: true });

    const s = await getSettings();
    expect(s.captureScroll).toBe(true); // preserved
    expect(s.hoverDwellMs).toBe(800);   // preserved
    expect(s.captureHover).toBe(true);  // applied
  });

  it('normalises on write, so an out-of-range value never lands in storage', async () => {
    await setSettings({ hoverDwellMs: 50_000 });
    const stored = fakeChrome.storage.local._store[SETTINGS_KEY] as {
      hoverDwellMs: number;
    };
    expect(stored.hoverDwellMs).toBe(HOVER_DWELL_MAX_MS);
  });

  it('returns defaults rather than throwing when storage fails', async () => {
    fakeChrome.storage.local.get.mockRejectedValueOnce(new Error('boom'));
    expect(await getSettings()).toEqual(DEFAULT_SETTINGS);
  });
});

// ─── isBlocked ────────────────────────────────────────────────────────────────

describe('isBlocked', () => {
  it('is false with an empty blocklist', () => {
    expect(isBlocked('https://example.com/x', [])).toBe(false);
  });

  it('matches an exact host', () => {
    expect(isBlocked('https://example.com/page', ['example.com'])).toBe(true);
  });

  it('matches subdomains of a blocked entry', () => {
    expect(isBlocked('https://app.example.com/x', ['example.com'])).toBe(true);
    expect(isBlocked('https://a.b.example.com/x', ['example.com'])).toBe(true);
  });

  it('does NOT match a host that merely ends with the same letters', () => {
    // notexample.com must not be caught by "example.com".
    expect(isBlocked('https://notexample.com/x', ['example.com'])).toBe(false);
  });

  it('is case-insensitive on the host', () => {
    expect(isBlocked('https://EXAMPLE.com/x', ['example.com'])).toBe(true);
  });

  it('is false for other hosts', () => {
    expect(isBlocked('https://other.com/x', ['example.com'])).toBe(false);
  });

  it('is false for an unparseable URL', () => {
    expect(isBlocked('not a url', ['example.com'])).toBe(false);
  });

  it('checks every entry in the list', () => {
    const list = ['a.com', 'bank.co.uk', 'internal.corp'];
    expect(isBlocked('https://bank.co.uk/login', list)).toBe(true);
    expect(isBlocked('https://vpn.internal.corp/', list)).toBe(true);
    expect(isBlocked('https://safe.com/', list)).toBe(false);
  });
});
