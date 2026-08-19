// @vitest-environment jsdom
/**
 * Task 12 — cross-origin iframe coordinate translation.
 *
 * The pure geometry and message-validation logic is tested here; the real
 * cross-origin postMessage round trip is covered by tests/e2e/iframe.spec.ts,
 * because jsdom cannot host genuinely cross-origin frames.
 *
 * The security-relevant assertions:
 *  - a request from a window that is NOT our child is never answered
 *  - a reply carrying the wrong nonce is ignored
 *  - a malformed reply is ignored
 */

import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import {
  isOffsetRequest,
  isOffsetResult,
  findFrameElementFor,
  contentBoxOffset,
  composeOffset,
  translateBounds,
  requestFrameOffset,
  installFrameOffsetResponder,
  TOP_FRAME_OFFSET,
  OFFSET_TIMEOUT_MS,
  type FrameOffset,
} from '../../src/content/frame-offset.js';

const KEY = '__actionRecorderFrameOffset';

// ─── Message guards ───────────────────────────────────────────────────────────

describe('isOffsetRequest', () => {
  it('accepts a well-formed request', () => {
    expect(isOffsetRequest({ [KEY]: 'REQUEST_OFFSET', nonce: 'abc' })).toBe(true);
  });

  it('rejects a request with no nonce', () => {
    expect(isOffsetRequest({ [KEY]: 'REQUEST_OFFSET' })).toBe(false);
  });

  it('rejects a non-numeric nonce', () => {
    expect(isOffsetRequest({ [KEY]: 'REQUEST_OFFSET', nonce: 42 })).toBe(false);
  });

  it('rejects unrelated page messages', () => {
    expect(isOffsetRequest({ type: 'SOMETHING_ELSE' })).toBe(false);
    expect(isOffsetRequest('a string')).toBe(false);
    expect(isOffsetRequest(null)).toBe(false);
    expect(isOffsetRequest(undefined)).toBe(false);
    expect(isOffsetRequest(123)).toBe(false);
  });

  it('rejects a message with the right key but wrong verb', () => {
    expect(isOffsetRequest({ [KEY]: 'OFFSET_RESULT', nonce: 'x' })).toBe(false);
  });
});

describe('isOffsetResult', () => {
  const valid = { [KEY]: 'OFFSET_RESULT', nonce: 'n1', x: 10, y: 20 };

  it('accepts a well-formed result', () => {
    expect(isOffsetResult(valid)).toBe(true);
  });

  it('rejects non-numeric coordinates', () => {
    expect(isOffsetResult({ ...valid, x: '10' })).toBe(false);
    expect(isOffsetResult({ ...valid, y: null })).toBe(false);
  });

  it('rejects NaN and Infinity coordinates', () => {
    expect(isOffsetResult({ ...valid, x: NaN })).toBe(false);
    expect(isOffsetResult({ ...valid, y: Infinity })).toBe(false);
  });

  it('rejects a missing nonce', () => {
    const { nonce, ...rest } = valid;
    void nonce;
    expect(isOffsetResult(rest)).toBe(false);
  });

  it('rejects unrelated messages', () => {
    expect(isOffsetResult({ x: 1, y: 2 })).toBe(false);
    expect(isOffsetResult(null)).toBe(false);
  });
});

// ─── findFrameElementFor ──────────────────────────────────────────────────────

describe('findFrameElementFor', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => container.remove());

  it('finds the iframe whose contentWindow matches the source', () => {
    container.innerHTML = '<iframe id="a"></iframe><iframe id="b"></iframe>';
    const [a, b] = Array.from(container.querySelectorAll('iframe'));
    const fakeWinA = {} as Window;
    const fakeWinB = {} as Window;
    Object.defineProperty(a, 'contentWindow', { value: fakeWinA });
    Object.defineProperty(b, 'contentWindow', { value: fakeWinB });

    expect(findFrameElementFor(fakeWinB, document)).toBe(b);
    expect(findFrameElementFor(fakeWinA, document)).toBe(a);
  });

  it('returns null for a window that is not one of our frames', () => {
    container.innerHTML = '<iframe id="a"></iframe>';
    const a = container.querySelector('iframe')!;
    Object.defineProperty(a, 'contentWindow', { value: {} as Window });

    // This is the security check: a stranger gets no answer.
    expect(findFrameElementFor({} as Window, document)).toBeNull();
  });

  it('returns null when the document has no frames', () => {
    expect(findFrameElementFor({} as Window, document)).toBeNull();
  });

  it('also matches legacy <frame> elements', () => {
    // innerHTML drops <frame> outside a <frameset>, so build it directly.
    const f = document.createElement('frame');
    container.appendChild(f);
    const w = {} as Window;
    Object.defineProperty(f, 'contentWindow', { value: w });
    expect(findFrameElementFor(w, document)).toBe(f);
  });
});

