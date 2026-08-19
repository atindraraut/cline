// @vitest-environment jsdom
/**
 * Task 22 — SVG icon system tests.
 *
 * Verifies:
 *  1. svgIcon('trash') produces an <svg> with aria-hidden="true", focusable="false",
 *     and a <use> with correct href
 *  2. setIcon replaces existing content without leaving orphaned nodes
 */

import { describe, it, expect, beforeAll } from 'vitest';

// We need a DOM environment for this test.
// Vitest with jsdom environment provides document, etc.

// Import the icons module — it uses document.createElementNS.
// We need to ensure a DOM is available.

let svgIconFn: (name: string, label?: string) => SVGElement;
let setIconFn: (el: Element, name: string) => void;

beforeAll(async () => {
  const mod = await import('../../src/panel/icons.js');
  svgIconFn = mod.svgIcon;
  setIconFn = mod.setIcon;
});

describe('svgIcon', () => {
  it('returns an SVG element', () => {
    const el = svgIconFn('trash');
    expect(el.tagName.toLowerCase()).toBe('svg');
  });

  it('has aria-hidden="true"', () => {
    const el = svgIconFn('trash');
    expect(el.getAttribute('aria-hidden')).toBe('true');
  });

  it('has focusable="false"', () => {
    const el = svgIconFn('trash');
    expect(el.getAttribute('focusable')).toBe('false');
  });

  it('has class "icon"', () => {
    const el = svgIconFn('trash');
    expect(el.getAttribute('class')).toBe('icon');
  });

  it('contains a <use> element with correct href', () => {
    const el = svgIconFn('trash');
    const use = el.querySelector('use');
    expect(use).not.toBeNull();
    expect(use!.getAttribute('href')).toBe('#i-trash');
  });

  it('uses the given name in the href', () => {
    const el = svgIconFn('camera');
    const use = el.querySelector('use');
    expect(use!.getAttribute('href')).toBe('#i-camera');
  });

  it('with a label: sets role=img and aria-label, no aria-hidden', () => {
    const el = svgIconFn('check', 'Completed');
    expect(el.getAttribute('role')).toBe('img');
    expect(el.getAttribute('aria-label')).toBe('Completed');
    expect(el.hasAttribute('aria-hidden')).toBe(false);
  });
});

describe('setIcon', () => {
  it('replaces existing text content', () => {
    const btn = document.createElement('button');
    btn.textContent = '⚙';
    setIconFn(btn, 'gear');

    expect(btn.textContent?.trim()).toBe('');
    const use = btn.querySelector('use');
    expect(use!.getAttribute('href')).toBe('#i-gear');
  });

  it('replaces a previous icon without leaving orphan nodes', () => {
    const btn = document.createElement('button');
    setIconFn(btn, 'gear');
    setIconFn(btn, 'trash');

    // Only one child SVG should remain.
    expect(btn.childNodes.length).toBe(1);
    const use = btn.querySelector('use');
    expect(use!.getAttribute('href')).toBe('#i-trash');
  });

  it('produces an aria-hidden svg', () => {
    const btn = document.createElement('button');
    setIconFn(btn, 'download');
    const svg = btn.querySelector('svg');
    expect(svg!.getAttribute('aria-hidden')).toBe('true');
  });

  it('does not add extra whitespace nodes', () => {
    const btn = document.createElement('button');
    btn.appendChild(document.createTextNode('  '));
    setIconFn(btn, 'close');
    expect(btn.childNodes.length).toBe(1);
    expect(btn.childNodes[0]!.nodeName.toLowerCase()).toBe('svg');
  });
});
