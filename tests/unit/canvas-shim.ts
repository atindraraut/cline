/**
 * OffscreenCanvas and ImageBitmap shims backed by the `canvas` npm package.
 *
 * Installed onto globalThis so tests that import annotate.ts get a working
 * canvas environment without a real browser.
 *
 * Only the subset of the OffscreenCanvas / ImageBitmap APIs used by
 * annotate.ts is implemented. Missing methods throw clearly.
 */

import { createCanvas, loadImage, type Canvas } from 'canvas';

// ─── ImageBitmap shim ─────────────────────────────────────────────────────────

class FakeImageBitmap {
  readonly width: number;
  readonly height: number;
  readonly _canvas: Canvas;

  constructor(canvas: Canvas) {
    this._canvas = canvas;
    this.width = canvas.width;
    this.height = canvas.height;
  }

  close(): void {
    // no-op
  }
}

// ─── OffscreenCanvas shim ─────────────────────────────────────────────────────

class FakeOffscreenCanvas {
  readonly width: number;
  readonly height: number;
  private _canvas: Canvas;

  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
    this._canvas = createCanvas(width, height);
  }

  getContext(type: string) {
    if (type !== '2d') throw new Error(`FakeOffscreenCanvas: unsupported context type '${type}'`);
    const ctx = this._canvas.getContext('2d');

    // We need to patch drawImage (to accept FakeImageBitmap) without breaking
    // native method binding. The simplest correct approach: return the real ctx
    // but monkey-patch just the methods we need to change.

    // Save original drawImage.
    const origDrawImage = ctx.drawImage.bind(ctx) as typeof ctx.drawImage;

    // Patch drawImage to unwrap FakeImageBitmap.
    (ctx as unknown as Record<string, unknown>)['drawImage'] = (
      source: unknown,
      ...args: unknown[]
    ) => {
      const actualSource =
        source instanceof FakeImageBitmap ? source._canvas : source;
      // @ts-expect-error — dynamic args
      return origDrawImage(actualSource, ...args);
    };

    // Ensure roundRect is undefined when node-canvas doesn't support it
    // so annotate.ts's polyfill activates.
    if (typeof (ctx as unknown as Record<string, unknown>)['roundRect'] !== 'function') {
      (ctx as unknown as Record<string, unknown>)['roundRect'] = undefined;
    }

    return ctx as unknown as OffscreenCanvasRenderingContext2D;
  }

  async convertToBlob(_opts?: { type?: string }): Promise<Blob> {
    return new Promise((resolve) => {
      const chunks: Buffer[] = [];
      const stream = this._canvas.createPNGStream();
      stream.on('data', (chunk: Buffer) => chunks.push(chunk));
      stream.on('end', () => {
        const buf = Buffer.concat(chunks);
        // Node Buffer → ArrayBuffer → Blob
        const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
        resolve(new Blob([ab], { type: 'image/png' }));
      });
    });
  }

  /** Test helper: read a pixel at (x, y). Returns [r, g, b, a]. */
  getPixel(x: number, y: number): [number, number, number, number] {
    const ctx = this._canvas.getContext('2d');
    const d = ctx.getImageData(Math.round(x), Math.round(y), 1, 1).data;
    return [d[0]!, d[1]!, d[2]!, d[3]!];
  }

  get _nodeCanvas(): Canvas {
    return this._canvas;
  }
}

// ─── createImageBitmap shim ───────────────────────────────────────────────────

async function fakeCreateImageBitmap(source: Blob | ImageBitmap): Promise<ImageBitmap> {
  if (source instanceof FakeImageBitmap) {
    return source as unknown as ImageBitmap;
  }

  if (source instanceof Blob) {
    const arrayBuffer = await source.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    const img = await loadImage(buffer);
    const canvas = createCanvas(img.width, img.height);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0);
    return new FakeImageBitmap(canvas) as unknown as ImageBitmap;
  }

  throw new Error('fakeCreateImageBitmap: unsupported source type');
}

