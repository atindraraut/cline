/**
 * Typed message contracts for the Action Recorder extension.
 *
 * All inter-context communication (content → SW, SW → panel, panel → SW)
 * goes through this module. Using a discriminated union means TypeScript
 * enforces the payload shape at every call-site, which is where this class
 * of extension typically breaks silently.
 *
 * Usage (send):
 *   import { sendMessage } from '~/messages';
 *   await sendMessage({ type: 'CAPTURE_STEP', payload: { ... } });
 *
 * Usage (receive — SW / panel):
 *   import { onMessage } from '~/messages';
 *   onMessage('CAPTURE_STEP', async (payload, sender) => { ... });
 */

// ─── Payload shapes ───────────────────────────────────────────────────────────

/** Bounding box in CSS pixels, relative to the top-level viewport. */
export interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Metadata sent from the content script when an interaction is detected. */
export interface CaptureStepPayload {
  /** Human-readable title generated from the element descriptor. */
  generatedTitle: string;
  /** Interaction type. */
  interactionType: 'click' | 'input' | 'navigate' | 'scroll' | 'key' | 'hover';
  /** Bounds of the target element in top-level viewport CSS pixels. */
  bounds: Bounds;
  /** Top-level viewport dimensions at the time of the event. */
  viewport: { width: number; height: number };
  /** window.devicePixelRatio of the page — kept as a DPR cross-check. */
  dpr: number;
  /** Chain of frameIds from the top frame to the frame where the event fired.
   *  Empty array means the event fired in the top frame. */
  frameChain: number[];
  /** Page URL at the time of the event. */
  url: string;
}

/** Sent from the panel to the SW to toggle the recording session. */
export interface SessionTogglePayload {
  /** true = start, false = stop */
  start: boolean;
}

/** Sent from the SW to the panel (and back to content) when session state changes. */
export interface SessionChangedPayload {
  isRecording: boolean;
}

/** Sent from a child frame to its parent to request the accumulated offset
 *  of its <iframe> element within the top-level viewport. */
export interface GetFrameOffsetPayload {
  /** The frameId of the child frame (provided by the SW via content-script
   *  injection; used to match against the window.frameId the parent knows). */
  sourceFrameId: number;
}

/** Response to GET_FRAME_OFFSET — the accumulated x/y offset. */
export interface FrameOffsetResponsePayload {
  x: number;
  y: number;
}

/** Sent from a panel export button; tells the SW to prepare blob data. */
export interface ExportRequestPayload {
  format: 'html' | 'markdown' | 'clipboard';
  /** Optional subset of step IDs; if omitted, all steps are exported. */
  stepIds?: string[];
}

/** Sent from the panel to re-take the screenshot for one step. */
export interface RecaptureStepPayload {
  stepId: string;
}

/** Response to CAPTURE_STEP so the sender can correlate follow-up updates. */
export interface CaptureStepResult {
  stepId: string | null;
}

/**
 * Sent from the content script to finalise a step's description after the
 * interaction completes (e.g. a text field's value is only known on blur).
 */
export interface UpdateStepPayload {
  stepId: string;
  title: string;
  /** True when the field's value was deliberately not read (password etc.). */
  redacted?: boolean;
}

/**
 * Sent from the content script to remove a step that turned out to be noise —
 * e.g. a field that was focused (and screenshotted) but never typed into.
 */
export interface DiscardStepPayload {
  stepId: string;
}

/** Result of a re-capture request. */
export interface RecaptureResult {
  ok: boolean;
  reason?: 'no-active-tab' | 'step-not-found' | 'capture-failed' | 'error';
}

// ─── Discriminated union ──────────────────────────────────────────────────────

export type ExtensionMessage =
  | { type: 'CAPTURE_STEP'; payload: CaptureStepPayload }
  | { type: 'SESSION_TOGGLE'; payload: SessionTogglePayload }
  | { type: 'SESSION_CHANGED'; payload: SessionChangedPayload }
  | { type: 'GET_FRAME_OFFSET'; payload: GetFrameOffsetPayload }
  | { type: 'FRAME_OFFSET_RESPONSE'; payload: FrameOffsetResponsePayload }
  | { type: 'EXPORT_REQUEST'; payload: ExportRequestPayload }
  | { type: 'RECAPTURE_STEP'; payload: RecaptureStepPayload }
  | { type: 'UPDATE_STEP'; payload: UpdateStepPayload }
  | { type: 'DISCARD_STEP'; payload: DiscardStepPayload };

/** Helper to extract the payload type for a given message type. */
export type PayloadFor<T extends ExtensionMessage['type']> = Extract<
  ExtensionMessage,
  { type: T }
>['payload'];

// ─── sendMessage ─────────────────────────────────────────────────────────────

/** Chrome's "receiving end does not exist" error text. */
const DEAD_CHANNEL_PATTERN =
  /could not establish connection|receiving end does not exist/i;

/**
 * Type-safe wrapper around chrome.runtime.sendMessage.
 *
 * Swallows the "receiving end does not exist" rejection that Chrome throws
 * when the side panel is closed — the sender should not crash when nobody
 * is listening.
 *
 * Returns the response cast to R, or undefined if the channel was dead.
 */
export async function sendMessage<R = unknown>(
  message: ExtensionMessage,
): Promise<R | undefined> {
  try {
    return (await chrome.runtime.sendMessage(message)) as R;
  } catch (err: unknown) {
    if (
      err instanceof Error &&
      DEAD_CHANNEL_PATTERN.test(err.message)
    ) {
      // Silent — expected when the panel or SW is not open.
      return undefined;
    }
    throw err;
  }
}

// ─── onMessage ────────────────────────────────────────────────────────────────

type AsyncHandler<T extends ExtensionMessage['type']> = (
  payload: PayloadFor<T>,
  sender: chrome.runtime.MessageSender,
) => Promise<unknown> | unknown;

/**
 * Type-safe wrapper around chrome.runtime.onMessage.addListener.
 *
 * IMPORTANT: Chrome ignores a Promise returned from an onMessage listener —
 * only returning `true` (synchronously) keeps the channel open for an async
 * response. This wrapper handles that correctly.
 *
 * Multiple handlers for the same message type can be registered; they all run.
 */
export function onMessage<T extends ExtensionMessage['type']>(
  type: T,
  handler: AsyncHandler<T>,
): void {
  chrome.runtime.onMessage.addListener(
    (
      message: unknown,
      sender: chrome.runtime.MessageSender,
      sendResponse: (response?: unknown) => void,
    ): true | undefined => {
      // Validate the message shape before dispatching.
      if (!isExtensionMessage(message) || message.type !== type) {
        return undefined; // Not ours — let other listeners handle it.
      }

      const result = handler(
        // The type system can't prove this cast inside the generic, but we've
        // already verified message.type === type in the guard above.
        (message as Extract<ExtensionMessage, { type: T }>).payload as unknown as PayloadFor<T>,
        sender,
      );

      if (result instanceof Promise) {
        result
          .then(sendResponse)
          .catch((err: unknown) => {
            console.error(`[onMessage] handler for ${type} threw:`, err);
            sendResponse(undefined);
          });
        // Return true to keep the message channel open until the promise settles.
        return true;
      }

      sendResponse(result);
      return undefined;
    },
  );
}

// ─── Type guard ───────────────────────────────────────────────────────────────

function isExtensionMessage(value: unknown): value is ExtensionMessage {
  return (
    typeof value === 'object' &&
    value !== null &&
    'type' in value &&
    typeof (value as { type: unknown }).type === 'string'
  );
}
