/**
 * Screenshot annotation renderer.
 *
 * Draws a highlight ring over the target element's bounding box on a raw
 * screenshot blob. Works in both the service worker (OffscreenCanvas) and
 * the side panel (regular Canvas).
 *
 * Design decisions:
 *  - Scale is derived from the bitmap dimensions: `scale = bitmap.width / viewport.width`.
 *    This absorbs Retina DPR, fractional page zoom, and any browser-side
 *    capture downscaling in one number, rather than relying on `dpr` alone.
 *  - The raw screenshot is stored; annotation is applied lazily at render/export
 *    time. This lets highlight position, size and colour be edited after recording.
 *  - Results are cached by a stable key (imageKey + annotation hash) so the
 *    side panel list can scroll without re-annotating on every frame.
 */

import type { Bounds } from '../messages.js';
import type { ScreenshotFraming } from '../settings.js';

// ─── Types ────────────────────────────────────────────────────────────────────

export type HighlightShape = 'rounded-rect' | 'circle';

export interface AnnotationConfig {
  shape: HighlightShape;
  /** Stroke + fill colour as a CSS colour string (default: '#C6F653'). */
  color: string;
  /** Optional framing mode. Missing on legacy records means full viewport. */
  framing?: ScreenshotFraming;
  /** Regions to black out before the highlight is drawn (e.g. passwords). */
  redactions: Bounds[];
}

export interface AnnotateOptions {
  /** Raw screenshot as a PNG Blob or data URL. */
  source: Blob | string;
  /** Bounding box in CSS pixels, relative to the top-level viewport. */
  bounds: Bounds;
  /** Top-level viewport dimensions at capture time. */
  viewport: { width: number; height: number };
  /** window.devicePixelRatio — kept for cross-check logging only. */
  dpr: number;
  annotation: AnnotationConfig;
}

export interface AnnotateResult {
  /** Annotated image as a PNG Blob. */
  blob: Blob;
  /** The scale factor used: bitmap.width / viewport.width. */
  captureScale: number;
  /** True when the bitmap-derived scale and dpr-derived scale differ by > 5%. */
  scaleDriftDetected: boolean;
}

// ─── Defaults ─────────────────────────────────────────────────────────────────

export const DEFAULT_ANNOTATION: AnnotationConfig = {
  shape: 'rounded-rect',
  color: '#C6F653',
  framing: 'viewport',
  redactions: [],
};

// ─── Padding / stroke constants ───────────────────────────────────────────────

/** Extra padding around the element bounds (in CSS pixels, scaled internally). */
const PADDING_CSS_PX = 4;
/** Stroke width (in CSS pixels, scaled internally). */
const STROKE_WIDTH_CSS_PX = 3;
/** Corner radius for rounded-rect (in CSS pixels, scaled internally). */
const CORNER_RADIUS_CSS_PX = 8;
/** Fill opacity for the highlight interior. */
const FILL_ALPHA = 0.15;
/** Scale drift warning threshold (5%). */
const DRIFT_THRESHOLD = 0.05;
/** Breathing room around a focused target, in top-level CSS pixels. */
const TARGET_CROP_PADDING_CSS_PX = 40;
/** Keep enough surrounding page context for small controls to remain understandable. */
const TARGET_CROP_MIN_WIDTH_CSS_PX = 320;
const TARGET_CROP_MIN_HEIGHT_CSS_PX = 180;

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Annotate a raw screenshot with a highlight ring over the target element.
 *
 * @throws if the source cannot be decoded as an image.
 */
