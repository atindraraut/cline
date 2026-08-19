/**
 * Rich-text clipboard copy.
 *
 * Writes TWO representations of the same guide in one clipboard write:
 *   text/html  — formatted, with screenshots inlined as base64 data URIs
 *   text/plain — a readable numbered list for editors that take plain text
 *
 * The receiving application chooses. Google Docs, Notion and Confluence take
 * the HTML flavour and keep the images; a terminal or code editor takes the
 * plain flavour. Writing only text/html would paste as raw markup into
 * plain-text targets, so both are always supplied.
 *
 * Two constraints shape this module:
 *
 * 1. USER GESTURE. navigator.clipboard.write() requires transient activation
 *    and a focused document. It must be called from a real click handler, and
 *    the panel must have focus. Awaiting a long async pipeline BEFORE the write
 *    can consume the activation, so callers prepare the payload first and keep
 *    the write itself immediate.
 *
 * 2. INLINE STYLES ONLY. Pasted HTML is stripped of <style> blocks and external
 *    CSS by every target application. Formatting therefore has to live in
 *    inline style attributes on each element, which is why this renderer does
 *    not reuse the stylesheet from the HTML export.
 */

import type { Step } from '../../background/store.js';
import { escapeHtml } from './html.js';

// ─── Types ────────────────────────────────────────────────────────────────────

export interface ClipboardStep {
  step: Step;
  /** Annotated screenshot as a base64 data URI, or null. */
  dataUri: string | null;
}

export interface ClipboardExportOptions {
  title: string;
  steps: ClipboardStep[];
  includeUrls?: boolean;
}

export interface ClipboardPayload {
  html: string;
  text: string;
}

// ─── Inline styles ────────────────────────────────────────────────────────────

/**
 * Inline style declarations. Kept deliberately conservative: pasted content is
 * re-styled by the target application, and anything exotic tends to be dropped
 * or to fight the document's own theme.
 */
const S = {
  wrapper: 'font-family:-apple-system,BlinkMacSystemFont,Segoe UI,system-ui,sans-serif;color:#111827;',
  h1: 'font-size:20px;font-weight:600;margin:0 0 4px;',
  meta: 'font-size:12px;color:#6b7280;margin:0 0 16px;',
  ol: 'padding-left:20px;margin:0;',
  li: 'margin:0 0 18px;',
  title: 'font-size:14px;font-weight:600;margin:0 0 4px;',
  url: 'font-size:11px;color:#9ca3af;margin:0 0 6px;word-break:break-all;',
  img: 'max-width:100%;height:auto;border:1px solid #e5e7eb;border-radius:4px;display:block;',
  note: 'font-size:12px;color:#6b7280;font-style:italic;margin:0;',
  tag: 'font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;padding:1px 5px;border-radius:3px;margin-left:6px;',
} as const;

// ─── Renderers ────────────────────────────────────────────────────────────────

/**
 * Build the text/html flavour.
 *
 * Note this is an HTML FRAGMENT, not a document: clipboard consumers expect
 * body-level markup, and a full <html> wrapper confuses some of them.
 */
export function renderClipboardHtml(options: ClipboardExportOptions): string {
  const { title, steps, includeUrls = true } = options;
  const stepWord = steps.length === 1 ? 'step' : 'steps';

  const items = steps
    .map((entry, index) => renderHtmlStep(entry, index, includeUrls))
    .join('');

  return (
    `<div style="${S.wrapper}">` +
    `<h1 style="${S.h1}">${escapeHtml(title)}</h1>` +
    `<p style="${S.meta}">${steps.length} ${stepWord}</p>` +
    `<ol style="${S.ol}">${items}</ol>` +
    `</div>`
  );
}

function renderHtmlStep(
  entry: ClipboardStep,
  index: number,
  includeUrls: boolean,
): string {
  const { step, dataUri } = entry;
  const number = index + 1;
  const safeTitle = escapeHtml(step.title);

  const tags =
    (step.redacted
      ? `<span style="${S.tag}background:#ede9fe;color:#5b21b6;">Redacted</span>`
      : '') +
    (step.stale
      ? `<span style="${S.tag}background:#fef3c7;color:#92400e;">Stale</span>`
      : '');

  const urlLine =
    includeUrls && step.url
      ? `<p style="${S.url}">${escapeHtml(step.url)}</p>`
      : '';

  const image = dataUri
    ? `<img src="${dataUri}" alt="Step ${number}: ${safeTitle}" style="${S.img}">`
    : `<p style="${S.note}">No screenshot was captured for this step.</p>`;

  return (
    `<li style="${S.li}">` +
    `<p style="${S.title}">${safeTitle}${tags}</p>` +
    urlLine +
    image +
    `</li>`
  );
}

