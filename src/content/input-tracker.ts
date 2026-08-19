/**
 * Text-input step tracking.
 *
 * The problem: a screenshot is only useful if it shows the field BEFORE it was
 * filled, but the step title is only accurate once the user has finished typing.
 * Those two facts are available at different moments.
 *
 * Flow:
 *   focusin  → capture the screenshot now (clean, empty field) and remember the
 *              step id the service worker assigns.
 *   input    → mark that the user actually typed something.
 *   focusout → if they typed, UPDATE_STEP with the final title including the
 *              value. If they never typed, DISCARD_STEP so merely tabbing
 *              through a form doesn't litter the guide with phantom steps.
 *
 * Coalescing: one field yields exactly one step regardless of keystroke count,
 * and re-focusing a field that already has a step updates that step instead of
 * appending a duplicate.
 *
 * Redaction: password / payment / secret-looking fields never have `.value`
 * read at all. The title says "Enter your password into ..." and the step is
 * flagged `redacted` so exports can be audited.
 */

import { sendMessage } from '../messages.js';
import type { CaptureStepResult } from '../messages.js';
import {
  describeInputFocus,
  describeInputValue,
  describeSelect,
  describeToggle,
  isSensitiveField,
  isTextEntryField,
} from './describe.js';

// ─── Per-field tracking state ─────────────────────────────────────────────────

interface FieldState {
  /** Step id assigned by the service worker, or null while in-flight. */
  stepId: string | null;
  /** Resolves once the step id is known, so focusout can await it. */
  stepIdReady: Promise<string | null>;
  /** True once at least one input/beforeinput event fired for this focus. */
  didType: boolean;
  /** True when this field's value must never be read. */
  sensitive: boolean;
}

/**
 * WeakMap so detached DOM nodes are collected automatically — important on
 * SPA pages that recreate form fields on every render.
 */
const fieldStates = new WeakMap<Element, FieldState>();

/** The element currently focused, if it is a tracked text field. */
let activeField: Element | null = null;

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface InputTrackerDeps {
  /** Returns true while a recording session is active AND the page is allowed. */
  isRecording: () => boolean;
  /** Returns the frame chain for the current frame. */
  getFrameChain: () => number[];
  /**
   * Translate frame-local bounds into TOP-LEVEL viewport coordinates.
   * Identity in the top frame; adds the iframe offset chain inside a frame.
   */
  toTopLevelBounds?: (rect: Rect) => Rect;
  /** Size of the TOP-LEVEL viewport (not this frame's). */
  getViewport?: () => { width: number; height: number };
  /**
   * When redactAllInputs is on, NO typed value is ever read — not just the ones
   * that look sensitive.
   */
  getSettings?: () => { redactAllInputs: boolean };
  /**
   * Wraps a capture round trip so the on-page recording banner stays hidden
   * for its whole duration and cannot appear in the screenshot.
   */
  withCaptureHidden?: <T>(run: () => Promise<T>) => Promise<T>;
}

/** Run a capture through the indicator suppression wrapper when provided. */
function guarded<T>(deps: InputTrackerDeps, run: () => Promise<T>): Promise<T> {
  return deps.withCaptureHidden ? deps.withCaptureHidden(run) : run();
}

/**
 * Whether this field's value must not be read.
 * A global redaction setting overrides per-field heuristics entirely.
 */
function mustRedact(el: Element, deps: InputTrackerDeps): boolean {
  if (deps.getSettings?.().redactAllInputs) return true;
  return isSensitiveField(el);
}

/** Defaults used when the caller doesn't supply frame-aware helpers. */
function boundsOf(el: Element, deps: InputTrackerDeps): Rect {
  const r = el.getBoundingClientRect();
  const local: Rect = { x: r.left, y: r.top, width: r.width, height: r.height };
  return deps.toTopLevelBounds ? deps.toTopLevelBounds(local) : local;
}

function viewportOf(deps: InputTrackerDeps): { width: number; height: number } {
  return deps.getViewport
    ? deps.getViewport()
    : { width: window.innerWidth, height: window.innerHeight };
}

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Attach the tracker to the document.
 *
 * Returns a disposer that removes every listener. Callers should hold onto it
 * so the tracker can be torn down (SPA unmount, and test isolation — without
 * this, listeners accumulate on the shared document and every field records
 * duplicate steps).
 */
export function installInputTracker(deps: InputTrackerDeps): () => void {
  // focusin/focusout bubble (unlike focus/blur), so a single document-level
  // listener covers dynamically added fields without re-binding.
  const handleFocusIn = (e: Event) => onFocusIn(e, deps);
  const handleFocusOut = (e: Event) => onFocusOut(e, deps);
  const handleInput = (e: Event) => onInput(e);
  const handleChange = (e: Event) => onChange(e, deps);

  document.addEventListener('focusin', handleFocusIn, true);
  document.addEventListener('focusout', handleFocusOut, true);
  document.addEventListener('input', handleInput, true);
  document.addEventListener('change', handleChange, true);

  return () => {
    document.removeEventListener('focusin', handleFocusIn, true);
    document.removeEventListener('focusout', handleFocusOut, true);
    document.removeEventListener('input', handleInput, true);
    document.removeEventListener('change', handleChange, true);
    activeField = null;
  };
}

/** Exposed for tests. */
export function getActiveField(): Element | null {
  return activeField;
}

