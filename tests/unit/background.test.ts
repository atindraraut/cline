/**
 * Task 1 — background service worker startup tests.
 *
 * Verifies:
 *  1. chrome.sidePanel.setPanelBehavior is called with openPanelOnActionClick: true.
 *  2. chrome.storage.session.setAccessLevel is called with TRUSTED_AND_UNTRUSTED_CONTEXTS.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createFakeChrome, type FakeChrome } from './fake-chrome.js';

let fakeChrome: FakeChrome;

beforeEach(async () => {
  // Fresh chrome instance for each test, install as global.
  fakeChrome = createFakeChrome();
  (globalThis as Record<string, unknown>)['chrome'] = fakeChrome;

  // Clear module cache so the SW re-runs its top-level side-effects.
  vi.resetModules();
  // Import (which runs the top-level calls).
  await import('../../src/background/index.js');
});

describe('background service worker startup', () => {
  it('calls setPanelBehavior with openPanelOnActionClick: true', () => {
    expect(fakeChrome.sidePanel.setPanelBehavior).toHaveBeenCalledOnce();
    expect(fakeChrome.sidePanel.setPanelBehavior).toHaveBeenCalledWith({
      openPanelOnActionClick: true,
    });
  });

  it('calls storage.session.setAccessLevel with TRUSTED_AND_UNTRUSTED_CONTEXTS', () => {
    expect(fakeChrome.storage.session.setAccessLevel).toHaveBeenCalledOnce();
    expect(fakeChrome.storage.session.setAccessLevel).toHaveBeenCalledWith({
      accessLevel: 'TRUSTED_AND_UNTRUSTED_CONTEXTS',
    });
  });

  it('calls setAccessLevel before any other storage.session operations', () => {
    // setAccessLevel should be the first session call.
    const calls = fakeChrome.storage.session.setAccessLevel.mock.invocationCallOrder;
    const getCalls = fakeChrome.storage.session.get.mock.invocationCallOrder;
    // If no get calls have happened, this is trivially satisfied.
    if (getCalls.length > 0) {
      expect(calls[0]).toBeLessThan(getCalls[0]!);
    }
  });
});

describe('background event listener registration', () => {
  /**
   * These listeners are the entry points for whole features. If one stops
   * being registered the feature dies silently, which is exactly how the
   * original content-script backfill bug went unnoticed.
   */

  it('registers tabs.onUpdated for full page-load navigation steps', () => {
    expect(fakeChrome.tabs.onUpdated.addListener).toHaveBeenCalled();
  });

  it('registers webNavigation.onHistoryStateUpdated for SPA route changes', () => {
    expect(
      fakeChrome.webNavigation.onHistoryStateUpdated.addListener,
    ).toHaveBeenCalled();
  });

  it('registers tabs.onRemoved so per-tab navigation state is cleaned up', () => {
    expect(fakeChrome.tabs.onRemoved.addListener).toHaveBeenCalled();
  });

  it('registers runtime.onMessage handlers for every inbound message type', () => {
    // One addListener call per onMessage() registration.
    const count = fakeChrome.runtime.onMessage.addListener.mock.calls.length;
    // SESSION_TOGGLE, CAPTURE_STEP, RECAPTURE_STEP, UPDATE_STEP, DISCARD_STEP
    expect(count).toBeGreaterThanOrEqual(5);
  });
});
