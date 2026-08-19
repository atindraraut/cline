/**
 * Content script — entry point.
 *
 * Task 3: Reads recording state from storage.session on init.
 * Task 4: Detects pointerdown (capture phase) and sends CAPTURE_STEP to the SW.
 *
 * Listening on pointerdown in the capture phase (before the default action)
 * ensures the screenshot captures the pre-interaction DOM state — a button
 * highlight before it disappears, a dropdown before it opens, etc.
 */

import { onMessage, sendMessage } from '../messages.js';
import { describeClik, isTextEntryField } from './describe.js';
import { installInputTracker } from './input-tracker.js';
import {
  installFrameOffsetResponder,
  requestFrameOffset,
  translateBounds,
  TOP_FRAME_OFFSET,
  type FrameOffset,
} from './frame-offset.js';
import { installOptionalEventTrackers } from './optional-events.js';
import {
  DEFAULT_SETTINGS,
  getSettings,
  onSettingsChanged,
  isBlocked,
  type RecorderSettings,
} from '../settings.js';
import {
  showIndicator,
  hideIndicator,
  destroyIndicator,
  withCaptureHidden,
} from './indicator.js';

// ─── Session state ────────────────────────────────────────────────────────────

const SESSION_KEY = 'recordingSession';

interface SessionState {
  isRecording: boolean;
  sessionId: string | null;
}

let isRecording = false;

async function init(): Promise<void> {
  try {
    const result = await chrome.storage.session.get(SESSION_KEY);
    const state = result[SESSION_KEY] as SessionState | undefined;
    isRecording = state?.isRecording ?? false;
    console.log(`[Content] init — isRecording: ${isRecording}`, location.href);
  } catch (err) {
    console.warn('[Content] could not read session state:', err);
    isRecording = false;
  }
}

/**
 * Track recording state via chrome.storage.session.onChanged.
 *
 * IMPORTANT: chrome.runtime.sendMessage() from the service worker does NOT
 * reach content scripts — it only delivers to extension pages (side panel,
 * popup, options). Relying on a SESSION_CHANGED message here left this flag
 * permanently stale, so recording silently captured nothing.
 *
 * storage.onChanged fires in every content script in every frame, works after
 * a service-worker restart, and needs no tab bookkeeping. It requires
 * setAccessLevel('TRUSTED_AND_UNTRUSTED_CONTEXTS') on the session area, which
 * the service worker sets at startup.
 */
chrome.storage.session.onChanged.addListener((changes) => {
  const change = changes[SESSION_KEY];
  if (!change) return;
  const next = change.newValue as SessionState | undefined;
  const recording = next?.isRecording ?? false;
  if (recording !== isRecording) {
    isRecording = recording;
    console.log(`[Content] storage.onChanged — isRecording: ${isRecording}`);
    syncIndicator();
  }
});

// Secondary path: direct tab message from the SW (fast, and a safety net if
// the storage listener is ever unavailable).
onMessage('SESSION_CHANGED', ({ isRecording: recording }) => {
  isRecording = recording;
  console.log(`[Content] SESSION_CHANGED — isRecording: ${isRecording}`);
  syncIndicator();
});

export function getIsRecording(): boolean {
  return isRecording;
}

/**
 * True for controls whose steps are produced by the input tracker rather than
 * the click handler: text fields, selects, checkboxes and radios.
 */
function isOwnedByInputTracker(el: Element): boolean {
  if (isTextEntryField(el)) return true;
  const tag = el.tagName.toLowerCase();
  if (tag === 'select') return true;
  if (tag === 'input') {
    const type = (el as HTMLInputElement).type?.toLowerCase() ?? '';
    return type === 'checkbox' || type === 'radio';
  }
  return false;
}

// ─── Frame offset (Task 12) ───────────────────────────────────────────────────

const isTopFrame = window === window.top;

/**
 * Cached offset of this frame's viewport within the top-level viewport.
 *
 * Cached because the handshake is asynchronous and pointerdown handlers need it
 * synchronously; a stale value is refreshed on scroll/resize. The top frame
 * never needs a handshake at all.
 */