// ─── Synthetic PNG builder ────────────────────────────────────────────────────

/**
 * Create a synthetic PNG blob: solid fill with a contrasting 1×1 target pixel
 * at the centre of the given bounds.
 *
 * Used by tests to assert that the highlight ring lands on the right pixels.
 */
export function makeSyntheticBitmap(options: {
  width: number;
  height: number;
  bgColor?: [number, number, number];
  targetBounds?: { x: number; y: number; width: number; height: number };
  targetColor?: [number, number, number];
}): { canvas: FakeOffscreenCanvas; blob: Blob } {
  const {
    width,
    height,
    bgColor = [37, 99, 235],    // #2563eb blue
    targetBounds,
    targetColor = [255, 0, 0],  // red
  } = options;

  const oc = new FakeOffscreenCanvas(width, height);
  const ctx = oc._nodeCanvas.getContext('2d');

  // Fill background.
  ctx.fillStyle = `rgb(${bgColor[0]}, ${bgColor[1]}, ${bgColor[2]})`;
  ctx.fillRect(0, 0, width, height);

  // Draw target area in contrasting color.
  if (targetBounds) {
    ctx.fillStyle = `rgb(${targetColor[0]}, ${targetColor[1]}, ${targetColor[2]})`;
    ctx.fillRect(
      targetBounds.x,
      targetBounds.y,
      targetBounds.width,
      targetBounds.height,
    );
  }

  const chunks: Buffer[] = [];
  // Synchronous PNG encoding via node-canvas stream — convert to blob via
  // an intermediate Buffer. We use a sync approach for test setup simplicity.
  const stream = oc._nodeCanvas.createPNGStream({ compressionLevel: 0 });
  // We can't do sync stream reading, so return a factory instead.
  // Callers call blobPromise() to get the blob.
  let blobResolve: (b: Blob) => void;
  const blobPromise = new Promise<Blob>((res) => {
    blobResolve = res;
    stream.on('data', (chunk: Buffer) => chunks.push(chunk));
    stream.on('end', () => {
      const buf = Buffer.concat(chunks);
      const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
      blobResolve(new Blob([ab], { type: 'image/png' }));
    });
  });

  // Return a synchronous placeholder — tests must await blobPromise via
  // the canvas helper below.
  return {
    canvas: oc,
    blob: null as unknown as Blob, // replaced by helper
    // @ts-expect-error — internal test field
    _blobPromise: blobPromise,
  };
}

/**
 * Build a synthetic PNG Blob asynchronously.
 */
export async function buildSyntheticBlob(options: Parameters<typeof makeSyntheticBitmap>[0]): Promise<{ blob: Blob; canvas: FakeOffscreenCanvas }> {
  const result = makeSyntheticBitmap(options);
  // @ts-expect-error
  const blob = await result._blobPromise;
  return { blob, canvas: result.canvas };
}

// ─── Install on globalThis ────────────────────────────────────────────────────

export function installCanvasShims(): void {
  (globalThis as Record<string, unknown>)['OffscreenCanvas'] = FakeOffscreenCanvas;
  (globalThis as Record<string, unknown>)['createImageBitmap'] = fakeCreateImageBitmap;

  // fetch needs to work for data URLs (annotate.ts converts data URL → Blob).
  if (typeof globalThis.fetch === 'undefined') {
    (globalThis as Record<string, unknown>)['fetch'] = async (input: string) => {
      // Only handle data URLs used in annotate.ts.
      const match = /^data:([^;]+);base64,(.+)$/.exec(input);
      if (!match) throw new Error(`canvas-shim fetch: unsupported URL: ${input}`);
      const mimeType = match[1]!;
      const base64 = match[2]!;
      const buf = Buffer.from(base64, 'base64');
      const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
      const blob = new Blob([ab], { type: mimeType });
      return {
        ok: true,
        blob: () => Promise.resolve(blob),
      } as unknown as Response;
    };
  }
}

/** Export FakeOffscreenCanvas so tests can call getPixel on the result. */
export { FakeOffscreenCanvas };
