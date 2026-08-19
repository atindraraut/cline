/**
 * Task 7 — Persistence layer tests.
 *
 * Uses fake-indexeddb to run real IDB transactions in Node without a browser.
 * A fresh IDBFactory is created for each test so tests are isolated.
 *
 * Verifies:
 *  1. appendStep persists a step and its blob; returns the step with order=0.
 *  2. Second appendStep gets order=1 (dense, sequential).
 *  3. listSteps returns steps sorted by order.
 *  4. getStep returns a single step by id.
 *  5. getBlob returns the blob associated with a step's imageKey.
 *  6. Blob round-trips byte-identical.
 *  7. updateStep mutates title/annotation; order is unchanged.
 *  8. deleteStep removes the step and its blob; remaining steps are re-packed.
 *  9. reorderSteps updates order values correctly.
 * 10. reorderSteps throws on id count mismatch.
 * 11. reorderSteps throws on unknown id.
 * 12. clearSession removes all steps and blobs for a session.
 * 13. stepsRevision increments exactly once per mutation.
 * 14. listSteps isolation: steps from different sessions don't bleed across.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { createFakeChrome, type FakeChrome } from './fake-chrome.js';
import {
  setIdbFactory,
  resetDbForTesting,
  appendStep,
  listSteps,
  getStep,
  getBlob,
  updateStep,
  deleteStep,
  reorderSteps,
  clearSession,
  restoreStep,
  replaceStepImage,
  type Step,
} from '../../src/background/store.js';
import { DEFAULT_ANNOTATION } from '../../src/panel/annotate.js';

// ─── Setup ────────────────────────────────────────────────────────────────────

let fakeChrome: FakeChrome;

beforeEach(() => {
  // Fresh chrome namespace.
  fakeChrome = createFakeChrome();
  (globalThis as Record<string, unknown>)['chrome'] = fakeChrome;

  // Fresh IndexedDB per test.
  setIdbFactory(new IDBFactory());
  resetDbForTesting();

  vi.resetModules();
});

// ─── Fixtures ─────────────────────────────────────────────────────────────────

const SESSION_A = 'session-a';
const SESSION_B = 'session-b';

function makeStep(overrides: Partial<Omit<Step, 'order'>> = {}): Omit<Step, 'order'> {
  return {
    id: crypto.randomUUID(),
    sessionId: SESSION_A,
    type: 'click',
    title: 'Click on "Save"',
    generatedTitle: 'Click on "Save"',
    url: 'https://example.com',
    frameChain: [],
    bounds: { x: 100, y: 200, width: 120, height: 40 },
    viewport: { width: 1280, height: 800 },
    dpr: 1,
    captureScale: 1,
    imageKey: crypto.randomUUID(),
    annotation: { ...DEFAULT_ANNOTATION },
    stale: false,
    redacted: false,
    createdAt: Date.now(),
    ...overrides,
  };
}

const MOCK_BLOB = new Blob(['PNG-mock-data'], { type: 'image/png' });

async function blobToText(blob: Blob): Promise<string> {
  const ab = await blob.arrayBuffer();
  return Buffer.from(ab).toString('utf-8');
}

// ─── appendStep ───────────────────────────────────────────────────────────────

describe('appendStep', () => {
  it('persists a step with order=0 for the first step', async () => {
    const step = makeStep();
    const saved = await appendStep(step, MOCK_BLOB);
    expect(saved.order).toBe(0);
    expect(saved.id).toBe(step.id);
  });

  it('assigns order=1 to the second step', async () => {
    await appendStep(makeStep(), MOCK_BLOB);
    const step2 = makeStep();
    const saved = await appendStep(step2, MOCK_BLOB);
    expect(saved.order).toBe(1);
  });

  it('assigns order=2 to the third step', async () => {
    await appendStep(makeStep(), MOCK_BLOB);
    await appendStep(makeStep(), MOCK_BLOB);
    const step3 = makeStep();
    const saved = await appendStep(step3, MOCK_BLOB);
    expect(saved.order).toBe(2);
  });

  it('bumps stepsRevision exactly once', async () => {
    await appendStep(makeStep(), MOCK_BLOB);
    expect(fakeChrome.storage.local.set).toHaveBeenCalledOnce();
    const firstCall = fakeChrome.storage.local.set.mock.calls[0] as
      | [Record<string, unknown>]
      | undefined;
    expect(firstCall?.[0]?.['stepsRevision']).toBe(1);
  });
});

// ─── listSteps ───────────────────────────────────────────────────────────────

describe('listSteps', () => {
  it('returns steps sorted by order', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const s = await appendStep(makeStep(), MOCK_BLOB);
      ids.push(s.id);
    }
    const steps = await listSteps(SESSION_A);
    expect(steps.map((s) => s.id)).toEqual(ids);
    expect(steps.map((s) => s.order)).toEqual([0, 1, 2]);
  });

  it('returns empty array when no steps exist', async () => {
    const steps = await listSteps('nonexistent-session');
    expect(steps).toEqual([]);
  });

  it('isolates steps by sessionId', async () => {
    await appendStep(makeStep({ sessionId: SESSION_A }), MOCK_BLOB);
    await appendStep(makeStep({ sessionId: SESSION_B }), MOCK_BLOB);

    const stepsA = await listSteps(SESSION_A);
    const stepsB = await listSteps(SESSION_B);

    expect(stepsA).toHaveLength(1);
    expect(stepsB).toHaveLength(1);
    expect(stepsA[0]!.sessionId).toBe(SESSION_A);
    expect(stepsB[0]!.sessionId).toBe(SESSION_B);
  });
});

// ─── getStep ─────────────────────────────────────────────────────────────────

describe('getStep', () => {
  it('returns the step by id', async () => {
    const step = makeStep();
    await appendStep(step, MOCK_BLOB);
    const fetched = await getStep(step.id);
    expect(fetched?.id).toBe(step.id);
  });

  it('returns undefined for a missing id', async () => {
    const result = await getStep('nonexistent-id');
    expect(result).toBeUndefined();
  });
});

// ─── getBlob ─────────────────────────────────────────────────────────────────

describe('getBlob', () => {
  it('returns the blob associated with a step', async () => {
    const step = makeStep();
    await appendStep(step, MOCK_BLOB);
    const blob = await getBlob(step.imageKey);
    expect(blob).toBeDefined();
  });

  it('blob content is byte-identical to the original', async () => {
    const step = makeStep();
    await appendStep(step, MOCK_BLOB);
    const blob = await getBlob(step.imageKey);
    const text = await blobToText(blob!);
    expect(text).toBe('PNG-mock-data');
  });

  it('returns undefined for a missing imageKey', async () => {
    const blob = await getBlob('nonexistent-key');
    expect(blob).toBeUndefined();
  });
});

// ─── updateStep ──────────────────────────────────────────────────────────────

describe('updateStep', () => {
  it('updates the title', async () => {
    const step = await appendStep(makeStep(), MOCK_BLOB);
    const updated = await updateStep(step.id, { title: 'New title' });
    expect(updated.title).toBe('New title');
  });

  it('preserves the generatedTitle', async () => {
    const step = await appendStep(makeStep({ generatedTitle: 'Auto title' }), MOCK_BLOB);
    const updated = await updateStep(step.id, { title: 'Manual title' });
    expect(updated.generatedTitle).toBe('Auto title');
  });

  it('preserves the order after update', async () => {
    const step = await appendStep(makeStep(), MOCK_BLOB);
    await appendStep(makeStep(), MOCK_BLOB);
    const updated = await updateStep(step.id, { title: 'Changed' });
    expect(updated.order).toBe(0);
  });

  it('bumps stepsRevision', async () => {
    const step = await appendStep(makeStep(), MOCK_BLOB);
    const beforeCount = fakeChrome.storage.local.set.mock.calls.length;
    await updateStep(step.id, { title: 'New' });
    expect(fakeChrome.storage.local.set.mock.calls.length).toBe(beforeCount + 1);
  });

  it('throws for a missing step id', async () => {
    await expect(updateStep('nonexistent', { title: 'x' })).rejects.toThrow(
      'Step not found',
    );
  });
});

// ─── deleteStep ──────────────────────────────────────────────────────────────

describe('deleteStep', () => {
  it('removes the step from the store', async () => {
    const step = await appendStep(makeStep(), MOCK_BLOB);
    await deleteStep(step.id);
    expect(await getStep(step.id)).toBeUndefined();
  });

  it('removes the associated blob', async () => {
    const step = await appendStep(makeStep(), MOCK_BLOB);
    await deleteStep(step.id);
    expect(await getBlob(step.imageKey)).toBeUndefined();
  });

  it('repacks order values after deletion (no gaps)', async () => {
    const s1 = await appendStep(makeStep(), MOCK_BLOB); // order=0
    const s2 = await appendStep(makeStep(), MOCK_BLOB); // order=1
    const s3 = await appendStep(makeStep(), MOCK_BLOB); // order=2

    await deleteStep(s2.id); // remove middle step

    const remaining = await listSteps(SESSION_A);
    expect(remaining.map((s) => s.order)).toEqual([0, 1]);
    expect(remaining.map((s) => s.id)).toEqual([s1.id, s3.id]);
  });

  it('is idempotent (deleting nonexistent id is a no-op)', async () => {
    await expect(deleteStep('nonexistent')).resolves.toBeUndefined();
  });

  it('bumps stepsRevision', async () => {
    const step = await appendStep(makeStep(), MOCK_BLOB);
    const beforeCount = fakeChrome.storage.local.set.mock.calls.length;
    await deleteStep(step.id);
    expect(fakeChrome.storage.local.set.mock.calls.length).toBe(beforeCount + 1);
  });
});

// ─── reorderSteps ────────────────────────────────────────────────────────────

describe('reorderSteps', () => {
  it('reorders steps and updates order fields', async () => {
    const s1 = await appendStep(makeStep(), MOCK_BLOB); // order=0
    const s2 = await appendStep(makeStep(), MOCK_BLOB); // order=1
    const s3 = await appendStep(makeStep(), MOCK_BLOB); // order=2

    // Reverse order.
    const updated = await reorderSteps(SESSION_A, [s3.id, s2.id, s1.id]);

    expect(updated[0]!.id).toBe(s3.id);
    expect(updated[0]!.order).toBe(0);
    expect(updated[1]!.id).toBe(s2.id);
    expect(updated[1]!.order).toBe(1);
    expect(updated[2]!.id).toBe(s1.id);
    expect(updated[2]!.order).toBe(2);
  });

  it('persists the new order so listSteps returns correct sequence', async () => {
    const s1 = await appendStep(makeStep(), MOCK_BLOB);
    const s2 = await appendStep(makeStep(), MOCK_BLOB);
    const s3 = await appendStep(makeStep(), MOCK_BLOB);

    await reorderSteps(SESSION_A, [s2.id, s3.id, s1.id]);

    const steps = await listSteps(SESSION_A);
    expect(steps.map((s) => s.id)).toEqual([s2.id, s3.id, s1.id]);
  });

  it('throws on id count mismatch', async () => {
    const s1 = await appendStep(makeStep(), MOCK_BLOB);
    await expect(reorderSteps(SESSION_A, [s1.id, 'extra-id'])).rejects.toThrow(
      'count mismatch',
    );
  });

  it('throws on unknown id', async () => {
    await appendStep(makeStep(), MOCK_BLOB);
    await expect(reorderSteps(SESSION_A, ['unknown-id'])).rejects.toThrow(
      'unknown step id',
    );
  });

  it('bumps stepsRevision', async () => {
    const s1 = await appendStep(makeStep(), MOCK_BLOB);
    const s2 = await appendStep(makeStep(), MOCK_BLOB);
    const beforeCount = fakeChrome.storage.local.set.mock.calls.length;
    await reorderSteps(SESSION_A, [s2.id, s1.id]);
    expect(fakeChrome.storage.local.set.mock.calls.length).toBe(beforeCount + 1);
  });
});

// ─── clearSession ────────────────────────────────────────────────────────────

describe('clearSession', () => {
  it('removes all steps for the session', async () => {
    await appendStep(makeStep(), MOCK_BLOB);
    await appendStep(makeStep(), MOCK_BLOB);
    await clearSession(SESSION_A);
    expect(await listSteps(SESSION_A)).toEqual([]);
  });

  it('does not remove steps from other sessions', async () => {
    await appendStep(makeStep({ sessionId: SESSION_A }), MOCK_BLOB);
    await appendStep(makeStep({ sessionId: SESSION_B }), MOCK_BLOB);

    await clearSession(SESSION_A);

    expect(await listSteps(SESSION_A)).toHaveLength(0);
    expect(await listSteps(SESSION_B)).toHaveLength(1);
  });

  it('bumps stepsRevision', async () => {
    await appendStep(makeStep(), MOCK_BLOB);
    const beforeCount = fakeChrome.storage.local.set.mock.calls.length;
    await clearSession(SESSION_A);
    expect(fakeChrome.storage.local.set.mock.calls.length).toBe(beforeCount + 1);
  });
});

// ─── restoreStep (undo) ───────────────────────────────────────────────────────

describe('restoreStep (undo)', () => {
  it('re-inserts a deleted step back into the session', async () => {
    const s1 = await appendStep(makeStep(), MOCK_BLOB);
    const s2 = await appendStep(makeStep(), MOCK_BLOB);
    await appendStep(makeStep(), MOCK_BLOB);

    const snapshot = (await getStep(s2.id))!;
    const blobSnapshot = (await getBlob(s2.imageKey))!;

    await deleteStep(s2.id);
    expect(await listSteps(SESSION_A)).toHaveLength(2);

    await restoreStep(snapshot, blobSnapshot);

    const steps = await listSteps(SESSION_A);
    expect(steps).toHaveLength(3);
    expect(steps.map((s) => s.id)).toContain(s2.id);
    expect(steps[0]!.id).toBe(s1.id);
  });

  it('restores the step at its original position', async () => {
    const s1 = await appendStep(makeStep(), MOCK_BLOB); // 0
    const s2 = await appendStep(makeStep(), MOCK_BLOB); // 1
    const s3 = await appendStep(makeStep(), MOCK_BLOB); // 2

    const snapshot = (await getStep(s2.id))!;
    const blobSnapshot = (await getBlob(s2.imageKey))!;

    await deleteStep(s2.id);
    await restoreStep(snapshot, blobSnapshot);

    const steps = await listSteps(SESSION_A);
    // s2 should be back in the middle.
    expect(steps.map((s) => s.id)).toEqual([s1.id, s2.id, s3.id]);
  });

  it('restores the blob so the screenshot is not lost', async () => {
    const s1 = await appendStep(makeStep(), MOCK_BLOB);
    const snapshot = (await getStep(s1.id))!;
    const blobSnapshot = (await getBlob(s1.imageKey))!;

    await deleteStep(s1.id);
    expect(await getBlob(s1.imageKey)).toBeUndefined(); // gone

    await restoreStep(snapshot, blobSnapshot);

    const restored = await getBlob(s1.imageKey);
    expect(restored).toBeDefined();
    expect(await blobToText(restored!)).toBe('PNG-mock-data');
  });

  it('keeps order dense after restore', async () => {
    await appendStep(makeStep(), MOCK_BLOB);
    const s2 = await appendStep(makeStep(), MOCK_BLOB);
    await appendStep(makeStep(), MOCK_BLOB);

    const snapshot = (await getStep(s2.id))!;
    const blob = (await getBlob(s2.imageKey))!;
    await deleteStep(s2.id);
    await restoreStep(snapshot, blob);

    const steps = await listSteps(SESSION_A);
    expect(steps.map((s) => s.order)).toEqual([0, 1, 2]);
  });

  /**
   * REGRESSION: deleting the FIRST step of two and undoing produced duplicate
   * order values ([0, 0]) because the shift-then-repack sequence wrote the
   * restored step and the shifted step in an order that repackOrder could not
   * disambiguate (both claimed order 0 with an unstable sort between them).
   */
  it('keeps order dense when restoring the FIRST of two steps', async () => {
    const s1 = await appendStep(makeStep(), MOCK_BLOB); // order 0
    const s2 = await appendStep(makeStep(), MOCK_BLOB); // order 1

    const snapshot = (await getStep(s1.id))!;
    const blob = (await getBlob(s1.imageKey))!;

    await deleteStep(s1.id);
    // s2 has been repacked to order 0 at this point.
    expect((await listSteps(SESSION_A)).map((s) => s.order)).toEqual([0]);

    await restoreStep(snapshot, blob);

    const steps = await listSteps(SESSION_A);
    expect(steps.map((s) => s.order)).toEqual([0, 1]);
    expect(new Set(steps.map((s) => s.order)).size).toBe(2); // no duplicates
    expect(steps[0]!.id).toBe(s1.id);
    expect(steps[1]!.id).toBe(s2.id);
  });

  it('keeps order dense when restoring the LAST step', async () => {
    const s1 = await appendStep(makeStep(), MOCK_BLOB);
    const s2 = await appendStep(makeStep(), MOCK_BLOB);

    const snapshot = (await getStep(s2.id))!;
    const blob = (await getBlob(s2.imageKey))!;
    await deleteStep(s2.id);
    await restoreStep(snapshot, blob);

    const steps = await listSteps(SESSION_A);
    expect(steps.map((s) => s.order)).toEqual([0, 1]);
    expect(steps[0]!.id).toBe(s1.id);
    expect(steps[1]!.id).toBe(s2.id);
  });

  it('bumps stepsRevision', async () => {
    const s1 = await appendStep(makeStep(), MOCK_BLOB);
    const snapshot = (await getStep(s1.id))!;
    const blob = (await getBlob(s1.imageKey))!;
    await deleteStep(s1.id);

    const before = fakeChrome.storage.local.set.mock.calls.length;
    await restoreStep(snapshot, blob);
    expect(fakeChrome.storage.local.set.mock.calls.length).toBe(before + 1);
  });
});

