/**
 * Cross-origin iframe coordinate translation.
 *
 * THE PROBLEM
 * A content script inside an iframe measures elements with
 * getBoundingClientRect(), which is relative to that FRAME's viewport. But the
 * screenshot comes from chrome.tabs.captureVisibleTab, which captures the
 * TOP-LEVEL viewport. Without translation, a highlight drawn for an element
 * inside an iframe lands in the wrong place — off by the iframe's position, and
 * compounding for nested frames.
 *
 * Same-origin frames could just walk `window.parent.document`. Cross-origin
 * frames cannot, so the offset has to be requested from the parent, which is
 * the only party that can measure the <iframe> element itself.
 *
 * THE HANDSHAKE
 *   child                                   parent
 *     |-- postMessage REQUEST_OFFSET ------->|
 *     |                                      | find the <iframe> whose
 *     |                                      | contentWindow === event.source
 *     |                                      | measure its content-box origin
 *     |                                      | recursively ask ITS parent
 *     |<------- postMessage OFFSET_RESULT ---|
 *
 * Recursion terminates at the top frame, which answers {0, 0}.
 *
 * TRUST
 * The reply is only accepted if it carries the exact nonce this frame
 * generated, which stops unrelated frames or page scripts from injecting bogus
 * offsets. A malicious *parent* could still report a wrong offset, but the only
 * consequence is a misplaced highlight in a recording of that same page — no
 * data crosses an origin boundary in either direction. Requests are answered
 * only for windows that are genuinely this document's own child frames.
 */

const PROTOCOL = '__actionRecorderFrameOffset';

/** Give up waiting for a parent this long and fall back to an inexact offset. */
export const OFFSET_TIMEOUT_MS = 400;

// ─── Types ────────────────────────────────────────────────────────────────────

export interface FrameOffset {
  x: number;
  y: number;
  /** How many frames up the chain were traversed. 0 = top frame. */
  depth: number;
  /**
   * False when any ancestor failed to respond, meaning x/y are a best-effort
   * partial sum. Callers can flag the step rather than silently mis-highlight.
   */
  exact: boolean;
  /**
   * Size of the TOP-LEVEL viewport, reported by the top frame and passed down.
   *
   * A child frame's own window.innerWidth is the frame's width, which would
   * make the capture-scale calculation (bitmapWidth / viewportWidth) badly
   * wrong for framed content. A cross-origin child cannot read
   * window.top.innerWidth, so the top frame has to send it.
   */
  topViewport: { width: number; height: number } | null;
}

interface OffsetRequest {
  [PROTOCOL]: 'REQUEST_OFFSET';
  nonce: string;
}

interface OffsetResult {
  [PROTOCOL]: 'OFFSET_RESULT';
  nonce: string;
  x: number;
  y: number;
  depth: number;
  exact: boolean;
  topViewport: { width: number; height: number } | null;
}

// ─── Message guards (pure, unit-tested) ───────────────────────────────────────

export function isOffsetRequest(data: unknown): data is OffsetRequest {
  return (
    typeof data === 'object' &&
    data !== null &&
    (data as Record<string, unknown>)[PROTOCOL] === 'REQUEST_OFFSET' &&
    typeof (data as Record<string, unknown>)['nonce'] === 'string'
  );
}

export function isOffsetResult(data: unknown): data is OffsetResult {
  if (typeof data !== 'object' || data === null) return false;
  const d = data as Record<string, unknown>;
  return (
    d[PROTOCOL] === 'OFFSET_RESULT' &&
    typeof d['nonce'] === 'string' &&
    typeof d['x'] === 'number' &&
    typeof d['y'] === 'number' &&
    Number.isFinite(d['x']) &&
    Number.isFinite(d['y'])
  );
}

// ─── Geometry (pure, unit-tested) ─────────────────────────────────────────────

/**
 * Locate the <iframe> / <frame> element in `doc` whose contentWindow is
 * `source`. Returns null when `source` is not one of this document's children,
 * which is also the security check that stops us answering for strangers.
 */
export function findFrameElementFor(
  source: unknown,
  doc: Document,
): HTMLIFrameElement | HTMLFrameElement | null {
  const frames = doc.querySelectorAll<HTMLIFrameElement | HTMLFrameElement>(
    'iframe, frame',
  );
  for (const frame of Array.from(frames)) {
    try {
      if (frame.contentWindow === source) return frame;
    } catch {
      // Accessing contentWindow can throw in exotic cases — skip.
    }
  }
  return null;
}

/**
 * The offset of a frame's *content box* origin within its own document's
 * viewport.
 *
 * getBoundingClientRect() gives the border box, but a child frame's coordinate
 * origin starts inside the border and padding. Ignoring that shifts every
 * highlight in the frame by the border width, which is small but very visible
 * on framed widgets that draw a border.
 */
