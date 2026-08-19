/**
 * Accessible-name resolver for DOM elements.
 *
 * Produces a concise human-readable label for any element, following a
 * priority chain that mirrors the accessible name computation spec:
 *
 *   aria-label → aria-labelledby → <label> for=… → alt / title → placeholder
 *   → own trimmed text content → role + tag fallback
 *
 * Uses composedPath() / getRootNode() so shadow-DOM targets resolve correctly.
 * Text is clamped to MAX_TEXT_LEN characters so giant containers don't dump
 * paragraphs of copy into the step title.
 */

const MAX_TEXT_LEN = 50;

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Return a short, human-readable description of the element.
 * Never throws — returns a fallback tag/role string on any error.
 */
export function describeElement(el: Element): string {
  try {
    return resolveLabel(el) || roleTagFallback(el);
  } catch {
    return roleTagFallback(el);
  }
}

/**
 * Build the full step title for a click interaction.
 * e.g. `Click on "Save changes"`
 */
export function describeClik(el: Element): string {
  return `Click on "${describeElement(el)}"`;
}

/**
 * Build the step title for a keyboard interaction.
 * e.g. `Press Ctrl+S`
 */
export function describeKey(combo: string): string {
  return `Press ${combo}`;
}

// ─── Text input descriptors ───────────────────────────────────────────────────

/** Max characters of a typed value to show in a step title. */
const MAX_VALUE_LEN = 40;

/**
 * Fields whose values must never be read, matched on `type`.
 */
const SENSITIVE_TYPES = new Set(['password']);

/**
 * autocomplete tokens that indicate sensitive data.
 * Covers payment fields and password managers.
 */
const SENSITIVE_AUTOCOMPLETE = [
  'cc-number',
  'cc-csc',
  'cc-exp',
  'cc-name',
  'current-password',
  'new-password',
  'one-time-code',
];

/**
 * Heuristic name/id patterns for sensitive fields that don't declare
 * type=password or an autocomplete token.
 */
const SENSITIVE_NAME_PATTERN =
  /pass(word|wd|phrase)?|pwd|secret|cvv|cvc|csc|card.?num|cardnumber|ssn|social.?security|tax.?id|pin\b|token|api.?key/i;

/**
 * Decide whether a form control's value is sensitive and must not be captured.
 *
 * Erring toward over-redaction is deliberate: a false positive costs a slightly
 * vaguer step title, a false negative writes a credential into a document the
 * user is about to share.
 */
export function isSensitiveField(el: Element): boolean {
  const input = el as HTMLInputElement;

  const type = input.type?.toLowerCase() ?? '';
  if (SENSITIVE_TYPES.has(type)) return true;

  const autocomplete = (el.getAttribute('autocomplete') ?? '').toLowerCase();
  if (SENSITIVE_AUTOCOMPLETE.some((token) => autocomplete.includes(token))) {
    return true;
  }

  // Some sites mark fields with data attributes instead.
  if (el.hasAttribute('data-sensitive') || el.hasAttribute('data-private')) {
    return true;
  }

  const name = input.name ?? '';
  const id = el.id ?? '';
  const ariaLabel = el.getAttribute('aria-label') ?? '';
  if (SENSITIVE_NAME_PATTERN.test(`${name} ${id} ${ariaLabel}`)) return true;

  return false;
}

/**
 * Title used at focus time, before the user has typed anything.
 * e.g. `Type into "Email address"`
 */
export function describeInputFocus(el: Element): string {
  return `Type into "${describeElement(el)}"`;
}

/**
 * Final title once the value is known.
 *
 * Sensitive fields never have their value read — the caller passes
 * `redacted: true` and the value is replaced with a generic noun.
 *
 * e.g. `Type "jane@example.com" into "Email address"`
 *      `Enter your password into "Password"`
 */
export function describeInputValue(
  el: Element,
  value: string,
  redacted: boolean,
): string {
  const label = describeElement(el);

  if (redacted) {
    return `Enter your password into "${label}"`;
  }

  const clean = value.replace(/\s+/g, ' ').trim();
  if (!clean) return `Type into "${label}"`;

  const shown =
    clean.length > MAX_VALUE_LEN ? clean.slice(0, MAX_VALUE_LEN) + '…' : clean;

  return `Type "${shown}" into "${label}"`;
}

/**
 * Title for a select/dropdown change.
 * e.g. `Select "Express shipping" from "Shipping method"`
 */
