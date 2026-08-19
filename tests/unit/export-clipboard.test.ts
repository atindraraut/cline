// @vitest-environment jsdom
/**
 * Task 16 — rich-text clipboard copy.
 *
 * The assertions that matter:
 *  - BOTH flavours are always written. text/html alone pastes as raw markup
 *    into plain-text targets; text/plain alone loses the screenshots.
 *  - Styles are INLINE. Pasted HTML has <style> blocks and external CSS
 *    stripped by every target application, so a stylesheet would do nothing.
 *  - The fragment is body-level markup, not a full document.
 *  - Untrusted titles are escaped.
 *  - A rejected async write falls back rather than silently doing nothing.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  renderClipboardHtml,
  renderClipboardText,
  buildClipboardPayload,
  writeToClipboard,
  type ClipboardStep,
} from '../../src/panel/export/clipboard.js';
import { DEFAULT_ANNOTATION } from '../../src/panel/annotate.js';
import type { Step } from '../../src/background/store.js';

// ─── Fixtures ─────────────────────────────────────────────────────────────────

const TINY_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==';

function makeStep(overrides: Partial<Step> = {}): Step {
  return {
    id: crypto.randomUUID(),
    sessionId: 'sess',
    order: 0,
    type: 'click',
    title: 'Click on "Save changes"',
    generatedTitle: 'Click on "Save changes"',
    url: 'https://example.com/settings',
    frameChain: [],
    bounds: { x: 10, y: 20, width: 100, height: 40 },
    viewport: { width: 1280, height: 800 },
    dpr: 1,
    captureScale: 1,
    imageKey: 'key-1',
    annotation: { ...DEFAULT_ANNOTATION },
    stale: false,
    redacted: false,
    createdAt: Date.now(),
    ...overrides,
  };
}

function steps(count: number): ClipboardStep[] {
  return Array.from({ length: count }, (_, i) => ({
    step: makeStep({ order: i, title: `Step ${i + 1} action` }),
    dataUri: TINY_PNG,
  }));
}

function parseFragment(html: string): Document {
  return new DOMParser().parseFromString(html, 'text/html');
}

// ─── HTML flavour ─────────────────────────────────────────────────────────────

describe('renderClipboardHtml', () => {
  it('produces a body-level FRAGMENT, not a full document', () => {
    const html = renderClipboardHtml({ title: 'g', steps: steps(1) });
    expect(html).not.toMatch(/<!DOCTYPE/i);
    expect(html).not.toMatch(/<html/i);
    expect(html).not.toMatch(/<head/i);
    expect(html.startsWith('<div')).toBe(true);
  });

  it('contains NO <style> block — pasted stylesheets are stripped', () => {
    const html = renderClipboardHtml({ title: 'g', steps: steps(2) });
    expect(html).not.toMatch(/<style/i);
    expect(html).not.toMatch(/<link/i);
  });

  it('styles every visible element inline instead', () => {
    const doc = parseFragment(renderClipboardHtml({ title: 'g', steps: steps(2) }));
    // Wrapper, heading, list, items and images all carry a style attribute.
    for (const selector of ['div', 'h1', 'ol', 'li', 'img']) {
      const el = doc.querySelector(selector);
      expect(el, `missing ${selector}`).not.toBeNull();
      expect(el!.getAttribute('style')).toBeTruthy();
    }
  });

  it('uses an <ol> with one <li> per step', () => {
    const doc = parseFragment(renderClipboardHtml({ title: 'g', steps: steps(4) }));
    expect(doc.querySelectorAll('ol')).toHaveLength(1);
    expect(doc.querySelectorAll('li')).toHaveLength(4);
  });

  it('inlines every screenshot as a data URI', () => {
    const doc = parseFragment(renderClipboardHtml({ title: 'g', steps: steps(3) }));
    const imgs = Array.from(doc.querySelectorAll('img'));
    expect(imgs).toHaveLength(3);
    for (const img of imgs) {
      expect(img.getAttribute('src')).toMatch(/^data:image\/png;base64,/);
    }
  });

  it('gives every image alt text', () => {
    const doc = parseFragment(renderClipboardHtml({ title: 'g', steps: steps(2) }));
    for (const img of Array.from(doc.querySelectorAll('img'))) {
      expect(img.getAttribute('alt')).toContain('action');
    }
  });

  it('renders the guide title as an h1', () => {
    const doc = parseFragment(
      renderClipboardHtml({ title: 'Deploy guide', steps: steps(1) }),
    );
    expect(doc.querySelector('h1')!.textContent).toBe('Deploy guide');
  });

  it('escapes an injected script in a step title', () => {
    const html = renderClipboardHtml({
      title: 'g',
      steps: [{ step: makeStep({ title: '<script>alert(1)</script>' }), dataUri: TINY_PNG }],
    });
    const doc = parseFragment(html);
    expect(doc.querySelectorAll('script')).toHaveLength(0);
    expect(doc.querySelector('li')!.textContent).toContain('<script>alert(1)</script>');
  });

  it('escapes an injected image in the guide title', () => {
    const doc = parseFragment(
      renderClipboardHtml({ title: '<img src=x onerror=alert(1)>', steps: steps(1) }),
    );
    // Only the one legitimate screenshot.
    expect(doc.querySelectorAll('img')).toHaveLength(1);
  });

  it('writes a note instead of a broken image when there is no screenshot', () => {
    const doc = parseFragment(
      renderClipboardHtml({
        title: 'g',
        steps: [{ step: makeStep({ imageKey: '' }), dataUri: null }],
      }),
    );
    expect(doc.querySelectorAll('img')).toHaveLength(0);
    expect(doc.body.textContent).toContain('No screenshot was captured');
  });

  it('marks redacted and stale steps', () => {
    const html = renderClipboardHtml({
      title: 'g',
      steps: [
        { step: makeStep({ redacted: true }), dataUri: TINY_PNG },
        { step: makeStep({ stale: true, order: 1 }), dataUri: TINY_PNG },
      ],
    });
    expect(html).toContain('Redacted');
    expect(html).toContain('Stale');
  });

  it('omits URLs when asked', () => {
    const withUrls = renderClipboardHtml({ title: 'g', steps: steps(1) });
    const without = renderClipboardHtml({
      title: 'g',
      steps: steps(1),
      includeUrls: false,
    });
    expect(withUrls).toContain('example.com/settings');
    expect(without).not.toContain('example.com/settings');
  });
});

// ─── Plain-text flavour ───────────────────────────────────────────────────────

describe('renderClipboardText', () => {
  it('starts with the title and an underline', () => {
    const text = renderClipboardText({ title: 'My guide', steps: steps(1) });
    const lines = text.split('\n');
    expect(lines[0]).toBe('My guide');
    expect(lines[1]).toMatch(/^=+$/);
  });

  it('numbers the steps literally', () => {
    const text = renderClipboardText({ title: 'g', steps: steps(3) });
    expect(text).toContain('1. Step 1 action');
    expect(text).toContain('2. Step 2 action');
    expect(text).toContain('3. Step 3 action');
  });

  it('contains NO html markup at all', () => {
    const text = renderClipboardText({ title: 'g', steps: steps(2) });
    expect(text).not.toMatch(/<[a-z]/i);
    expect(text).not.toContain('data:image');
  });

  it('includes URLs indented under each step', () => {
    const text = renderClipboardText({ title: 'g', steps: steps(1) });
    expect(text).toContain('   https://example.com/settings');
  });

  it('omits URLs when asked', () => {
    const text = renderClipboardText({
      title: 'g',
      steps: steps(1),
      includeUrls: false,
    });
    expect(text).not.toContain('example.com');
  });

  it('flags redacted and stale steps in brackets', () => {
    const text = renderClipboardText({
      title: 'g',
      steps: [
        { step: makeStep({ redacted: true, title: 'A' }), dataUri: null },
        { step: makeStep({ stale: true, title: 'B', order: 1 }), dataUri: null },
      ],
    });
    expect(text).toContain('1. A [redacted]');
    expect(text).toContain('2. B [stale]');
  });

  it('does NOT escape anything — plain text needs no escaping', () => {
    const text = renderClipboardText({
      title: 'g',
      steps: [{ step: makeStep({ title: 'Click *Save* & <go>' }), dataUri: null }],
    });
    expect(text).toContain('Click *Save* & <go>');
  });
});

// ─── buildClipboardPayload ────────────────────────────────────────────────────

describe('buildClipboardPayload', () => {
  it('returns both flavours', () => {
    const payload = buildClipboardPayload({ title: 'g', steps: steps(2) });
    expect(payload.html).toContain('<ol');
    expect(payload.text).toContain('1. Step 1 action');
  });

  it('the two flavours describe the same steps', () => {
    const payload = buildClipboardPayload({ title: 'g', steps: steps(3) });
    for (const n of ['Step 1 action', 'Step 2 action', 'Step 3 action']) {
      expect(payload.html).toContain(n);
      expect(payload.text).toContain(n);
    }
  });
});

// ─── writeToClipboard ─────────────────────────────────────────────────────────

describe('writeToClipboard', () => {
  const payload = { html: '<p>hi</p>', text: 'hi' };

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** Install a working async clipboard API and capture what it receives. */
  function stubAsyncClipboard(): { written: unknown[][] } {
    const written: unknown[][] = [];

    class FakeClipboardItem {
      constructor(public readonly items: Record<string, Blob>) {}
    }
    vi.stubGlobal('ClipboardItem', FakeClipboardItem);
    vi.stubGlobal('navigator', {
      clipboard: {
        write: vi.fn(async (items: unknown[]) => { written.push(items); }),
      },
    });
    return { written };
  }

  it('writes a single ClipboardItem carrying BOTH mime types', async () => {
    const { written } = stubAsyncClipboard();

    const result = await writeToClipboard(payload);

    expect(result).toEqual({ ok: true, method: 'clipboard-item' });
    expect(written).toHaveLength(1);
    expect(written[0]).toHaveLength(1);

    const item = written[0]![0] as { items: Record<string, Blob> };
    expect(Object.keys(item.items).sort()).toEqual(['text/html', 'text/plain']);
    expect(item.items['text/html']!.type).toBe('text/html');
    expect(item.items['text/plain']!.type).toBe('text/plain');
  });

  it('the html blob contains the html flavour and the text blob the plain one', async () => {
    const { written } = stubAsyncClipboard();
    await writeToClipboard(payload);

    // jsdom's Blob does not implement .text(), so read it with FileReader.
    const readBlob = (blob: Blob): Promise<string> =>
      new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error);
        reader.readAsText(blob);
      });

    const item = written[0]![0] as { items: Record<string, Blob> };
    expect(await readBlob(item.items['text/html']!)).toBe('<p>hi</p>');
    expect(await readBlob(item.items['text/plain']!)).toBe('hi');
  });

  it('falls back to the legacy path when the async write rejects', async () => {
    vi.stubGlobal('ClipboardItem', class { constructor(public i: unknown) {} });
    vi.stubGlobal('navigator', {
      clipboard: { write: vi.fn(async () => { throw new Error('not focused'); }) },
    });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    // jsdom has no execCommand; provide one that reports success.
    (document as unknown as { execCommand: () => boolean }).execCommand = () => true;

    const result = await writeToClipboard(payload);
    expect(result).toEqual({ ok: true, method: 'exec-command' });
  });

  it('reports denied when both the async API and the fallback fail', async () => {
    vi.stubGlobal('ClipboardItem', class { constructor(public i: unknown) {} });
    vi.stubGlobal('navigator', {
      clipboard: { write: vi.fn(async () => { throw new Error('nope'); }) },
    });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    (document as unknown as { execCommand: () => boolean }).execCommand = () => false;

    const result = await writeToClipboard(payload);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('denied');
  });

  it('uses the legacy path when ClipboardItem does not exist', async () => {
    vi.stubGlobal('ClipboardItem', undefined);
    (document as unknown as { execCommand: () => boolean }).execCommand = () => true;

    const result = await writeToClipboard(payload);
    expect(result).toEqual({ ok: true, method: 'exec-command' });
  });

  it('reports no-api when there is no clipboard support whatsoever', async () => {
    vi.stubGlobal('ClipboardItem', undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    (document as unknown as { execCommand: () => boolean }).execCommand = () => false;

    const result = await writeToClipboard(payload);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('no-api');
  });

  it('the legacy fallback leaves no host element behind in the DOM', async () => {
    vi.stubGlobal('ClipboardItem', undefined);
    const before = document.body.children.length;
    (document as unknown as { execCommand: () => boolean }).execCommand = () => true;

    await writeToClipboard(payload);

    expect(document.body.children.length).toBe(before);
    expect(document.querySelector('[contenteditable]')).toBeNull();
  });
});
