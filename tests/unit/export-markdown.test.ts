/**
 * Task 15 — Markdown + images ZIP export.
 *
 * The assertions that matter:
 *  - ESCAPING: a step title containing Markdown control characters must render
 *    as text, not as italics/links/headings.
 *  - LINK INTEGRITY: every image link in guide.md must point at a file that
 *    genuinely exists in the archive. This is verified by unzipping.
 *  - SORT ORDER: filenames must be zero-padded so alphabetical order matches
 *    step order past nine steps.
 */

import { describe, it, expect } from 'vitest';
import JSZip from 'jszip';
import {
  renderMarkdown,
  escapeMarkdown,
  escapeMarkdownUrl,
  imageFilename,
  imageRelativePath,
  sanitizeAltText,
  GUIDE_FILENAME,
  IMAGES_DIR,
  type MarkdownStep,
} from '../../src/panel/export/markdown.js';
import { buildMarkdownZip } from '../../src/panel/export/zip.js';
import type { PreparedStep } from '../../src/panel/export/prepare.js';
import { DEFAULT_ANNOTATION } from '../../src/panel/annotate.js';
import type { Step } from '../../src/background/store.js';

// ─── Fixtures ─────────────────────────────────────────────────────────────────

function makeStep(overrides: Partial<Step> = {}): Step {
  return {
    id: crypto.randomUUID(),
    sessionId: 'sess',
    order: 0,
    type: 'click',
    title: 'Click on "Save changes"',
    generatedTitle: 'Click on "Save changes"',
    url: 'https://example.com/settings',
    frameChain: [],
    bounds: { x: 10, y: 20, width: 100, height: 40 },
    viewport: { width: 1280, height: 800 },
    dpr: 1,
    captureScale: 1,
    imageKey: 'key-1',
    annotation: { ...DEFAULT_ANNOTATION },
    stale: false,
    redacted: false,
    createdAt: Date.now(),
    ...overrides,
  };
}

/** A tiny but genuinely valid PNG payload. */
function pngBlob(tag = 'x'): Blob {
  return new Blob([`fake-png-${tag}`], { type: 'image/png' });
}

function preparedSteps(count: number, withImages = true): PreparedStep[] {
  return Array.from({ length: count }, (_, i) => ({
    step: makeStep({ order: i, title: `Step ${i + 1} action` }),
    blob: withImages ? pngBlob(String(i)) : null,
    dataUri: withImages ? 'data:image/png;base64,AAA' : null,
  }));
}

// ─── escapeMarkdown ───────────────────────────────────────────────────────────

describe('escapeMarkdown', () => {
  it('escapes asterisks so a title does not become italics', () => {
    expect(escapeMarkdown('Click *Save*')).toBe('Click \\*Save\\*');
  });

  it('escapes underscores', () => {
    expect(escapeMarkdown('field_name')).toBe('field\\_name');
  });

  it('escapes brackets and parens so a title does not become a link', () => {
    expect(escapeMarkdown('[Click](evil)')).toBe('\\[Click\\]\\(evil\\)');
  });

  it('escapes backticks so a title does not become code', () => {
    expect(escapeMarkdown('use `rm -rf`')).toBe('use \\`rm \\-rf\\`');
  });

  it('escapes a leading hash so a title does not become a heading', () => {
    expect(escapeMarkdown('#1 priority')).toBe('\\#1 priority');
  });

  it('escapes blockquote and pipe characters', () => {
    expect(escapeMarkdown('a > b | c')).toBe('a \\> b \\| c');
  });

  it('escapes the backslash FIRST so later escapes are not doubled', () => {
    // If backslash were escaped last, "\*" would become "\\\*" incorrectly.
    expect(escapeMarkdown('a\\b')).toBe('a\\\\b');
  });

  it('leaves plain text alone', () => {
    expect(escapeMarkdown('Click on Save changes')).toBe('Click on Save changes');
  });

  it('leaves double quotes alone — they are not Markdown syntax', () => {
    expect(escapeMarkdown('Click on "Save"')).toBe('Click on "Save"');
  });
});

describe('sanitizeAltText', () => {
  /**
   * Alt text is sanitised, not escaped. Backslash-escaped brackets inside an
   * `![alt](url)` slot leak into rendered output and make the link ambiguous,
   * so the bracket characters are removed instead.
   */
  it('removes brackets rather than escaping them', () => {
    expect(sanitizeAltText('Click [here] now')).toBe('Click here now');
  });

  it('neutralises an injected image link in the title', () => {
    expect(sanitizeAltText('![pwn](http://evil/x.png)')).toBe(
      '!pwn(http://evil/x.png)',
    );
  });

  it('collapses newlines and runs of whitespace onto one line', () => {
    expect(sanitizeAltText('line one\nline   two')).toBe('line one line two');
  });

  it('trims surrounding whitespace', () => {
    expect(sanitizeAltText('  padded  ')).toBe('padded');
  });

  it('leaves ordinary descriptive text intact', () => {
    expect(sanitizeAltText('Step 1: Click on "Save changes"')).toBe(
      'Step 1: Click on "Save changes"',
    );
  });
});