export function describeSelect(el: Element, optionText: string): string {
  const label = describeElement(el);
  const clean = optionText.replace(/\s+/g, ' ').trim();
  return clean
    ? `Select "${clamp(clean)}" from "${label}"`
    : `Change "${label}"`;
}

/**
 * Title for a checkbox/radio toggle.
 * e.g. `Check "Remember me"` / `Uncheck "Remember me"`
 */
export function describeToggle(el: Element, checked: boolean): string {
  const label = describeElement(el);
  const input = el as HTMLInputElement;
  if (input.type?.toLowerCase() === 'radio') {
    return `Select "${label}"`;
  }
  return `${checked ? 'Check' : 'Uncheck'} "${label}"`;
}

// ─── Scroll / keyboard / hover descriptors ───────────────────────────────────

/**
 * Title for a scroll gesture.
 * Names whatever is now under the middle of the viewport so the reader has an
 * anchor, rather than an opaque pixel offset.
 */
export function describeScroll(
  direction: 'down' | 'up',
  landmark: Element | null,
): string {
  const verb = direction === 'down' ? 'Scroll down' : 'Scroll up';
  if (!landmark) return verb;
  const label = describeElement(landmark);
  return label ? `${verb} to "${label}"` : verb;
}

/**
 * Build a readable modifier-key combo from a keydown event.
 * Returns null when the event is ordinary typing rather than a shortcut.
 *
 * Plain characters and Shift+character are excluded: those are text entry,
 * which the input tracker already records as one clean step per field.
 */
export function buildKeyCombo(e: {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}): string | null {
  const key = e.key;

  // A modifier pressed on its own is not a shortcut.
  if (['Control', 'Meta', 'Alt', 'Shift', 'CapsLock', 'Dead'].includes(key)) {
    return null;
  }

  const hasCommandModifier = e.ctrlKey || e.metaKey || e.altKey;

  // Standalone keys that are meaningful without a modifier.
  const standalone = /^(Escape|F\d{1,2}|PageUp|PageDown|Home|End)$/.test(key);

  if (!hasCommandModifier && !standalone) return null;

  const parts: string[] = [];
  if (e.ctrlKey) parts.push('Ctrl');
  if (e.metaKey) parts.push('Cmd');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');
  parts.push(normaliseKeyName(key));

  return parts.join('+');
}

function normaliseKeyName(key: string): string {
  if (key === ' ') return 'Space';
  if (key === 'ArrowUp') return 'Up';
  if (key === 'ArrowDown') return 'Down';
  if (key === 'ArrowLeft') return 'Left';
  if (key === 'ArrowRight') return 'Right';
  // Single characters read better uppercased: Ctrl+S, not Ctrl+s.
  if (key.length === 1) return key.toUpperCase();
  return key;
}

/**
 * Title for a hover that revealed something.
 * e.g. `Hover over "Products"`
 */
export function describeHover(el: Element): string {
  return `Hover over "${describeElement(el)}"`;
}

/** True for elements whose text content the user types into. */
export function isTextEntryField(el: Element): boolean {
  const tag = el.tagName.toLowerCase();
  if (tag === 'textarea') return true;
  if ((el as HTMLElement).isContentEditable) return true;
  if (tag !== 'input') return false;

  const type = (el as HTMLInputElement).type?.toLowerCase() ?? 'text';
  // Non-text input types are handled as clicks/toggles, not typing.
  return !['button', 'submit', 'reset', 'checkbox', 'radio', 'file', 'image', 'range', 'color'].includes(
    type,
  );
}

// ─── Label resolution ─────────────────────────────────────────────────────────