// ─── Handlers ─────────────────────────────────────────────────────────────────

function onFocusIn(e: Event, deps: InputTrackerDeps): void {
  if (!deps.isRecording()) return;

  const target = resolveTarget(e);
  if (!target || !isTextEntryField(target)) return;

  activeField = target;

  // Re-focusing a field that already has a step: keep the existing step and
  // just reset the typing flag, so the guide keeps one step per field.
  const existing = fieldStates.get(target);
  if (existing && existing.stepId !== null) {
    existing.didType = false;
    return;
  }

  const sensitive = mustRedact(target, deps);

  // Fire the capture now — this is the screenshot of the empty field.
  const inFlight = guarded(deps, () =>
    sendMessage<CaptureStepResult>({
      type: 'CAPTURE_STEP',
      payload: {
        generatedTitle: describeInputFocus(target),
        interactionType: 'input',
        bounds: boundsOf(target, deps),
        viewport: viewportOf(deps),
        dpr: window.devicePixelRatio || 1,
        frameChain: deps.getFrameChain(),
        url: location.href,
      },
    }),
  ).then((res) => {
    const id = res?.stepId ?? null;
    const state = fieldStates.get(target);
    if (state) state.stepId = id;
    return id;
  });

  fieldStates.set(target, {
    stepId: null,
    stepIdReady: inFlight,
    didType: false,
    sensitive,
  });
}

function onInput(e: Event): void {
  const target = resolveTarget(e);
  if (!target) return;
  const state = fieldStates.get(target);
  if (state) state.didType = true;
}

function onFocusOut(e: Event, deps: InputTrackerDeps): void {
  if (!deps.isRecording()) return;

  const target = resolveTarget(e);
  if (!target || !isTextEntryField(target)) return;

  if (activeField === target) activeField = null;

  const state = fieldStates.get(target);
  if (!state) return;

  void finaliseField(target, state);
}

function onChange(e: Event, deps: InputTrackerDeps): void {
  if (!deps.isRecording()) return;

  const target = resolveTarget(e);
  if (!target) return;

  const tag = target.tagName.toLowerCase();

  // <select> → one step describing the chosen option.
  if (tag === 'select') {
    const select = target as HTMLSelectElement;
    const optionText =
      select.selectedOptions[0]?.textContent?.trim() ?? select.value;
    emitSimpleStep(target, describeSelect(target, optionText), deps);
    return;
  }

  // Checkbox / radio → one step describing the new state.
  if (tag === 'input') {
    const input = target as HTMLInputElement;
    const type = input.type?.toLowerCase() ?? '';
    if (type === 'checkbox' || type === 'radio') {
      emitSimpleStep(target, describeToggle(target, input.checked), deps);
      return;
    }
  }

  // Text fields: `change` fires before `focusout` in some flows (e.g. Enter),
  // so finalise here too. finaliseField is idempotent.
  if (isTextEntryField(target)) {
    const state = fieldStates.get(target);
    if (state) void finaliseField(target, state);
  }
}

// ─── Finalisation ─────────────────────────────────────────────────────────────

/** Guard so change+focusout don't both finalise the same field twice. */
const finalised = new WeakSet<Element>();

async function finaliseField(target: Element, state: FieldState): Promise<void> {
  if (finalised.has(target)) return;
  finalised.add(target);

  // Wait for the service worker to tell us which step this was.
  const stepId = state.stepId ?? (await state.stepIdReady);

  if (!stepId) {
    // Capture never produced a step (not recording, restricted page, etc.).
    cleanup(target);
    return;
  }

  if (!state.didType) {
    // Focused but never typed — remove the phantom step.
    await sendMessage({ type: 'DISCARD_STEP', payload: { stepId } });
    fieldStates.delete(target);
    finalised.delete(target);
    return;
  }

  // Read the value ONLY for non-sensitive fields.
  const value = state.sensitive ? '' : readValue(target);
  const title = describeInputValue(target, value, state.sensitive);

  await sendMessage({
    type: 'UPDATE_STEP',
    payload: { stepId, title, redacted: state.sensitive },
  });

  // Keep stepId so a later re-focus updates the same step, but allow
  // finalisation to happen again.
  finalised.delete(target);
}

function cleanup(target: Element): void {
  fieldStates.delete(target);
  finalised.delete(target);
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

/** Emit a one-shot step (select / toggle) with no follow-up update. */
function emitSimpleStep(
  target: Element,
  title: string,
  deps: InputTrackerDeps,
): void {
  void guarded(deps, () =>
    sendMessage({
      type: 'CAPTURE_STEP',
      payload: {
        generatedTitle: title,
        interactionType: 'input',
        bounds: boundsOf(target, deps),
        viewport: viewportOf(deps),
        dpr: window.devicePixelRatio || 1,
        frameChain: deps.getFrameChain(),
        url: location.href,
      },
    }),
  );
}

/** Read the current text of a field. Never called for sensitive fields. */
function readValue(el: Element): string {
  if ((el as HTMLElement).isContentEditable) {
    return el.textContent ?? '';
  }
  return (el as HTMLInputElement | HTMLTextAreaElement).value ?? '';
}

/**
 * Resolve the real event target, piercing shadow roots via composedPath.
 */
function resolveTarget(e: Event): Element | null {
  const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
  const first = path[0];
  if (first instanceof Element) return first;
  return e.target instanceof Element ? e.target : null;
}