describe('escapeMarkdownUrl', () => {
  it('encodes spaces which would otherwise end the destination', () => {
    expect(escapeMarkdownUrl('images/my step.png')).toBe('images/my%20step.png');
  });

  it('encodes parentheses', () => {
    expect(escapeMarkdownUrl('images/a(1).png')).toBe('images/a%281%29.png');
  });

  it('leaves a clean path untouched', () => {
    expect(escapeMarkdownUrl('images/step-01.png')).toBe('images/step-01.png');
  });
});

// ─── Filenames and sort order ─────────────────────────────────────────────────

describe('imageFilename', () => {
  it('uses no padding for fewer than ten steps', () => {
    expect(imageFilename(0, 9)).toBe('step-1.png');
    expect(imageFilename(8, 9)).toBe('step-9.png');
  });

  it('zero-pads to two digits for ten or more steps', () => {
    expect(imageFilename(0, 12)).toBe('step-01.png');
    expect(imageFilename(11, 12)).toBe('step-12.png');
  });

  it('zero-pads to three digits for a hundred steps', () => {
    expect(imageFilename(0, 100)).toBe('step-001.png');
    expect(imageFilename(99, 100)).toBe('step-100.png');
  });

  it('produces names whose ALPHABETICAL order matches step order', () => {
    // The whole reason for padding: unpadded names sort 1, 10, 11, 2, 3...
    const total = 12;
    const names = Array.from({ length: total }, (_, i) => imageFilename(i, total));
    const sorted = [...names].sort();
    expect(sorted).toEqual(names);
  });

  it('builds a relative path under the images directory', () => {
    expect(imageRelativePath(0, 3)).toBe('images/step-1.png');
    expect(imageRelativePath(4, 20)).toBe('images/step-05.png');
  });
});

// ─── renderMarkdown ───────────────────────────────────────────────────────────

describe('renderMarkdown', () => {
  function md(steps: MarkdownStep[], title = 'My guide'): string {
    return renderMarkdown({ title, steps });
  }

  function stepsWithPaths(count: number): MarkdownStep[] {
    return Array.from({ length: count }, (_, i) => ({
      step: makeStep({ order: i, title: `Step ${i + 1} action` }),
      imagePath: imageRelativePath(i, count),
    }));
  }

  it('starts with an h1 of the guide title', () => {
    expect(md(stepsWithPaths(1)).split('\n')[0]).toBe('# My guide');
  });

  it('ends with the Craftline attribution', () => {
    expect(md(stepsWithPaths(1)).trimEnd()).toMatch(/_Generated by Craftline\._$/);
  });

  it('numbers each step as an h2', () => {
    const out = md(stepsWithPaths(3));
    expect(out).toContain('## 1. Step 1 action');
    expect(out).toContain('## 2. Step 2 action');
    expect(out).toContain('## 3. Step 3 action');
  });

  it('emits one image link per step', () => {
    const out = md(stepsWithPaths(3));
    const links = out.match(/!\[[^\]]*\]\([^)]+\)/g) ?? [];
    expect(links).toHaveLength(3);
  });

  it('gives every image alt text mentioning the step', () => {
    const out = md(stepsWithPaths(2));
    expect(out).toContain('![Step 1: Step 1 action]');
    expect(out).toContain('![Step 2: Step 2 action]');
  });

  it('reports the step count, pluralised correctly', () => {
    expect(md(stepsWithPaths(1))).toContain('1 step ·');
    expect(md(stepsWithPaths(4))).toContain('4 steps ·');
  });

  it('includes step URLs as autolinks by default', () => {
    expect(md(stepsWithPaths(1))).toContain('<https://example.com/settings>');
  });

  it('omits URLs when includeUrls is false', () => {
    const out = renderMarkdown({
      title: 'g',
      steps: stepsWithPaths(1),
      includeUrls: false,
    });
    expect(out).not.toContain('https://example.com/settings');
  });

  it('writes a note instead of a broken link when there is no screenshot', () => {
    const out = md([{ step: makeStep({ imageKey: '' }), imagePath: null }]);
    expect(out).toContain('_No screenshot was captured for this step._');
    expect(out).not.toMatch(/!\[/);
  });

  it('marks redacted and stale steps', () => {
    const out = md([
      { step: makeStep({ redacted: true, title: 'A' }), imagePath: 'images/step-1.png' },
      { step: makeStep({ stale: true, title: 'B', order: 1 }), imagePath: 'images/step-2.png' },
    ]);
    expect(out).toContain('`redacted`');
    expect(out).toContain('`stale`');
  });

  it('escapes a title containing Markdown syntax', () => {
    const out = md([
      { step: makeStep({ title: 'Click *here* [now]' }), imagePath: 'images/step-1.png' },
    ]);
    expect(out).toContain('## 1. Click \\*here\\* \\[now\\]');
    // The raw, unescaped form must not appear.
    expect(out).not.toContain('## 1. Click *here* [now]');
  });
});