let cachedOffset: FrameOffset = TOP_FRAME_OFFSET;

async function refreshFrameOffset(): Promise<void> {
  if (isTopFrame) return;
  try {
    cachedOffset = await requestFrameOffset(window);
  } catch {
    cachedOffset = { x: 0, y: 0, depth: 1, exact: false, topViewport: null };
  }
}

/**
 * Convert frame-local bounds to top-level viewport coordinates, which is what
 * captureVisibleTab's image is in.
 */
function toTopLevelBounds(rect: {
  x: number;
  y: number;
  width: number;
  height: number;
}): { x: number; y: number; width: number; height: number } {
  if (isTopFrame) return rect;
  return translateBounds(rect, cachedOffset);
}

// Every frame answers its children, which is what makes nesting compose.
installFrameOffsetResponder(window);

if (!isTopFrame) {
  // Prime the cache, then keep it fresh — the iframe can move when the parent
  // scrolls or resizes.
  void refreshFrameOffset();

  let refreshTimer: ReturnType<typeof setTimeout> | null = null;
  const scheduleRefresh = (): void => {
    if (refreshTimer) clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => { void refreshFrameOffset(); }, 150);
  };

  window.addEventListener('resize', scheduleRefresh, { passive: true });
  // A pointerdown anywhere is a good moment to re-verify before we measure.
  window.addEventListener('pointerdown', scheduleRefresh, {
    passive: true,
    capture: true,
  });
}

/**
 * Size of the TOP-LEVEL viewport.
 *
 * captureScale is computed as bitmapWidth / viewport.width, so this must be the
 * top-level viewport, never the iframe's own. A cross-origin child cannot read
 * window.top.innerWidth, so the value arrives via the offset handshake; if that
 * failed we fall back to this frame's own size, which at least keeps the scale
 * in a sane range.
 */
function topLevelViewport(): { width: number; height: number } {
  if (isTopFrame) {
    return { width: window.innerWidth, height: window.innerHeight };
  }
  return (
    cachedOffset.topViewport ?? {
      width: window.innerWidth,
      height: window.innerHeight,
    }
  );
}

/** Exposed for tests / diagnostics. */
export function getFrameOffsetSnapshot(): FrameOffset {
  return cachedOffset;
}

// ─── Input tracking (Task 10) ────────────────────────────────────────────────

// ─── Settings (Task 13) ───────────────────────────────────────────────────────

/**
 * Cached settings. Read once on init and kept fresh via storage.onChanged, so
 * the opt-in trackers can consult them synchronously inside event handlers.
 */
let settings: RecorderSettings = { ...DEFAULT_SETTINGS };

void getSettings().then((s) => {
  settings = s;
  syncIndicator();
});

const uninstallSettingsWatch = onSettingsChanged((s) => {
  settings = s;
  syncIndicator();
});

// ─── Privacy gate (Task 17) ───────────────────────────────────────────────────

/**
 * True when this page must never be recorded.
 *
 * Checked in the content script so a blocked page does not even send a message,
 * and re-checked in the service worker before any screenshot is taken. Two
 * layers, because the consequence of a miss is a screenshot of a page the user
 * explicitly excluded.
 */
function isPageBlocked(): boolean {
  return isBlocked(location.href, settings.blocklist);
}

/** Recording is only live when a session is active AND this page is allowed. */
function canRecord(): boolean {
  return isRecording && !isPageBlocked();
}

// ─── Recording indicator ──────────────────────────────────────────────────────

function syncIndicator(): void {
  if (canRecord() && settings.showPageIndicator) {
    showIndicator();
  } else {
    hideIndicator();
  }
}

// ─── Tracker installation ─────────────────────────────────────────────────────

const trackerDeps = {
  // canRecord, not isRecording — a blocklisted page must record nothing.
  isRecording: canRecord,
  getFrameChain: () => [],
  toTopLevelBounds,
  getViewport: topLevelViewport,
};

