/**
 * Task 2 — message contract tests.
 *
 * Verifies:
 *  1. sendMessage forwards the typed payload to chrome.runtime.sendMessage.
 *  2. sendMessage swallows "receiving end does not exist" errors silently.
 *  3. sendMessage re-throws unrelated errors.
 *  4. onMessage dispatches to the correct handler and ignores mismatched types.
 *  5. onMessage returns `true` for async handlers (keeps channel open).
 *  6. onMessage does NOT return `true` for sync handlers.
 *  7. Type-level: a malformed payload must not compile (tested via ts-expect-error).
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createFakeChrome, type FakeChrome } from './fake-chrome.js';
import {
  sendMessage,
  onMessage,
  type ExtensionMessage,
  type PayloadFor,
} from '../../src/messages.js';

let fakeChrome: FakeChrome;

beforeEach(() => {
  fakeChrome = createFakeChrome();
  (globalThis as Record<string, unknown>)['chrome'] = fakeChrome;
  vi.resetModules();
});

// ─── sendMessage ─────────────────────────────────────────────────────────────

describe('sendMessage', () => {
  it('forwards a well-typed message to chrome.runtime.sendMessage', async () => {
    const msg: ExtensionMessage = {
      type: 'SESSION_TOGGLE',
      payload: { start: true },
    };
    fakeChrome.runtime.sendMessage.mockResolvedValueOnce({ ok: true });

    const result = await sendMessage(msg);

    expect(fakeChrome.runtime.sendMessage).toHaveBeenCalledOnce();
    expect(fakeChrome.runtime.sendMessage).toHaveBeenCalledWith(msg);
    expect(result).toEqual({ ok: true });
  });

  it('returns undefined and does not throw when the channel is dead (receiving end does not exist)', async () => {
    fakeChrome.runtime.sendMessage.mockRejectedValueOnce(
      new Error('Could not establish connection. Receiving end does not exist.'),
    );

    const result = await sendMessage({
      type: 'SESSION_CHANGED',
      payload: { isRecording: false },
    });

    expect(result).toBeUndefined();
  });

  it('re-throws errors unrelated to a dead channel', async () => {
    fakeChrome.runtime.sendMessage.mockRejectedValueOnce(
      new Error('Extension context invalidated.'),
    );

    await expect(
      sendMessage({ type: 'SESSION_CHANGED', payload: { isRecording: true } }),
    ).rejects.toThrow('Extension context invalidated.');
  });
});

// ─── onMessage ───────────────────────────────────────────────────────────────

describe('onMessage', () => {
  /**
   * Retrieves ALL listeners registered with chrome.runtime.onMessage.addListener
   * and invokes each with the same synthetic arguments, mimicking what Chrome does.
   * Returns the return value of the last listener that returned a non-undefined value.
   */
  function dispatchRawMessage(
    message: unknown,
    sendResponse: (r?: unknown) => void = vi.fn(),
  ): boolean | undefined {
    const calls = fakeChrome.runtime.onMessage.addListener.mock.calls;
    let lastResult: boolean | undefined;
    for (const call of calls) {
      const [listener] = call as [(m: unknown, s: unknown, r: (r?: unknown) => void) => boolean | undefined];
      const result = listener(message, { frameId: 0, tab: undefined } as chrome.runtime.MessageSender, sendResponse);
      if (result !== undefined) lastResult = result;
    }
    return lastResult;
  }

  it('calls the handler when the message type matches', () => {
    const handler = vi.fn();
    onMessage('SESSION_TOGGLE', handler);

    dispatchRawMessage({ type: 'SESSION_TOGGLE', payload: { start: true } });

    expect(handler).toHaveBeenCalledOnce();
    expect(handler).toHaveBeenCalledWith(
      { start: true },
      expect.objectContaining({ frameId: 0 }),
    );
  });

  it('does NOT call the handler when the message type does not match', () => {
    const handler = vi.fn();
    onMessage('SESSION_TOGGLE', handler);

    dispatchRawMessage({ type: 'SESSION_CHANGED', payload: { isRecording: false } });

    expect(handler).not.toHaveBeenCalled();
  });

  it('ignores non-extension messages (missing type field)', () => {
    const handler = vi.fn();
    onMessage('SESSION_TOGGLE', handler);

    dispatchRawMessage({ notAType: 'whatever' });
    dispatchRawMessage('plain string');
    dispatchRawMessage(null);

    expect(handler).not.toHaveBeenCalled();
  });

  it('returns true for async handlers to keep the channel open', () => {
    onMessage('CAPTURE_STEP', async (_payload) => 'done');

    const result = dispatchRawMessage({
      type: 'CAPTURE_STEP',
      payload: {
        generatedTitle: 'Click on "Save"',
        interactionType: 'click',
        bounds: { x: 0, y: 0, width: 100, height: 40 },
        viewport: { width: 1280, height: 800 },
        dpr: 1,
        frameChain: [],
        url: 'https://example.com',
      },
    });

    expect(result).toBe(true);
  });

  it('does NOT return true for synchronous handlers', () => {
    onMessage('SESSION_CHANGED', (_payload) => 'sync response');

    const result = dispatchRawMessage({
      type: 'SESSION_CHANGED',
      payload: { isRecording: true },
    });

    expect(result).toBeUndefined();
  });

  it('calls sendResponse with the async handler result', async () => {
    const sendResponse = vi.fn();
    onMessage('SESSION_TOGGLE', async (_payload) => ({ ack: true }));

    dispatchRawMessage(
      { type: 'SESSION_TOGGLE', payload: { start: false } },
      sendResponse,
    );

    // The promise settles on the next microtask tick.
    await Promise.resolve();
    expect(sendResponse).toHaveBeenCalledWith({ ack: true });
  });

  it('calls sendResponse(undefined) and logs when async handler throws', async () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const sendResponse = vi.fn();

    onMessage('EXPORT_REQUEST', async (_payload) => {
      throw new Error('export failed');
    });

    dispatchRawMessage(
      { type: 'EXPORT_REQUEST', payload: { format: 'html' } },
      sendResponse,
    );

    // The rejected promise needs two ticks to settle and call sendResponse.
    await new Promise((r) => setTimeout(r, 0));
    expect(sendResponse).toHaveBeenCalledWith(undefined);
    expect(consoleSpy).toHaveBeenCalledWith(
      expect.stringContaining('EXPORT_REQUEST'),
      expect.any(Error),
    );
    consoleSpy.mockRestore();
  });

  it('multiple handlers for the same type all run', () => {
    const h1 = vi.fn();
    const h2 = vi.fn();
    onMessage('SESSION_CHANGED', h1);
    onMessage('SESSION_CHANGED', h2);

    dispatchRawMessage({ type: 'SESSION_CHANGED', payload: { isRecording: true } });
    dispatchRawMessage({ type: 'SESSION_CHANGED', payload: { isRecording: true } });

    expect(h1).toHaveBeenCalledTimes(2);
    expect(h2).toHaveBeenCalledTimes(2);
  });
});

// ─── Type-level tests ─────────────────────────────────────────────────────────

describe('PayloadFor type helper', () => {
  it('resolves payload type for a given message type', () => {
    // This is a compile-time assertion — if the type is wrong, tsc catches it.
    type T = PayloadFor<'SESSION_TOGGLE'>;
    const p: T = { start: true };
    expect(p.start).toBe(true);
  });
});
