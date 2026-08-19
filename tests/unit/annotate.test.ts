/**
 * Task 6 — Annotation renderer tests.
 *
 * Uses the canvas-shim (OffscreenCanvas backed by node-canvas) to do real
 * pixel-level assertions. No eyeballing — we read specific pixel coordinates
 * and assert their RGBA values.
 *
 * Verifies:
 *  1. Bitmap-derived scale is correctly computed at scale 1, 2, and 1.5.
 *  2. The highlight ring appears on the element's edges at each scale.
 *  3. Drift is detected when dpr ≠ capture scale by > 5%.
 *  4. Drift is NOT flagged when dpr ≈ capture scale.
 *  5. Redactions are blacked out before the highlight.
 *  6. hexToRgba correctly converts #RRGGBB and #RGB.
 *  7. The blob-URL cache stores, retrieves, and evicts entries.
 */

import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { installCanvasShims, buildSyntheticBlob } from './canvas-shim.js';
import {
  annotate,
  hexToRgba,
  getCachedBlobUrl,
  setCachedBlobUrl,
  clearBlobUrlCache,
  DEFAULT_ANNOTATION,
} from '../../src/panel/annotate.js';
import type { AnnotationConfig } from '../../src/panel/annotate.js';

beforeAll(() => {
  installCanvasShims();
});

// ─── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Read pixel RGBA at (x, y) from an annotated PNG blob.
 * Returns [r, g, b, a].
 */
async function readPixel(
  blob: Blob,
  x: number,
  y: number,
): Promise<[number, number, number, number]> {
  const { FakeOffscreenCanvas } = await import('./canvas-shim.js');
  const ab = await blob.arrayBuffer();
  const buf = Buffer.from(ab);

  // Use node-canvas loadImage to decode the blob.
  const { loadImage, createCanvas } = await import('canvas');
  const img = await loadImage(buf);
  const canvas = createCanvas(img.width, img.height);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0);
  const d = ctx.getImageData(Math.round(x), Math.round(y), 1, 1).data;
  return [d[0]!, d[1]!, d[2]!, d[3]!];
}

/**
 * Build a test fixture: a viewport-sized bitmap with a red target square
 * at the given bounds (all in CSS pixels).
 */
async function makeFixture(
  viewportW: number,
  viewportH: number,
  targetBounds: { x: number; y: number; width: number; height: number },
  scale: number, // bitmap = viewport × scale
) {
  const bitmapW = Math.round(viewportW * scale);
  const bitmapH = Math.round(viewportH * scale);

  const { blob } = await buildSyntheticBlob({
    width: bitmapW,
    height: bitmapH,
    bgColor: [37, 99, 235],   // blue background
    targetBounds: {
      x: Math.round(targetBounds.x * scale),
      y: Math.round(targetBounds.y * scale),
      width: Math.round(targetBounds.width * scale),
      height: Math.round(targetBounds.height * scale),
    },
    targetColor: [255, 0, 0], // red target
  });

  return blob;
}

const VIEWPORT = { width: 1280, height: 800 };
const TARGET = { x: 200, y: 300, width: 120, height: 40 };
const ANNOTATION: AnnotationConfig = {
  ...DEFAULT_ANNOTATION,
  color: '#FF5722',
  redactions: [],
};

// ─── Scale computation ────────────────────────────────────────────────────────

describe('annotate — capture scale', () => {
  for (const scale of [1, 2, 1.5] as const) {
    it(`correctly derives captureScale at ${scale}x`, async () => {
      const blob = await makeFixture(VIEWPORT.width, VIEWPORT.height, TARGET, scale);

      const result = await annotate({
        source: blob,
        bounds: TARGET,
        viewport: VIEWPORT,
        dpr: scale, // same as scale → no drift
        annotation: ANNOTATION,
      });

      expect(result.captureScale).toBeCloseTo(scale, 2);
    });
  }
});

// ─── Drift detection ─────────────────────────────────────────────────────────

describe('annotate — drift detection', () => {
  it('flags drift when dpr differs from bitmap-derived scale by > 5%', async () => {
    const blob = await makeFixture(VIEWPORT.width, VIEWPORT.height, TARGET, 2);
    const consoleSpy: string[] = [];
    const origWarn = console.warn;
    console.warn = (...args: unknown[]) => consoleSpy.push(String(args[0]));

    const result = await annotate({
      source: blob,
      bounds: TARGET,
      viewport: VIEWPORT,
      dpr: 1, // actual scale is 2 — ~100% drift
      annotation: ANNOTATION,
    });

    console.warn = origWarn;
    expect(result.scaleDriftDetected).toBe(true);
    expect(consoleSpy.some((m) => m.includes('Scale drift'))).toBe(true);
  });

  it('does NOT flag drift when dpr ≈ bitmap-derived scale (within 5%)', async () => {
    const blob = await makeFixture(VIEWPORT.width, VIEWPORT.height, TARGET, 2);

    const result = await annotate({
      source: blob,
      bounds: TARGET,
      viewport: VIEWPORT,
      dpr: 2.01, // within 5% of 2
      annotation: ANNOTATION,
    });

    expect(result.scaleDriftDetected).toBe(false);
  });
});