// ─── replaceStepImage (re-capture) ───────────────────────────────────────────

describe('replaceStepImage (re-capture)', () => {
  it('replaces the stored blob', async () => {
    const s1 = await appendStep(makeStep(), MOCK_BLOB);
    const newBlob = new Blob(['NEW-PNG-DATA'], { type: 'image/png' });

    await replaceStepImage(s1.id, newBlob);

    const stored = await getBlob(s1.imageKey);
    expect(await blobToText(stored!)).toBe('NEW-PNG-DATA');
  });

  it('clears the stale flag', async () => {
    const s1 = await appendStep(makeStep({ stale: true }), MOCK_BLOB);
    expect((await getStep(s1.id))!.stale).toBe(true);

    const updated = await replaceStepImage(s1.id, MOCK_BLOB);
    expect(updated.stale).toBe(false);
  });

  it('allocates an imageKey for a step that had none (restricted-page capture)', async () => {
    const s1 = await appendStep(makeStep({ imageKey: '' }), MOCK_BLOB);
    expect(s1.imageKey).toBe('');

    const updated = await replaceStepImage(s1.id, MOCK_BLOB);
    expect(updated.imageKey).not.toBe('');
    expect(await getBlob(updated.imageKey)).toBeDefined();
  });

  it('throws for a missing step id', async () => {
    await expect(replaceStepImage('nope', MOCK_BLOB)).rejects.toThrow(
      'Step not found',
    );
  });

  it('bumps stepsRevision', async () => {
    const s1 = await appendStep(makeStep(), MOCK_BLOB);
    const before = fakeChrome.storage.local.set.mock.calls.length;
    await replaceStepImage(s1.id, MOCK_BLOB);
    expect(fakeChrome.storage.local.set.mock.calls.length).toBe(before + 1);
  });
});

// ─── Revision counter ─────────────────────────────────────────────────────────

describe('stepsRevision increments', () => {
  it('increments from 0→1→2→3 across successive mutations', async () => {
    const getRevision = async () => {
      const r = await chrome.storage.local.get('stepsRevision');
      return (r['stepsRevision'] as number | undefined) ?? 0;
    };

    const s = await appendStep(makeStep(), MOCK_BLOB);
    expect(await getRevision()).toBe(1);

    await updateStep(s.id, { title: 'Changed' });
    expect(await getRevision()).toBe(2);

    await deleteStep(s.id);
    expect(await getRevision()).toBe(3);
  });
});
