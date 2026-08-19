/**
 * Markdown export.
 *
 * Unlike the HTML export, this format keeps images as real files in an
 * `images/` folder and references them relatively. Base64-inlined images do not
 * render in most Markdown viewers, and a docs repo wants real files it can
 * diff and serve anyway.
 *
 * Output shape:
 *   guide.md
 *   images/step-01.png
 *   images/step-02.png
 *
 * Filenames are zero-padded so that alphabetical ordering matches step order.
 * Without padding, ten or more steps sort as step-1, step-10, step-2 — which
 * looks broken in any file listing.
 */

import type { Step } from '../../background/store.js';
import { EXPORT_FOOTER_ATTRIBUTION } from './brand.js';

// ─── Types ────────────────────────────────────────────────────────────────────

export interface MarkdownStep {
  step: Step;
  /** Relative image path, or null when there is no screenshot. */
  imagePath: string | null;
}

export interface MarkdownExportOptions {
  title: string;
  steps: MarkdownStep[];
  generatedAt?: string;
  includeUrls?: boolean;
}

export const IMAGES_DIR = 'images';
export const GUIDE_FILENAME = 'guide.md';

// ─── Escaping ─────────────────────────────────────────────────────────────────

/**
 * Escape Markdown control characters in text that came from a page.
 *
 * A step title like `Click on "*Save*"` would otherwise render as italics, and
 * `Click on "[Link](x)"` would become a real link. Titles are content, never
 * markup, so every control character is escaped.
 */
export function escapeMarkdown(text: string): string {
  return text
    // Backslash first, or later escapes get double-escaped.
    .replace(/\\/g, '\\\\')
    .replace(/([*_`[\]()#+\-!>{}|~])/g, '\\$1');
}

/**
 * Escape a string for use inside a Markdown image/link destination.
 * Spaces and parentheses would otherwise terminate the destination early.
 *
 * The mapping is explicit rather than delegating to encodeURIComponent, which
 * treats ( and ) as unreserved and leaves them untouched — exactly the two
 * characters that break a Markdown destination.
 */
const URL_ESCAPES: Record<string, string> = {
  '(': '%28',
  ')': '%29',
  ' ': '%20',
  '\t': '%09',
  '\n': '%0A',
  '\r': '%0D',
};

export function escapeMarkdownUrl(url: string): string {
  return url.replace(/[()\s]/g, (c) => URL_ESCAPES[c] ?? encodeURIComponent(c));
}

/**
 * Sanitise text for use as image alt text in `![alt](url)`.
 *
 * Alt text is NOT backslash-escaped like body text. Brackets inside an alt slot
 * make the link ambiguous even when escaped, and the escapes themselves leak
 * into every renderer's output. Since alt text is purely descriptive, the
 * bracket characters are removed rather than escaped, and whitespace is
 * collapsed so the link stays on one line.
 */
export function sanitizeAltText(text: string): string {
  return text
    .replace(/[[\]]/g, '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// ─── Image filenames ──────────────────────────────────────────────────────────

/**
 * Build a zero-padded image filename for a step.
 * Padding width follows the total count, so 9 steps give step-1..step-9 and
 * 100 steps give step-001..step-100.
 * Extension is determined by the step's mimeType (defaults to .png).
 */
export function imageFilename(index: number, total: number, step?: { mimeType?: string }): string {
  const width = String(total).length;
  const number = String(index + 1).padStart(width, '0');
  const ext = step?.mimeType === 'image/webp' ? '.webp' : '.png';
  return `step-${number}${ext}`;
}

/** Relative path used inside guide.md. */
export function imageRelativePath(index: number, total: number, step?: { mimeType?: string }): string {
  return `${IMAGES_DIR}/${imageFilename(index, total, step)}`;
}

// ─── Renderer ─────────────────────────────────────────────────────────────────

/**
 * Render the guide as Markdown.
 *
 * Uses an explicit `1.` `2.` `3.` numbering rather than repeated `1.` so the
 * raw file reads correctly even when it is not rendered.
 */
export function renderMarkdown(options: MarkdownExportOptions): string {
  const {
    title,
    steps,
    generatedAt = new Date().toISOString(),
    includeUrls = true,
  } = options;

  const lines: string[] = [];

  lines.push(`# ${escapeMarkdown(title)}`);
  lines.push('');

  const stepWord = steps.length === 1 ? 'step' : 'steps';
  lines.push(`_${steps.length} ${stepWord} · created ${formatDate(generatedAt)}_`);
  lines.push('');
  lines.push('---');
  lines.push('');

  steps.forEach((entry, index) => {
    lines.push(...renderStep(entry, index, includeUrls));
  });

  lines.push('---');
  lines.push('');
  lines.push(`_${EXPORT_FOOTER_ATTRIBUTION}_`);
  lines.push('');

  return lines.join('\n');
}

function renderStep(
  entry: MarkdownStep,
  index: number,
  includeUrls: boolean,
): string[] {
  const { step, imagePath } = entry;
  const number = index + 1;
  const lines: string[] = [];

  const tags: string[] = [];
  if (step.redacted) tags.push('`redacted`');
  if (step.stale) tags.push('`stale`');
  const tagSuffix = tags.length > 0 ? ` ${tags.join(' ')}` : '';

  lines.push(`## ${number}. ${escapeMarkdown(step.title)}${tagSuffix}`);
  lines.push('');

  if (step.description) {
    lines.push(escapeMarkdown(step.description));
    lines.push('');
  }

  if (includeUrls && step.url) {
    lines.push(`<${step.url}>`);
    lines.push('');
  }

  if (imagePath) {
    // Alt text describes the screenshot content for accessibility. It is
    // sanitised, not escaped — see sanitizeAltText.
    const alt = sanitizeAltText(`Step ${number}: ${step.title}`);
    lines.push(`![${alt}](${escapeMarkdownUrl(imagePath)})`);
  } else {
    lines.push('_No screenshot was captured for this step._');
  }

  lines.push('');
  return lines;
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
