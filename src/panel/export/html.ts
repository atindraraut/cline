/**
 * Self-contained HTML export.
 *
 * Produces ONE file with every screenshot inlined as a base64 data URI, so the
 * guide opens correctly on a machine that has never seen this extension, with
 * no network access and no accompanying image folder.
 *
 * Structure and accessibility:
 *  - an <ol> so the reading order is the step order, and screen readers
 *    announce "list, 7 items" rather than a wall of divs
 *  - one <h1> for the guide, <h2> per step, so heading navigation works
 *  - every <img> carries alt text derived from the step title
 *  - a print stylesheet so browser Print-to-PDF produces a usable document
 *    without any extra library
 *
 * Everything user-supplied is HTML-escaped. A step title comes from page
 * content, so it must be treated as untrusted text.
 */

import type { Step } from '../../background/store.js';
import {
  EXPORT_COLORS,
  EXPORT_FOOTER_ATTRIBUTION,
} from './brand.js';

// ─── Types ────────────────────────────────────────────────────────────────────

export interface RenderedStep {
  step: Step;
  /** Annotated PNG as a base64 data URI, or null when there is no screenshot. */
  dataUri: string | null;
}

export interface HtmlExportOptions {
  title: string;
  steps: RenderedStep[];
  /** ISO timestamp shown in the header. Defaults to now. */
  generatedAt?: string;
  /** Include the source URL under each step. Default true. */
  includeUrls?: boolean;
}

// ─── Escaping ─────────────────────────────────────────────────────────────────

/**
 * Escape text for use in HTML body content or a quoted attribute.
 * Titles originate from page DOM content, so this is a real boundary.
 */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// ─── Filename ─────────────────────────────────────────────────────────────────

/** Build a filesystem-safe filename from a guide title. */
export function buildFilename(title: string, extension: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  const stamp = new Date().toISOString().slice(0, 10);
  return `${slug || 'guide'}-${stamp}.${extension}`;
}

// ─── Stylesheet ───────────────────────────────────────────────────────────────

/**
 * Styles are inlined rather than linked so the file stays self-contained.
 * The @media print block is what makes Print-to-PDF usable: it prevents a step
 * being split across a page break and drops interactive chrome.
 */
const STYLES = `
  :root {
    --craft-ink: ${EXPORT_COLORS.craftInk.css};
    --warm-paper: ${EXPORT_COLORS.warmPaper.css};
    --route-lime: ${EXPORT_COLORS.routeLime.css};
    --signal-blue: ${EXPORT_COLORS.signalBlue.css};
    --record-coral: ${EXPORT_COLORS.recordCoral.css};
    --craft-mist: ${EXPORT_COLORS.craftMist.css};
    --muted-ink: rgba(18, 32, 30, 0.68);
  }
  * { box-sizing: border-box; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
    color: var(--craft-ink);
    background: var(--warm-paper);
    margin: 0;
    padding: 40px 20px;
    line-height: 1.5;
  }
  .guide {
    max-width: 820px;
    margin: 0 auto;
    background: var(--warm-paper);
    border: 1px solid var(--craft-mist);
    border-radius: 14px;
    padding: 32px 36px 40px;
    box-shadow: 0 18px 50px rgba(18, 32, 30, 0.08);
  }
  h1 { color: var(--craft-ink); font-size: 26px; margin: 0 0 6px; letter-spacing: -0.01em; }
  .meta { color: var(--muted-ink); font-size: 13px; margin: 0 0 28px; }
  .meta strong { color: var(--craft-ink); font-weight: 600; }

  ol.steps { list-style: none; margin: 0; padding: 0; counter-reset: step; }
  li.step {
    counter-increment: step;
    padding: 0 0 28px 52px;
    position: relative;
    border-left: 2px solid var(--craft-mist);
    margin-left: 14px;
  }
  li.step:last-child { border-left-color: transparent; padding-bottom: 0; }
  li.step::before {
    content: counter(step);
    position: absolute;
    left: -15px;
    top: 0;
    width: 28px;
    height: 28px;
    border-radius: 50%;
    background: var(--route-lime);
    color: var(--craft-ink);
    border: 2px solid var(--warm-paper);
    box-shadow: 0 0 0 2px var(--craft-mist);
    font-size: 13px;
    font-weight: 700;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  h2.step-title {
    color: var(--craft-ink);
    font-size: 16px;
    font-weight: 600;
    margin: 3px 0 4px;
  }
  .step-desc { color: var(--muted-ink); font-size: 14px; margin: 2px 0 8px; }
  .step-url {
    font-size: 11px;
    color: var(--signal-blue);
    word-break: break-all;
    margin: 0 0 10px;
  }
  .step-shot {
    max-width: 100%;
    height: auto;
    border: 1px solid var(--craft-mist);
    border-radius: 8px;
    display: block;
  }
  .no-shot {
    font-size: 12px;
    color: var(--muted-ink);
    font-style: italic;
    padding: 10px 12px;
    background: var(--warm-paper);
    border: 1px dashed var(--craft-mist);
    border-radius: 8px;
  }
  .tag {
    display: inline-block;
    font-size: 10px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    padding: 1px 6px;
    border-radius: 999px;
    margin-left: 6px;
    vertical-align: 2px;
  }
  .tag-redacted { background: var(--route-lime); color: var(--craft-ink); }
  .tag-stale { background: var(--record-coral); color: var(--craft-ink); }

  footer {
    margin-top: 36px;
    padding-top: 16px;
    border-top: 1px solid var(--craft-mist);
    font-size: 11px;
    color: var(--muted-ink);
  }

  @media print {
    body { background: var(--warm-paper); padding: 0; }
    .guide { border: none; border-radius: 0; padding: 0; max-width: none; box-shadow: none; }
    /* Never split a step across a page break — a screenshot separated from its
       instruction is worse than a shorter page. */
    li.step { break-inside: avoid; page-break-inside: avoid; }
    .step-shot { border-color: var(--craft-mist); }
    footer { position: static; }
  }
`;

