/**
 * E2E — Markdown + images ZIP export (Task 15).
 *
 * The decisive tests unzip the REAL download and confirm:
 *  - every image link in guide.md resolves to a file that is actually present
 *  - the image bytes are a valid PNG (magic number + decodable dimensions)
 *  - JSZip ran from the bundle with zero network requests, as MV3 requires
 */

import { test, expect, waitFor, clickExportOption } from './fixtures.js';
import type { Page, BrowserContext } from '@playwright/test';
import JSZip from 'jszip';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

async function recordSteps(
  context: BrowserContext,
  panel: Page,
  readSession: () => Promise<{ isRecording: boolean; sessionId: string | null }>,
  readSteps: (sid?: string) => Promise<unknown[]>,
  count = 2,
): Promise<{ sessionId: string; page: Page }> {
  const page = await context.newPage();
  await page.goto('http://localhost:5599/index.html');

  await panel.click('#toggleBtn');
  const session = await waitFor(readSession, (s) => s.isRecording);
  const sid = session.sessionId!;

  const targets = ['#save-btn', '#nested-btn', '#close-btn'];
  for (let i = 0; i < count; i++) {
    await page.click(targets[i % targets.length]!);
    await page.waitForTimeout(700);
  }

  await waitFor(() => readSteps(sid), (s) => s.length >= count, { timeout: 30_000 });
  return { sessionId: sid, page };
}

/** Click the MD export button and load the resulting archive. */
async function downloadZip(panel: Page): Promise<{ zip: JSZip; file: string }> {
  const downloadPromise = panel.waitForEvent('download', { timeout: 40_000 });
  await clickExportOption(panel, '#exportMdBtn');
  const download = await downloadPromise;

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ar-md-'));
  const file = path.join(dir, download.suggestedFilename());
  await download.saveAs(file);

  const buffer = await fs.readFile(file);
  const zip = await JSZip.loadAsync(buffer);
  return { zip, file };
}

function imageEntries(zip: JSZip): string[] {
  return Object.keys(zip.files).filter(
    (p) => p.startsWith('images/') && !zip.files[p]!.dir,
  );
}