// ─── contentBoxOffset ─────────────────────────────────────────────────────────

describe('contentBoxOffset', () => {
  /** Build a fake element with a controllable bounding rect. */
  function frameAt(left: number, top: number): Element {
    const el = document.createElement('iframe');
    el.getBoundingClientRect = () =>
      ({ left, top, width: 300, height: 150, right: left + 300, bottom: top + 150, x: left, y: top, toJSON: () => ({}) }) as DOMRect;
    return el;
  }

  const noChrome = () => ({
    borderLeftWidth: '0px',
    borderTopWidth: '0px',
    paddingLeft: '0px',
    paddingTop: '0px',
  });

  it('returns the border-box position when there is no border or padding', () => {
    expect(contentBoxOffset(frameAt(100, 200), noChrome)).toEqual({ x: 100, y: 200 });
  });

  it('adds the border width — the child viewport starts inside the border', () => {
    const offset = contentBoxOffset(frameAt(100, 200), () => ({
      borderLeftWidth: '4px',
      borderTopWidth: '6px',
      paddingLeft: '0px',
      paddingTop: '0px',
    }));
    expect(offset).toEqual({ x: 104, y: 206 });
  });

  it('adds padding as well as border', () => {
    const offset = contentBoxOffset(frameAt(10, 20), () => ({
      borderLeftWidth: '2px',
      borderTopWidth: '2px',
      paddingLeft: '5px',
      paddingTop: '8px',
    }));
    expect(offset).toEqual({ x: 17, y: 30 });
  });

  it('treats unparseable style values as zero', () => {
    const offset = contentBoxOffset(frameAt(50, 60), () => ({
      borderLeftWidth: 'thin',
      borderTopWidth: '',
      paddingLeft: 'auto',
      paddingTop: 'inherit',
    }));
    expect(offset).toEqual({ x: 50, y: 60 });
  });

  it('handles fractional pixel values', () => {
    const offset = contentBoxOffset(frameAt(10.5, 20.25), () => ({
      borderLeftWidth: '0.5px',
      borderTopWidth: '0.75px',
      paddingLeft: '0px',
      paddingTop: '0px',
    }));
    expect(offset.x).toBeCloseTo(11, 5);
    expect(offset.y).toBeCloseTo(21, 5);
  });
});

// ─── composeOffset ────────────────────────────────────────────────────────────

describe('composeOffset', () => {
  const parent: FrameOffset = {
    x: 100,
    y: 50,
    depth: 1,
    exact: true,
    topViewport: { width: 1280, height: 800 },
  };

  it('sums coordinates', () => {
    const out = composeOffset(parent, { x: 20, y: 30 });
    expect(out.x).toBe(120);
    expect(out.y).toBe(80);
  });

  it('increments depth', () => {
    expect(composeOffset(parent, { x: 0, y: 0 }).depth).toBe(2);
  });

  it('propagates the top viewport unchanged', () => {
    expect(composeOffset(parent, { x: 0, y: 0 }).topViewport).toEqual({
      width: 1280,
      height: 800,
    });
  });

  it('stays inexact once any ancestor was inexact', () => {
    const inexactParent = { ...parent, exact: false };
    expect(composeOffset(inexactParent, { x: 1, y: 1 }).exact).toBe(false);
  });

  it('composes correctly across three levels of nesting', () => {
    // top → frameA at (100,50) → frameB at (20,30) → element at (5,5)
    const a = composeOffset(TOP_FRAME_OFFSET, { x: 100, y: 50 });
    const b = composeOffset(a, { x: 20, y: 30 });
    expect(b).toMatchObject({ x: 120, y: 80, depth: 2 });

    const bounds = translateBounds({ x: 5, y: 5, width: 10, height: 10 }, b);
    expect(bounds).toEqual({ x: 125, y: 85, width: 10, height: 10 });
  });
});

