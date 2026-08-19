/**
 * Task 5 — CaptureQueue tests.
 *
 * Uses vi.useFakeTimers() so we can advance time deterministically.
 * The fake CaptureFn lets us control what each call returns or throws.
 *
 * Verifies:
 *  1. Items are processed in FIFO order.
 *  2. A minimum gap of MIN_CAPTURE_GAP_MS is enforced between calls.
 *  3. Rapid-fire events (10 in 200ms) are serialised, spaced, and all resolve.
 *  4. Quota errors trigger exponential backoff with multiple retries.
 *  5. After MAX_RETRIES quota errors the item is rejected.
 *  6. A step is marked stale when deferred past STALE_THRESHOLD_MS.
 *  7. A restricted-page error drops the item silently (resolves, empty dataUrl).
 *  8. An unknown (non-quota, non-restricted) error causes immediate rejection.
 *  9. Queue drains to size 0 after all captures complete.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  CaptureQueue,
  MIN_CAPTURE_GAP_MS,
  STALE_THRESHOLD_MS,
  MAX_RETRIES,
  type CaptureFn,
} from '../../src/background/capture-queue.js';
import type { CaptureStepPayload } from '../../src/messages.js';

// ─── Helpers ──────────────────────────────────────────────────────────────────

function makePayload(title = 'Click on "Save"'): CaptureStepPayload {
  return {
    generatedTitle: title,
    interactionType: 'click',
    bounds: { x: 10, y: 20, width: 100, height: 40 },
    viewport: { width: 1280, height: 800 },
    dpr: 1,
    frameChain: [],
    url: 'https://example.com',
  };
}

const TAB_ID = 1;
const WINDOW_ID = 1;

/**
 * Advance fake timers by `ms` and flush all pending microtasks / promises
 * after each timer tick so async chains in the queue complete.
 */
