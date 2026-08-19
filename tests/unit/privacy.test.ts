// @vitest-environment jsdom
/**
 * Task 17 — privacy controls and the recording indicator.
 *
 * The two security-critical assertions:
 *  - a blocklisted page produces ZERO capture attempts
 *  - with redactAllInputs on, NO typed value is stored for ANY field
 *
 * Plus the indicator invariant that makes it usable at all: it must never be
 * visible while a capture is in flight, or it appears in every screenshot.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  parseBlocklistInput,
  isBlocked,
  DEFAULT_SETTINGS,
  type RecorderSettings,
} from '../../src/settings.js';
import {
  showIndicator,
  hideIndicator,
  destroyIndicator,
  withCaptureHidden,
  getIndicatorState,
} from '../../src/content/indicator.js';

// ─── parseBlocklistInput ──────────────────────────────────────────────────────

describe('parseBlocklistInput', () => {
  it('splits on newlines', () => {
    expect(parseBlocklistInput('a.com\nb.com')).toEqual(['a.com', 'b.com']);
  });

  it('splits on commas too', () => {
    expect(parseBlocklistInput('a.com, b.com')).toEqual(['a.com', 'b.com']);
  });

  it('reduces a pasted full URL to its hostname', () => {
    // People paste URLs; rejecting them would be hostile.
    expect(parseBlocklistInput('https://bank.example.com/login?x=1')).toEqual([
      'bank.example.com',
    ]);
  });

  it('strips a path typed without a scheme', () => {
    expect(parseBlocklistInput('example.com/some/path')).toEqual(['example.com']);
  });

  it('strips a port', () => {
    expect(parseBlocklistInput('localhost:3000')).toEqual(['localhost']);
  });

  it('strips a leading wildcard', () => {
    expect(parseBlocklistInput('*.example.com')).toEqual(['example.com']);
  });

  it('strips a www prefix so it matches the bare host', () => {
    expect(parseBlocklistInput('www.example.com')).toEqual(['example.com']);
  });

  it('lowercases hosts', () => {
    expect(parseBlocklistInput('Example.COM')).toEqual(['example.com']);
  });

  it('de-duplicates', () => {
    expect(parseBlocklistInput('a.com\na.com\nwww.a.com')).toEqual(['a.com']);
  });

  it('ignores blank lines and stray whitespace', () => {
    expect(parseBlocklistInput('  a.com  \n\n   \n b.com ')).toEqual([
      'a.com',
      'b.com',
    ]);
  });

  it('returns an empty list for empty input', () => {
    expect(parseBlocklistInput('')).toEqual([]);
    expect(parseBlocklistInput('   \n  ')).toEqual([]);
  });
});

// ─── Blocklist matching (behaviour that protects the user) ────────────────────

describe('isBlocked — the gate that must not leak', () => {
  it('blocks the exact host', () => {
    expect(isBlocked('https://bank.com/x', ['bank.com'])).toBe(true);
  });

  it('blocks every subdomain', () => {
    expect(isBlocked('https://login.bank.com/x', ['bank.com'])).toBe(true);
    expect(isBlocked('https://a.b.c.bank.com/', ['bank.com'])).toBe(true);
  });

  it('does NOT over-block a lookalike host', () => {
    // The classic suffix-matching bug: "notbank.com".endsWith("bank.com").
    expect(isBlocked('https://notbank.com/', ['bank.com'])).toBe(false);
    expect(isBlocked('https://mybank.com/', ['bank.com'])).toBe(false);
  });

  it('ignores the path and query when matching', () => {
    expect(isBlocked('https://bank.com/a/b?c=d#e', ['bank.com'])).toBe(true);
  });
});

// ─── Recording indicator ──────────────────────────────────────────────────────

describe('recording indicator', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    destroyIndicator();
  });

  afterEach(() => destroyIndicator());

  it('is not in the DOM until shown', () => {
    expect(document.getElementById('__action_recorder_indicator__')).toBeNull();
  });

  it('mounts a host element when shown', () => {
    showIndicator();
    expect(document.getElementById('__action_recorder_indicator__')).not.toBeNull();
  });

  it('renders inside a shadow root so page CSS cannot restyle it', () => {
    showIndicator();
    const host = document.getElementById('__action_recorder_indicator__')!;
    // Closed shadow roots are not exposed via .shadowRoot, which is the point.
    expect(host.shadowRoot).toBeNull();
    // And the banner text is not visible in the light DOM.
    expect(host.textContent).toBe('');
  });

  it('reports visible once shown', () => {
    showIndicator();
    expect(getIndicatorState().visible).toBe(true);
    expect(getIndicatorState().enabled).toBe(true);
  });

  it('is hidden again after hideIndicator', () => {
    showIndicator();
    hideIndicator();
    expect(getIndicatorState().visible).toBe(false);
  });

  it('is removed from the DOM by destroyIndicator', () => {
    showIndicator();
    destroyIndicator();
    expect(document.getElementById('__action_recorder_indicator__')).toBeNull();
  });

  // ── The invariant that makes the banner safe ──

  it('is HIDDEN for the whole duration of a capture', async () => {
    showIndicator();
    expect(getIndicatorState().visible).toBe(true);

    const seenDuringCapture: boolean[] = [];

    await withCaptureHidden(async () => {
      // This stands in for the service worker taking the screenshot.
      seenDuringCapture.push(getIndicatorState().visible);
      await new Promise((r) => setTimeout(r, 10));
      seenDuringCapture.push(getIndicatorState().visible);
      return 'ok';
    });

    // Never visible while the capture was in flight...
    expect(seenDuringCapture).toEqual([false, false]);
    // ...and restored afterwards.
    expect(getIndicatorState().visible).toBe(true);
  });

  it('hides synchronously, BEFORE the capture callback runs', () => {
    showIndicator();
    let visibleAtCallStart: boolean | null = null;
    void withCaptureHidden(async () => {
      visibleAtCallStart = getIndicatorState().visible;
    });
    // withCaptureHidden must have hidden it before invoking the callback,
    // otherwise the screenshot could catch the banner.
    expect(visibleAtCallStart).toBe(false);
  });

  it('stays hidden until the LAST of several overlapping captures finishes', async () => {
    showIndicator();

    let releaseA: () => void = () => {};
    let releaseB: () => void = () => {};
    const a = new Promise<void>((r) => { releaseA = r; });
    const b = new Promise<void>((r) => { releaseB = r; });

    const pA = withCaptureHidden(() => a);
    const pB = withCaptureHidden(() => b);

    expect(getIndicatorState().pendingCaptures).toBe(2);
    expect(getIndicatorState().visible).toBe(false);

    releaseA();
    await pA;
    // One still outstanding — must remain hidden.
    expect(getIndicatorState().pendingCaptures).toBe(1);
    expect(getIndicatorState().visible).toBe(false);

    releaseB();
    await pB;
    expect(getIndicatorState().pendingCaptures).toBe(0);
    expect(getIndicatorState().visible).toBe(true);
  });

  it('restores visibility even when the capture throws', async () => {
    showIndicator();

    await expect(
      withCaptureHidden(async () => {
        throw new Error('capture blew up');
      }),
    ).rejects.toThrow('capture blew up');

    // A leaked hidden state would silently disable the indicator forever.
    expect(getIndicatorState().pendingCaptures).toBe(0);
    expect(getIndicatorState().visible).toBe(true);
  });

  it('does not become visible mid-capture if showIndicator is called then', async () => {
    showIndicator();

    await withCaptureHidden(async () => {
      // A settings change arriving mid-capture must not un-hide the banner.
      showIndicator();
      expect(getIndicatorState().visible).toBe(false);
    });

    expect(getIndicatorState().visible).toBe(true);
  });

  it('the banner never intercepts page clicks', () => {
    showIndicator();
    const host = document.getElementById('__action_recorder_indicator__')!;
    // A zero-size host with a pointer-events:none banner cannot swallow input.
    expect(host.style.width).toBe('0px');
    expect(host.style.height).toBe('0px');
  });
});

// ─── Global redaction ─────────────────────────────────────────────────────────

describe('redactAllInputs', () => {
  let container: HTMLDivElement;
  let sent: Array<{ type: string; payload: Record<string, unknown> }>;
  let disposers: Array<() => void>;
  let settings: RecorderSettings;

  beforeEach(() => {
    vi.resetModules();
    container = document.createElement('div');
    document.body.appendChild(container);
    sent = [];
    disposers = [];
    settings = { ...DEFAULT_SETTINGS };

    let counter = 0;
    (globalThis as Record<string, unknown>)['chrome'] = {
      runtime: {
        sendMessage: vi.fn(async (msg: { type: string; payload: Record<string, unknown> }) => {
          sent.push(msg);
          if (msg.type === 'CAPTURE_STEP') {
            counter += 1;
            return { stepId: `step-${counter}` };
          }
          return { ok: true };
        }),
        onMessage: { addListener: vi.fn(), removeListener: vi.fn() },
      },
      storage: {
        local: { get: vi.fn(async () => ({})), onChanged: { addListener: vi.fn() } },
        session: { get: vi.fn(async () => ({})), onChanged: { addListener: vi.fn() } },
      },
    };
  });

  afterEach(() => {
    for (const d of disposers) d();
    container.remove();
  });

  async function install() {
    const mod = await import('../../src/content/input-tracker.js');
    disposers.push(
      mod.installInputTracker({
        isRecording: () => true,
        getFrameChain: () => [],
        getSettings: () => settings,
      }),
    );
  }

  async function settle() {
    for (let i = 0; i < 10; i++) await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
    for (let i = 0; i < 10; i++) await Promise.resolve();
  }

  function fire(el: Element, type: string): void {
    el.dispatchEvent(new Event(type, { bubbles: true, composed: true }));
  }

  it('by default an ORDINARY field DOES record its value', async () => {
    settings.redactAllInputs = false;
    await install();
    container.innerHTML = '<input type="text" aria-label="Full name" />';
    const input = container.querySelector('input')! as HTMLInputElement;

    fire(input, 'focusin');
    await settle();
    input.value = 'Jane Doe';
    fire(input, 'input');
    fire(input, 'focusout');
    await settle();

    const update = sent.find((m) => m.type === 'UPDATE_STEP');
    expect(update!.payload['title']).toBe('Type "Jane Doe" into "Full name"');
    expect(update!.payload['redacted']).toBe(false);
  });

  it('with redactAllInputs ON, an ordinary field records NO value', async () => {
    settings.redactAllInputs = true;
    await install();
    container.innerHTML = '<input type="text" aria-label="Full name" />';
    const input = container.querySelector('input')! as HTMLInputElement;

    const SECRET = 'Jane-Doe-Private-Value';
    fire(input, 'focusin');
    await settle();
    input.value = SECRET;
    fire(input, 'input');
    fire(input, 'focusout');
    await settle();

    // Exhaustive: the value must appear in NO message.
    expect(JSON.stringify(sent)).not.toContain(SECRET);
    expect(JSON.stringify(sent)).not.toContain('Jane-Doe');

    const update = sent.find((m) => m.type === 'UPDATE_STEP');
    expect(update!.payload['redacted']).toBe(true);
  });

  it('with redactAllInputs ON, even a search box is redacted', async () => {
    settings.redactAllInputs = true;
    await install();
    container.innerHTML = '<input type="search" aria-label="Search" />';
    const input = container.querySelector('input')! as HTMLInputElement;

    fire(input, 'focusin');
    await settle();
    input.value = 'confidential project codename';
    fire(input, 'input');
    fire(input, 'focusout');
    await settle();

    expect(JSON.stringify(sent)).not.toContain('confidential');
  });

  it('password fields stay redacted regardless of the setting', async () => {
    settings.redactAllInputs = false; // global redaction OFF
    await install();
    container.innerHTML = '<input type="password" aria-label="Password" />';
    const input = container.querySelector('input')! as HTMLInputElement;

    fire(input, 'focusin');
    await settle();
    input.value = 'hunter2-still-secret';
    fire(input, 'input');
    fire(input, 'focusout');
    await settle();

    expect(JSON.stringify(sent)).not.toContain('hunter2');
    const update = sent.find((m) => m.type === 'UPDATE_STEP');
    expect(update!.payload['redacted']).toBe(true);
  });
});
