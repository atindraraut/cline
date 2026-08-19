/**
 * Opt-in interaction signals: scroll, keyboard shortcuts, hover.
 *
 * All three are OFF by default because each one, recorded naively, buries a
 * guide in noise. The whole design problem here is separating intent from
 * incidental movement:
 *
 * SCROLL — a single flick of a wheel fires dozens of scroll events. Recorded
 *   per-event you'd get 40 steps. A trailing debounce collapses each gesture
 *   into one step, and tiny scrolls are ignored entirely.
 *
 * KEYBOARD — plain typing is already recorded as one step per field by the
 *   input tracker. Only modifier combos (Ctrl+S) and meaningful standalone keys
 *   (Escape, F-keys) are shortcuts worth documenting.
 *
 * HOVER — this is the hard one. A pointer crossing a nav bar fires mouseover on
 *   every item. Two conditions must BOTH hold before a hover is recorded:
 *     1. DWELL: the pointer rested on the element for hoverDwellMs.
 *     2. EFFECT: the DOM actually changed during that dwell — a submenu opened,
 *        a tooltip appeared. Hovering something inert reveals nothing, so there
 *        is nothing to document.
 *   Then a grace period: if the user clicks the same element right after, the
 *   click step supersedes the hover and the hover is dropped, so hover-then-
 *   click stays one step instead of two.
 */

import { sendMessage } from '../messages.js';
import { describeScroll, buildKeyCombo, describeHover, describeKey } from './describe.js';
import type { RecorderSettings } from '../settings.js';

// ─── Tuning ───────────────────────────────────────────────────────────────────

/** Trailing debounce that marks the end of one scroll gesture. */
export const SCROLL_DEBOUNCE_MS = 500;

/** Scrolls smaller than this are incidental, not a navigation gesture. */
export const SCROLL_MIN_DISTANCE_PX = 80;

/** After dwell+effect, wait this long to see whether a click supersedes. */
export const HOVER_CLICK_GRACE_MS = 300;

/** Attributes whose change signals "something was revealed". */
const REVEAL_ATTRIBUTES = new Set([
  'class',
  'style',
  'hidden',
  'aria-expanded',
  'aria-hidden',
  'open',
  'data-state',
  'data-open',
]);

// ─── Types ────────────────────────────────────────────────────────────────────

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface OptionalEventDeps {
  isRecording: () => boolean;
  getSettings: () => RecorderSettings;
  toTopLevelBounds: (rect: Rect) => Rect;
  getViewport: () => { width: number; height: number };
  getFrameChain: () => number[];
}

type Timer = ReturnType<typeof setTimeout>;

// ─── Install ──────────────────────────────────────────────────────────────────

export function installOptionalEventTrackers(
  deps: OptionalEventDeps,
): () => void {
  const disposers: Array<() => void> = [
    installScrollTracker(deps),
    installKeyboardTracker(deps),
    installHoverTracker(deps),
  ];
  return () => disposers.forEach((d) => d());
}

// ─── Scroll ───────────────────────────────────────────────────────────────────

function installScrollTracker(deps: OptionalEventDeps): () => void {
  let timer: Timer | null = null;

  /**
   * Where the page last came to rest.
   *
   * Deliberately NOT "the position at the first scroll event of this gesture":
   * a programmatic jump (window.scrollTo) fires a single scroll event by which
   * time the position has already changed, so measuring from that event gives a
   * distance of zero and the step is silently dropped. Measuring from the last
   * settled position handles both continuous wheel gestures and single jumps.
   */
  let lastSettledY = window.scrollY;

  const onScroll = (): void => {
    if (!deps.isRecording()) return;
    if (!deps.getSettings().captureScroll) return;

    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;

      const endY = window.scrollY;
      const distance = endY - lastSettledY;
      lastSettledY = endY;

      if (Math.abs(distance) < SCROLL_MIN_DISTANCE_PX) return;

      emitScrollStep(distance > 0 ? 'down' : 'up', deps);
    }, SCROLL_DEBOUNCE_MS);
  };

  document.addEventListener('scroll', onScroll, { passive: true, capture: true });

  return () => {
    if (timer) clearTimeout(timer);
    document.removeEventListener('scroll', onScroll, true);
  };
}

