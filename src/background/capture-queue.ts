/**
 * Throttled screenshot capture queue for the Action Recorder.
 *
 * Chrome hard-caps captureVisibleTab at MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND = 2.
 * Violating this throws a QuotaExceeded-style error.
 *
 * This module:
 *  - Serialises all captures — only one in-flight at a time.
 *  - Enforces a minimum gap of MIN_CAPTURE_GAP_MS (550ms) between calls.
 *  - Retries on quota errors with exponential backoff (up to MAX_RETRIES).
 *  - Sets `stale: true` on the queued item when the capture is deferred
 *    past STALE_THRESHOLD_MS (1000ms) so downstream UI can warn the user
 *    that pixels may not match the described action.
 *  - Silently drops restricted-page errors rather than killing the session.
 *  - Re-encodes to WebP when imageQuality is 'balanced' or 'compact' (Task 21).
 *
 * The queue is a singleton per SW lifetime — import and call `enqueue()`.
 */

import type { CaptureStepPayload } from '../messages.js';
import { getSettings } from '../settings.js';

// ─── Constants ────────────────────────────────────────────────────────────────

/** Minimum ms between successive captureVisibleTab calls. Chrome allows 2/s. */
export const MIN_CAPTURE_GAP_MS = 550;

/** Mark a step stale if capture is delayed past this threshold. */
export const STALE_THRESHOLD_MS = 1_000;

/** Maximum retry attempts on quota / rate-limit errors before giving up. */
export const MAX_RETRIES = 4;

/** Base backoff delay (ms) for the first retry. Doubles each attempt. */
const BACKOFF_BASE_MS = 600;

// ─── Types ────────────────────────────────────────────────────────────────────

export interface CaptureResult {
  /** Base64 data URL of the raw (un-annotated) screenshot. */
  dataUrl: string;
  /** True when the screenshot was deferred past STALE_THRESHOLD_MS. */
  stale: boolean;
  /** Original payload that triggered the capture. */
  payload: CaptureStepPayload;
  /** Sender tab info from the chrome.runtime.MessageSender. */
  tabId: number;
  /** ISO timestamp when the capture completed. */
  capturedAt: string;
  /** MIME type of the image stored in dataUrl. */
  mimeType: 'image/png' | 'image/webp';
}

interface QueueItem {
  payload: CaptureStepPayload;
  tabId: number;
  windowId: number;
  enqueuedAt: number;
  retries: number;
  resolve: (result: CaptureResult) => void;
  reject: (err: unknown) => void;
}

// ─── Clock abstraction (injectable for testing) ───────────────────────────────

export interface Clock {
  now(): number;
  setTimeout(fn: () => void, ms: number): ReturnType<typeof setTimeout>;
  clearTimeout(id: ReturnType<typeof setTimeout>): void;
}

const realClock: Clock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (id) => clearTimeout(id),
};

// ─── Error classification ─────────────────────────────────────────────────────

const QUOTA_PATTERN = /quota|rate.?limit|too many/i;
const RESTRICTED_PATTERN =
  /cannot access|restricted|no tab with id|invalid tab/i;

function isQuotaError(err: unknown): boolean {
  return err instanceof Error && QUOTA_PATTERN.test(err.message);
}

function isRestrictedError(err: unknown): boolean {
  return err instanceof Error && RESTRICTED_PATTERN.test(err.message);
}

// ─── Capture function (injectable for testing) ────────────────────────────────

export type CaptureFn = (
  windowId: number,
  options: { format: 'png' },
) => Promise<string>;

// ─── Re-encode helper ─────────────────────────────────────────────────────────

/**
 * Re-encode a PNG blob via OffscreenCanvas.convertToBlob using the configured
 * quality setting. Returns the re-encoded blob and its MIME type.
 *
 * 'lossless' → PNG (no re-encode needed, returns original)
 * 'balanced' → WebP @ 0.85
 * 'compact'  → WebP @ 0.70
 */
async function reencodeBlob(
  rawBlob: Blob,
  quality: 'lossless' | 'balanced' | 'compact',
): Promise<{ blob: Blob; mimeType: 'image/png' | 'image/webp' }> {
  if (quality === 'lossless') {
    return { blob: rawBlob, mimeType: 'image/png' };
  }

  const q = quality === 'balanced' ? 0.85 : 0.70;

  try {
    const bitmap = await createImageBitmap(rawBlob);
    const oc = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = oc.getContext('2d');
    if (!ctx) {
      bitmap.close();
      return { blob: rawBlob, mimeType: 'image/png' };
    }
    ctx.drawImage(bitmap, 0, 0);
    bitmap.close();
    const webpBlob = await oc.convertToBlob({ type: 'image/webp', quality: q });
    return { blob: webpBlob, mimeType: 'image/webp' };
  } catch {
    // Fall back to original PNG if re-encode fails.
    return { blob: rawBlob, mimeType: 'image/png' };
  }
}