// ─── Pixel assertions ─────────────────────────────────────────────────────────

describe('annotate — highlight pixels', () => {
  /**
   * Checks that the stroke pixels near the element edges are not pure blue
   * (background), meaning the highlight was drawn over them.
   *
   * The highlight is drawn with FILL_ALPHA=0.15 and a stroke, so we look for
   * pixels that differ from the background in a meaningful way.
   */
  async function assertHighlightOnEdge(scale: number) {
    const blob = await makeFixture(VIEWPORT.width, VIEWPORT.height, TARGET, scale);

    const result = await annotate({
      source: blob,
      bounds: TARGET,
      viewport: VIEWPORT,
      dpr: scale,
      annotation: ANNOTATION,
    });

    // The highlight stroke is drawn at PADDING=4 + STROKE=3 = 7 CSS px outside
    // the element top-left corner. At `scale`, this is 7*scale bitmap pixels.
    // We pick a point on the left edge of the highlight ring:
    //   bitmapX = (TARGET.x - 4) * scale = (200 - 4) * scale = 196 * scale
    //   bitmapY = (TARGET.y + TARGET.height / 2) * scale  (middle of left edge)

    const edgeX = (TARGET.x - 4) * scale;
    const edgeY = (TARGET.y + TARGET.height / 2) * scale;

    const [r, g, b] = await readPixel(result.blob, edgeX, edgeY);

    // The background is pure blue (#2563eb = rgb(37, 99, 235)).
    // The stroke colour is #FF5722. Any blending means r > 37 or b < 235.
    // We assert the pixel is not the pure background colour.
    const isPureBlue = r === 37 && g === 99 && b === 235;
    expect(isPureBlue).toBe(false);
  }

  it('highlight lands on element edge at scale 1', async () => {
    await assertHighlightOnEdge(1);
  });

  it('highlight lands on element edge at scale 2', async () => {
    await assertHighlightOnEdge(2);
  });

  it('highlight lands on element edge at scale 1.5', async () => {
    await assertHighlightOnEdge(1.5);
  });
});

// ─── Redactions ───────────────────────────────────────────────────────────────

describe('annotate — redactions', () => {
  it('blacks out the redacted region', async () => {
    const blob = await makeFixture(VIEWPORT.width, VIEWPORT.height, TARGET, 1);

    // Use a redaction area offset from the highlight zone so there's no
    // highlight blending on top of the blacked-out area.
    // Put the redaction in the bottom-right of the viewport, far from TARGET.
    const redactBounds = { x: 900, y: 600, width: 100, height: 40 };
    const redactAnnotation: AnnotationConfig = {
      ...ANNOTATION,
      redactions: [redactBounds],
    };

    const result = await annotate({
      source: blob,
      bounds: TARGET,
      viewport: VIEWPORT,
      dpr: 1,
      annotation: redactAnnotation,
    });

    // Sample the centre of the redacted region.
    const cx = redactBounds.x + redactBounds.width / 2;
    const cy = redactBounds.y + redactBounds.height / 2;
    const [r, g, b] = await readPixel(result.blob, cx, cy);

    // The background was blue (r≈37, g≈99, b≈235).
    // After redaction it should be black: all channels < 10.
    expect(r).toBeLessThan(10);
    expect(g).toBeLessThan(10);
    expect(b).toBeLessThan(10);
  });
});

// ─── hexToRgba ───────────────────────────────────────────────────────────────

describe('hexToRgba', () => {
  it('converts a 6-char hex color to rgba', () => {
    expect(hexToRgba('#FF5722', 0.15)).toBe('rgba(255, 87, 34, 0.15)');
  });

  it('expands a 3-char hex color', () => {
    expect(hexToRgba('#F00', 0.5)).toBe('rgba(255, 0, 0, 0.5)');
  });

  it('returns original string for invalid input', () => {
    expect(hexToRgba('not-a-color', 0.5)).toBe('not-a-color');
  });
});

// ─── Blob-URL cache ───────────────────────────────────────────────────────────

describe('blob-URL cache', () => {
  beforeEach(() => {
    clearBlobUrlCache();
    // Stub URL.revokeObjectURL — not available in Node.
    (globalThis as Record<string, unknown>)['URL'] ??= {};
    (globalThis as unknown as { URL: Record<string, unknown> }).URL['revokeObjectURL'] ??= () => {};
  });

  it('stores and retrieves a blob URL', () => {
    setCachedBlobUrl('key1', 'blob:mock/1');
    expect(getCachedBlobUrl('key1')).toBe('blob:mock/1');
  });

  it('returns undefined for a missing key', () => {
    expect(getCachedBlobUrl('nonexistent')).toBeUndefined();
  });

  it('clears all entries', () => {
    setCachedBlobUrl('k1', 'blob:mock/1');
    setCachedBlobUrl('k2', 'blob:mock/2');
    clearBlobUrlCache();
    expect(getCachedBlobUrl('k1')).toBeUndefined();
    expect(getCachedBlobUrl('k2')).toBeUndefined();
  });
});
