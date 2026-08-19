/**
 * E2E — side panel rendering and editing against the real extension.
 *
 * Covers Task 8 (step list) and Task 9 (editing) in a real browser, where
 * OffscreenCanvas annotation, IndexedDB, blob URLs and IntersectionObserver
 * are all genuine rather than shimmed.
 */

import { test, expect, waitFor } from './fixtures.js';
import type { Page } from '@playwright/test';

/** Start recording, click N buttons on the fixture site, return the sessionId. */
async function recordSteps(
  context: import('@playwright/test').BrowserContext,
  panel: Page,
  readSession: () => Promise<{ isRecording: boolean; sessionId: string | null }>,
  selectors: string[],
): Promise<{ sessionId: string; page: Page }> {
  const page = await context.newPage();
  await page.goto('http://localhost:5599/index.html');

  await panel.click('#toggleBtn');
  const session = await waitFor(readSession, (s) => s.isRecording);

  for (const sel of selectors) {
    await page.click(sel);
    // Respect the 2 captures/sec cap so nothing is marked stale.
    await page.waitForTimeout(650);
  }

  return { sessionId: session.sessionId!, page };
}

test.describe('Step list rendering', () => {
  test('recorded steps appear in the panel with numbered badges and thumbnails', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const { sessionId, page } = await recordSteps(context, panel, readSession, [
      '#save-btn',
      '#nested-btn',
    ]);

    await waitFor(() => readSteps(sessionId), (s) => s.length >= 2);

    // The panel re-renders off stepsRevision; wait for the DOM to catch up.
    await expect(panel.locator('.step-item')).toHaveCount(2, { timeout: 15_000 });

    // Badges are 1-based and in order.
    await expect(panel.locator('.step-badge').nth(0)).toHaveText('1');
    await expect(panel.locator('.step-badge').nth(1)).toHaveText('2');

    // Titles come from the accessible-name resolver.
    await expect(panel.locator('.step-title-input').nth(0)).toHaveValue(
      'Click on "Save changes"',
    );
    await expect(panel.locator('.step-title-input').nth(1)).toHaveValue(
      'Click on "Publish now"',
    );

    await page.close();
  });

  test('thumbnails are annotated and actually render pixels', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const { sessionId, page } = await recordSteps(context, panel, readSession, [
      '#save-btn',
    ]);
    await waitFor(() => readSteps(sessionId), (s) => s.length >= 1);
    await expect(panel.locator('.step-item')).toHaveCount(1, { timeout: 15_000 });

    const img = panel.locator('.step-thumbnail').first();

    // Wait until the lazy annotation pipeline has assigned a blob URL.
    await expect
      .poll(
        async () => (await img.getAttribute('src')) ?? '',
        { timeout: 20_000 },
      )
      .toContain('blob:');

    // The decoded image must have real dimensions — proves OffscreenCanvas
    // annotation produced a valid PNG rather than a broken blob.
    const dims = await img.evaluate((el) => {
      const i = el as HTMLImageElement;
      return { w: i.naturalWidth, h: i.naturalHeight, complete: i.complete };
    });
    expect(dims.complete).toBe(true);
    expect(dims.w).toBeGreaterThan(100);
    expect(dims.h).toBeGreaterThan(100);

    await page.close();
  });

  test('empty state shows when the session is cleared', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const { sessionId, page } = await recordSteps(context, panel, readSession, [
      '#save-btn',
    ]);
    await waitFor(() => readSteps(sessionId), (s) => s.length >= 1);
    await expect(panel.locator('.step-item')).toHaveCount(1, { timeout: 15_000 });

    await panel.click('#clearBtn');

    await expect(panel.locator('.empty-state')).toBeVisible({ timeout: 10_000 });
    await expect(panel.locator('.step-item')).toHaveCount(0);

    await page.close();
  });
});