// ─── Queue ────────────────────────────────────────────────────────────────────

export class CaptureQueue {
  private queue: QueueItem[] = [];
  private processing = false;
  private lastCaptureAt = 0;
  private readonly clock: Clock;
  private readonly capture: CaptureFn;

  constructor(
    options: {
      clock?: Clock;
      capture?: CaptureFn;
    } = {},
  ) {
    this.clock = options.clock ?? realClock;
    this.capture =
      options.capture ??
      ((windowId, opts) =>
        chrome.tabs.captureVisibleTab(windowId, opts));
  }

  /**
   * Add a capture request to the queue.
   * Returns a Promise that resolves with the CaptureResult when the screenshot
   * has been taken and is ready.
   */
  enqueue(
    payload: CaptureStepPayload,
    tabId: number,
    windowId: number,
  ): Promise<CaptureResult> {
    return new Promise<CaptureResult>((resolve, reject) => {
      this.queue.push({
        payload,
        tabId,
        windowId,
        enqueuedAt: this.clock.now(),
        retries: 0,
        resolve,
        reject,
      });
      this.drain();
    });
  }

  /** Number of items currently waiting in the queue. */
  get size(): number {
    return this.queue.length;
  }

  // ─── Internal ──────────────────────────────────────────────────────────────

  private drain(): void {
    if (this.processing) return;
    if (this.queue.length === 0) return;
    this.processing = true;
    void this.processNext();
  }

  private async processNext(): Promise<void> {
    const item = this.queue[0];
    if (!item) {
      this.processing = false;
      return;
    }

    // Enforce minimum gap between captures.
    const now = this.clock.now();
    const sinceLastCapture = now - this.lastCaptureAt;
    const waitMs = Math.max(0, MIN_CAPTURE_GAP_MS - sinceLastCapture);

    if (waitMs > 0) {
      await this.sleep(waitMs);
    }

    // Attempt capture with retry on quota errors.
    let dataUrl: string | undefined;
    let lastError: unknown;

    for (let attempt = 0; attempt <= item.retries + MAX_RETRIES; attempt++) {
      try {
        dataUrl = await this.capture(item.windowId, { format: 'png' });
        this.lastCaptureAt = this.clock.now();
        break;
      } catch (err: unknown) {
        lastError = err;

        if (isRestrictedError(err)) {
          // Restricted page — drop this item silently without retrying.
          console.warn(
            '[CaptureQueue] restricted page, dropping step:',
            item.payload.url,
          );
          this.queue.shift();
          this.processing = false;
          item.resolve({
            dataUrl: '',
            stale: false,
            payload: item.payload,
            tabId: item.tabId,
            capturedAt: new Date().toISOString(),
            mimeType: 'image/png',
          });
          void this.drain();
          return;
        }

        if (isQuotaError(err)) {
          const backoff = BACKOFF_BASE_MS * Math.pow(2, attempt);
          console.warn(
            `[CaptureQueue] quota error, backing off ${backoff}ms (attempt ${attempt + 1})`,
          );
          await this.sleep(backoff);
          continue;
        }

        // Unknown error — don't retry.
        break;
      }
    }

    this.queue.shift();

    if (dataUrl !== undefined) {
      const capturedAt = this.clock.now();
      const stale = capturedAt - item.enqueuedAt > STALE_THRESHOLD_MS;

      // Re-encode based on quality setting.
      let mimeType: 'image/png' | 'image/webp' = 'image/png';
      let finalDataUrl = dataUrl;

      try {
        const settings = await getSettings();
        if (settings.imageQuality !== 'lossless' && dataUrl.length > 0) {
          const rawBlob = await fetch(dataUrl).then((r) => r.blob());
          const reencoded = await reencodeBlob(rawBlob, settings.imageQuality);
          if (reencoded.mimeType === 'image/webp') {
            const ab = await reencoded.blob.arrayBuffer();
            const base64 = btoa(
              String.fromCharCode(...new Uint8Array(ab)),
            );
            finalDataUrl = `data:image/webp;base64,${base64}`;
            mimeType = 'image/webp';
          }
        }
      } catch {
        // Re-encode failed — use original PNG.
      }

      item.resolve({
        dataUrl: finalDataUrl,
        stale,
        payload: item.payload,
        tabId: item.tabId,
        capturedAt: new Date(capturedAt).toISOString(),
        mimeType,
      });
    } else {
      // Exhausted retries on an unclassified error — reject so the caller
      // can decide whether to record a step without an image.
      item.reject(lastError);
    }

    this.processing = false;
    void this.drain();
  }

  private sleep(ms: number): Promise<void> {
    if (ms <= 0) return Promise.resolve();
    return new Promise((resolve) => this.clock.setTimeout(resolve, ms));
  }
}

// ─── Singleton ────────────────────────────────────────────────────────────────

/** Module-level singleton used by the background SW. */
export const captureQueue = new CaptureQueue();
