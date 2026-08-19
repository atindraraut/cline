/**
 * Navigation step recorder.
 *
 * Emits `Navigate to "<page title>"` steps for:
 *  - full page loads          (chrome.tabs.onUpdated, status === 'complete')
 *  - SPA route changes        (chrome.webNavigation.onHistoryStateUpdated)
 *
 * Three problems this module exists to solve:
 *
 * 1. REDIRECT CHAINS. A single user action can fire several navigations
 *    (http → https → /login → /dashboard). Emitting one step each would bury
 *    the reader. Candidates are therefore debounced: only the URL that is still
 *    current after DEBOUNCE_MS wins.
 *
 * 2. CLICK-CAUSED NAVIGATION. If the user clicked a link, the click step
 *    already says where they went. A "Navigate to..." step immediately after is
 *    redundant, so navigations within CLICK_SUPPRESSION_MS of a recorded click
 *    in the same tab are dropped.
 *
 * 3. DUPLICATE EVENTS. tabs.onUpdated fires repeatedly for one load, and
 *    webNavigation can overlap with it. The last emitted URL per tab is tracked
 *    so the same destination is never recorded twice in a row.
 *
 * All timing and I/O is injected, so the whole state machine is unit-testable
 * with a fake clock and no browser.
 */

// ─── Tuning ───────────────────────────────────────────────────────────────────

/** Wait this long for a redirect chain to settle before emitting. */
export const DEBOUNCE_MS = 450;

/** Navigations this soon after a click step are treated as caused by it. */
export const CLICK_SUPPRESSION_MS = 2_500;

// ─── Types ────────────────────────────────────────────────────────────────────

export interface NavCandidate {
  tabId: number;
  url: string;
  /** Document title, when known. Falls back to a URL-derived label. */
  title?: string | undefined;
  /** 'load' for full page loads, 'spa' for history state updates. */
  kind: 'load' | 'spa';
}

export interface NavRecorderDeps {
  now(): number;
  setTimeout(fn: () => void, ms: number): ReturnType<typeof setTimeout>;
  clearTimeout(id: ReturnType<typeof setTimeout>): void;
  /** Persist a navigation step. Return value is ignored. */
  emitStep(nav: { tabId: number; url: string; title: string }): Promise<void>;
  /** True when a recording session is active. */
  isRecording(): Promise<boolean>;
  /** True when this tab is in scope for the current recording. */
  shouldRecordTab(tabId: number): Promise<boolean>;
}

interface TabNavState {
  /** URL of the last navigation step we emitted for this tab. */
  lastEmittedUrl: string | null;
  /** Timestamp of the most recent click step recorded in this tab. */
  lastClickAt: number;
  /** Pending debounce timer for the in-flight candidate. */
  timer: ReturnType<typeof setTimeout> | null;
  /** The candidate that will be emitted when the timer fires. */
  pending: NavCandidate | null;
}

// ─── Recorder ─────────────────────────────────────────────────────────────────

export class NavRecorder {
  private tabs = new Map<number, TabNavState>();

  constructor(private deps: NavRecorderDeps) {}

  /**
   * Tell the recorder that a click (or other interaction) step was just
   * recorded in this tab, so any navigation it causes is suppressed.
   */
  noteInteraction(tabId: number): void {
    this.state(tabId).lastClickAt = this.deps.now();
  }

  /**
   * Seed the "current URL" for a tab without emitting a step. Used when a
   * recording starts so the page the user is already on isn't announced.
   */
  primeTab(tabId: number, url: string): void {
    this.state(tabId).lastEmittedUrl = normaliseUrl(url);
  }

  /** Forget a tab (closed). */
  forgetTab(tabId: number): void {
    const state = this.tabs.get(tabId);
    if (state?.timer) this.deps.clearTimeout(state.timer);
    this.tabs.delete(tabId);
  }

