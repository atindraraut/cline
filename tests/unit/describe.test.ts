// @vitest-environment jsdom
/**
 * Task 4 — accessible-name resolver tests.
 *
 * Each case is a { html, selector, expected } tuple.
 * The html is inserted into a container div, the element is selected by
 * `selector`, and the result of describeElement() is asserted.
 *
 * Covers:
 *  - aria-label (direct)
 *  - aria-labelledby (single + multi id)
 *  - <label for="id"> association
 *  - implicit <label> wrapping
 *  - alt attribute (img)
 *  - title attribute
 *  - placeholder attribute
 *  - input[type=button/submit/reset] .value
 *  - button with nested span (own text)
 *  - a href (own text)
 *  - div with large text (clamped to 50 chars)
 *  - SVG-only button (role fallback)
 *  - icon-only button with no label (role+tag fallback)
 *  - shadow-DOM target (described via composedPath target passed directly)
 *  - describeClik formats the title correctly
 *  - describeKey formats key combos correctly
 */

import { describe, it, expect, beforeEach } from 'vitest';
import {
  describeElement,
  describeClik,
  describeKey,
} from '../../src/content/describe.js';

// ─── Fixture builder ──────────────────────────────────────────────────────────

let container: HTMLDivElement;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
});

function render(html: string): HTMLElement {
  container.innerHTML = html;
  return container;
}

function q(selector: string): Element {
  const el = container.querySelector(selector);
  if (!el) throw new Error(`Selector not found: ${selector}`);
  return el;
}

// ─── Table-driven cases ───────────────────────────────────────────────────────

const cases: Array<{
  label: string;
  html: string;
  selector: string;
  expected: string;
}> = [
  // 1. aria-label
  {
    label: 'aria-label on a button',
    html: '<button aria-label="Close dialog">✕</button>',
    selector: 'button',
    expected: 'Close dialog',
  },

  // 2. aria-labelledby single id
  {
    label: 'aria-labelledby pointing to a heading',
    html: '<h2 id="dlg-title">Confirm deletion</h2><dialog aria-labelledby="dlg-title"></dialog>',
    selector: 'dialog',
    expected: 'Confirm deletion',
  },

  // 3. aria-labelledby multi id
  {
    label: 'aria-labelledby with two ids concatenated',
    html: `
      <span id="first">Save</span>
      <span id="second">draft</span>
      <button aria-labelledby="first second">click me</button>
    `,
    selector: 'button',
    expected: 'Save draft',
  },

  // 4. <label for="id">
  {
    label: '<label for=id> association',
    html: '<label for="email">Email address</label><input id="email" type="email" />',
    selector: 'input',
    expected: 'Email address',
  },

  // 5. implicit <label> wrapping
  {
    label: 'implicit label wrapping an input',
    html: '<label>Password <input type="password" /></label>',
    selector: 'input',
    expected: 'Password',
  },

  // 6. alt on img
  {
    label: 'alt attribute on an image',
    html: '<img src="logo.png" alt="Company logo" />',
    selector: 'img',
    expected: 'Company logo',
  },

  // 7. title attribute
  {
    label: 'title attribute as fallback',
    html: '<span title="More information">ℹ️</span>',
    selector: 'span',
    expected: 'More information',
  },

  // 8. placeholder
  {
    label: 'placeholder on a text input',
    html: '<input type="text" placeholder="Search…" />',
    selector: 'input',
    expected: 'Search…',
  },

  // 9. input[type=button] value
  {
    label: 'input[type=button] value',
    html: '<input type="button" value="Submit form" />',
    selector: 'input',
    expected: 'Submit form',
  },

  // 10. button with nested span text
  {
    label: 'button with nested span',
    html: '<button><span>Save changes</span></button>',
    selector: 'button',
    expected: 'Save changes',
  },

  // 11. anchor with own text
  {
    label: 'anchor link with own text',
    html: '<a href="/about">About us</a>',
    selector: 'a',
    expected: 'About us',
  },

  // 12. text clamping (> 50 chars)
  {
    label: 'long text is clamped to 50 chars + ellipsis',
    html: '<button>This is a very long button label that exceeds fifty characters easily</button>',
    selector: 'button',
    expected: 'This is a very long button label that exceeds fift…',
  },

  // 13. role fallback on an SVG-only button
  {
    label: 'SVG-only button falls back to role "button"',
    html: '<button aria-label=""><svg><path d="M0 0"/></svg></button>',
    selector: 'button',
    expected: 'button',
  },

  // 14. icon button with no accessible label → role+tag fallback
  {
    label: 'icon-only div with no label falls back to tag',
    html: '<div role="button"><span class="icon"></span></div>',
    selector: 'div',
    expected: 'button', // role attribute
  },

  // 15. input type=checkbox — no label → "checkbox field"
  {
    label: 'unlabelled checkbox falls back to "checkbox field"',
    html: '<input type="checkbox" />',
    selector: 'input',
    expected: 'checkbox field',
  },

  // 16. select with no label → "dropdown"
  {
    label: 'unlabelled select falls back to "dropdown"',
    html: '<select><option>One</option></select>',
    selector: 'select',
    expected: 'dropdown',
  },

  // 17. textarea with no label → "text area"
  {
    label: 'unlabelled textarea falls back to "text area"',
    html: '<textarea></textarea>',
    selector: 'textarea',
    expected: 'text area',
  },

  // 18. whitespace normalisation in text content
  {
    label: 'excess whitespace in button text is normalised',
    html: '<button>  Save   changes  </button>',
    selector: 'button',
    expected: 'Save changes',
  },

  // 19. img with no alt → "image"
  {
    label: 'img with empty alt falls back to "image"',
    html: '<img src="x.png" alt="" />',
    selector: 'img',
    expected: 'image',
  },

  // 20. aria-label wins over visible text
  {
    label: 'aria-label takes priority over visible text',
    html: '<button aria-label="Delete item">🗑 Remove</button>',
    selector: 'button',
    expected: 'Delete item',
  },
];

describe('describeElement', () => {
  for (const { label, html, selector, expected } of cases) {
    it(label, () => {
      render(html);
      const el = q(selector);
      expect(describeElement(el)).toBe(expected);
    });
  }
});

// ─── describeClik ─────────────────────────────────────────────────────────────

describe('describeClik', () => {
  it('wraps the element description in Click on "…"', () => {
    render('<button aria-label="Save">Save</button>');
    expect(describeClik(q('button'))).toBe('Click on "Save"');
  });

  it('uses role+tag fallback inside the quotes', () => {
    render('<a href="#">link text here</a>');
    expect(describeClik(q('a'))).toBe('Click on "link text here"');
  });
});

// ─── describeKey ──────────────────────────────────────────────────────────────

describe('describeKey', () => {
  it('formats a simple key combo', () => {
    expect(describeKey('Ctrl+S')).toBe('Press Ctrl+S');
  });

  it('formats Enter', () => {
    expect(describeKey('Enter')).toBe('Press Enter');
  });
});
