/**
 * Task 3 — session state machine tests.
 *
 * Verifies:
 *  1. getState() returns DEFAULT_STATE when nothing is stored.
 *  2. start() persists isRecording:true and a new sessionId.
 *  3. start() is idempotent — a second call returns the same sessionId.
 *  4. stop() persists isRecording:false.
 *  5. stop() is idempotent — calling stop when already stopped is a no-op.
 *  6. start() broadcasts SESSION_CHANGED with isRecording:true.
 *  7. stop() broadcasts SESSION_CHANGED with isRecording:false.
 *  8. setAccessLevel is called before any storage.session reads (Task 1 guard).
 *  9. backfill: when SESSION_TOGGLE{start:true} is handled, executeScript is
 *     called for non-restricted tabs.
 * 10. backfill: chrome:// and chrome-extension:// tabs are skipped.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createFakeChrome, type FakeChrome } from './fake-chrome.js';

let fakeChrome: FakeChrome;

beforeEach(() => {
  fakeChrome = createFakeChrome();
  (globalThis as Record<string, unknown>)['chrome'] = fakeChrome;
  vi.resetModules();
});

// Helper: import a fresh session module for each test.
async function importSession() {
  return import('../../src/background/session.js');
}

// ─── getState ────────────────────────────────────────────────────────────────

describe('getState', () => {
  it('returns default state when nothing is stored', async () => {
    const { getState } = await importSession();
    const state = await getState();
    expect(state).toEqual({
      isRecording: false,
      sessionId: null,
      startedAt: null,
    });
  });

  it('returns stored state when it exists', async () => {
    fakeChrome.storage.session._store['recordingSession'] = {
      isRecording: true,
      sessionId: 'abc',
      startedAt: '2024-01-01T00:00:00.000Z',
    };
    const { getState } = await importSession();
    const state = await getState();
    expect(state.isRecording).toBe(true);
    expect(state.sessionId).toBe('abc');
  });
});

// ─── start() ─────────────────────────────────────────────────────────────────

describe('start', () => {
  it('sets isRecording to true and generates a sessionId', async () => {
    const { start } = await importSession();
    const state = await start();

    expect(state.isRecording).toBe(true);
    expect(typeof state.sessionId).toBe('string');
    expect(state.sessionId).not.toBeNull();
    expect(state.startedAt).not.toBeNull();
  });

  it('persists the state to storage.session', async () => {
    const { start } = await importSession();
    await start();

    expect(fakeChrome.storage.session.set).toHaveBeenCalledOnce();
    const firstCall = fakeChrome.storage.session.set.mock.calls[0] as
      | [Record<string, unknown>]
      | undefined;
    const storedObj = firstCall?.[0];
    const stored = storedObj?.['recordingSession'] as { isRecording: boolean } | undefined;
    expect(stored?.isRecording).toBe(true);
  });

  it('is idempotent — second start returns the same sessionId', async () => {
    const { start } = await importSession();
    const first = await start();
    const second = await start();

    expect(first.sessionId).toBe(second.sessionId);
    // set should only have been called once (for the first start)
    expect(fakeChrome.storage.session.set).toHaveBeenCalledOnce();
  });

  it('broadcasts SESSION_CHANGED with isRecording:true', async () => {
    const { start } = await importSession();
    await start();

    expect(fakeChrome.runtime.sendMessage).toHaveBeenCalledWith({
      type: 'SESSION_CHANGED',
      payload: { isRecording: true },
    });
  });
});

// ─── stop() ──────────────────────────────────────────────────────────────────

describe('stop', () => {
  it('sets isRecording to false', async () => {
    // Seed a running session.
    fakeChrome.storage.session._store['recordingSession'] = {
      isRecording: true,
      sessionId: 'session-1',
      startedAt: '2024-01-01T00:00:00.000Z',
    };
    const { stop } = await importSession();
    const state = await stop();

    expect(state.isRecording).toBe(false);
  });

  it('preserves the sessionId when stopping', async () => {
    fakeChrome.storage.session._store['recordingSession'] = {
      isRecording: true,
      sessionId: 'session-1',
      startedAt: '2024-01-01T00:00:00.000Z',
    };
    const { stop } = await importSession();
    const state = await stop();

    expect(state.sessionId).toBe('session-1');
  });

  it('is idempotent — second stop is a no-op', async () => {
    fakeChrome.storage.session._store['recordingSession'] = {
      isRecording: true,
      sessionId: 'session-1',
      startedAt: '2024-01-01T00:00:00.000Z',
    };
    const { stop } = await importSession();
    await stop();
    await stop();

    // set should only be called once (for the first stop)
    expect(fakeChrome.storage.session.set).toHaveBeenCalledOnce();
  });

  it('broadcasts SESSION_CHANGED with isRecording:false', async () => {
    fakeChrome.storage.session._store['recordingSession'] = {
      isRecording: true,
      sessionId: 'session-1',
      startedAt: '2024-01-01T00:00:00.000Z',
    };
    const { stop } = await importSession();
    await stop();

    expect(fakeChrome.runtime.sendMessage).toHaveBeenCalledWith({
      type: 'SESSION_CHANGED',
      payload: { isRecording: false },
    });
  });
});

// ─── setAccessLevel ordering ──────────────────────────────────────────────────

describe('setAccessLevel ordering (Task 1 + Task 3 guard)', () => {
  it('setAccessLevel is called before any storage.session.get', async () => {
    await importSession();
    // Import background/index to trigger the setAccessLevel call + getState.
    vi.resetModules();
    fakeChrome = createFakeChrome();
    (globalThis as Record<string, unknown>)['chrome'] = fakeChrome;

    await import('../../src/background/index.js');

    const setOrder =
      fakeChrome.storage.session.setAccessLevel.mock.invocationCallOrder[0] ?? Infinity;
    const getCalls = fakeChrome.storage.session.get.mock.invocationCallOrder;

    for (const callOrder of getCalls) {
      expect(setOrder).toBeLessThan(callOrder);
    }
  });
});

// ─── Backfill ─────────────────────────────────────────────────────────────────

describe('content-script backfill on SESSION_TOGGLE{start:true}', () => {
  function setupTabsAndDispatch(tabs: Partial<chrome.tabs.Tab>[]) {
    fakeChrome.tabs.query.mockResolvedValue(tabs as chrome.tabs.Tab[]);

    // Simulate SESSION_TOGGLE arriving at the SW.
    const listeners =
      fakeChrome.runtime.onMessage.addListener.mock.calls.map(
        (c) => c[0] as (m: unknown, s: unknown, r: (r?: unknown) => void) => void,
      );

    return async () => {
      for (const listener of listeners) {
        listener(
          { type: 'SESSION_TOGGLE', payload: { start: true } },
          { tab: { id: 99 } },
          () => {},
        );
      }
      // Let async handlers settle.
      await new Promise((r) => setTimeout(r, 10));
    };
  }

  it('calls executeScript for normal http tabs', async () => {
    vi.resetModules();
    fakeChrome = createFakeChrome();
    (globalThis as Record<string, unknown>)['chrome'] = fakeChrome;
    await import('../../src/background/index.js');

    const dispatch = setupTabsAndDispatch([
      { id: 1, url: 'https://example.com' },
      { id: 2, url: 'https://another.com' },
    ]);
    await dispatch();

    expect(fakeChrome.scripting.executeScript).toHaveBeenCalledTimes(2);
  });

  it('skips chrome:// and chrome-extension:// tabs', async () => {
    vi.resetModules();
    fakeChrome = createFakeChrome();
    (globalThis as Record<string, unknown>)['chrome'] = fakeChrome;
    await import('../../src/background/index.js');

    const dispatch = setupTabsAndDispatch([
      { id: 1, url: 'chrome://newtab/' },
      { id: 2, url: 'chrome-extension://abc/panel.html' },
      { id: 3, url: 'https://example.com' },
    ]);
    await dispatch();

    // Only the https tab should be backfilled.
    expect(fakeChrome.scripting.executeScript).toHaveBeenCalledTimes(1);
  });

  it('skips tabs with no id', async () => {
    vi.resetModules();
    fakeChrome = createFakeChrome();
    (globalThis as Record<string, unknown>)['chrome'] = fakeChrome;
    await import('../../src/background/index.js');

    const dispatch = setupTabsAndDispatch([
      { url: 'https://example.com' }, // no id
    ]);
    await dispatch();

    expect(fakeChrome.scripting.executeScript).not.toHaveBeenCalled();
  });

  /**
   * REGRESSION GUARD.
   *
   * The original implementation hard-coded files: ['src/content/index.ts'].
   * That path does not exist in a bundled build (the bundler emits a hashed
   * asset name), so every injection failed and the `catch {}` hid it —
   * silently breaking recording on all pre-existing tabs.
   *
   * The injected path MUST come from chrome.runtime.getManifest().
   */
  it('injects the bundled script path from the runtime manifest, never a .ts source path', async () => {
    vi.resetModules();
    fakeChrome = createFakeChrome();
    (globalThis as Record<string, unknown>)['chrome'] = fakeChrome;
    await import('../../src/background/index.js');

    const dispatch = setupTabsAndDispatch([{ id: 1, url: 'https://example.com' }]);
    await dispatch();

    expect(fakeChrome.scripting.executeScript).toHaveBeenCalledOnce();
    const call = fakeChrome.scripting.executeScript.mock.calls[0] as
      | [{ files?: string[]; target: { tabId: number; allFrames?: boolean } }]
      | undefined;
    const files = call?.[0]?.files ?? [];

    // Must match the manifest's hashed bundle path.
    expect(files).toEqual(['assets/index.ts-loader-abc123.js']);
    // Must never inject a raw TypeScript source path.
    for (const f of files) {
      expect(f.endsWith('.ts')).toBe(false);
    }
  });

  it('reads the content script path via chrome.runtime.getManifest()', async () => {
    vi.resetModules();
    fakeChrome = createFakeChrome();
    (globalThis as Record<string, unknown>)['chrome'] = fakeChrome;
    await import('../../src/background/index.js');

    const dispatch = setupTabsAndDispatch([{ id: 1, url: 'https://example.com' }]);
    await dispatch();

    expect(fakeChrome.runtime.getManifest).toHaveBeenCalled();
  });
});
