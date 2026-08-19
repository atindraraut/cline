// @vitest-environment jsdom
/**
 * Task 10 — text input steps + redaction.
 *
 * The critical assertions here are the redaction ones: a password value must
 * never appear in ANY message the content script emits. Everything else is
 * about producing exactly one clean step per field.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  isSensitiveField,
  describeInputFocus,
  describeInputValue,
  describeSelect,
  describeToggle,
  isTextEntryField,
} from '../../src/content/describe.js';

// ─── Sensitive field detection ────────────────────────────────────────────────

describe('isSensitiveField', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  function el(html: string): Element {
    container.innerHTML = html;
    return container.firstElementChild!;
  }

  const sensitive: Array<[string, string]> = [
    ['type=password', '<input type="password" />'],
    ['autocomplete=current-password', '<input type="text" autocomplete="current-password" />'],
    ['autocomplete=new-password', '<input type="text" autocomplete="new-password" />'],
    ['autocomplete=cc-number', '<input type="text" autocomplete="cc-number" />'],
    ['autocomplete=cc-csc', '<input type="text" autocomplete="cc-csc" />'],
    ['autocomplete=one-time-code', '<input type="text" autocomplete="one-time-code" />'],
    ['name contains password', '<input type="text" name="user_password" />'],
    ['name contains pwd', '<input type="text" name="pwd" />'],
    ['name contains cvv', '<input type="text" name="cvv" />'],
    ['name contains cardNumber', '<input type="text" name="cardNumber" />'],
    ['name contains ssn', '<input type="text" name="ssn" />'],
    ['name contains secret', '<input type="text" name="client_secret" />'],
    ['name contains apiKey', '<input type="text" name="apiKey" />'],
    ['id contains pin', '<input type="text" id="pin" />'],
    ['aria-label mentions password', '<input type="text" aria-label="Your password" />'],
    ['data-sensitive attribute', '<input type="text" data-sensitive />'],
    ['data-private attribute', '<input type="text" data-private />'],
  ];

  for (const [label, html] of sensitive) {
    it(`flags ${label} as sensitive`, () => {
      expect(isSensitiveField(el(html))).toBe(true);
    });
  }

  const benign: Array<[string, string]> = [
    ['plain text input', '<input type="text" name="firstName" />'],
    ['email input', '<input type="email" name="email" />'],
    ['search input', '<input type="search" name="q" />'],
    ['textarea', '<textarea name="comment"></textarea>'],
    ['tel input', '<input type="tel" name="phone" />'],
    ['url input', '<input type="url" name="website" />'],
  ];

  for (const [label, html] of benign) {
    it(`does NOT flag ${label} as sensitive`, () => {
      expect(isSensitiveField(el(html))).toBe(false);
    });
  }
});

// ─── isTextEntryField ─────────────────────────────────────────────────────────

describe('isTextEntryField', () => {
  let container: HTMLDivElement;
  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
  });
  function el(html: string): Element {
    container.innerHTML = html;
    return container.firstElementChild!;
  }

  it('is true for text inputs', () => {
    expect(isTextEntryField(el('<input type="text" />'))).toBe(true);
  });
  it('is true for email/password/tel/search', () => {
    expect(isTextEntryField(el('<input type="email" />'))).toBe(true);
    expect(isTextEntryField(el('<input type="password" />'))).toBe(true);
    expect(isTextEntryField(el('<input type="tel" />'))).toBe(true);
    expect(isTextEntryField(el('<input type="search" />'))).toBe(true);
  });
  it('is true for textarea', () => {
    expect(isTextEntryField(el('<textarea></textarea>'))).toBe(true);
  });
  it('is true for contenteditable', () => {
    const div = el('<div contenteditable="true">x</div>') as HTMLElement;
    // jsdom does not implement isContentEditable; emulate it.
    Object.defineProperty(div, 'isContentEditable', { value: true });
    expect(isTextEntryField(div)).toBe(true);
  });
  it('is false for buttons, checkboxes and radios', () => {
    expect(isTextEntryField(el('<input type="button" />'))).toBe(false);
    expect(isTextEntryField(el('<input type="submit" />'))).toBe(false);
    expect(isTextEntryField(el('<input type="checkbox" />'))).toBe(false);
    expect(isTextEntryField(el('<input type="radio" />'))).toBe(false);
    expect(isTextEntryField(el('<input type="file" />'))).toBe(false);
  });
  it('is false for select and plain buttons', () => {
    expect(isTextEntryField(el('<select><option>a</option></select>'))).toBe(false);
    expect(isTextEntryField(el('<button>Go</button>'))).toBe(false);
  });
});

// ─── Title builders ───────────────────────────────────────────────────────────

describe('describeInputFocus', () => {
  let container: HTMLDivElement;
  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  it('uses the associated label', () => {
    container.innerHTML =
      '<label for="em">Email address</label><input id="em" type="email" />';
    const input = container.querySelector('input')!;
    expect(describeInputFocus(input)).toBe('Type into "Email address"');
  });

  it('falls back to the placeholder', () => {
    container.innerHTML = '<input type="text" placeholder="Search orders" />';
    const input = container.querySelector('input')!;
    expect(describeInputFocus(input)).toBe('Type into "Search orders"');
  });
});

describe('describeInputValue', () => {
  let container: HTMLDivElement;
  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  function input(html: string): Element {
    container.innerHTML = html;
    return container.querySelector('input, textarea')!;
  }

  it('includes the typed value for a normal field', () => {
    const el = input('<input type="email" aria-label="Email" />');
    expect(describeInputValue(el, 'jane@example.com', false)).toBe(
      'Type "jane@example.com" into "Email"',
    );
  });

  it('NEVER includes the value when redacted', () => {
    const el = input('<input type="password" aria-label="Password" />');
    const title = describeInputValue(el, 'hunter2-super-secret', true);
    expect(title).not.toContain('hunter2');
    expect(title).not.toContain('secret');
    expect(title).toBe('Enter your password into "Password"');
  });

  it('truncates very long values', () => {
    const el = input('<input type="text" aria-label="Notes" />');
    const long = 'x'.repeat(120);
    const title = describeInputValue(el, long, false);
    expect(title.length).toBeLessThan(80);
    expect(title).toContain('…');
  });

  it('normalises whitespace in the value', () => {
    const el = input('<input type="text" aria-label="Name" />');
    expect(describeInputValue(el, '  Jane   Doe  ', false)).toBe(
      'Type "Jane Doe" into "Name"',
    );
  });

  it('falls back to the focus title when the value is empty', () => {
    const el = input('<input type="text" aria-label="Name" />');
    expect(describeInputValue(el, '', false)).toBe('Type into "Name"');
  });
});

describe('describeSelect', () => {
  let container: HTMLDivElement;
  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  it('names the chosen option and the field', () => {
    container.innerHTML =
      '<label for="ship">Shipping method</label>' +
      '<select id="ship"><option>Express shipping</option></select>';
    const select = container.querySelector('select')!;
    expect(describeSelect(select, 'Express shipping')).toBe(
      'Select "Express shipping" from "Shipping method"',
    );
  });

  it('degrades gracefully with no option text', () => {
    container.innerHTML = '<select aria-label="Country"></select>';
    const select = container.querySelector('select')!;
    expect(describeSelect(select, '')).toBe('Change "Country"');
  });
});

describe('describeToggle', () => {
  let container: HTMLDivElement;
  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  it('says Check when a checkbox becomes checked', () => {
    container.innerHTML =
      '<label for="rm">Remember me</label><input id="rm" type="checkbox" />';
    const cb = container.querySelector('input')!;
    expect(describeToggle(cb, true)).toBe('Check "Remember me"');
  });

  it('says Uncheck when a checkbox becomes unchecked', () => {
    container.innerHTML =
      '<label for="rm">Remember me</label><input id="rm" type="checkbox" />';
    const cb = container.querySelector('input')!;
    expect(describeToggle(cb, false)).toBe('Uncheck "Remember me"');
  });

  it('says Select for radios regardless of state', () => {
    container.innerHTML =
      '<label for="r1">Standard</label><input id="r1" type="radio" />';
    const r = container.querySelector('input')!;
    expect(describeToggle(r, true)).toBe('Select "Standard"');
  });
});

// ─── Input tracker event sequences ────────────────────────────────────────────

describe('installInputTracker sequences', () => {
  let container: HTMLDivElement;
  let sent: Array<{ type: string; payload: Record<string, unknown> }>;

  beforeEach(async () => {
    vi.resetModules();
    container = document.createElement('div');
    document.body.appendChild(container);
    sent = [];

    // Fake chrome.runtime so sendMessage records instead of dispatching, and
    // CAPTURE_STEP resolves with a deterministic step id.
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
        session: {
          get: vi.fn(async () => ({})),
          onChanged: { addListener: vi.fn() },
        },
      },
    };
  });

  /** Disposers for trackers installed during a test. */
  let disposers: Array<() => void> = [];

  /** Install a fresh tracker on the current document. */
  async function install(isRecording = true) {
    const mod = await import('../../src/content/input-tracker.js');
    const dispose = mod.installInputTracker({
      isRecording: () => isRecording,
      getFrameChain: () => [],
    });
    disposers.push(dispose);
    return mod;
  }

  afterEach(() => {
    // Listeners live on the shared jsdom document, so they MUST be removed or
    // they accumulate and every subsequent test double-records.
    for (const d of disposers) d();
    disposers = [];
    container.remove();
  });

  /** Drain pending microtasks so the tracker's async work settles. */
  async function settle() {
    for (let i = 0; i < 10; i++) await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
    for (let i = 0; i < 10; i++) await Promise.resolve();
  }

  function fire(el: Element, type: string): void {
    el.dispatchEvent(new Event(type, { bubbles: true, composed: true }));
  }

  it('focus → type → blur produces exactly one step and one update', async () => {
    await install();
    container.innerHTML =
      '<label for="em">Email address</label><input id="em" type="email" />';
    const input = container.querySelector('input')! as HTMLInputElement;

    fire(input, 'focusin');
    await settle();

    input.value = 'jane@example.com';
    fire(input, 'input');
    fire(input, 'focusout');
    await settle();

    const captures = sent.filter((m) => m.type === 'CAPTURE_STEP');
    const updates = sent.filter((m) => m.type === 'UPDATE_STEP');
    const discards = sent.filter((m) => m.type === 'DISCARD_STEP');

    expect(captures).toHaveLength(1);
    expect(updates).toHaveLength(1);
    expect(discards).toHaveLength(0);
    expect(updates[0]!.payload['title']).toBe(
      'Type "jane@example.com" into "Email address"',
    );
  });

  it('many keystrokes still produce exactly one step (coalescing)', async () => {
    await install();
    container.innerHTML = '<input type="text" aria-label="Name" />';
    const input = container.querySelector('input')! as HTMLInputElement;

    fire(input, 'focusin');
    await settle();

    for (const ch of 'Jane Doe') {
      input.value += ch;
      fire(input, 'input');
    }
    fire(input, 'focusout');
    await settle();

    expect(sent.filter((m) => m.type === 'CAPTURE_STEP')).toHaveLength(1);
    expect(sent.filter((m) => m.type === 'UPDATE_STEP')).toHaveLength(1);
  });

  it('focus with NO typing discards the phantom step', async () => {
    await install();
    container.innerHTML = '<input type="text" aria-label="Name" />';
    const input = container.querySelector('input')!;

    fire(input, 'focusin');
    await settle();
    fire(input, 'focusout');
    await settle();

    expect(sent.filter((m) => m.type === 'CAPTURE_STEP')).toHaveLength(1);
    expect(sent.filter((m) => m.type === 'DISCARD_STEP')).toHaveLength(1);
    expect(sent.filter((m) => m.type === 'UPDATE_STEP')).toHaveLength(0);
  });

  it('a password value NEVER appears in any emitted message', async () => {
    await install();
    container.innerHTML =
      '<label for="pw">Password</label><input id="pw" type="password" />';
    const input = container.querySelector('input')! as HTMLInputElement;

    const SECRET = 'correct-horse-battery-staple';

    fire(input, 'focusin');
    await settle();
    input.value = SECRET;
    fire(input, 'input');
    fire(input, 'focusout');
    await settle();

    // Exhaustive check across every message payload.
    const serialised = JSON.stringify(sent);
    expect(serialised).not.toContain(SECRET);
    expect(serialised).not.toContain('correct-horse');

    const updates = sent.filter((m) => m.type === 'UPDATE_STEP');
    expect(updates).toHaveLength(1);
    expect(updates[0]!.payload['redacted']).toBe(true);
    expect(updates[0]!.payload['title']).toBe(
      'Enter your password into "Password"',
    );
  });

  it('records nothing at all while not recording', async () => {
    await install(false);
    container.innerHTML = '<input type="text" aria-label="Name" />';
    const input = container.querySelector('input')! as HTMLInputElement;

    fire(input, 'focusin');
    input.value = 'x';
    fire(input, 'input');
    fire(input, 'focusout');
    await settle();

    expect(sent).toHaveLength(0);
  });

  it('a select change emits one step naming the option', async () => {
    await install();
    container.innerHTML =
      '<label for="s">Shipping method</label>' +
      '<select id="s"><option>Standard</option><option>Express</option></select>';
    const select = container.querySelector('select')! as HTMLSelectElement;
    select.value = 'Express';

    fire(select, 'change');
    await settle();

    const captures = sent.filter((m) => m.type === 'CAPTURE_STEP');
    expect(captures).toHaveLength(1);
    expect(captures[0]!.payload['generatedTitle']).toBe(
      'Select "Express" from "Shipping method"',
    );
  });

  it('a checkbox change emits one Check step', async () => {
    await install();
    container.innerHTML =
      '<label for="c">Remember me</label><input id="c" type="checkbox" />';
    const cb = container.querySelector('input')! as HTMLInputElement;
    cb.checked = true;

    fire(cb, 'change');
    await settle();

    const captures = sent.filter((m) => m.type === 'CAPTURE_STEP');
    expect(captures).toHaveLength(1);
    expect(captures[0]!.payload['generatedTitle']).toBe('Check "Remember me"');
  });

  it('re-focusing an already-recorded field does not append a duplicate step', async () => {
    await install();
    container.innerHTML = '<input type="text" aria-label="Name" />';
    const input = container.querySelector('input')! as HTMLInputElement;

    // First pass.
    fire(input, 'focusin');
    await settle();
    input.value = 'Jane';
    fire(input, 'input');
    fire(input, 'focusout');
    await settle();

    // Second pass — user comes back and edits.
    fire(input, 'focusin');
    await settle();
    input.value = 'Jane Doe';
    fire(input, 'input');
    fire(input, 'focusout');
    await settle();

    // Only ONE screenshot was ever taken for this field.
    expect(sent.filter((m) => m.type === 'CAPTURE_STEP')).toHaveLength(1);
    // But the title was refreshed to the final value.
    const updates = sent.filter((m) => m.type === 'UPDATE_STEP');
    expect(updates.length).toBeGreaterThanOrEqual(1);
    expect(updates[updates.length - 1]!.payload['title']).toBe(
      'Type "Jane Doe" into "Name"',
    );
  });

  it('a change event finalises before focusout without double-updating', async () => {
    await install();
    container.innerHTML = '<input type="text" aria-label="Name" />';
    const input = container.querySelector('input')! as HTMLInputElement;

    fire(input, 'focusin');
    await settle();
    input.value = 'Jane';
    fire(input, 'input');
    // change then focusout — the Enter-key flow.
    fire(input, 'change');
    fire(input, 'focusout');
    await settle();

    expect(sent.filter((m) => m.type === 'CAPTURE_STEP')).toHaveLength(1);
    expect(sent.filter((m) => m.type === 'UPDATE_STEP')).toHaveLength(1);
  });
});