function emitScrollStep(
  direction: 'down' | 'up',
  deps: OptionalEventDeps,
): void {
  const landmark = elementAtViewportCentre();
  const title = describeScroll(direction, landmark);

  // A scroll has no single target element; highlight the viewport centre band
  // so the reader's eye lands where the content now is.
  const viewport = deps.getViewport();
  const bounds = deps.toTopLevelBounds({
    x: 0,
    y: Math.max(0, window.innerHeight / 2 - 40),
    width: window.innerWidth,
    height: 80,
  });

  void sendMessage({
    type: 'CAPTURE_STEP',
    payload: {
      generatedTitle: title,
      interactionType: 'scroll',
      bounds,
      viewport,
      dpr: window.devicePixelRatio || 1,
      frameChain: deps.getFrameChain(),
      url: location.href,
    },
  });
}

/** The most specific element under the middle of the viewport. */
function elementAtViewportCentre(): Element | null {
  try {
    const el = document.elementFromPoint(
      Math.floor(window.innerWidth / 2),
      Math.floor(window.innerHeight / 2),
    );
    if (!el || el === document.body || el === document.documentElement) {
      return null;
    }
    // Prefer a heading or labelled ancestor as the landmark.
    return (
      el.closest('h1, h2, h3, h4, [role="heading"], section, article') ?? el
    );
  } catch {
    return null;
  }
}

// ─── Keyboard shortcuts ───────────────────────────────────────────────────────

function installKeyboardTracker(deps: OptionalEventDeps): () => void {
  const onKeyDown = (e: KeyboardEvent): void => {
    if (!deps.isRecording()) return;
    if (!deps.getSettings().captureKeyboard) return;

    const combo = buildKeyCombo(e);
    if (!combo) return; // ordinary typing, not a shortcut

    const target =
      e.target instanceof Element ? e.target : document.activeElement;
    const rect = target?.getBoundingClientRect();

    // Highlight the focused element if there is one; otherwise no highlight.
    const bounds =
      rect && (rect.width > 0 || rect.height > 0)
        ? deps.toTopLevelBounds({
            x: rect.left,
            y: rect.top,
            width: rect.width,
            height: rect.height,
          })
        : { x: 0, y: 0, width: 0, height: 0 };

    void sendMessage({
      type: 'CAPTURE_STEP',
      payload: {
        generatedTitle: describeKey(combo),
        interactionType: 'key',
        bounds,
        viewport: deps.getViewport(),
        dpr: window.devicePixelRatio || 1,
        frameChain: deps.getFrameChain(),
        url: location.href,
      },
    });
  };

  document.addEventListener('keydown', onKeyDown, true);
  return () => document.removeEventListener('keydown', onKeyDown, true);
}

// ─── Hover ────────────────────────────────────────────────────────────────────

interface HoverCandidate {
  element: Element;
  dwellTimer: Timer | null;
  graceTimer: Timer | null;
  observer: MutationObserver | null;
  /** True once a reveal-looking DOM mutation was seen during the dwell. */
  sawEffect: boolean;
}