/**
 * Build the text/plain flavour.
 *
 * Numbers are written literally rather than relying on list markup, since the
 * whole point of this flavour is that the target has no formatting.
 */
export function renderClipboardText(options: ClipboardExportOptions): string {
  const { title, steps, includeUrls = true } = options;
  const lines: string[] = [];

  lines.push(title);
  lines.push('='.repeat(Math.min(title.length, 60)));
  lines.push('');

  steps.forEach((entry, index) => {
    const { step } = entry;
    const flags: string[] = [];
    if (step.redacted) flags.push('redacted');
    if (step.stale) flags.push('stale');
    const suffix = flags.length > 0 ? ` [${flags.join(', ')}]` : '';

    lines.push(`${index + 1}. ${step.title}${suffix}`);
    if (includeUrls && step.url) lines.push(`   ${step.url}`);
    lines.push('');
  });

  return lines.join('\n');
}

/** Build both flavours at once. */
export function buildClipboardPayload(
  options: ClipboardExportOptions,
): ClipboardPayload {
  return {
    html: renderClipboardHtml(options),
    text: renderClipboardText(options),
  };
}

// ─── Writing ──────────────────────────────────────────────────────────────────

export type ClipboardWriteResult =
  | { ok: true; method: 'clipboard-item' | 'exec-command' }
  | { ok: false; reason: 'no-api' | 'denied' | 'error'; error?: unknown };

/**
 * Write both flavours to the clipboard.
 *
 * Falls back to the legacy copy path when ClipboardItem is unavailable or the
 * async API rejects — which happens when the document briefly loses focus, a
 * situation the user cannot diagnose and should not have to.
 */
export async function writeToClipboard(
  payload: ClipboardPayload,
): Promise<ClipboardWriteResult> {
  // Preferred path: one write carrying both MIME types.
  if (
    typeof ClipboardItem !== 'undefined' &&
    typeof navigator !== 'undefined' &&
    navigator.clipboard?.write
  ) {
    try {
      const item = new ClipboardItem({
        'text/html': new Blob([payload.html], { type: 'text/html' }),
        'text/plain': new Blob([payload.text], { type: 'text/plain' }),
      });
      await navigator.clipboard.write([item]);
      return { ok: true, method: 'clipboard-item' };
    } catch (err) {
      console.warn(
        '[clipboard] ClipboardItem write failed, falling back:',
        err,
      );
      const fell = legacyCopy(payload);
      return fell
        ? { ok: true, method: 'exec-command' }
        : { ok: false, reason: 'denied', error: err };
    }
  }

  // No async clipboard API at all.
  const fell = legacyCopy(payload);
  return fell
    ? { ok: true, method: 'exec-command' }
    : { ok: false, reason: 'no-api' };
}

/**
 * Legacy fallback: put the rich markup into a contenteditable host, select it,
 * and let document.execCommand('copy') lift both flavours out of the selection.
 *
 * The host is positioned off-screen rather than hidden with display:none —
 * a display:none element cannot be selected, so the copy would silently produce
 * nothing.
 */
function legacyCopy(payload: ClipboardPayload): boolean {
  if (typeof document === 'undefined') return false;

  const host = document.createElement('div');
  host.setAttribute('contenteditable', 'true');
  host.innerHTML = payload.html;
  host.style.position = 'fixed';
  host.style.left = '-99999px';
  host.style.top = '0';
  host.style.whiteSpace = 'pre-wrap';
  host.setAttribute('aria-hidden', 'true');

  document.body.appendChild(host);

  try {
    const selection = window.getSelection();
    if (!selection) return false;

    const range = document.createRange();
    range.selectNodeContents(host);
    selection.removeAllRanges();
    selection.addRange(range);

    const copied = document.execCommand('copy');
    selection.removeAllRanges();
    return copied;
  } catch (err) {
    console.warn('[clipboard] legacy copy failed:', err);
    return false;
  } finally {
    host.remove();
  }
}
