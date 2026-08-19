/**
 * SVG icon helpers for the panel.
 *
 * Icons are defined as <symbol> elements in an inline SVG <defs> block at the
 * top of index.html. This module provides:
 *   - svgIcon(name, label?) → creates an <svg> with <use href="#i-{name}">
 *   - setIcon(el, name)     → replaces el's children with the svg element
 *
 * All svgs are aria-hidden and focusable="false" so screen readers see only
 * the surrounding button's aria-label, not the icon name.
 */

/**
 * Create an SVG icon element that references a sprite symbol.
 *
 * @param name  Symbol name without the `i-` prefix (e.g. 'trash' → '#i-trash')
 * @param label Optional accessible label. When provided, the svg gets
 *              role="img" and aria-label instead of aria-hidden.
 */
export function svgIcon(name: string, label?: string): SVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('focusable', 'false');

  if (label) {
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', label);
  } else {
    svg.setAttribute('aria-hidden', 'true');
  }

  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.appendChild(use);

  return svg;
}

/**
 * Replace all children of `el` with a single svg icon.
 * Useful for buttons that contain only an icon.
 */
export function setIcon(el: Element, name: string): void {
  // Remove all existing children without creating a new element.
  while (el.firstChild) el.removeChild(el.firstChild);
  el.appendChild(svgIcon(name));
}
