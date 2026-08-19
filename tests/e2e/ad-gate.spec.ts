/**
 * E2E — Ad gate architecture (Task 24 + 25 + 26).
 *
 * Verifies:
 *  - HTML export with no entitlement triggers the stub ad modal
 *  - After countdown completes, the file downloads
 *  - Dismissing the stub ad cancels the export (no download)
 *  - Entitlement persists across panel close/reopen
 *  - MD export decrements downloadsRemaining
 *  - Copy proceeds immediately without an ad modal
 */

import { test, expect, waitFor, clickExportOption } from './fixtures.js';
import type { Page, BrowserContext } from '@playwright/test';

const ENTITLEMENT_KEY = 'adEntitlement';

/** Start recording and produce N steps. Returns sessionId. */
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

  const targets = ['#save-btn', '#nested-btn'];
  for (let i = 0; i < count; i++) {
    await page.click(targets[i % targets.length]!);
    await page.waitForTimeout(700);
  }

  await waitFor(() => readSteps(sid), (s) => s.length >= count, { timeout: 30_000 });
  return { sessionId: sid, page };
}

/** Clear any stored entitlement from storage. */
async function clearEntitlement(panel: Page): Promise<void> {
  await panel.evaluate(async (key) => {
    await chrome.storage.local.remove(key);
  }, ENTITLEMENT_KEY);
}

/** Read the stored entitlement. */
async function readEntitlement(panel: Page): Promise<{ downloadsRemaining: number; expiresAt: number } | null> {
  return panel.evaluate(async (key) => {
    const r = await chrome.storage.local.get(key);
    return (r[key] as { downloadsRemaining: number; expiresAt: number } | undefined) ?? null;
  }, ENTITLEMENT_KEY);
}

test.describe('Ad gate — HTML export', () => {
  test('no entitlement → stub ad modal appears', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    await clearEntitlement(panel);
    const { page } = await recordSteps(context, panel, readSession, readSteps, 1);

    // Click HTML export — should show the ad modal.
    await clickExportOption(panel, '#exportHtmlBtn');
    await expect(panel.locator('#adContainer.open'), 'ad container should open').toBeVisible({ timeout: 10_000 });

    // Verify the countdown modal content is present.
    const modalText = await panel.locator('#adContainer').textContent();
    expect(modalText).toBeTruthy();

    // Click Skip to dismiss.
    const skipBtn = panel.locator('#adContainer button').first();
    await skipBtn.click();

    // Ad container should close.
    await expect(panel.locator('#adContainer.open')).not.toBeVisible({ timeout: 5_000 });

    await page.close();
  });

  test('after countdown, the export proceeds and a file downloads', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    await clearEntitlement(panel);
    const { page } = await recordSteps(context, panel, readSession, readSteps, 1);

    // Register download listener before clicking.
    const downloadPromise = panel.waitForEvent('download', { timeout: 40_000 });

    await clickExportOption(panel, '#exportHtmlBtn');
    // Wait for ad modal.
    await expect(panel.locator('#adContainer.open')).toBeVisible({ timeout: 10_000 });

    // The stub auto-completes after its countdown and removes the modal as it
    // grants entitlement. Await the resulting download rather than racing the
    // button removal at the same timer boundary.
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/\.html$/);

    await page.close();
  });

  test('dismissing the ad cancels the export — no download', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    await clearEntitlement(panel);
    const { page } = await recordSteps(context, panel, readSession, readSteps, 1);

    let downloadHappened = false;
    panel.on('download', () => { downloadHappened = true; });

    await clickExportOption(panel, '#exportHtmlBtn');
    await expect(panel.locator('#adContainer.open')).toBeVisible({ timeout: 10_000 });

    // Click Skip immediately.
    const skipBtn = panel.locator('#adContainer button').first();
    await skipBtn.click();
    await panel.waitForTimeout(1_000);

    expect(downloadHappened).toBe(false);

    await page.close();
  });
});

test.describe('Ad gate — entitlement persistence', () => {
  test('entitlement persists across panel re-open', async ({
    context,
    extensionId,
    panel,
    readSession,
    readSteps,
  }) => {
    // Pre-populate a valid entitlement so no ad is shown.
    const now = Date.now();
    await panel.evaluate(async ({ key, grant }) => {
      await chrome.storage.local.set({ [key]: grant });
    }, {
      key: ENTITLEMENT_KEY,
      grant: {
        grantedAt: now,
        expiresAt: now + 24 * 60 * 60 * 1000,
        downloadsRemaining: 5,
      },
    });

    const { page } = await recordSteps(context, panel, readSession, readSteps, 1);

    // Close and reopen panel.
    await panel.close();
    const panel2 = await context.newPage();
    await panel2.goto(`chrome-extension://${extensionId}/src/panel/index.html`);
    await panel2.waitForLoadState('domcontentloaded');
    await panel2.waitForFunction(
      () => document.getElementById('toggleBtn') !== null,
      { timeout: 10_000 },
    );

    // Read entitlement — should still be there.
    const stored = await readEntitlement(panel2);
    expect(stored).not.toBeNull();
    expect(stored!.downloadsRemaining).toBeGreaterThanOrEqual(1);

    await page.close();
    await panel2.close();
  });

  test('MD export decrements downloadsRemaining', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    // Start with 3 downloads remaining.
    const now = Date.now();
    await panel.evaluate(async ({ key, grant }) => {
      await chrome.storage.local.set({ [key]: grant });
    }, {
      key: ENTITLEMENT_KEY,
      grant: {
        grantedAt: now,
        expiresAt: now + 24 * 60 * 60 * 1000,
        downloadsRemaining: 3,
      },
    });

    const { page } = await recordSteps(context, panel, readSession, readSteps, 1);

    const downloadPromise = panel.waitForEvent('download', { timeout: 40_000 });
    await clickExportOption(panel, '#exportMdBtn');
    await downloadPromise;

    const after = await readEntitlement(panel);
    expect(after).not.toBeNull();
    expect(after!.downloadsRemaining).toBe(2);

    await page.close();
  });
});

test.describe('Ad gate — copy is ungated', () => {
  test('copy button proceeds without showing an ad modal', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    await clearEntitlement(panel);
    const { page } = await recordSteps(context, panel, readSession, readSteps, 1);

    // Click copy — should NOT show ad modal.
    await clickExportOption(panel, '#copyBtn');
    await panel.waitForTimeout(3_000); // wait for any ad that would appear

    const adVisible = await panel.locator('#adContainer.open').isVisible();
    expect(adVisible, 'ad modal should not appear for copy').toBe(false);

    await page.close();
  });
});
