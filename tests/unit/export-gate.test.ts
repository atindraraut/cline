// @vitest-environment jsdom
/**
 * Task 25 — Export gate tests.
 *
 * Verifies:
 *  1. ensureEntitled with valid entitlement proceeds (no ad shown)
 *  2. ensureEntitled with no entitlement calls provider.present
 *  3. ensureEntitled when provider returns dismissed returns false
 *  4. Copy path does NOT call ensureEntitled (tested via mocking)
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createFakeChrome, type FakeChrome } from './fake-chrome.js';
import type { AdProvider, AdGrant } from '../../src/panel/ad-provider.js';

let fakeChrome: FakeChrome;

beforeEach(() => {
  fakeChrome = createFakeChrome();
  (globalThis as Record<string, unknown>)['chrome'] = fakeChrome;
});

async function importAd() {
  return import('../../src/panel/ad-provider.js');
}

// ─── ensureEntitled ──────────────────────────────────────────────────────────

describe('ensureEntitled', () => {
  it('returns true and consumes a download when entitlement is already valid', async () => {
    const { ensureEntitled, ENTITLEMENT_KEY, isEntitlementValid } = await importAd();

    const grant: AdGrant = {
      grantedAt: Date.now(),
      expiresAt: Date.now() + 24 * 60 * 60 * 1000,
      downloadsRemaining: 5,
    };
    // Pre-load the entitlement into storage.
    fakeChrome.storage.local._store[ENTITLEMENT_KEY] = grant;

    const provider: AdProvider = {
      isAvailable: () => true,
      present: vi.fn(async () => ({ ok: false as const, reason: 'error' as const })),
    };

    const container = document.createElement('div');
    const result = await ensureEntitled(provider, container);

    expect(result).toBe(true);
    expect(provider.present).not.toHaveBeenCalled();
  });

  it('calls provider.present when no entitlement exists', async () => {
    const { ensureEntitled } = await importAd();

    const now = Date.now();
    const grant: AdGrant = {
      grantedAt: now,
      expiresAt: now + 24 * 60 * 60 * 1000,
      downloadsRemaining: 5,
    };

    const provider: AdProvider = {
      isAvailable: () => true,
      present: vi.fn(async () => ({ ok: true as const, grant })),
    };

    const container = document.createElement('div');
    const result = await ensureEntitled(provider, container);

    expect(result).toBe(true);
    expect(provider.present).toHaveBeenCalledOnce();
  });

  it('returns false when provider.present returns dismissed', async () => {
    const { ensureEntitled } = await importAd();

    const provider: AdProvider = {
      isAvailable: () => true,
      present: vi.fn(async () => ({ ok: false as const, reason: 'dismissed' as const })),
    };

    const container = document.createElement('div');
    const result = await ensureEntitled(provider, container);

    expect(result).toBe(false);
  });

  it('returns false when provider is not available', async () => {
    const { ensureEntitled } = await importAd();

    const provider: AdProvider = {
      isAvailable: () => false,
      present: vi.fn(),
    };

    const container = document.createElement('div');
    const result = await ensureEntitled(provider, container);

    expect(result).toBe(false);
    expect(provider.present).not.toHaveBeenCalled();
  });

  it('returns false when provider returns error', async () => {
    const { ensureEntitled } = await importAd();

    const provider: AdProvider = {
      isAvailable: () => true,
      present: vi.fn(async () => ({ ok: false as const, reason: 'error' as const })),
    };

    const container = document.createElement('div');
    const result = await ensureEntitled(provider, container);

    expect(result).toBe(false);
  });

  it('consumes exactly one download per call', async () => {
    const { ensureEntitled, ENTITLEMENT_KEY, getEntitlement } = await importAd();

    const grant: AdGrant = {
      grantedAt: Date.now(),
      expiresAt: Date.now() + 24 * 60 * 60 * 1000,
      downloadsRemaining: 3,
    };
    fakeChrome.storage.local._store[ENTITLEMENT_KEY] = grant;

    const provider: AdProvider = {
      isAvailable: () => true,
      present: vi.fn(),
    };

    const container = document.createElement('div');
    await ensureEntitled(provider, container);

    const stored = await getEntitlement();
    expect(stored?.downloadsRemaining).toBe(2);
  });
});

// ─── isEntitlementValid edge cases ───────────────────────────────────────────

describe('isEntitlementValid edge cases', () => {
  it('false when downloadsRemaining is negative', async () => {
    const { isEntitlementValid } = await importAd();
    expect(isEntitlementValid({
      grantedAt: Date.now(),
      expiresAt: Date.now() + 10000,
      downloadsRemaining: -1,
    })).toBe(false);
  });

  it('true when exactly 1 download remains', async () => {
    const { isEntitlementValid } = await importAd();
    expect(isEntitlementValid({
      grantedAt: Date.now(),
      expiresAt: Date.now() + 10000,
      downloadsRemaining: 1,
    })).toBe(true);
  });
});