// ─── Renderer ─────────────────────────────────────────────────────────────────

/**
 * Render a complete, standalone HTML document.
 * Contains no external references of any kind.
 */
export function renderHtml(options: HtmlExportOptions): string {
  const {
    title,
    steps,
    generatedAt = new Date().toISOString(),
    includeUrls = true,
  } = options;

  const safeTitle = escapeHtml(title);
  const dateLabel = escapeHtml(formatDate(generatedAt));
  const stepWord = steps.length === 1 ? 'step' : 'steps';

  const body = steps.map((rendered, index) => renderStep(rendered, index, includeUrls)).join('\n');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${safeTitle}</title>
<style>${STYLES}</style>
</head>
<body>
<main class="guide">
<h1>${safeTitle}</h1>
<p class="meta"><strong>${steps.length} ${stepWord}</strong> &middot; created ${dateLabel}</p>
<ol class="steps">
${body}
</ol>
<footer>${EXPORT_FOOTER_ATTRIBUTION} All images are embedded in this file.</footer>
</main>
</body>
</html>
`;
}

function renderStep(
  rendered: RenderedStep,
  index: number,
  includeUrls: boolean,
): string {
  const { step, dataUri } = rendered;
  const number = index + 1;
  const safeTitle = escapeHtml(step.title);

  const tags = [
    step.redacted
      ? '<span class="tag tag-redacted" title="A sensitive value was deliberately not captured">Redacted</span>'
      : '',
    step.stale
      ? '<span class="tag tag-stale" title="Screenshot captured after a delay; it may not show the exact state">Stale</span>'
      : '',
  ].join('');

  const urlLine =
    includeUrls && step.url
      ? `<p class="step-url">${escapeHtml(step.url)}</p>`
      : '';

  const descLine = step.description
    ? `<p class="step-desc">${escapeHtml(step.description)}</p>`
    : '';

  // Alt text describes what the screenshot shows, not that it is an image.
  const image = dataUri
    ? `<img class="step-shot" src="${dataUri}" alt="Step ${number}: ${safeTitle}" loading="lazy">`
    : `<p class="no-shot">No screenshot was captured for this step.</p>`;

  return `<li class="step">
<h2 class="step-title">${safeTitle}${tags}</h2>
${descLine}
${urlLine}
${image}
</li>`;
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
}

// ─── Blob helper ──────────────────────────────────────────────────────────────

/** Wrap rendered HTML in a Blob ready for download. */
export function htmlToBlob(html: string): Blob {
  return new Blob([html], { type: 'text/html;charset=utf-8' });
}
