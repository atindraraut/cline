/**
 * In-page recording indicator.
 *
 * THE PROBLEM THIS SOLVES CAREFULLY
 * chrome.tabs.captureVisibleTab photographs the composited viewport, so a
 * banner drawn on the page would appear in EVERY screenshot — turning a
 * privacy affordance into a defect that ruins the output.
 *
 * The banner is therefore hidden for exactly as long as any capture is in
 * flight. The content script already awaits each CAPTURE_STEP round trip, so it
 * knows precisely when captures start and finish: a reference count is
 * incremented before sending and decremented when the promise settles. Hiding
 * happens synchronously BEFORE the message is sent, so the banner is already
 * gone by the time the service worker takes the screenshot.
 *
 * A time-based "hide for 1.2s" guess would be wrong, because the capture queue
 * throttles to 2/second and a queued capture can fire seconds later.
 *
 * The banner lives in a shadow root so page CSS cannot restyle it and page
 * scripts querying the DOM are unlikely to trip over it.
 */

const HOST_ID = '__action_recorder_indicator__';

let hostElement: HTMLElement | null = null;
let bannerElement: HTMLElement | null = null;

/**
 * Number of captures currently in flight. The banner is visible only when this
 * is zero, so it can never appear in a screenshot.
 */
let pendingCaptures = 0;

/** Whether recording is active and the banner is wanted at all. */
let enabled = false;

// ─── Public API ───────────────────────────────────────────────────────────────

/** Show the indicator (subject to capture suppression). */
export function showIndicator(): void {
  enabled = true;
  ensureBanner();
  applyVisibility();
}

/** Remove the indicator entirely. */
export function hideIndicator(): void {
  enabled = false;
  applyVisibility();
}

/** Tear the indicator out of the DOM. */
export function destroyIndicator(): void {
  enabled = false;
  pendingCaptures = 0;
  hostElement?.remove();
  hostElement = null;
  bannerElement = null;
}

/**
 * Wrap a capture round trip so the banner is hidden for its entire duration.
 *
 * Call as: await withCaptureHidden(() => sendMessage({ type: 'CAPTURE_STEP', ... }))
 */
export async function withCaptureHidden<T>(
  run: () => Promise<T>,
): Promise<T> {
  pendingCaptures += 1;
  // Synchronous, so the banner is already hidden before the message goes out.
  applyVisibility();
  try {
    return await run();
  } finally {
    pendingCaptures = Math.max(0, pendingCaptures - 1);
    applyVisibility();
  }
}

/** Exposed for tests. */
export function getIndicatorState(): {
  enabled: boolean;
  pendingCaptures: number;
  visible: boolean;
} {
  return {
    enabled,
    pendingCaptures,
    visible: bannerElement?.style.display !== 'none' && bannerElement !== null,
  };
}

// ─── Internals ────────────────────────────────────────────────────────────────

function applyVisibility(): void {
  if (!bannerElement) return;
  const shouldShow = enabled && pendingCaptures === 0;
  bannerElement.style.display = shouldShow ? 'flex' : 'none';
}

function ensureBanner(): void {
  if (bannerElement) return;
  if (typeof document === 'undefined' || !document.body) return;

  // Only the top frame draws a banner — one per tab, not one per iframe.
  if (window !== window.top) return;

  const host = document.createElement('div');
  host.id = HOST_ID;
  // The host itself must not affect layout or intercept input.
  host.style.cssText = 'all:initial;position:fixed;z-index:2147483647;top:0;left:0;width:0;height:0;';
  host.setAttribute('aria-hidden', 'true');

  const root = host.attachShadow({ mode: 'closed' });

  const banner = document.createElement('div');
  banner.setAttribute('role', 'status');
  banner.style.cssText = [
    'position:fixed',
    'top:12px',
    'left:50%',
    'transform:translateX(-50%)',
    'display:flex',
    'align-items:center',
    'gap:8px',
    'padding:6px 14px',
    'border-radius:9999px',
    'background:rgba(17,24,39,0.92)',
    'color:#fff',
    'font:600 12px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif',
    'letter-spacing:0.02em',
    'box-shadow:0 4px 14px rgba(0,0,0,0.25)',
    // Never swallow clicks meant for the page.
    'pointer-events:none',
    'user-select:none',
  ].join(';');

  const dot = document.createElement('span');
  dot.style.cssText =
    'width:8px;height:8px;border-radius:50%;background:#ef4444;flex:0 0 auto;';

  const label = document.createElement('span');
  label.textContent = 'Recording this tab';

  banner.appendChild(dot);
  banner.appendChild(label);
  root.appendChild(banner);

  document.body.appendChild(host);

  hostElement = host;
  bannerElement = banner;
  applyVisibility();
}