function installHoverTracker(deps: OptionalEventDeps): () => void {
  let candidate: HoverCandidate | null = null;

  const cancel = (): void => {
    if (!candidate) return;
    if (candidate.dwellTimer) clearTimeout(candidate.dwellTimer);
    if (candidate.graceTimer) clearTimeout(candidate.graceTimer);
    candidate.observer?.disconnect();
    candidate = null;
  };

  const onPointerOver = (e: Event): void => {
    if (!deps.isRecording()) return;
    const settings = deps.getSettings();
    if (!settings.captureHover) return;

    const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
    const target = path[0] instanceof Element ? path[0] : e.target;
    if (!(target instanceof Element)) return;

    // Ignore inert containers — hovering the body is not an action.
    if (target === document.body || target === document.documentElement) return;

    // Moving to a different element restarts the whole assessment.
    if (candidate && candidate.element !== target) cancel();
    if (candidate) return; // already tracking this element

    const next: HoverCandidate = {
      element: target,
      dwellTimer: null,
      graceTimer: null,
      observer: null,
      sawEffect: false,
    };

    // Watch for a DOM change that looks like something being revealed.
    next.observer = watchForReveal(target, () => {
      next.sawEffect = true;
    });

    next.dwellTimer = setTimeout(() => {
      next.dwellTimer = null;
      next.observer?.disconnect();
      next.observer = null;

      // Condition 2: hovering must actually have done something.
      if (!next.sawEffect) {
        if (candidate === next) candidate = null;
        return;
      }

      // Grace period: a click on the same element supersedes the hover.
      next.graceTimer = setTimeout(() => {
        next.graceTimer = null;
        if (candidate === next) candidate = null;
        emitHoverStep(target, deps);
      }, HOVER_CLICK_GRACE_MS);
    }, settings.hoverDwellMs);

    candidate = next;
  };

  const onPointerOut = (e: Event): void => {
    if (!candidate) return;
    const target = e.target;
    // Leaving the element before the dwell completes cancels it. Once the grace
    // timer is running the step is already earned, so leaving is fine.
    if (target === candidate.element && candidate.dwellTimer !== null) {
      cancel();
    }
  };

  // A click on the hovered element means the click step tells the story.
  const onPointerDown = (e: Event): void => {
    if (!candidate) return;
    const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
    const target = path[0] instanceof Element ? path[0] : e.target;
    if (!(target instanceof Element)) return;

    if (
      target === candidate.element ||
      candidate.element.contains(target) ||
      target.contains(candidate.element)
    ) {
      cancel();
    }
  };

  document.addEventListener('pointerover', onPointerOver, true);
  document.addEventListener('pointerout', onPointerOut, true);
  document.addEventListener('pointerdown', onPointerDown, true);

  return () => {
    cancel();
    document.removeEventListener('pointerover', onPointerOver, true);
    document.removeEventListener('pointerout', onPointerOut, true);
    document.removeEventListener('pointerdown', onPointerDown, true);
  };
}

/**
 * Observe the document for a mutation that plausibly means "hovering this
 * revealed something".
 *
 * Filtering matters: observing every mutation would let unrelated animations,
 * ad refreshes and clock ticks satisfy the condition, defeating the point. We
 * accept only element additions and changes to attributes that gate visibility.
 */
function watchForReveal(
  target: Element,
  onReveal: () => void,
): MutationObserver | null {
  if (typeof MutationObserver === 'undefined') return null;

  const observer = new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === 'childList') {
        // Something new appeared — a submenu or tooltip node.
        for (const node of Array.from(record.addedNodes)) {
          if (node.nodeType === Node.ELEMENT_NODE) {
            onReveal();
            return;
          }
        }
        continue;
      }

      if (record.type === 'attributes') {
        const name = record.attributeName ?? '';
        if (!REVEAL_ATTRIBUTES.has(name)) continue;
        // Only count changes on the hovered element, its ancestors, or its
        // descendants — that is the region a hover can legitimately affect.
        const mutated = record.target;
        if (
          mutated instanceof Element &&
          (mutated === target ||
            mutated.contains(target) ||
            target.contains(mutated))
        ) {
          onReveal();
          return;
        }
      }
    }
  });

  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: Array.from(REVEAL_ATTRIBUTES),
  });

  return observer;
}

function emitHoverStep(target: Element, deps: OptionalEventDeps): void {
  const rect = target.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return;

  void sendMessage({
    type: 'CAPTURE_STEP',
    payload: {
      generatedTitle: describeHover(target),
      interactionType: 'hover',
      bounds: deps.toTopLevelBounds({
        x: rect.left,
        y: rect.top,
        width: rect.width,
        height: rect.height,
      }),
      viewport: deps.getViewport(),
      dpr: window.devicePixelRatio || 1,
      frameChain: deps.getFrameChain(),
      url: location.href,
    },
  });
}