// ─── buildMarkdownZip ─────────────────────────────────────────────────────────

describe('buildMarkdownZip', () => {
  /** Unzip a result blob so the archive contents can be asserted. */
  async function unzip(blob: Blob): Promise<JSZip> {
    const buffer = await blob.arrayBuffer();
    return JSZip.loadAsync(buffer);
  }

  /**
   * List real image FILES, excluding the implicit `images/` directory entry
   * that JSZip synthesises for nested paths.
   */
  function imageFiles(zip: JSZip): string[] {
    return Object.keys(zip.files).filter(
      (p) => p.startsWith(`${IMAGES_DIR}/`) && !zip.files[p]!.dir,
    );
  }

  it('produces a non-empty ZIP blob', async () => {
    const result = await buildMarkdownZip({ title: 'g', prepared: preparedSteps(2) });
    expect(result.blob.size).toBeGreaterThan(0);
  });

  it('contains guide.md plus one image per step', async () => {
    const result = await buildMarkdownZip({ title: 'g', prepared: preparedSteps(3) });
    const zip = await unzip(result.blob);

    expect(zip.file(GUIDE_FILENAME)).not.toBeNull();
    const images = imageFiles(zip);
    expect(images).toHaveLength(3);
  });

  it('EVERY image link in guide.md resolves to a real file in the archive', async () => {
    // This is the integrity check the whole format depends on.
    const result = await buildMarkdownZip({ title: 'g', prepared: preparedSteps(12) });
    const zip = await unzip(result.blob);
    const markdown = await zip.file(GUIDE_FILENAME)!.async('string');

    const links = [...markdown.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)].map((m) => m[1]!);
    expect(links).toHaveLength(12);

    for (const link of links) {
      const decoded = decodeURIComponent(link);
      expect(zip.file(decoded), `missing archive entry: ${decoded}`).not.toBeNull();
    }
  });

  it('image bytes round-trip intact', async () => {
    const prepared = preparedSteps(1);
    const result = await buildMarkdownZip({ title: 'g', prepared });
    const zip = await unzip(result.blob);

    const stored = await zip.file('images/step-1.png')!.async('string');
    expect(stored).toBe('fake-png-0');
  });

  it('reports how many steps had no screenshot', async () => {
    const prepared = [
      ...preparedSteps(2, true),
      ...preparedSteps(1, false),
    ];
    const result = await buildMarkdownZip({ title: 'g', prepared });
    expect(result.missingImages).toBe(1);
  });

  it('omits image files for steps with no screenshot but keeps the step', async () => {
    const prepared: PreparedStep[] = [
      { step: makeStep({ title: 'Has image' }), blob: pngBlob(), dataUri: 'x' },
      { step: makeStep({ title: 'No image', order: 1 }), blob: null, dataUri: null },
    ];
    const result = await buildMarkdownZip({ title: 'g', prepared });
    const zip = await unzip(result.blob);

    const images = imageFiles(zip);
    expect(images).toHaveLength(1);

    const markdown = await zip.file(GUIDE_FILENAME)!.async('string');
    expect(markdown).toContain('No image');
    expect(markdown).toContain('_No screenshot was captured for this step._');
  });

  it('lists every written entry', async () => {
    const result = await buildMarkdownZip({ title: 'g', prepared: preparedSteps(2) });
    expect(result.entries).toContain(GUIDE_FILENAME);
    expect(result.entries).toContain('images/step-1.png');
    expect(result.entries).toContain('images/step-2.png');
  });

  it('reports progress while zipping', async () => {
    const seen: number[] = [];
    await buildMarkdownZip({
      title: 'g',
      prepared: preparedSteps(3),
      onProgress: (p) => seen.push(p),
    });
    expect(seen.length).toBeGreaterThan(0);
    expect(Math.max(...seen)).toBeLessThanOrEqual(100);
  });

  it('handles a guide with no steps at all', async () => {
    const result = await buildMarkdownZip({ title: 'g', prepared: [] });
    const zip = await unzip(result.blob);
    expect(zip.file(GUIDE_FILENAME)).not.toBeNull();
    const images = imageFiles(zip);
    expect(images).toHaveLength(0);
  });

  it('the archived guide.md escapes untrusted titles', async () => {
    const prepared: PreparedStep[] = [
      { step: makeStep({ title: '![pwn](http://evil/x.png)' }), blob: pngBlob(), dataUri: 'x' },
    ];
    const result = await buildMarkdownZip({ title: 'g', prepared });
    const zip = await unzip(result.blob);
    const markdown = await zip.file(GUIDE_FILENAME)!.async('string');

    // The only real image link is the local one; the injected remote one is escaped.
    const links = [...markdown.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)].map((m) => m[1]!);
    expect(links).toEqual(['images/step-1.png']);
    expect(markdown).not.toContain('](http://evil/x.png)');
  });
});