const uninstallInputTracker = installInputTracker({
  ...trackerDeps,
  getSettings: () => settings,
  withCaptureHidden,
});

const uninstallOptionalTrackers = installOptionalEventTrackers({
  ...trackerDeps,
  getSettings: () => settings,
});

// If this content script is injected twice into the same document (static
// declaration plus an executeScript backfill), tear the previous listeners down
// so interactions aren't recorded twice.
interface RecorderGlobal {
  __actionRecorderCleanup?: () => void;
}
const g = globalThis as unknown as RecorderGlobal;
g.__actionRecorderCleanup?.();
g.__actionRecorderCleanup = (): void => {
  uninstallInputTracker();
  uninstallOptionalTrackers();
  uninstallSettingsWatch();
  destroyIndicator();
};

// ─── Interaction capture ──────────────────────────────────────────────────────

/**
 * Listen in the capture phase so we intercept the event before any handler
 * on the target has a chance to mutate the DOM (e.g. removing a button on
 * click). We do NOT call stopPropagation or preventDefault — we are observers,
 * not interceptors.
 */
document.addEventListener(
  'pointerdown',
  (e: PointerEvent) => {
    if (!canRecord()) return;
    // Only primary pointer (left click / tap) — ignore right-click, middle-click.
    if (e.button !== 0) return;

    // composedPath()[0] is the deepest real target, resolving through shadow roots.
    const path = e.composedPath();
    const target = path[0];
    if (!(target instanceof Element)) return;

    // Text fields, selects, checkboxes and radios are owned by the input
    // tracker, which produces a single well-described step per field. Emitting
    // a click step here as well would double-record every form interaction.
    if (isOwnedByInputTracker(target)) return;

    const rect = target.getBoundingClientRect();
    // Skip elements with zero area (invisible wrappers, portals, etc.)
    if (rect.width === 0 && rect.height === 0) return;

    const generatedTitle = describeClik(target);

    // withCaptureHidden keeps the on-page indicator hidden for the whole
    // round trip, so it can never appear in the screenshot.
    void withCaptureHidden(() =>
      sendMessage({
        type: 'CAPTURE_STEP',
        payload: {
          generatedTitle,
          interactionType: 'click',
          // Translated into TOP-LEVEL viewport coordinates — the screenshot is
          // of the top-level viewport, not this frame's.
          bounds: toTopLevelBounds({
            x: rect.left,
            y: rect.top,
            width: rect.width,
            height: rect.height,
          }),
          viewport: topLevelViewport(),
          dpr: window.devicePixelRatio || 1,
          frameChain: [],   // authoritative frameId is filled in by the SW
          url: location.href,
        },
      }),
    );
  },
  true, // capture phase
);

// ─── Enter key also counts as a click ────────────────────────────────────────

document.addEventListener(
  'keydown',
  (e: KeyboardEvent) => {
    if (!canRecord()) return;
    if (e.key !== 'Enter') return;

    const target = document.activeElement;
    if (!target || target === document.body) return;

    // Only treat Enter as a "click" on interactive elements that aren't
    // text inputs (those get their own step in Task 9).
    const tag = target.tagName.toLowerCase();
    const isTextInput =
      (tag === 'input' &&
        !['button', 'submit', 'reset', 'checkbox', 'radio'].includes(
          (target as HTMLInputElement).type?.toLowerCase() ?? '',
        )) ||
      tag === 'textarea';

    if (isTextInput) return;

    const rect = target.getBoundingClientRect();

    void withCaptureHidden(() =>
      sendMessage({
        type: 'CAPTURE_STEP',
        payload: {
          generatedTitle: describeClik(target),
          interactionType: 'click',
          bounds: toTopLevelBounds({
            x: rect.left,
            y: rect.top,
            width: rect.width,
            height: rect.height,
          }),
          viewport: topLevelViewport(),
          dpr: window.devicePixelRatio || 1,
          frameChain: [],
          url: location.href,
        },
      }),
    );
  },
  true,
);

void init();
