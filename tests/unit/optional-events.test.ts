// @vitest-environment jsdom
/**
 * Task 13 — opt-in scroll / keyboard / hover capture.
 *
 * The point of these tests is the ANTI-NOISE behaviour. Naive implementations
 * of all three signals produce unusable guides, so what's asserted is mostly
 * what must NOT be recorded:
 *   - 40 scroll events → 1 step
 *   - a mouse crossing a nav bar → 0 steps
 *   - hovering something inert → 0 steps
 *   - hover then click → 1 step, not 2
 *   - plain typing → 0 keyboard steps
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { buildKeyCombo, describeScroll, describeHover } from '../../src/content/describe.js';
import { DEFAULT_SETTINGS, type RecorderSettings } from '../../src/settings.js';
import {
  SCROLL_DEBOUNCE_MS,
  SCROLL_MIN_DISTANCE_PX,
  HOVER_CLICK_GRACE_MS,
} from '../../src/content/optional-events.js';

// ─── buildKeyCombo (pure) ─────────────────────────────────────────────────────

describe('buildKeyCombo', () => {
  const base = { ctrlKey: false, metaKey: false, altKey: false, shiftKey: false };

  it('builds Ctrl+S', () => {
    expect(buildKeyCombo({ ...base, key: 's', ctrlKey: true })).toBe('Ctrl+S');
  });

  it('builds Cmd+K', () => {
    expect(buildKeyCombo({ ...base, key: 'k', metaKey: true })).toBe('Cmd+K');
  });

  it('builds Ctrl+Shift+P in a stable modifier order', () => {
    expect(
      buildKeyCombo({ ...base, key: 'p', ctrlKey: true, shiftKey: true }),
    ).toBe('Ctrl+Shift+P');
  });

  it('builds Alt+Left with a readable arrow name', () => {
    expect(buildKeyCombo({ ...base, key: 'ArrowLeft', altKey: true })).toBe('Alt+Left');
  });

  it('accepts standalone Escape', () => {
    expect(buildKeyCombo({ ...base, key: 'Escape' })).toBe('Escape');
  });

  it('accepts standalone function keys', () => {
    expect(buildKeyCombo({ ...base, key: 'F5' })).toBe('F5');
    expect(buildKeyCombo({ ...base, key: 'F12' })).toBe('F12');
  });

  it('accepts PageDown / Home / End', () => {
    expect(buildKeyCombo({ ...base, key: 'PageDown' })).toBe('PageDown');
    expect(buildKeyCombo({ ...base, key: 'Home' })).toBe('Home');
    expect(buildKeyCombo({ ...base, key: 'End' })).toBe('End');
  });

  it('names the space bar', () => {
    expect(buildKeyCombo({ ...base, key: ' ', ctrlKey: true })).toBe('Ctrl+Space');
  });

  // ── The important exclusions ──

  it('REJECTS plain character typing', () => {
    expect(buildKeyCombo({ ...base, key: 'a' })).toBeNull();
    expect(buildKeyCombo({ ...base, key: 'Z' })).toBeNull();
    expect(buildKeyCombo({ ...base, key: '5' })).toBeNull();
  });

  it('REJECTS Shift+character — that is just capitalisation', () => {
    expect(buildKeyCombo({ ...base, key: 'A', shiftKey: true })).toBeNull();
  });

  it('REJECTS Enter, Tab, Backspace and Space with no modifier', () => {
    expect(buildKeyCombo({ ...base, key: 'Enter' })).toBeNull();
    expect(buildKeyCombo({ ...base, key: 'Tab' })).toBeNull();
    expect(buildKeyCombo({ ...base, key: 'Backspace' })).toBeNull();
    expect(buildKeyCombo({ ...base, key: ' ' })).toBeNull();
  });

  it('REJECTS a modifier pressed on its own', () => {
    for (const key of ['Control', 'Meta', 'Alt', 'Shift', 'CapsLock', 'Dead']) {
      expect(buildKeyCombo({ ...base, key, ctrlKey: true })).toBeNull();
    }
  });
});

// ─── describeScroll / describeHover ───────────────────────────────────────────

describe('describeScroll', () => {
  let container: HTMLDivElement;
  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
  });
  afterEach(() => container.remove());

  it('names the landmark when one is available', () => {
    container.innerHTML = '<h2>Pricing plans</h2>';
    const h = container.querySelector('h2')!;
    expect(describeScroll('down', h)).toBe('Scroll down to "Pricing plans"');
  });

  it('falls back to a bare direction with no landmark', () => {
    expect(describeScroll('down', null)).toBe('Scroll down');
    expect(describeScroll('up', null)).toBe('Scroll up');
  });
});

describe('describeHover', () => {
  it('names the hovered element', () => {
    const el = document.createElement('button');
    el.setAttribute('aria-label', 'Products menu');
    expect(describeHover(el)).toBe('Hover over "Products menu"');
  });
});

// ─── Tracker behaviour ────────────────────────────────────────────────────────

describe('installOptionalEventTrackers', () => {
  let container: HTMLDivElement;
  let sent: Array<{ type: string; payload: Record<string, unknown> }>;
  let disposers: Array<() => void>;
  let settings: RecorderSettings;

  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();

    container = document.createElement('div');
    document.body.appendChild(container);
    sent = [];
    disposers = [];
    settings = { ...DEFAULT_SETTINGS };

    (globalThis as Record<string, unknown>)['chrome'] = {
      runtime: {
        sendMessage: vi.fn(async (msg: { type: string; payload: Record<string, unknown> }) => {
          sent.push(msg);
          return { stepId: 'step-1' };
        }),
        onMessage: { addListener: vi.fn(), removeListener: vi.fn() },
      },
      storage: {
        local: { get: vi.fn(async () => ({})), onChanged: { addListener: vi.fn() } },
      },
    };

    // jsdom reports 0 for scroll position and layout; give sane values.
    Object.defineProperty(window, 'innerWidth', { value: 1280, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true });
    Object.defineProperty(window, 'scrollY', { value: 0, writable: true, configurable: true });
  });

  afterEach(() => {
    for (const d of disposers) d();
    container.remove();
    vi.useRealTimers();
  });

  async function install() {
    const mod = await import('../../src/content/optional-events.js');
    const dispose = mod.installOptionalEventTrackers({
      isRecording: () => true,
      getSettings: () => settings,
      toTopLevelBounds: (r) => r,
      getViewport: () => ({ width: 1280, height: 800 }),
      getFrameChain: () => [],
    });
    disposers.push(dispose);
    return mod;
  }

  function setScrollY(y: number): void {
    Object.defineProperty(window, 'scrollY', { value: y, writable: true, configurable: true });
  }

  async function drain(ms: number): Promise<void> {
    await vi.advanceTimersByTimeAsync(ms);
  }

  // ── Scroll ────────────────────────────────────────────────────────────────

  describe('scroll', () => {
    it('records NOTHING when the toggle is off', async () => {
      settings.captureScroll = false;
      await install();

      for (let i = 0; i < 40; i++) {
        setScrollY(i * 20);
        document.dispatchEvent(new Event('scroll'));
      }
      await drain(SCROLL_DEBOUNCE_MS + 200);

      expect(sent).toHaveLength(0);
    });

    it('collapses a 40-event scroll burst into ONE step', async () => {
      settings.captureScroll = true;
      await install();

      for (let i = 0; i < 40; i++) {
        setScrollY(i * 20); // ends at 780px — well over the minimum
        document.dispatchEvent(new Event('scroll'));
        await drain(5);
      }
      await drain(SCROLL_DEBOUNCE_MS + 200);

      const scrolls = sent.filter((m) => m.payload['interactionType'] === 'scroll');
      expect(scrolls).toHaveLength(1);
    });

    it('reports the direction as down when scrolling down', async () => {
      settings.captureScroll = true;
      await install();

      setScrollY(0);
      document.dispatchEvent(new Event('scroll'));
      setScrollY(600);
      document.dispatchEvent(new Event('scroll'));
      await drain(SCROLL_DEBOUNCE_MS + 200);

      expect(String(sent[0]!.payload['generatedTitle'])).toContain('Scroll down');
    });

    it('reports the direction as up when scrolling back up', async () => {
      settings.captureScroll = true;
      await install();

      // You cannot scroll up from the top, so go down first and let it settle.
      setScrollY(900);
      document.dispatchEvent(new Event('scroll'));
      await drain(SCROLL_DEBOUNCE_MS + 100);
      expect(String(sent[0]!.payload['generatedTitle'])).toContain('Scroll down');

      // Now back up.
      setScrollY(100);
      document.dispatchEvent(new Event('scroll'));
      await drain(SCROLL_DEBOUNCE_MS + 100);

      expect(String(sent[1]!.payload['generatedTitle'])).toContain('Scroll up');
    });

    it('IGNORES a scroll shorter than the minimum distance', async () => {
      settings.captureScroll = true;
      await install();

      setScrollY(0);
      document.dispatchEvent(new Event('scroll'));
      setScrollY(SCROLL_MIN_DISTANCE_PX - 20);
      document.dispatchEvent(new Event('scroll'));
      await drain(SCROLL_DEBOUNCE_MS + 200);

      expect(sent).toHaveLength(0);
    });

    it('records two steps for two separate gestures', async () => {
      settings.captureScroll = true;
      await install();

      // Gesture 1
      setScrollY(0);
      document.dispatchEvent(new Event('scroll'));
      setScrollY(500);
      document.dispatchEvent(new Event('scroll'));
      await drain(SCROLL_DEBOUNCE_MS + 100);

      // Gesture 2
      setScrollY(1200);
      document.dispatchEvent(new Event('scroll'));
      await drain(SCROLL_DEBOUNCE_MS + 100);

      expect(sent.filter((m) => m.payload['interactionType'] === 'scroll')).toHaveLength(2);
    });
  });

  // ── Keyboard ──────────────────────────────────────────────────────────────

  describe('keyboard', () => {
    function key(init: Partial<KeyboardEventInit> & { key: string }): void {
      document.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, ...init }));
    }

    it('records NOTHING when the toggle is off', async () => {
      settings.captureKeyboard = false;
      await install();
      key({ key: 's', ctrlKey: true });
      await drain(50);
      expect(sent).toHaveLength(0);
    });

    it('records a Ctrl+S shortcut', async () => {
      settings.captureKeyboard = true;
      await install();
      key({ key: 's', ctrlKey: true });
      await drain(50);

      expect(sent).toHaveLength(1);
      expect(sent[0]!.payload['generatedTitle']).toBe('Press Ctrl+S');
      expect(sent[0]!.payload['interactionType']).toBe('key');
    });

    it('IGNORES plain typing even when the toggle is on', async () => {
      settings.captureKeyboard = true;
      await install();
      for (const ch of 'hello world') key({ key: ch });
      await drain(50);
      expect(sent).toHaveLength(0);
    });

    it('IGNORES bare Enter and Tab', async () => {
      settings.captureKeyboard = true;
      await install();
      key({ key: 'Enter' });
      key({ key: 'Tab' });
      await drain(50);
      expect(sent).toHaveLength(0);
    });

    it('records standalone Escape', async () => {
      settings.captureKeyboard = true;
      await install();
      key({ key: 'Escape' });
      await drain(50);
      expect(sent).toHaveLength(1);
      expect(sent[0]!.payload['generatedTitle']).toBe('Press Escape');
    });
  });

  // ── Hover ─────────────────────────────────────────────────────────────────

  describe('hover', () => {
    /** Dispatch pointerover for an element. */
    function over(el: Element): void {
      const e = new Event('pointerover', { bubbles: true, composed: true });
      Object.defineProperty(e, 'target', { value: el, configurable: true });
      Object.defineProperty(e, 'composedPath', { value: () => [el], configurable: true });
      document.dispatchEvent(e);
    }

    function out(el: Element): void {
      const e = new Event('pointerout', { bubbles: true, composed: true });
      Object.defineProperty(e, 'target', { value: el, configurable: true });
      document.dispatchEvent(e);
    }

    function down(el: Element): void {
      const e = new Event('pointerdown', { bubbles: true, composed: true });
      Object.defineProperty(e, 'target', { value: el, configurable: true });
      Object.defineProperty(e, 'composedPath', { value: () => [el], configurable: true });
      document.dispatchEvent(e);
    }

    /** Give an element a non-zero rect so emitHoverStep doesn't bail. */
    function sized(el: Element): Element {
      el.getBoundingClientRect = () =>
        ({ left: 10, top: 20, width: 100, height: 30, right: 110, bottom: 50, x: 10, y: 20, toJSON: () => ({}) }) as DOMRect;
      return el;
    }

    beforeEach(() => {
      container.innerHTML = `
        <nav>
          <button id="m1">Products</button>
          <button id="m2">Pricing</button>
          <button id="m3">Docs</button>
        </nav>
        <div id="submenu"></div>
        <button id="inert">Inert</button>
      `;
      for (const el of Array.from(container.querySelectorAll('button'))) sized(el);
    });

    it('records NOTHING when the toggle is off', async () => {
      settings.captureHover = false;
      await install();
      over(container.querySelector('#m1')!);
      await drain(settings.hoverDwellMs + HOVER_CLICK_GRACE_MS + 200);
      expect(sent).toHaveLength(0);
    });

    it('records NOTHING for a mouse sweeping across a nav bar', async () => {
      settings.captureHover = true;
      await install();

      // Cross three items quickly — no dwell completes.
      for (const id of ['#m1', '#m2', '#m3']) {
        const el = container.querySelector(id)!;
        over(el);
        await drain(80); // far below the dwell threshold
        out(el);
      }
      await drain(settings.hoverDwellMs + HOVER_CLICK_GRACE_MS + 200);

      expect(sent).toHaveLength(0);
    });

    it('records NOTHING when dwelling on an element that reveals nothing', async () => {
      settings.captureHover = true;
      await install();

      over(container.querySelector('#inert')!);
      // Full dwell, but the DOM never changes.
      await drain(settings.hoverDwellMs + HOVER_CLICK_GRACE_MS + 300);

      expect(sent).toHaveLength(0);
    });

    it('RECORDS a deliberate dwell that reveals a submenu', async () => {
      settings.captureHover = true;
      await install();

      const target = container.querySelector('#m1')!;
      over(target);

      // Mid-dwell, the page reveals something (submenu node appears).
      await drain(100);
      const item = document.createElement('a');
      item.textContent = 'Widgets';
      container.querySelector('#submenu')!.appendChild(item);

      // MutationObserver callbacks are microtasks; let them run.
      await Promise.resolve();
      await drain(settings.hoverDwellMs + HOVER_CLICK_GRACE_MS + 300);

      const hovers = sent.filter((m) => m.payload['interactionType'] === 'hover');
      expect(hovers).toHaveLength(1);
      expect(hovers[0]!.payload['generatedTitle']).toBe('Hover over "Products"');
    });

    it('SUPPRESSES the hover step when the user clicks the same element', async () => {
      settings.captureHover = true;
      await install();

      const target = container.querySelector('#m1')!;
      over(target);

      await drain(100);
      container.querySelector('#submenu')!.appendChild(document.createElement('a'));
      await Promise.resolve();

      // Dwell completes, so the hover has been "earned"...
      await drain(settings.hoverDwellMs + 50);
      // ...but the user clicks within the grace window.
      down(target);
      await drain(HOVER_CLICK_GRACE_MS + 300);

      // hover-then-click is ONE action, and the click step tells the story.
      expect(sent.filter((m) => m.payload['interactionType'] === 'hover')).toHaveLength(0);
    });

    it('cancels the dwell when the pointer leaves early', async () => {
      settings.captureHover = true;
      await install();

      const target = container.querySelector('#m1')!;
      over(target);
      await drain(100);
      container.querySelector('#submenu')!.appendChild(document.createElement('a'));
      await Promise.resolve();

      out(target); // leaves before the dwell completes
      await drain(settings.hoverDwellMs + HOVER_CLICK_GRACE_MS + 300);

      expect(sent.filter((m) => m.payload['interactionType'] === 'hover')).toHaveLength(0);
    });

    it('respects a custom dwell duration', async () => {
      settings.captureHover = true;
      settings.hoverDwellMs = 1200;
      await install();

      const target = container.querySelector('#m1')!;
      over(target);
      await drain(100);
      container.querySelector('#submenu')!.appendChild(document.createElement('a'));
      await Promise.resolve();

      // Not yet — the custom dwell is longer than the default.
      await drain(700);
      expect(sent.filter((m) => m.payload['interactionType'] === 'hover')).toHaveLength(0);

      // Now it should land.
      await drain(1200 + HOVER_CLICK_GRACE_MS + 300);
      expect(sent.filter((m) => m.payload['interactionType'] === 'hover')).toHaveLength(1);
    });

    it('ignores hovers over the body itself', async () => {
      settings.captureHover = true;
      await install();
      over(document.body);
      await drain(settings.hoverDwellMs + HOVER_CLICK_GRACE_MS + 300);
      expect(sent).toHaveLength(0);
    });
  });

  // ── All toggles off = zero extra noise ────────────────────────────────────

  it('with all toggles off, none of the three signals emit anything', async () => {
    settings.captureScroll = false;
    settings.captureKeyboard = false;
    settings.captureHover = false;
    await install();

    container.innerHTML = '<button id="b">Go</button>';
    const btn = container.querySelector('#b')!;
    btn.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 10, height: 10, right: 10, bottom: 10, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;

    setScrollY(1000);
    document.dispatchEvent(new Event('scroll'));
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true }));
    const e = new Event('pointerover', { bubbles: true });
    Object.defineProperty(e, 'target', { value: btn });
    Object.defineProperty(e, 'composedPath', { value: () => [btn] });
    document.dispatchEvent(e);

    await drain(3000);
    expect(sent).toHaveLength(0);
  });
});