// ─── translateBounds ──────────────────────────────────────────────────────────

describe('translateBounds', () => {
  it('shifts x and y but never resizes', () => {
    const out = translateBounds(
      { x: 10, y: 20, width: 100, height: 40 },
      { x: 200, y: 300, depth: 1, exact: true, topViewport: null },
    );
    expect(out).toEqual({ x: 210, y: 320, width: 100, height: 40 });
  });

  it('is identity for the top frame offset', () => {
    const bounds = { x: 10, y: 20, width: 5, height: 6 };
    expect(translateBounds(bounds, TOP_FRAME_OFFSET)).toEqual(bounds);
  });
});

// ─── requestFrameOffset ───────────────────────────────────────────────────────

describe('requestFrameOffset', () => {
  it('resolves immediately with a zero offset in the top frame', async () => {
    const win = {
      innerWidth: 1440,
      innerHeight: 900,
    } as unknown as Window;
    // A top window is its own `top` and its own `parent`.
    Object.defineProperty(win, 'top', { value: win });
    Object.defineProperty(win, 'parent', { value: win });

    const offset = await requestFrameOffset(win);
    expect(offset.x).toBe(0);
    expect(offset.y).toBe(0);
    expect(offset.depth).toBe(0);
    expect(offset.exact).toBe(true);
    // The top frame is the authority on viewport size.
    expect(offset.topViewport).toEqual({ width: 1440, height: 900 });
  });

  it('resolves with an INEXACT zero offset when the parent never replies', async () => {
    vi.useFakeTimers();

    const listeners: Array<(e: MessageEvent) => void> = [];
    const parent = { postMessage: vi.fn() } as unknown as Window;
    const win = {
      innerWidth: 400,
      innerHeight: 300,
      addEventListener: (_t: string, fn: (e: MessageEvent) => void) => listeners.push(fn),
      removeEventListener: vi.fn(),
    } as unknown as Window;
    Object.defineProperty(win, 'top', { value: {} });
    Object.defineProperty(win, 'parent', { value: parent });

    const promise = requestFrameOffset(win, OFFSET_TIMEOUT_MS);
    await vi.advanceTimersByTimeAsync(OFFSET_TIMEOUT_MS + 50);

    const offset = await promise;
    expect(offset).toEqual({ x: 0, y: 0, depth: 1, exact: false, topViewport: null });
    // It did try to ask.
    expect((parent as unknown as { postMessage: ReturnType<typeof vi.fn> }).postMessage)
      .toHaveBeenCalledOnce();

    vi.useRealTimers();
  });

  it('IGNORES a reply carrying the wrong nonce, then times out', async () => {
    vi.useFakeTimers();

    let captured: ((e: MessageEvent) => void) | null = null;
    const parent = { postMessage: vi.fn() } as unknown as Window;
    const win = {
      addEventListener: (_t: string, fn: (e: MessageEvent) => void) => { captured = fn; },
      removeEventListener: vi.fn(),
    } as unknown as Window;
    Object.defineProperty(win, 'top', { value: {} });
    Object.defineProperty(win, 'parent', { value: parent });

    const promise = requestFrameOffset(win, OFFSET_TIMEOUT_MS);

    // Forged reply with a nonce we never issued.
    captured!({
      data: { [KEY]: 'OFFSET_RESULT', nonce: 'attacker-nonce', x: 9999, y: 9999 },
      source: parent,
    } as unknown as MessageEvent);

    await vi.advanceTimersByTimeAsync(OFFSET_TIMEOUT_MS + 50);
    const offset = await promise;

    // The forged coordinates were rejected.
    expect(offset.x).toBe(0);
    expect(offset.y).toBe(0);
    expect(offset.exact).toBe(false);

    vi.useRealTimers();
  });

  it('IGNORES a correctly-nonced reply that came from a window other than our parent', async () => {
    vi.useFakeTimers();

    let captured: ((e: MessageEvent) => void) | null = null;
    let sentNonce = '';
    const parent = {
      postMessage: vi.fn((msg: { nonce: string }) => { sentNonce = msg.nonce; }),
    } as unknown as Window;
    const stranger = {} as Window;
    const win = {
      addEventListener: (_t: string, fn: (e: MessageEvent) => void) => { captured = fn; },
      removeEventListener: vi.fn(),
    } as unknown as Window;
    Object.defineProperty(win, 'top', { value: {} });
    Object.defineProperty(win, 'parent', { value: parent });

    const promise = requestFrameOffset(win, OFFSET_TIMEOUT_MS);

    // Right nonce, wrong sender.
    captured!({
      data: { [KEY]: 'OFFSET_RESULT', nonce: sentNonce, x: 500, y: 500 },
      source: stranger,
    } as unknown as MessageEvent);

    await vi.advanceTimersByTimeAsync(OFFSET_TIMEOUT_MS + 50);
    const offset = await promise;

    expect(offset.x).toBe(0);
    expect(offset.exact).toBe(false);

    vi.useRealTimers();
  });

  it('accepts a valid reply from the real parent', async () => {
    let captured: ((e: MessageEvent) => void) | null = null;
    let sentNonce = '';
    const parent = {
      postMessage: vi.fn((msg: { nonce: string }) => { sentNonce = msg.nonce; }),
    } as unknown as Window;
    const win = {
      addEventListener: (_t: string, fn: (e: MessageEvent) => void) => { captured = fn; },
      removeEventListener: vi.fn(),
    } as unknown as Window;
    Object.defineProperty(win, 'top', { value: {} });
    Object.defineProperty(win, 'parent', { value: parent });

    const promise = requestFrameOffset(win, 5_000);

    captured!({
      data: {
        [KEY]: 'OFFSET_RESULT',
        nonce: sentNonce,
        x: 120,
        y: 80,
        depth: 2,
        exact: true,
        topViewport: { width: 1280, height: 800 },
      },
      source: parent,
    } as unknown as MessageEvent);

    const offset = await promise;
    expect(offset).toEqual({
      x: 120,
      y: 80,
      depth: 2,
      exact: true,
      topViewport: { width: 1280, height: 800 },
    });
  });
});