export async function annotate(options: AnnotateOptions): Promise<AnnotateResult> {
  const { source, bounds, viewport, dpr, annotation } = options;

  // 1. Decode the source image into a bitmap.
  const bitmap = await decodeToBitmap(source);

  // 2. Derive independent bitmap scales. Width remains the public captureScale
  //    for compatibility; scaleY keeps crops aligned if Chrome downscales one
  //    axis by a slightly different rounded amount.
  const viewportWidth =
    Number.isFinite(viewport.width) && viewport.width > 0
      ? viewport.width
      : bitmap.width;
  const viewportHeight =
    Number.isFinite(viewport.height) && viewport.height > 0
      ? viewport.height
      : bitmap.height;
  const sourceScaleX = bitmap.width / viewportWidth;
  const sourceScaleY = bitmap.height / viewportHeight;
  const captureScale = sourceScaleX;

  // 3. Cross-check against DPR and log drift.
  const scaleDriftDetected =
    Math.abs(captureScale - dpr) / Math.max(dpr, 0.001) > DRIFT_THRESHOLD;
  if (scaleDriftDetected) {
    console.warn(
      `[annotate] Scale drift detected: bitmap-derived=${captureScale.toFixed(3)}, dpr=${dpr}`,
    );
  }

  // Focused framing is deliberately lazy and non-destructive: the full raw
  // screenshot remains stored, while thumbnails and exports share this crop.
  const normalizedViewport = { width: viewportWidth, height: viewportHeight };
  const visibleTarget = getVisibleTarget(bounds, normalizedViewport);
  const crop =
    annotation.framing === 'target' && visibleTarget
      ? buildTargetCrop(visibleTarget, normalizedViewport)
      : null;

  const outputWidth = crop
    ? Math.max(1, Math.round(crop.width * sourceScaleX))
    : bitmap.width;
  const outputHeight = crop
    ? Math.max(1, Math.round(crop.height * sourceScaleY))
    : bitmap.height;

  // 4. Set up the output canvas and draw either the complete viewport or the
  //    focused source rectangle into it.
  const canvas = new OffscreenCanvas(outputWidth, outputHeight);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('[annotate] Could not get 2d context from OffscreenCanvas');

  if (crop) {
    ctx.drawImage(
      bitmap,
      crop.x * sourceScaleX,
      crop.y * sourceScaleY,
      crop.width * sourceScaleX,
      crop.height * sourceScaleY,
      0,
      0,
      outputWidth,
      outputHeight,
    );
  } else {
    ctx.drawImage(bitmap, 0, 0);
  }
  bitmap.close(); // free GPU memory

  const transform: RenderTransform = {
    originX: crop?.x ?? 0,
    originY: crop?.y ?? 0,
    scaleX: crop ? outputWidth / crop.width : sourceScaleX,
    scaleY: crop ? outputHeight / crop.height : sourceScaleY,
  };

  // 5. Apply redactions before the highlight so they're always covered.
  for (const r of annotation.redactions ?? []) {
    if (!hasPositiveFiniteArea(r)) continue;
    ctx.fillStyle = '#000000';
    ctx.fillRect(
      (r.x - transform.originX) * transform.scaleX,
      (r.y - transform.originY) * transform.scaleY,
      r.width * transform.scaleX,
      r.height * transform.scaleY,
    );
  }

  // 6. A zero/offscreen target represents navigation or unavailable geometry;
  //    it must not create a misleading dot in the corner.
  if (visibleTarget) {
    drawHighlight(ctx, bounds, transform, annotation);
  }

  // 7. Convert to Blob.
  const blob = await canvas.convertToBlob({ type: 'image/png' });

  return { blob, captureScale, scaleDriftDetected };
}

interface RenderTransform {
  originX: number;
  originY: number;
  scaleX: number;
  scaleY: number;
}

function hasPositiveFiniteArea(bounds: Bounds): boolean {
  return (
    Number.isFinite(bounds.x) &&
    Number.isFinite(bounds.y) &&
    Number.isFinite(bounds.width) &&
    Number.isFinite(bounds.height) &&
    bounds.width > 0 &&
    bounds.height > 0
  );
}

