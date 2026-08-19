/**
 * Task 11 — navigation step recorder tests.
 *
 * Pure state-machine tests with an injected fake clock. No browser, no DOM.
 *
 * The three behaviours worth guarding:
 *  - redirect chains collapse to one step
 *  - click-caused navigations are suppressed
 *  - duplicate events never double-record
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  NavRecorder,
  DEBOUNCE_MS,
  CLICK_SUPPRESSION_MS,
  buildNavTitle,
  normaliseUrl,
  isRecordableUrl,
  describeUrl,
  type NavRecorderDeps,
} from '../../src/background/nav-recorder.js';

// ─── Fake clock ───────────────────────────────────────────────────────────────

interface Harness {
  recorder: NavRecorder;
  emitted: Array<{ tabId: number; url: string; title: string }>;
  /** Advance fake time and run any due timers, flushing microtasks. */
  tick: (ms: number) => Promise<void>;
  setRecording: (v: boolean) => void;
  setTabInScope: (v: boolean) => void;
}

function makeHarness(): Harness {
  let now = 1_000_000;
  let nextId = 1;
  const timers = new Map<number, { due: number; fn: () => void }>();

  const emitted: Array<{ tabId: number; url: string; title: string }> = [];
  let recording = true;
  let tabInScope = true;

  const deps: NavRecorderDeps = {
    now: () => now,
    setTimeout: (fn, ms) => {
      const id = nextId++;
      timers.set(id, { due: now + ms, fn });
      return id as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimeout: (id) => {
      timers.delete(id as unknown as number);
    },
    emitStep: async (nav) => {
      emitted.push(nav);
    },
    isRecording: async () => recording,
    shouldRecordTab: async () => tabInScope,
  };

  const recorder = new NavRecorder(deps);

  async function tick(ms: number): Promise<void> {
    const target = now + ms;
    // Fire timers in due order.
    for (;;) {
      let nextDue = Infinity;
      let nextKey = -1;
      for (const [k, t] of timers) {
        if (t.due <= target && t.due < nextDue) {
          nextDue = t.due;
          nextKey = k;
        }
      }
      if (nextKey === -1) break;
      const timer = timers.get(nextKey)!;
      timers.delete(nextKey);
      now = timer.due;
      timer.fn();
      // Let the async flush() chain settle.
      for (let i = 0; i < 20; i++) await Promise.resolve();
    }
    now = target;
    for (let i = 0; i < 20; i++) await Promise.resolve();
  }

  return {
    recorder,
    emitted,
    tick,
    setRecording: (v) => { recording = v; },
    setTabInScope: (v) => { tabInScope = v; },
  };
}

const TAB = 7;

// ─── Basic emission ───────────────────────────────────────────────────────────

describe('NavRecorder — basic emission', () => {
  let h: Harness;
  beforeEach(() => { h = makeHarness(); });

  it('emits one step for a single page load', async () => {
    h.recorder.handleCandidate({
      tabId: TAB,
      url: 'https://example.com/page',
      title: 'Example Page',
      kind: 'load',
    });
    await h.tick(DEBOUNCE_MS + 50);

    expect(h.emitted).toHaveLength(1);
    expect(h.emitted[0]!.title).toBe('Navigate to "Example Page"');
    expect(h.emitted[0]!.url).toBe('https://example.com/page');
  });

  it('does not emit before the debounce window elapses', async () => {
    h.recorder.handleCandidate({
      tabId: TAB,
      url: 'https://example.com/a',
      title: 'A',
      kind: 'load',
    });
    await h.tick(DEBOUNCE_MS - 100);
    expect(h.emitted).toHaveLength(0);
  });

  it('falls back to a URL-derived title when no title is given', async () => {
    h.recorder.handleCandidate({
      tabId: TAB,
      url: 'https://shop.example.com/checkout/',
      kind: 'load',
    });
    await h.tick(DEBOUNCE_MS + 50);
    expect(h.emitted[0]!.title).toBe('Navigate to "shop.example.com/checkout"');
  });
});

// ─── Redirect chains ──────────────────────────────────────────────────────────

describe('NavRecorder — redirect chains', () => {
  let h: Harness;
  beforeEach(() => { h = makeHarness(); });

  it('collapses a 3-hop redirect chain into a single step for the final URL', async () => {
    h.recorder.handleCandidate({ tabId: TAB, url: 'http://example.com', title: 'A', kind: 'load' });
    await h.tick(80);
    h.recorder.handleCandidate({ tabId: TAB, url: 'https://example.com', title: 'B', kind: 'load' });
    await h.tick(80);
    h.recorder.handleCandidate({ tabId: TAB, url: 'https://example.com/dashboard', title: 'Dashboard', kind: 'load' });

    await h.tick(DEBOUNCE_MS + 50);

    expect(h.emitted).toHaveLength(1);
    expect(h.emitted[0]!.url).toBe('https://example.com/dashboard');
    expect(h.emitted[0]!.title).toBe('Navigate to "Dashboard"');
  });

  it('emits two steps when navigations are far enough apart to be distinct', async () => {
    h.recorder.handleCandidate({ tabId: TAB, url: 'https://example.com/one', title: 'One', kind: 'load' });
    await h.tick(DEBOUNCE_MS + 50);

    h.recorder.handleCandidate({ tabId: TAB, url: 'https://example.com/two', title: 'Two', kind: 'load' });
    await h.tick(DEBOUNCE_MS + 50);

    expect(h.emitted).toHaveLength(2);
    expect(h.emitted.map((e) => e.url)).toEqual([
      'https://example.com/one',
      'https://example.com/two',
    ]);
  });
});

// ─── Duplicate suppression ────────────────────────────────────────────────────

describe('NavRecorder — duplicate suppression', () => {
  let h: Harness;
  beforeEach(() => { h = makeHarness(); });

  it('ignores repeated events for the same URL', async () => {
    for (let i = 0; i < 3; i++) {
      h.recorder.handleCandidate({
        tabId: TAB,
        url: 'https://example.com/same',
        title: 'Same',
        kind: 'load',
      });
      await h.tick(DEBOUNCE_MS + 50);
    }
    expect(h.emitted).toHaveLength(1);
  });

  it('treats trailing-slash-only differences as the same URL', async () => {
    h.recorder.handleCandidate({ tabId: TAB, url: 'https://example.com/x', title: 'X', kind: 'load' });
    await h.tick(DEBOUNCE_MS + 50);
    h.recorder.handleCandidate({ tabId: TAB, url: 'https://example.com/x/', title: 'X', kind: 'load' });
    await h.tick(DEBOUNCE_MS + 50);

    expect(h.emitted).toHaveLength(1);
  });

  it('treats a query-string change as a new navigation', async () => {
    h.recorder.handleCandidate({ tabId: TAB, url: 'https://example.com/s', title: 'S', kind: 'load' });
    await h.tick(DEBOUNCE_MS + 50);
    h.recorder.handleCandidate({ tabId: TAB, url: 'https://example.com/s?q=1', title: 'S', kind: 'load' });
    await h.tick(DEBOUNCE_MS + 50);

    expect(h.emitted).toHaveLength(2);
  });

  it('treats a hash change as a new navigation (SPA routes)', async () => {
    h.recorder.handleCandidate({ tabId: TAB, url: 'https://app.example.com/', title: 'App', kind: 'spa' });
    await h.tick(DEBOUNCE_MS + 50);
    h.recorder.handleCandidate({ tabId: TAB, url: 'https://app.example.com/#/settings', title: 'App', kind: 'spa' });
    await h.tick(DEBOUNCE_MS + 50);

    expect(h.emitted).toHaveLength(2);
  });
});

// ─── Click-caused suppression ─────────────────────────────────────────────────

describe('NavRecorder — click-caused navigation suppression', () => {
  let h: Harness;
  beforeEach(() => { h = makeHarness(); });

  it('suppresses a navigation that follows a recorded click', async () => {
    h.recorder.noteInteraction(TAB);
    h.recorder.handleCandidate({
      tabId: TAB,
      url: 'https://example.com/page2',
      title: 'Page 2',
      kind: 'load',
    });
    await h.tick(DEBOUNCE_MS + 50);

    expect(h.emitted).toHaveLength(0);
  });

  it('emits when the navigation happens long after the click', async () => {
    h.recorder.noteInteraction(TAB);
    await h.tick(CLICK_SUPPRESSION_MS + 500);

    h.recorder.handleCandidate({
      tabId: TAB,
      url: 'https://example.com/later',
      title: 'Later',
      kind: 'load',
    });
    await h.tick(DEBOUNCE_MS + 50);

    expect(h.emitted).toHaveLength(1);
  });

  it('a suppressed navigation still updates the tracked URL so the NEXT one is not a duplicate', async () => {
    // Click → navigate to /page2 (suppressed).
    h.recorder.noteInteraction(TAB);
    h.recorder.handleCandidate({ tabId: TAB, url: 'https://example.com/page2', title: 'P2', kind: 'load' });
    await h.tick(DEBOUNCE_MS + 50);
    expect(h.emitted).toHaveLength(0);

    // Later, an unprompted navigation back to page2 should also be a duplicate.
    await h.tick(CLICK_SUPPRESSION_MS + 500);
    h.recorder.handleCandidate({ tabId: TAB, url: 'https://example.com/page2', title: 'P2', kind: 'load' });
    await h.tick(DEBOUNCE_MS + 50);
    expect(h.emitted).toHaveLength(0);

    // But a genuinely different page emits.
    h.recorder.handleCandidate({ tabId: TAB, url: 'https://example.com/page3', title: 'P3', kind: 'load' });
    await h.tick(DEBOUNCE_MS + 50);
    expect(h.emitted).toHaveLength(1);
    expect(h.emitted[0]!.url).toBe('https://example.com/page3');
  });

  it('suppression is per-tab — a click in one tab does not silence another', async () => {
    h.recorder.noteInteraction(TAB);
    h.recorder.handleCandidate({ tabId: 99, url: 'https://other.com/x', title: 'Other', kind: 'load' });
    await h.tick(DEBOUNCE_MS + 50);

    expect(h.emitted).toHaveLength(1);
    expect(h.emitted[0]!.tabId).toBe(99);
  });
});

// ─── Gating ───────────────────────────────────────────────────────────────────

describe('NavRecorder — gating', () => {
  let h: Harness;
  beforeEach(() => { h = makeHarness(); });

  it('emits nothing when not recording', async () => {
    h.setRecording(false);
    h.recorder.handleCandidate({ tabId: TAB, url: 'https://example.com/x', title: 'X', kind: 'load' });
    await h.tick(DEBOUNCE_MS + 50);
    expect(h.emitted).toHaveLength(0);
  });

  it('emits nothing for out-of-scope tabs', async () => {
    h.setTabInScope(false);
    h.recorder.handleCandidate({ tabId: TAB, url: 'https://example.com/x', title: 'X', kind: 'load' });
    await h.tick(DEBOUNCE_MS + 50);
    expect(h.emitted).toHaveLength(0);
  });

  it('ignores browser-internal URLs', async () => {
    for (const url of [
      'chrome://newtab/',
      'chrome-extension://abc/panel.html',
      'devtools://devtools/x',
      'about:blank',
      'edge://settings',
    ]) {
      h.recorder.handleCandidate({ tabId: TAB, url, title: 'X', kind: 'load' });
      await h.tick(DEBOUNCE_MS + 50);
    }
    expect(h.emitted).toHaveLength(0);
  });

  it('primeTab suppresses an announcement for the page already open', async () => {
    h.recorder.primeTab(TAB, 'https://example.com/start');
    h.recorder.handleCandidate({
      tabId: TAB,
      url: 'https://example.com/start',
      title: 'Start',
      kind: 'load',
    });
    await h.tick(DEBOUNCE_MS + 50);
    expect(h.emitted).toHaveLength(0);
  });

  it('after primeTab, navigating elsewhere still emits', async () => {
    h.recorder.primeTab(TAB, 'https://example.com/start');
    h.recorder.handleCandidate({
      tabId: TAB,
      url: 'https://example.com/next',
      title: 'Next',
      kind: 'load',
    });
    await h.tick(DEBOUNCE_MS + 50);
    expect(h.emitted).toHaveLength(1);
  });
});

// ─── Lifecycle ────────────────────────────────────────────────────────────────

describe('NavRecorder — lifecycle', () => {
  let h: Harness;
  beforeEach(() => { h = makeHarness(); });

  it('reset() cancels pending timers so nothing lands after stopping', async () => {
    h.recorder.handleCandidate({ tabId: TAB, url: 'https://example.com/x', title: 'X', kind: 'load' });
    expect(h.recorder.pendingCount).toBe(1);

    h.recorder.reset();
    expect(h.recorder.pendingCount).toBe(0);

    await h.tick(DEBOUNCE_MS + 50);
    expect(h.emitted).toHaveLength(0);
  });

  it('forgetTab() drops that tab only', async () => {
    h.recorder.handleCandidate({ tabId: TAB, url: 'https://a.com/', title: 'A', kind: 'load' });
    h.recorder.handleCandidate({ tabId: 99, url: 'https://b.com/', title: 'B', kind: 'load' });
    expect(h.recorder.pendingCount).toBe(2);

    h.recorder.forgetTab(TAB);
    await h.tick(DEBOUNCE_MS + 50);

    expect(h.emitted).toHaveLength(1);
    expect(h.emitted[0]!.tabId).toBe(99);
  });

  it('after reset, the same URL can be recorded again in a new session', async () => {
    h.recorder.handleCandidate({ tabId: TAB, url: 'https://example.com/x', title: 'X', kind: 'load' });
    await h.tick(DEBOUNCE_MS + 50);
    expect(h.emitted).toHaveLength(1);

    h.recorder.reset();

    h.recorder.handleCandidate({ tabId: TAB, url: 'https://example.com/x', title: 'X', kind: 'load' });
    await h.tick(DEBOUNCE_MS + 50);
    expect(h.emitted).toHaveLength(2);
  });
});

// ─── Pure helpers ─────────────────────────────────────────────────────────────

describe('normaliseUrl', () => {
  it('strips trailing slashes from the path', () => {
    expect(normaliseUrl('https://a.com/x/')).toBe(normaliseUrl('https://a.com/x'));
  });
  it('keeps the query string', () => {
    expect(normaliseUrl('https://a.com/x?q=1')).toContain('?q=1');
  });
  it('keeps the hash', () => {
    expect(normaliseUrl('https://a.com/#/route')).toContain('#/route');
  });
  it('returns the input unchanged for unparseable URLs', () => {
    expect(normaliseUrl('not a url')).toBe('not a url');
  });
  it('maps a bare origin to a single slash path', () => {
    expect(normaliseUrl('https://a.com')).toBe('https://a.com/');
  });
});

describe('isRecordableUrl', () => {
  it('accepts http and https', () => {
    expect(isRecordableUrl('http://a.com')).toBe(true);
    expect(isRecordableUrl('https://a.com')).toBe(true);
  });
  it('rejects browser-internal schemes and blanks', () => {
    expect(isRecordableUrl('chrome://x')).toBe(false);
    expect(isRecordableUrl('chrome-extension://x')).toBe(false);
    expect(isRecordableUrl('devtools://x')).toBe(false);
    expect(isRecordableUrl('about:blank')).toBe(false);
    expect(isRecordableUrl('edge://x')).toBe(false);
    expect(isRecordableUrl('')).toBe(false);
  });
});

describe('describeUrl', () => {
  it('uses host plus path', () => {
    expect(describeUrl('https://shop.example.com/cart')).toBe('shop.example.com/cart');
  });
  it('omits a bare root path', () => {
    expect(describeUrl('https://example.com/')).toBe('example.com');
  });
  it('clamps very long URLs', () => {
    const long = 'https://example.com/' + 'a'.repeat(200);
    expect(describeUrl(long).length).toBeLessThanOrEqual(61);
  });
});

describe('buildNavTitle', () => {
  it('prefers the document title', () => {
    expect(
      buildNavTitle({ tabId: 1, url: 'https://a.com/x', title: 'My Page', kind: 'load' }),
    ).toBe('Navigate to "My Page"');
  });
  it('falls back to the URL when the title is blank', () => {
    expect(
      buildNavTitle({ tabId: 1, url: 'https://a.com/x', title: '   ', kind: 'load' }),
    ).toBe('Navigate to "a.com/x"');
  });
  it('clamps long titles', () => {
    const title = 'T'.repeat(200);
    const out = buildNavTitle({ tabId: 1, url: 'https://a.com', title, kind: 'load' });
    expect(out.length).toBeLessThan(80);
    expect(out).toContain('…');
  });
});