function resolveLabel(el: Element): string {
  // 1. aria-label (direct attribute)
  const ariaLabel = el.getAttribute('aria-label')?.trim();
  if (ariaLabel) return clamp(ariaLabel);

  // 2. aria-labelledby — ids pointing to other elements
  const labelledBy = el.getAttribute('aria-labelledby')?.trim();
  if (labelledBy) {
    const root = getRoot(el);
    const text = labelledBy
      .split(/\s+/)
      .map((id) => root.getElementById(id)?.textContent?.trim() ?? '')
      .filter(Boolean)
      .join(' ');
    if (text) return clamp(text);
  }

  // 3. <label for="id"> association
  const id = el.id;
  if (id) {
    const root = getRoot(el);
    const label = root.querySelector(`label[for="${cssEscape(id)}"]`) as HTMLLabelElement | null;
    if (label) {
      const text = extractText(label, el);
      if (text) return clamp(text);
    }
  }

  // 4. Implicit <label> wrapping ancestor
  const implicitLabel = el.closest('label');
  if (implicitLabel) {
    const text = extractText(implicitLabel, el);
    if (text) return clamp(text);
  }

  // 5. alt / title (images, inputs)
  const alt = (el as HTMLImageElement).alt?.trim();
  if (alt) return clamp(alt);

  const title = el.getAttribute('title')?.trim();
  if (title) return clamp(title);

  // 6. placeholder (inputs, textareas)
  const placeholder = (el as HTMLInputElement).placeholder?.trim();
  if (placeholder) return clamp(placeholder);

  // 7. value for buttons/submits
  const inputEl = el as HTMLInputElement;
  if (
    inputEl.tagName === 'INPUT' &&
    (inputEl.type === 'button' || inputEl.type === 'submit' || inputEl.type === 'reset')
  ) {
    const val = inputEl.value?.trim();
    if (val) return clamp(val);
  }

  // 8. Own visible text content — but not for form controls whose text
  //    is their option list rather than their label (select, datalist).
  const tag = el.tagName.toUpperCase();
  if (tag !== 'SELECT' && tag !== 'DATALIST') {
    const ownText = collectVisibleText(el);
    if (ownText) return clamp(ownText);
  }

  return '';
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Get the root node cast to a type that supports getElementById and querySelector.
 * Falls back to ownerDocument for detached subtrees (e.g. in tests).
 */
function getRoot(el: Element): Document | ShadowRoot {
  const root = el.getRootNode();
  if (root instanceof ShadowRoot || root instanceof Document) {
    return root;
  }
  // Detached subtree — fall back to ownerDocument so getElementById works.
  return el.ownerDocument;
}

/**
 * Extract text from a label element, excluding the text of the labelled
 * control itself (so "Email <input>" → "Email", not "Email someone@x.com").
 */
function extractText(label: Element, control: Element): string {
  const clone = label.cloneNode(true) as Element;
  // Remove any child that matches the control's tag + id combination.
  const controlId = control.id;
  if (controlId) {
    const inner = clone.querySelector(`#${cssEscape(controlId)}`);
    inner?.remove();
  }
  // Also remove input/select/textarea children generically.
  for (const child of Array.from(
    clone.querySelectorAll('input,select,textarea'),
  )) {
    child.remove();
  }
  return (clone.textContent ?? '').trim();
}

/**
 * Walk the element's subtree and collect visible text, skipping
 * script, style, and noscript nodes.
 */
function collectVisibleText(el: Element): string {
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'SVG']);
  const parts: string[] = [];

  function walk(node: Node): void {
    if (node.nodeType === Node.TEXT_NODE) {
      const t = node.textContent?.trim();
      if (t) parts.push(t);
      return;
    }
    if (node.nodeType === Node.ELEMENT_NODE) {
      const tag = (node as Element).tagName;
      if (SKIP.has(tag)) return;
      for (const child of Array.from(node.childNodes)) {
        walk(child);
      }
    }
  }

  walk(el);
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

/** Role-based fallback label when no accessible name can be found. */
function roleTagFallback(el: Element): string {
  const role = el.getAttribute('role');
  if (role) return role;

  const tag = el.tagName.toLowerCase();
  const type = (el as HTMLInputElement).type?.toLowerCase();

  if (tag === 'button') return 'button';
  if (tag === 'a') return 'link';
  if (tag === 'input') return type ? `${type} field` : 'field';
  if (tag === 'select') return 'dropdown';
  if (tag === 'textarea') return 'text area';
  if (tag === 'img') return 'image';
  return tag;
}

/**
 * Minimal CSS identifier escaper — replaces CSS.escape which isn't
 * available in all environments (Node.js, some older jsdom versions).
 * Handles the common case of escaping characters that are special in
 * CSS selectors within an attribute value context.
 */
function cssEscape(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(value);
  }
  // Manual fallback: escape characters that need escaping in CSS selectors.
  return value.replace(/([!"#$%&'()*+,./:;<=>?@[\\\]^`{|}~])/g, '\\$1');
}

function clamp(text: string): string {
  const trimmed = text.replace(/\s+/g, ' ').trim();
  return trimmed.length > MAX_TEXT_LEN
    ? trimmed.slice(0, MAX_TEXT_LEN) + '…'
    : trimmed;
}
