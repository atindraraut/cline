/**
 * E2E — rich-text clipboard copy (Task 16).
 *
 * These tests verify the clipboard the way a real application consumes it:
 * by PASTING into targets that can only accept one flavour each.
 *
 *   contenteditable  → takes text/html, so images and list structure must survive
 *   textarea         → takes text/plain, so the fallback must be readable
 *
 * Reading raw clipboard data from the panel is not possible here: Chrome treats
 * chrome-extension:// as an opaque origin and refuses permission grants for it.
 * Pasting is the stronger test anyway, since it exercises the same path a user's
 * document does.
 */

import { test, expect, waitFor, clickExportOption } from './fixtures.js';
import type { Page, BrowserContext } from '@playwright/test';

const SITE_ORIGIN = 'http://localhost:5599';
const PASTE_TARGET = `${SITE_ORIGIN}/paste-target.html`;

async function recordSteps(
  context: BrowserContext,
  panel: Page,
  readSession: () => Promise<{ isRecording: boolean; sessionId: string | null }>,
  readSteps: (sid?: string) => Promise<unknown[]>,
  count = 2,
): Promise<{ sessionId: string; page: Page }> {
  const page = await context.newPage();
  await page.goto(`${SITE_ORIGIN}/index.html`);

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

/** Click Copy through the export modal and wait for the success toast. */
async function clickCopy(panel: Page): Promise<void> {
  await clickExportOption(panel, '#copyBtn');
  await expect(panel.locator('#toast-region .toast.success').last()).toContainText('Copied', {
    timeout: 25_000,
  });
}

/** Open the paste-target fixture with clipboard read granted. */
async function openPasteTarget(context: BrowserContext): Promise<Page> {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], {
    origin: SITE_ORIGIN,
  });
  const page = await context.newPage();
  await page.goto(PASTE_TARGET);
  await page.bringToFront();
  return page;
}

test.describe('Rich-text clipboard copy', () => {
  test('pasting into a rich editor yields real, decodable images', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const { page } = await recordSteps(context, panel, readSession, readSteps, 2);
    await clickCopy(panel);

    const target = await openPasteTarget(context);
    await target.click('#editor');
    await target.keyboard.press('ControlOrMeta+V');

    const imgs = target.locator('#editor img');
    await expect(imgs).toHaveCount(2, { timeout: 15_000 });

    // Images must actually decode — a broken data URI would give 0x0.
    for (let i = 0; i < 2; i++) {
      const dims = await imgs.nth(i).evaluate((el) => {
        const img = el as HTMLImageElement;
        return { w: img.naturalWidth, h: img.naturalHeight, complete: img.complete };
      });
      expect(dims.complete).toBe(true);
      expect(dims.w).toBeGreaterThan(100);
      expect(dims.h).toBeGreaterThan(100);
    }

    await target.close();
    await page.close();
  });

  test('the pasted rich content keeps its ordered-list structure and titles', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const { page } = await recordSteps(context, panel, readSession, readSteps, 2);
    await clickCopy(panel);

    const target = await openPasteTarget(context);
    await target.click('#editor');
    await target.keyboard.press('ControlOrMeta+V');

    await expect(target.locator('#editor ol')).toHaveCount(1, { timeout: 15_000 });
    await expect(target.locator('#editor ol > li')).toHaveCount(2);

    const text = await target.locator('#editor').textContent();
    expect(text).toContain('Save changes');
    expect(text).toContain('Publish now');

    await target.close();
    await page.close();
  });

  test('pasting into a textarea yields the readable plain-text fallback', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const { page } = await recordSteps(context, panel, readSession, readSteps, 2);
    await clickCopy(panel);

    const target = await openPasteTarget(context);
    await target.click('#plain');
    await target.keyboard.press('ControlOrMeta+V');

    const value = await target.locator('#plain').inputValue();

    // Readable numbered list...
    expect(value).toContain('1. Click on "Save changes"');
    expect(value).toContain('2. Click on "Publish now"');
    // ...with no markup or base64 payload leaking in.
    expect(value).not.toContain('<ol');
    expect(value).not.toContain('<img');
    expect(value).not.toContain('data:image');

    await target.close();
    await page.close();
  });

  test('an edited title is what gets pasted', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const { page } = await recordSteps(context, panel, readSession, readSteps, 2);

    await expect(panel.locator('.step-item')).toHaveCount(2, { timeout: 15_000 });
    const input = panel.locator('.step-title-input').first();
    await input.fill('Press the blue Save button');
    await input.blur();
    await panel.waitForTimeout(600);

    await clickCopy(panel);

    const target = await openPasteTarget(context);
    await target.click('#plain');
    await target.keyboard.press('ControlOrMeta+V');

    expect(await target.locator('#plain').inputValue()).toContain(
      'Press the blue Save button',
    );

    await target.close();
    await page.close();
  });

  test('a title containing markup pastes as TEXT, not as markup', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const { page } = await recordSteps(context, panel, readSession, readSteps, 1);

    await expect(panel.locator('.step-item')).toHaveCount(1, { timeout: 15_000 });
    const input = panel.locator('.step-title-input').first();
    await input.fill('<b>bold</b> and <i>italic</i>');
    await input.blur();
    await panel.waitForTimeout(600);

    await clickCopy(panel);

    const target = await openPasteTarget(context);
    await target.click('#editor');
    await target.keyboard.press('ControlOrMeta+V');
    await expect(target.locator('#editor ol > li')).toHaveCount(1, { timeout: 15_000 });

    // The escaped markup arrives as visible text...
    const text = await target.locator('#editor').textContent();
    expect(text).toContain('<b>bold</b> and <i>italic</i>');

    // ...and no bold/italic elements were created from the title.
    await expect(target.locator('#editor b')).toHaveCount(0);
    await expect(target.locator('#editor i')).toHaveCount(0);

    await target.close();
    await page.close();
  });

  test('the Copy button reports success and re-enables itself', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const { page } = await recordSteps(context, panel, readSession, readSteps, 1);

    await clickExportOption(panel, '#copyBtn');
    const successToast = panel.locator('#toast-region .toast.success').last();
    await expect(successToast).toContainText('Copied', {
      timeout: 25_000,
    });
    await expect(successToast).toContainText('Paste into');
    await expect(panel.locator('#copyBtn')).toBeEnabled();

    await page.close();
  });

  test('copying with no steps shows a friendly message', async ({ panel }) => {
    await clickExportOption(panel, '#copyBtn');
    const errorToast = panel.locator('#toast-region .toast.error').last();
    await expect(errorToast).toBeVisible();
    await expect(errorToast).toContainText('Nothing to copy');
  });
});