// ─── installFrameOffsetResponder ──────────────────────────────────────────────

describe('installFrameOffsetResponder', () => {
  it('does not answer a request from a window that is not our child', async () => {
    let captured: ((e: MessageEvent) => void) | null = null;
    const win = {
      document,
      getComputedStyle: () => ({
        borderLeftWidth: '0px',
        borderTopWidth: '0px',
        paddingLeft: '0px',
        paddingTop: '0px',
      }),
      addEventListener: (_t: string, fn: (e: MessageEvent) => void) => { captured = fn; },
      removeEventListener: vi.fn(),
    } as unknown as Window;

    installFrameOffsetResponder(win);

    const stranger = { postMessage: vi.fn() } as unknown as Window;
    captured!({
      data: { [KEY]: 'REQUEST_OFFSET', nonce: 'n' },
      source: stranger,
    } as unknown as MessageEvent);

    await new Promise((r) => setTimeout(r, 10));

    // No reply — the stranger is not one of our frames.
    expect((stranger as unknown as { postMessage: ReturnType<typeof vi.fn> }).postMessage)
      .not.toHaveBeenCalled();
  });

  it('ignores malformed messages entirely', async () => {
    let captured: ((e: MessageEvent) => void) | null = null;
    const win = {
      document,
      addEventListener: (_t: string, fn: (e: MessageEvent) => void) => { captured = fn; },
      removeEventListener: vi.fn(),
    } as unknown as Window;

    installFrameOffsetResponder(win);

    const source = { postMessage: vi.fn() } as unknown as Window;
    for (const bad of [null, 'str', 42, {}, { [KEY]: 'NOPE' }]) {
      captured!({ data: bad, source } as unknown as MessageEvent);
    }
    await new Promise((r) => setTimeout(r, 10));

    expect((source as unknown as { postMessage: ReturnType<typeof vi.fn> }).postMessage)
      .not.toHaveBeenCalled();
  });

  it('the disposer removes the listener', () => {
    const removeEventListener = vi.fn();
    const win = {
      document,
      addEventListener: vi.fn(),
      removeEventListener,
    } as unknown as Window;

    const dispose = installFrameOffsetResponder(win);
    dispose();

    expect(removeEventListener).toHaveBeenCalledWith('message', expect.any(Function));
  });
});