test.describe('Step editing', () => {
  test('editing a title persists across a panel reload', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const { sessionId, page } = await recordSteps(context, panel, readSession, [
      '#save-btn',
    ]);
    await waitFor(() => readSteps(sessionId), (s) => s.length >= 1);
    await expect(panel.locator('.step-item')).toHaveCount(1, { timeout: 15_000 });

    const input = panel.locator('.step-title-input').first();
    await input.fill('Click the big blue Save button');
    await input.blur();

    // Assert it hit IndexedDB, not just the DOM.
    const steps = await waitFor(
      () => readSteps(sessionId),
      (s) => s[0]?.title === 'Click the big blue Save button',
    );
    expect(steps[0]!.title).toBe('Click the big blue Save button');
    // generatedTitle must be preserved for reset-to-generated.
    expect(steps[0]!.generatedTitle).toBe('Click on "Save changes"');

    await panel.reload();
    await expect(panel.locator('.step-title-input').first()).toHaveValue(
      'Click the big blue Save button',
      { timeout: 15_000 },
    );

    await page.close();
  });

  test('reset restores the auto-generated title', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const { sessionId, page } = await recordSteps(context, panel, readSession, [
      '#save-btn',
    ]);
    await waitFor(() => readSteps(sessionId), (s) => s.length >= 1);
    await expect(panel.locator('.step-item')).toHaveCount(1, { timeout: 15_000 });

    const input = panel.locator('.step-title-input').first();
    await input.fill('Custom title');
    await input.blur();
    await waitFor(() => readSteps(sessionId), (s) => s[0]?.title === 'Custom title');

    await panel.locator('.step-btn-reset').first().click();

    const steps = await waitFor(
      () => readSteps(sessionId),
      (s) => s[0]?.title === 'Click on "Save changes"',
    );
    expect(steps[0]!.title).toBe('Click on "Save changes"');

    await page.close();
  });

  test('move-down reorders steps and persists the new order', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const { sessionId, page } = await recordSteps(context, panel, readSession, [
      '#save-btn',
      '#nested-btn',
    ]);
    await waitFor(() => readSteps(sessionId), (s) => s.length >= 2);
    await expect(panel.locator('.step-item')).toHaveCount(2, { timeout: 15_000 });

    const before = await readSteps(sessionId);
    const firstId = before[0]!.id;

    // Move the first step down.
    await panel
      .locator('.step-item')
      .nth(0)
      .locator('button[aria-label*="down"]')
      .click();

    const after = await waitFor(
      () => readSteps(sessionId),
      (s) => s[1]?.id === firstId,
    );

    expect(after[1]!.id).toBe(firstId);
    expect(after.map((s) => s.order)).toEqual([0, 1]); // dense

    await page.close();
  });

  test('deleting a step removes it, and undo restores it with its screenshot', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const { sessionId, page } = await recordSteps(context, panel, readSession, [
      '#save-btn',
      '#nested-btn',
    ]);
    await waitFor(() => readSteps(sessionId), (s) => s.length >= 2);
    await expect(panel.locator('.step-item')).toHaveCount(2, { timeout: 15_000 });

    const before = await readSteps(sessionId);
    const deletedId = before[0]!.id;
    const deletedImageKey = before[0]!.imageKey;
    expect(deletedImageKey).not.toBe('');

    // Delete the first step.
    await panel.locator('.step-btn-delete').first().click();

    const afterDelete = await waitFor(
      () => readSteps(sessionId),
      (s) => s.length === 1,
    );
    expect(afterDelete.map((s) => s.id)).not.toContain(deletedId);
    await expect(panel.locator('#undoBar')).toBeVisible();

    // Undo.
    await panel.click('#undoBtn');

    const afterUndo = await waitFor(
      () => readSteps(sessionId),
      (s) => s.length === 2,
    );
    expect(afterUndo.map((s) => s.id)).toContain(deletedId);
    expect(afterUndo.map((s) => s.order)).toEqual([0, 1]); // still dense
    await expect(panel.locator('#undoBar')).not.toBeVisible();

    // The restored step's screenshot blob must be back in IndexedDB —
    // this is the part that was broken before (undo dropped the image).
    const blobRestored = await panel.evaluate(async (key) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open('action-recorder');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      const blob = await new Promise<unknown>((resolve, reject) => {
        const tx = db.transaction('blobs', 'readonly');
        const r = tx.objectStore('blobs').get(key);
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
      db.close();
      return blob instanceof Blob ? blob.size : -1;
    }, deletedImageKey);

    expect(blobRestored).toBeGreaterThan(0);

    await page.close();
  });

  test('re-capture replaces the screenshot and clears the stale flag', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const { sessionId, page } = await recordSteps(context, panel, readSession, [
      '#save-btn',
    ]);
    await waitFor(() => readSteps(sessionId), (s) => s.length >= 1);
    await expect(panel.locator('.step-item')).toHaveCount(1, { timeout: 15_000 });

    const before = await readSteps(sessionId);
    const originalKey = before[0]!.imageKey;

    // Bring the fixture page forward so captureVisibleTab has a real target.
    await page.bringToFront();
    await page.waitForTimeout(300);

    await panel.locator('button[aria-label*="Re-capture"]').first().click();

    // A successful re-capture bumps stepsRevision; the step keeps its id.
    const after = await waitFor(
      () => readSteps(sessionId),
      (s) => s.length === 1 && s[0]!.stale === false,
      { timeout: 20_000 },
    );

    expect(after[0]!.id).toBe(before[0]!.id);
    expect(after[0]!.imageKey).toBe(originalKey);
    expect(after[0]!.stale).toBe(false);
    expect(after[0]!.captureScale).toBeGreaterThan(0);

    await page.close();
  });
});

test.describe('Accessibility', () => {
  test('step items are keyboard focusable and labelled', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const { sessionId, page } = await recordSteps(context, panel, readSession, [
      '#save-btn',
    ]);
    await waitFor(() => readSteps(sessionId), (s) => s.length >= 1);
    await expect(panel.locator('.step-item')).toHaveCount(1, { timeout: 15_000 });

    const item = panel.locator('.step-item').first();
    await expect(item).toHaveAttribute('tabindex', '0');
    const label = await item.getAttribute('aria-label');
    expect(label).toContain('Save changes');
    expect(label).toContain('Step 1');

    // The list is a semantic list.
    await expect(panel.locator('ol.step-list')).toHaveAttribute('role', 'list');

    // Thumbnails have alt text.
    const alt = await panel.locator('.step-thumbnail').first().getAttribute('alt');
    expect(alt).toContain('Save changes');

    await page.close();
  });

  test('toolbar buttons all carry aria-labels', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const { sessionId, page } = await recordSteps(context, panel, readSession, [
      '#save-btn',
    ]);
    await waitFor(() => readSteps(sessionId), (s) => s.length >= 1);
    await expect(panel.locator('.step-item')).toHaveCount(1, { timeout: 15_000 });

    const buttons = panel.locator('.step-toolbar button');
    const count = await buttons.count();
    expect(count).toBeGreaterThanOrEqual(5);

    for (let i = 0; i < count; i++) {
      const label = await buttons.nth(i).getAttribute('aria-label');
      expect(label, `button ${i} is missing an aria-label`).toBeTruthy();
    }

    await page.close();
  });
});
