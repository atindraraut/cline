/**
 * E2E — self-contained HTML export (Task 14).
 *
 * The decisive test opens the downloaded file in a page with NO extension
 * context and asserts the images actually decode. A unit test can check that
 * the markup contains data URIs; only this can prove the file works standalone.
 */

import { test, expect, waitFor, clickExportOption } from './fixtures.js';
import type { Page, BrowserContext } from '@playwright/test';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

/** Record two steps and return the session id. */
async function recordTwoSteps(
  context: BrowserContext,
  panel: Page,
  readSession: () => Promise<{ isRecording: boolean; sessionId: string | null }>,
  readSteps: (sid?: string) => Promise<unknown[]>,
): Promise<{ sessionId: string; page: Page }> {
  const page = await context.newPage();
  await page.goto('http://localhost:5599/index.html');

  await panel.click('#toggleBtn');
  const session = await waitFor(readSession, (s) => s.isRecording);
  const sid = session.sessionId!;

  await page.click('#save-btn');
  await page.waitForTimeout(700);
  await page.click('#nested-btn');

  await waitFor(() => readSteps(sid), (s) => s.length >= 2, { timeout: 20_000 });
  return { sessionId: sid, page };
}

/** Click Export and return the saved file path. */
async function downloadExport(panel: Page): Promise<string> {
  const downloadPromise = panel.waitForEvent('download', { timeout: 30_000 });
  await clickExportOption(panel, '#exportHtmlBtn');
  const download = await downloadPromise;

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ar-export-'));
  const file = path.join(dir, download.suggestedFilename());
  await download.saveAs(file);
  return file;
}

test.describe('HTML export', () => {
  test('exports a file named after the guide', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const { page } = await recordTwoSteps(context, panel, readSession, readSteps);

    const downloadPromise = panel.waitForEvent('download', { timeout: 30_000 });
    await clickExportOption(panel, '#exportHtmlBtn');
    const download = await downloadPromise;

    expect(download.suggestedFilename()).toMatch(/^how-to-localhost-\d{4}-\d{2}-\d{2}\.html$/);

    await page.close();
  });

  test('the exported file opens standalone and its images actually decode', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const { page } = await recordTwoSteps(context, panel, readSession, readSteps);
    const file = await downloadExport(panel);

    // Open the file from disk in a fresh page. No extension APIs, no server.
    const viewer = await context.newPage();
    const failedRequests: string[] = [];
    viewer.on('requestfailed', (r) => failedRequests.push(r.url()));

    await viewer.goto(`file://${file}`);
    await viewer.waitForLoadState('load');

    // Two steps, two images.
    await expect(viewer.locator('ol.steps > li')).toHaveCount(2);
    const imgs = viewer.locator('img.step-shot');
    await expect(imgs).toHaveCount(2);

    // Each image must have real decoded dimensions — proof the base64 payload
    // is a valid PNG and not a truncated or mangled string.
    for (let i = 0; i < 2; i++) {
      const dims = await imgs.nth(i).evaluate((el) => {
        const img = el as HTMLImageElement;
        return { w: img.naturalWidth, h: img.naturalHeight, complete: img.complete };
      });
      expect(dims.complete).toBe(true);
      expect(dims.w).toBeGreaterThan(100);
      expect(dims.h).toBeGreaterThan(100);
    }

    // Nothing was fetched from the network.
    expect(failedRequests).toEqual([]);

    await viewer.close();
    await page.close();
  });

  test('the exported file contains no external references at all', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const { page } = await recordTwoSteps(context, panel, readSession, readSteps);
    const file = await downloadExport(panel);
    const html = await fs.readFile(file, 'utf-8');

    // No linked stylesheets, scripts, fonts or remote images.
    expect(html).not.toMatch(/<link\b/i);
    expect(html).not.toMatch(/<script\b/i);
    expect(html).not.toMatch(/src="https?:/i);
    expect(html).not.toMatch(/href="https?:/i);
    expect(html).not.toMatch(/url\(https?:/i);

    // Images are embedded.
    expect(html).toContain('data:image/png;base64,');

    await page.close();
  });

  test('step titles and order survive into the export', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const { page } = await recordTwoSteps(context, panel, readSession, readSteps);
    const file = await downloadExport(panel);

    const viewer = await context.newPage();
    await viewer.goto(`file://${file}`);

    const headings = await viewer.locator('h2.step-title').allTextContents();
    expect(headings[0]).toContain('Save changes');
    expect(headings[1]).toContain('Publish now');

    await viewer.close();
    await page.close();
  });

  test('an edited title is what gets exported', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const { page } = await recordTwoSteps(context, panel, readSession, readSteps);

    // Rename the first step in the panel.
    await expect(panel.locator('.step-item')).toHaveCount(2, { timeout: 15_000 });
    const input = panel.locator('.step-title-input').first();
    await input.fill('First: press the blue Save button');
    await input.blur();
    await panel.waitForTimeout(600);

    const file = await downloadExport(panel);
    const viewer = await context.newPage();
    await viewer.goto(`file://${file}`);

    const first = await viewer.locator('h2.step-title').first().textContent();
    expect(first).toContain('First: press the blue Save button');

    await viewer.close();
    await page.close();
  });

  test('the export is print-ready (no step splits across pages)', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const { page } = await recordTwoSteps(context, panel, readSession, readSteps);
    const file = await downloadExport(panel);

    const viewer = await context.newPage();
    await viewer.goto(`file://${file}`);

    // Emulate print media and confirm the rule is actually applied by the engine.
    await viewer.emulateMedia({ media: 'print' });
    const breakInside = await viewer
      .locator('li.step')
      .first()
      .evaluate((el) => getComputedStyle(el).breakInside);

    expect(breakInside).toBe('avoid');

    // And Print-to-PDF genuinely produces a document.
    const pdf = await viewer.pdf({ format: 'A4' });
    expect(pdf.length).toBeGreaterThan(1000);

    await viewer.close();
    await page.close();
  });

  test('exporting with no steps shows a friendly message instead of failing', async ({
    panel,
  }) => {
    // Fresh session, nothing recorded. Dispatch through the shared helper to
    // exercise the export handler's defensive empty-state branch.
    await clickExportOption(panel, '#exportHtmlBtn');
    const errorToast = panel.locator('#toast-region .toast.error').last();
    await expect(errorToast).toBeVisible();
    await expect(errorToast).toContainText('Nothing to export');
  });
});