/** Return the visible portion of a target, or null when it cannot be framed. */
function getVisibleTarget(
  bounds: Bounds,
  viewport: { width: number; height: number },
): Bounds | null {
  if (!hasPositiveFiniteArea(bounds)) return null;

  const left = Math.max(0, bounds.x);
  const top = Math.max(0, bounds.y);
  const right = Math.min(viewport.width, bounds.x + bounds.width);
  const bottom = Math.min(viewport.height, bounds.y + bounds.height);
  if (right <= left || bottom <= top) return null;

  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** Build a padded, edge-clamped crop while retaining useful local context. */
function buildTargetCrop(
  target: Bounds,
  viewport: { width: number; height: number },
): Bounds {
  const minWidth = Math.min(TARGET_CROP_MIN_WIDTH_CSS_PX, viewport.width);
  const minHeight = Math.min(TARGET_CROP_MIN_HEIGHT_CSS_PX, viewport.height);
  const width = Math.min(
    viewport.width,
    Math.max(minWidth, target.width + TARGET_CROP_PADDING_CSS_PX * 2),
  );
  const height = Math.min(
    viewport.height,
    Math.max(minHeight, target.height + TARGET_CROP_PADDING_CSS_PX * 2),
  );
  const centerX = target.x + target.width / 2;
  const centerY = target.y + target.height / 2;

  return {
    x: clamp(centerX - width / 2, 0, viewport.width - width),
    y: clamp(centerY - height / 2, 0, viewport.height - height),
    width,
    height,
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

// ─── Highlight drawing ────────────────────────────────────────────────────────

function drawHighlight(
  ctx: OffscreenCanvasRenderingContext2D,
  bounds: Bounds,
  transform: RenderTransform,
  annotation: AnnotationConfig,
): void {
  const padX = PADDING_CSS_PX * transform.scaleX;
  const padY = PADDING_CSS_PX * transform.scaleY;
  const uniformScale = Math.min(transform.scaleX, transform.scaleY);
  const stroke = STROKE_WIDTH_CSS_PX * uniformScale;
  const radius = CORNER_RADIUS_CSS_PX * uniformScale;

  // Convert top-level CSS-px bounds into output-canvas pixels.
  const bx = (bounds.x - transform.originX) * transform.scaleX - padX;
  const by = (bounds.y - transform.originY) * transform.scaleY - padY;
  const bw = bounds.width * transform.scaleX + padX * 2;
  const bh = bounds.height * transform.scaleY + padY * 2;

  // Parse the hex/rgb color and build fill with alpha.
  const fillColor = hexToRgba(annotation.color, FILL_ALPHA);

  ctx.save();
  ctx.lineWidth = stroke;
  ctx.strokeStyle = annotation.color;
  ctx.fillStyle = fillColor;

  if (annotation.shape === 'circle') {
    const cx = bx + bw / 2;
    const cy = by + bh / 2;
    const r = Math.max(bw, bh) / 2;
    ctx.beginPath();
    ctx.ellipse(cx, cy, r, r, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  } else {
    // Default: rounded-rect
    roundedRect(ctx, bx, by, bw, bh, radius);
    ctx.fill();
    ctx.stroke();
  }

  ctx.restore();
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Decode a Blob or data URL into an ImageBitmap.
 * Works in both SW (createImageBitmap) and browser (same API).
 */
async function decodeToBitmap(source: Blob | string): Promise<ImageBitmap> {
  if (typeof source === 'string') {
    // Data URL → Blob → ImageBitmap
    const res = await fetch(source);
    const blob = await res.blob();
    return createImageBitmap(blob);
  }
  return createImageBitmap(source);
}

/**
 * Draw a rounded rectangle path (without fill/stroke — caller does that).
 * Polyfills ctx.roundRect for environments that don't have it (SW on older Chrome).
 */
function roundedRect(
  ctx: OffscreenCanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  if (typeof ctx.roundRect === 'function') {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
    return;
  }
  // Manual polyfill.
  const minR = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + minR, y);
  ctx.lineTo(x + w - minR, y);
  ctx.arcTo(x + w, y, x + w, y + minR, minR);
  ctx.lineTo(x + w, y + h - minR);
  ctx.arcTo(x + w, y + h, x + w - minR, y + h, minR);
  ctx.lineTo(x + minR, y + h);
  ctx.arcTo(x, y + h, x, y + h - minR, minR);
  ctx.lineTo(x, y + minR);
  ctx.arcTo(x, y, x + minR, y, minR);
  ctx.closePath();
}

/**
 * Convert a hex colour (#RRGGBB or #RGB) to rgba(..., alpha).
 * Falls back to the original colour string if parsing fails.
 */
export function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  const expanded =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean;
  const r = parseInt(expanded.slice(0, 2), 16);
  const g = parseInt(expanded.slice(2, 4), 16);
  const b = parseInt(expanded.slice(4, 6), 16);
  if (isNaN(r) || isNaN(g) || isNaN(b)) return hex;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

// ─── Blob-URL cache ───────────────────────────────────────────────────────────

/**
 * Simple LRU-ish cache for annotated blob URLs.
 * Used by the side panel list to avoid re-annotating on scroll.
 * Key: `${imageKey}::${JSON.stringify(annotation)}`.
 */
const blobUrlCache = new Map<string, string>();
const CACHE_MAX = 200;

export function getCachedBlobUrl(key: string): string | undefined {
  return blobUrlCache.get(key);
}

export function setCachedBlobUrl(key: string, url: string): void {
  if (blobUrlCache.size >= CACHE_MAX) {
    // Evict the oldest entry (insertion-order in Map).
    const firstKey = blobUrlCache.keys().next().value;
    if (firstKey !== undefined) {
      const oldUrl = blobUrlCache.get(firstKey);
      if (oldUrl) URL.revokeObjectURL(oldUrl);
      blobUrlCache.delete(firstKey);
    }
  }
  blobUrlCache.set(key, url);
}

export function clearBlobUrlCache(): void {
  for (const url of blobUrlCache.values()) {
    URL.revokeObjectURL(url);
  }
  blobUrlCache.clear();
}