test.describe('Markdown ZIP export', () => {
  test('downloads a .zip named after the guide', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const { page } = await recordSteps(context, panel, readSession, readSteps);

    const downloadPromise = panel.waitForEvent('download', { timeout: 40_000 });
    await clickExportOption(panel, '#exportMdBtn');
    const download = await downloadPromise;

    expect(download.suggestedFilename()).toMatch(
      /^how-to-localhost-\d{4}-\d{2}-\d{2}\.zip$/,
    );

    await page.close();
  });

  test('the archive contains guide.md and one image per step', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const { page } = await recordSteps(context, panel, readSession, readSteps, 2);
    const { zip } = await downloadZip(panel);

    expect(zip.file('guide.md')).not.toBeNull();
    expect(imageEntries(zip)).toHaveLength(2);

    await page.close();
  });

  test('EVERY image link in guide.md resolves to a real archive entry', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const { page } = await recordSteps(context, panel, readSession, readSteps, 3);
    const { zip } = await downloadZip(panel);

    const markdown = await zip.file('guide.md')!.async('string');
    const links = [...markdown.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)].map((m) => m[1]!);

    expect(links.length).toBeGreaterThanOrEqual(3);
    for (const link of links) {
      const decoded = decodeURIComponent(link);
      expect(zip.file(decoded), `guide.md links to a missing file: ${decoded}`)
        .not.toBeNull();
    }

    await page.close();
  });

  test('the archived images are genuinely valid, decodable PNGs or WebPs', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const { page } = await recordSteps(context, panel, readSession, readSteps, 2);
    const { zip } = await downloadZip(panel);

    const { loadImage } = await import('canvas');

    for (const entry of imageEntries(zip)) {
      const bytes = await zip.file(entry)!.async('nodebuffer');

      // Check magic bytes based on file extension.
      if (entry.endsWith('.png')) {
        // PNG magic number.
        expect(Array.from(bytes.subarray(0, 8))).toEqual([
          137, 80, 78, 71, 13, 10, 26, 10,
        ]);
      } else if (entry.endsWith('.webp')) {
        // WebP magic: RIFF ... WEBP
        expect(Buffer.from(bytes.subarray(0, 4)).toString('ascii')).toBe('RIFF');
        expect(Buffer.from(bytes.subarray(8, 12)).toString('ascii')).toBe('WEBP');
      } else {
        // Unknown format — just check it decodes.
        const img = await loadImage(bytes);
        expect(img.width).toBeGreaterThan(100);
        expect(img.height).toBeGreaterThan(100);
        continue;
      }

      // And it really decodes at a sensible size.
      const img = await loadImage(bytes);
      expect(img.width).toBeGreaterThan(100);
      expect(img.height).toBeGreaterThan(100);
    }

    await page.close();
  });

  test('guide.md carries the step titles in order', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const { page } = await recordSteps(context, panel, readSession, readSteps, 2);
    const { zip } = await downloadZip(panel);
    const markdown = await zip.file('guide.md')!.async('string');

    expect(markdown).toContain('# How to: localhost');
    const firstIndex = markdown.indexOf('Save changes');
    const secondIndex = markdown.indexOf('Publish now');
    expect(firstIndex).toBeGreaterThan(-1);
    expect(secondIndex).toBeGreaterThan(-1);
    expect(firstIndex).toBeLessThan(secondIndex);

    // Numbered headings.
    expect(markdown).toMatch(/^## 1\. /m);
    expect(markdown).toMatch(/^## 2\. /m);

    await page.close();
  });

  test('an edited title is what appears in guide.md', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const { page } = await recordSteps(context, panel, readSession, readSteps, 2);

    await expect(panel.locator('.step-item')).toHaveCount(2, { timeout: 15_000 });
    const input = panel.locator('.step-title-input').first();
    await input.fill('Open the settings drawer');
    await input.blur();
    await panel.waitForTimeout(600);

    const { zip } = await downloadZip(panel);
    const markdown = await zip.file('guide.md')!.async('string');
    expect(markdown).toContain('Open the settings drawer');

    await page.close();
  });

  test('ZIP creation makes NO network request (JSZip is bundled, per MV3 CSP)', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const { page } = await recordSteps(context, panel, readSession, readSteps, 2);

    // Watch every request the panel makes during the export.
    const requests: string[] = [];
    panel.on('request', (r) => requests.push(r.url()));

    await downloadZip(panel);

    // Nothing may be fetched from the network — remote code is blocked by MV3
    // anyway, so a CDN dependency would silently break the feature.
    const remote = requests.filter(
      (u) => u.startsWith('http://') || u.startsWith('https://'),
    );
    expect(remote).toEqual([]);

    await page.close();
  });

  test('a Markdown-special title is escaped, not rendered as markup', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const { page } = await recordSteps(context, panel, readSession, readSteps, 1);

    await expect(panel.locator('.step-item')).toHaveCount(1, { timeout: 15_000 });
    const input = panel.locator('.step-title-input').first();
    await input.fill('Click *Save* and [confirm](nowhere)');
    await input.blur();
    await panel.waitForTimeout(600);

    const { zip } = await downloadZip(panel);
    const markdown = await zip.file('guide.md')!.async('string');

    // Escaped in the heading.
    expect(markdown).toContain('\\*Save\\*');
    expect(markdown).toContain('\\[confirm\\]\\(nowhere\\)');

    // The only real link is the local image.
    const links = [...markdown.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)].map((m) => m[1]!);
    expect(links).toHaveLength(1);
    // Accept either .png or .webp depending on imageQuality setting.
    expect(links[0]).toMatch(/^images\/step-1\.(png|webp)$/);

    await page.close();
  });

  test('exporting with no steps shows a friendly message', async ({ panel }) => {
    await clickExportOption(panel, '#exportMdBtn');
    const errorToast = panel.locator('#toast-region .toast.error').last();
    await expect(errorToast).toBeVisible();
    await expect(errorToast).toContainText('Nothing to export');
  });
});