  /** Drop all state (recording stopped). */
  reset(): void {
    for (const state of this.tabs.values()) {
      if (state.timer) this.deps.clearTimeout(state.timer);
    }
    this.tabs.clear();
  }

  /**
   * Feed a navigation candidate in. It may be debounced, deduplicated,
   * suppressed, or emitted.
   */
  handleCandidate(candidate: NavCandidate): void {
    const state = this.state(candidate.tabId);

    // Replace any in-flight candidate — later navigations in a redirect chain
    // supersede earlier ones.
    if (state.timer) this.deps.clearTimeout(state.timer);
    state.pending = candidate;

    state.timer = this.deps.setTimeout(() => {
      state.timer = null;
      const pending = state.pending;
      state.pending = null;
      if (pending) void this.flush(pending);
    }, DEBOUNCE_MS);
  }

  /** Number of tabs with pending debounce timers — for tests. */
  get pendingCount(): number {
    let n = 0;
    for (const s of this.tabs.values()) if (s.timer !== null) n++;
    return n;
  }

  // ─── Internals ─────────────────────────────────────────────────────────────

  private async flush(candidate: NavCandidate): Promise<void> {
    const { tabId, url } = candidate;
    const state = this.state(tabId);
    const normalised = normaliseUrl(url);

    if (!isRecordableUrl(url)) return;
    if (!(await this.deps.isRecording())) return;
    if (!(await this.deps.shouldRecordTab(tabId))) return;

    // Same destination as last time — a duplicate event, not a new navigation.
    if (state.lastEmittedUrl === normalised) return;

    // Caused by a click we already recorded.
    const sinceClick = this.deps.now() - state.lastClickAt;
    if (state.lastClickAt > 0 && sinceClick <= CLICK_SUPPRESSION_MS) {
      // Still update the URL so a later genuine navigation isn't mistaken for
      // a duplicate of the pre-click page.
      state.lastEmittedUrl = normalised;
      return;
    }

    state.lastEmittedUrl = normalised;

    await this.deps.emitStep({
      tabId,
      url,
      title: buildNavTitle(candidate),
    });
  }

  private state(tabId: number): TabNavState {
    let s = this.tabs.get(tabId);
    if (!s) {
      s = { lastEmittedUrl: null, lastClickAt: 0, timer: null, pending: null };
      this.tabs.set(tabId, s);
    }
    return s;
  }
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Build a readable step title.
 * Prefers the document title, falls back to a tidy host + path.
 */
export function buildNavTitle(candidate: NavCandidate): string {
  const title = candidate.title?.trim();
  if (title) return `Navigate to "${clampTitle(title)}"`;
  return `Navigate to "${describeUrl(candidate.url)}"`;
}

/**
 * Normalise a URL for duplicate detection.
 * The hash is dropped for full page loads but kept for SPA routes, since a
 * hash change IS the navigation in many single-page apps.
 */
export function normaliseUrl(url: string): string {
  try {
    const u = new URL(url);
    // Trailing slash differences shouldn't count as a new page.
    const path = u.pathname.replace(/\/+$/, '') || '/';
    return `${u.origin}${path}${u.search}${u.hash}`;
  } catch {
    return url;
  }
}

/** Pages we never announce: browser internals and blank tabs. */
export function isRecordableUrl(url: string): boolean {
  if (!url) return false;
  return (
    !url.startsWith('chrome://') &&
    !url.startsWith('chrome-extension://') &&
    !url.startsWith('devtools://') &&
    !url.startsWith('about:') &&
    !url.startsWith('edge://') &&
    url !== 'about:blank'
  );
}

/** Human-readable label derived from a URL when no title is available. */
export function describeUrl(url: string): string {
  try {
    const u = new URL(url);
    const path = u.pathname === '/' ? '' : u.pathname.replace(/\/+$/, '');
    return clampTitle(`${u.hostname}${path}`);
  } catch {
    return clampTitle(url);
  }
}

function clampTitle(text: string, max = 60): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > max ? clean.slice(0, max) + '…' : clean;
}