async function tick(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('CaptureQueue', () => {
  let captureCallCount: number;
  let captureResponses: Array<string | Error>;
  let captureFn: CaptureFn;
  let queue: CaptureQueue;

  beforeEach(() => {
    vi.useFakeTimers();

    captureCallCount = 0;
    captureResponses = [];

    captureFn = vi.fn(async () => {
      captureCallCount++;
      const response = captureResponses.shift();
      if (response instanceof Error) throw response;
      return response ?? 'data:image/png;base64,mockdata';
    });

    // Pass real clock to queue — vi.useFakeTimers patches global Date/setTimeout.
    queue = new CaptureQueue({ capture: captureFn });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // ── FIFO ordering ──────────────────────────────────────────────────────────

  it('resolves items in FIFO order', async () => {
    const order: string[] = [];

    const p1 = queue
      .enqueue(makePayload('Step 1'), TAB_ID, WINDOW_ID)
      .then((r) => order.push(r.payload.generatedTitle));
    const p2 = queue
      .enqueue(makePayload('Step 2'), TAB_ID, WINDOW_ID)
      .then((r) => order.push(r.payload.generatedTitle));
    const p3 = queue
      .enqueue(makePayload('Step 3'), TAB_ID, WINDOW_ID)
      .then((r) => order.push(r.payload.generatedTitle));

    await tick(MIN_CAPTURE_GAP_MS * 5);
    await Promise.all([p1, p2, p3]);

    expect(order).toEqual(['Step 1', 'Step 2', 'Step 3']);
  });

  // ── Minimum gap ────────────────────────────────────────────────────────────

  it('spaces successive captures by at least MIN_CAPTURE_GAP_MS', async () => {
    const captureTimestamps: number[] = [];

    const trackingCapture: CaptureFn = async () => {
      captureTimestamps.push(Date.now());
      return 'data:image/png;base64,x';
    };
    const trackingQueue = new CaptureQueue({ capture: trackingCapture });

    const promises = [
      trackingQueue.enqueue(makePayload('A'), TAB_ID, WINDOW_ID),
      trackingQueue.enqueue(makePayload('B'), TAB_ID, WINDOW_ID),
      trackingQueue.enqueue(makePayload('C'), TAB_ID, WINDOW_ID),
    ];

    await tick(MIN_CAPTURE_GAP_MS * 10);
    await Promise.all(promises);

    expect(captureTimestamps).toHaveLength(3);
    for (let i = 1; i < captureTimestamps.length; i++) {
      const gap = (captureTimestamps[i] ?? 0) - (captureTimestamps[i - 1] ?? 0);
      expect(gap).toBeGreaterThanOrEqual(MIN_CAPTURE_GAP_MS);
    }
  });

  // ── Rapid-fire: 10 events in 200ms ─────────────────────────────────────────

  it('serialises 10 rapid-fire events and resolves all of them in order', async () => {
    const resolved: number[] = [];

    const promises = Array.from({ length: 10 }, (_, i) =>
      queue
        .enqueue(makePayload(`Step ${i}`), TAB_ID, WINDOW_ID)
        .then((r) => resolved.push(Number(r.payload.generatedTitle.split(' ')[1]))),
    );

    // All enqueued "within 200ms".
    await tick(200);
    // Now drain all captures.
    await tick(MIN_CAPTURE_GAP_MS * 12);
    await Promise.all(promises);

    expect(resolved).toHaveLength(10);
    expect(resolved).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(captureCallCount).toBe(10);
  });

  // ── Quota error + backoff ──────────────────────────────────────────────────

  it('retries on quota errors with increasing backoff and eventually resolves', async () => {
    captureResponses.push(
      new Error('Quota exceeded: too many calls'),
      new Error('Quota exceeded: too many calls'),
      'data:image/png;base64,success',
    );

    const promise = queue.enqueue(makePayload(), TAB_ID, WINDOW_ID);
    // Advance past all backoff periods (600 + 1200 = 1800ms plus gaps).
    await tick(MIN_CAPTURE_GAP_MS * 10);
    await tick(3000); // extra for backoffs

    const result = await promise;
    expect(result.dataUrl).toBe('data:image/png;base64,success');
    expect(captureCallCount).toBe(3);
  });

  it('rejects after MAX_RETRIES quota errors', async () => {
    for (let i = 0; i <= MAX_RETRIES; i++) {
      captureResponses.push(new Error('Quota exceeded: too many calls'));
    }

    const promise = queue.enqueue(makePayload(), TAB_ID, WINDOW_ID);
    // Total backoff: 600+1200+2400+4800+9600 = 18600ms, plus capture gaps.
    // Run tick and the rejection assertion concurrently so the rejection is caught.
    const [rejection] = await Promise.allSettled([
      promise,
      tick(25000),
    ]);
    expect(rejection?.status).toBe('rejected');
    if (rejection?.status === 'rejected') {
      expect((rejection.reason as Error).message).toMatch(/Quota exceeded/);
    }
  });

  // ── Stale flag ────────────────────────────────────────────────────────────

  it('marks a step stale when deferred past STALE_THRESHOLD_MS', async () => {
    // Chain 3 items. With MIN_CAPTURE_GAP_MS=550ms spacing:
    //   item 1: processed at ~0ms   (enqueuedAt ~0, capturedAt ~0)   → not stale
    //   item 2: processed at ~550ms  (enqueuedAt ~0, capturedAt ~550) → not stale
    //   item 3: processed at ~1100ms (enqueuedAt ~0, capturedAt ~1100) → STALE
    const p1 = queue.enqueue(makePayload('First'), TAB_ID, WINDOW_ID);
    const p2 = queue.enqueue(makePayload('Second'), TAB_ID, WINDOW_ID);
    const p3 = queue.enqueue(makePayload('Third'), TAB_ID, WINDOW_ID);

    await tick(STALE_THRESHOLD_MS + MIN_CAPTURE_GAP_MS * 3);

    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
    expect(r1.stale).toBe(false);
    expect(r2.stale).toBe(false);
    expect(r3.stale).toBe(true);
  });

  it('does NOT mark a step stale when processed promptly', async () => {
    const promise = queue.enqueue(makePayload(), TAB_ID, WINDOW_ID);
    await tick(MIN_CAPTURE_GAP_MS); // well within STALE_THRESHOLD_MS
    const result = await promise;
    expect(result.stale).toBe(false);
  });

  // ── Restricted page ────────────────────────────────────────────────────────

  it('resolves with empty dataUrl for restricted-page errors (no throw)', async () => {
    captureResponses.push(
      new Error('Cannot access contents of url "chrome://newtab/". invalid tab'),
    );

    const promise = queue.enqueue(makePayload(), TAB_ID, WINDOW_ID);
    await tick(MIN_CAPTURE_GAP_MS * 2);

    const result = await promise;
    expect(result.dataUrl).toBe('');
    expect(captureCallCount).toBe(1); // no retry
  });

  // ── Unknown error ─────────────────────────────────────────────────────────

  it('rejects immediately on unknown errors', async () => {
    captureResponses.push(new Error('Extension context invalidated.'));

    const promise = queue.enqueue(makePayload(), TAB_ID, WINDOW_ID);
    const [rejection] = await Promise.allSettled([promise, tick(MIN_CAPTURE_GAP_MS * 2)]);
    expect(rejection?.status).toBe('rejected');
    if (rejection?.status === 'rejected') {
      expect((rejection.reason as Error).message).toMatch(/Extension context invalidated/);
    }
    expect(captureCallCount).toBe(1);
  });

  // ── Queue size ────────────────────────────────────────────────────────────

  it('drains to size 0 after all captures complete', async () => {
    const promises = [
      queue.enqueue(makePayload('A'), TAB_ID, WINDOW_ID),
      queue.enqueue(makePayload('B'), TAB_ID, WINDOW_ID),
      queue.enqueue(makePayload('C'), TAB_ID, WINDOW_ID),
    ];

    await tick(MIN_CAPTURE_GAP_MS * 10);
    await Promise.all(promises);

    expect(queue.size).toBe(0);
  });

  // ── Subsequent item processed after failed item ────────────────────────────

  it('continues processing remaining items after a restricted-page drop', async () => {
    captureResponses.push(
      new Error('Cannot access contents of url "chrome://settings/". invalid tab'),
      'data:image/png;base64,second',
    );

    const p1 = queue.enqueue(makePayload('Restricted'), TAB_ID, WINDOW_ID);
    const p2 = queue.enqueue(makePayload('Normal'), TAB_ID, WINDOW_ID);

    await tick(MIN_CAPTURE_GAP_MS * 4);
    const [r1, r2] = await Promise.all([p1, p2]);

    expect(r1.dataUrl).toBe('');
    expect(r2.dataUrl).toBe('data:image/png;base64,second');
  });
});
