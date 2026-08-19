/**
 * Shared export preparation.
 *
 * Every export format needs the same thing first: each step's RAW screenshot
 * annotated with its highlight, then encoded. Annotation happens here rather
 * than at capture time because the raw image is the stored source of truth —
 * that's what makes highlights editable after recording.
 *
 * This module is format-agnostic; html.ts, markdown.ts and clipboard.ts consume
 * its output.
 */

import { annotate } from '../annotate.js';
import type { Step } from '../../background/store.js';

// ─── Types ────────────────────────────────────────────────────────────────────

export interface PreparedStep {
  step: Step;
  /** Annotated PNG, or null when the step has no screenshot. */
  blob: Blob | null;
  /** Annotated PNG as a base64 data URI, or null. */
  dataUri: string | null;
}

export interface PrepareOptions {
  steps: Step[];
  loadBlob: (imageKey: string) => Promise<Blob | undefined>;
  /** Called after each step so the UI can show progress. */
  onProgress?: (done: number, total: number) => void;
}

// ─── Prepare ──────────────────────────────────────────────────────────────────

/**
 * Annotate and encode every step, in order.
 *
 * Deliberately sequential: annotating a long recording in parallel spikes
 * memory with dozens of decoded bitmaps at once. Steps are processed one at a
 * time and each bitmap is released before the next starts.
 *
 * A step whose image fails to decode yields blob/dataUri null rather than
 * aborting the export — losing one screenshot is far better than losing the
 * whole guide.
 */
export async function prepareSteps(
  options: PrepareOptions,
): Promise<PreparedStep[]> {
  const { steps, loadBlob, onProgress } = options;
  const prepared: PreparedStep[] = [];

  for (let i = 0; i < steps.length; i++) {
    const step = steps[i]!;
    let blob: Blob | null = null;
    let dataUri: string | null = null;

    if (step.imageKey) {
      try {
        const raw = await loadBlob(step.imageKey);
        if (raw && raw.size > 0) {
          const result = await annotate({
            source: raw,
            bounds: step.bounds,
            viewport: step.viewport,
            dpr: step.dpr,
            annotation: step.annotation,
          });
          blob = result.blob;
          dataUri = await blobToDataUri(result.blob);
        }
      } catch (err) {
        console.warn(
          `[export] could not render the screenshot for step ${i + 1}:`,
          err,
        );
      }
    }

    prepared.push({ step, blob, dataUri });
    onProgress?.(i + 1, steps.length);
  }

  return prepared;
}

// ─── Encoding ─────────────────────────────────────────────────────────────────

/**
 * Convert a Blob to a base64 data URI.
 *
 * FileReader is used rather than manual btoa() over a byte string: the manual
 * route builds a giant intermediate JS string and overflows the call stack via
 * String.fromCharCode(...bytes) on large screenshots.
 */
export function blobToDataUri(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('FileReader failed'));
    reader.readAsDataURL(blob);
  });
}

// ─── Download ─────────────────────────────────────────────────────────────────

/**
 * Trigger a browser download for a Blob.
 * The object URL is revoked after the click so the blob can be collected.
 */
export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  // Revoke on the next tick — revoking immediately can cancel the download
  // in some Chrome versions.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

// ─── Title ────────────────────────────────────────────────────────────────────

/**
 * Derive a guide title from the recorded steps.
 * Uses the first step's hostname, which is almost always the product being
 * documented, and falls back to a generic name.
 */
export function deriveGuideTitle(steps: Step[]): string {
  const first = steps.find((s) => s.url);
  if (!first) return 'Untitled guide';
  try {
    const host = new URL(first.url).hostname.replace(/^www\./, '');
    return `How to: ${host}`;
  } catch {
    return 'Untitled guide';
  }
}