export function contentBoxOffset(
  frame: Element,
  getStyle: (el: Element) => { borderLeftWidth: string; borderTopWidth: string; paddingLeft: string; paddingTop: string },
): { x: number; y: number } {
  const rect = frame.getBoundingClientRect();
  const style = getStyle(frame);

  const borderLeft = parseFloat(style.borderLeftWidth) || 0;
  const borderTop = parseFloat(style.borderTopWidth) || 0;
  const paddingLeft = parseFloat(style.paddingLeft) || 0;
  const paddingTop = parseFloat(style.paddingTop) || 0;

  return {
    x: rect.left + borderLeft + paddingLeft,
    y: rect.top + borderTop + paddingTop,
  };
}

/** Combine an ancestor offset with this frame's own offset. */
export function composeOffset(
  parent: FrameOffset,
  own: { x: number; y: number },
): FrameOffset {
  return {
    x: parent.x + own.x,
    y: parent.y + own.y,
    depth: parent.depth + 1,
    exact: parent.exact,
    // The top viewport is decided by the top frame and passed straight through.
    topViewport: parent.topViewport,
  };
}

/** Translate frame-local bounds into top-level viewport coordinates. */
export function translateBounds(
  bounds: { x: number; y: number; width: number; height: number },
  offset: FrameOffset,
): { x: number; y: number; width: number; height: number } {
  return {
    x: bounds.x + offset.x,
    y: bounds.y + offset.y,
    width: bounds.width,
    height: bounds.height,
  };
}

// ─── Runtime handshake ────────────────────────────────────────────────────────

export const TOP_FRAME_OFFSET: FrameOffset = {
  x: 0,
  y: 0,
  depth: 0,
  exact: true,
  topViewport: null, // the top frame reads its own innerWidth/innerHeight
};

/** The top frame's answer to a child: zero offset plus its viewport size. */
function topFrameAnswer(win: Window): FrameOffset {
  return {
    x: 0,
    y: 0,
    depth: 0,
    exact: true,
    topViewport: { width: win.innerWidth, height: win.innerHeight },
  };
}

function makeNonce(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Ask this frame's ancestors for the offset of this frame's viewport origin
 * within the top-level viewport.
 *
 * Resolves immediately with {0,0} in the top frame. Falls back to an inexact
 * zero offset if the parent never answers, so recording keeps working rather
 * than dropping the step.
 */
export function requestFrameOffset(
  win: Window = window,
  timeoutMs = OFFSET_TIMEOUT_MS,
): Promise<FrameOffset> {
  // Top frame: nothing to translate, and it is the authority on viewport size.
  if (win === win.top || win.parent === win) {
    return Promise.resolve(topFrameAnswer(win));
  }

  return new Promise<FrameOffset>((resolve) => {
    const nonce = makeNonce();
    let settled = false;

    const onMessage = (event: MessageEvent): void => {
      if (settled) return;
      if (!isOffsetResult(event.data)) return;
      if (event.data.nonce !== nonce) return; // not our reply
      // Only our own parent may answer us.
      if (event.source !== win.parent) return;

      settled = true;
      win.removeEventListener('message', onMessage);
      clearTimeout(timer);
      resolve({
        x: event.data.x,
        y: event.data.y,
        depth: typeof event.data.depth === 'number' ? event.data.depth : 1,
        exact: event.data.exact !== false,
        topViewport: event.data.topViewport ?? null,
      });
    };

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      win.removeEventListener('message', onMessage);
      // Best effort: no translation, flagged inexact.
      resolve({ x: 0, y: 0, depth: 1, exact: false, topViewport: null });
    }, timeoutMs);

    win.addEventListener('message', onMessage);

    const request: OffsetRequest = { [PROTOCOL]: 'REQUEST_OFFSET', nonce };
    try {
      // '*' is required: we cannot know a cross-origin parent's origin, and the
      // payload contains no sensitive data — only a random nonce.
      win.parent.postMessage(request, '*');
    } catch {
      settled = true;
      win.removeEventListener('message', onMessage);
      clearTimeout(timer);
      resolve({ x: 0, y: 0, depth: 1, exact: false, topViewport: null });
    }
  });
}

/**
 * Answer offset requests from this document's child frames.
 *
 * Every frame installs this, which is what makes arbitrary nesting depth work:
 * a middle frame answers its child by first asking its own parent.
 *
 * Returns a disposer.
 */
export function installFrameOffsetResponder(win: Window = window): () => void {
  const onMessage = (event: MessageEvent): void => {
    if (!isOffsetRequest(event.data)) return;

    const source = event.source;
    if (!source) return;

    // Security: only answer for windows that really are our child frames.
    const frame = findFrameElementFor(source, win.document);
    if (!frame) return;

    const nonce = event.data.nonce;

    void (async () => {
      const own = contentBoxOffset(frame, (el) => win.getComputedStyle(el));
      // Recurse upward so nesting composes correctly.
      const parentOffset = await requestFrameOffset(win);
      const combined = composeOffset(parentOffset, own);

      const reply: OffsetResult = {
        [PROTOCOL]: 'OFFSET_RESULT',
        nonce,
        x: combined.x,
        y: combined.y,
        depth: combined.depth,
        exact: combined.exact,
        topViewport: combined.topViewport,
      };

      try {
        (source as Window).postMessage(reply, '*');
      } catch {
        // Child went away.
      }
    })();
  };

  win.addEventListener('message', onMessage);
  return () => win.removeEventListener('message', onMessage);
}
