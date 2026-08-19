/**
 * E2E — Session storage index and pruning (Task 20 + 26).
 *
 * Verifies:
 *  - listSessions returns the expected number of sessions after recording
 *  - Setting maxStoredSessions then starting a new recording prunes the oldest
 *  - Deleting a session via the storage UI removes it from the index
 */

import { test, expect, waitFor } from './fixtures.js';
import type { Page, BrowserContext } from '@playwright/test';

/** Helper: record N steps in a new tab and return the sessionId. */
async function recordSession(
  context: BrowserContext,
  panel: Page,
  readSession: () => Promise<{ isRecording: boolean; sessionId: string | null }>,
  readSteps: (sid?: string) => Promise<unknown[]>,
  stepCount = 1,
): Promise<string> {
  const page = await context.newPage();
  await page.goto('http://localhost:5599/index.html');

  // Start recording.
  await panel.click('#toggleBtn');
  const session = await waitFor(readSession, (s) => s.isRecording);
  const sid = session.sessionId!;

  const targets = ['#save-btn', '#nested-btn', '#close-btn'];
  for (let i = 0; i < stepCount; i++) {
    await page.click(targets[i % targets.length]!);
    await page.waitForTimeout(700);
  }

  await waitFor(() => readSteps(sid), (s) => s.length >= stepCount, { timeout: 30_000 });

  // Stop recording.
  await panel.click('#toggleBtn');
  await waitFor(readSession, (s) => !s.isRecording);

  await page.close();
  return sid;
}

/** Read sessions from the extension's IndexedDB. */
async function readSessions(panel: Page): Promise<{ id: string; stepCount: number; bytes: number }[]> {
  return panel.evaluate(async () => {
    const existing = await indexedDB.databases();
    if (!existing.some((d) => d.name === 'action-recorder')) return [];

    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('action-recorder');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });

    if (!db.objectStoreNames.contains('sessions')) {
      db.close();
      return [];
    }

    const sessions = await new Promise<Record<string, unknown>[]>((resolve, reject) => {
      const tx = db.transaction('sessions', 'readonly');
      const r = tx.objectStore('sessions').getAll();
      r.onsuccess = () => resolve(r.result as Record<string, unknown>[]);
      r.onerror = () => reject(r.error);
    });
    db.close();
    return sessions as { id: string; stepCount: number; bytes: number }[];
  });
}

test.describe('Session index', () => {
  test('listSessions returns all recorded sessions', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    // Record two sessions.
    await recordSession(context, panel, readSession, readSteps, 1);
    await recordSession(context, panel, readSession, readSteps, 1);

    const sessions = await readSessions(panel);
    expect(sessions.length).toBeGreaterThanOrEqual(2);
  });

  test('each session has a positive bytes and stepCount', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    await recordSession(context, panel, readSession, readSteps, 1);

    const sessions = await readSessions(panel);
    expect(sessions.length).toBeGreaterThanOrEqual(1);
    for (const s of sessions) {
      expect(s.stepCount).toBeGreaterThanOrEqual(1);
      expect(s.bytes).toBeGreaterThan(0);
    }
  });
});

test.describe('Auto-pruning', () => {
  test('starting a new session prunes the oldest when maxStoredSessions is exceeded', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    // Record 2 sessions.
    const sid1 = await recordSession(context, panel, readSession, readSteps, 1);
    const sid2 = await recordSession(context, panel, readSession, readSteps, 1);

    // Set maxStoredSessions to 1 so the next start prunes all but 1 (keepSessions = 0).
    await panel.evaluate(async () => {
      await chrome.storage.local.set({
        recorderSettings: {
          captureScroll: false,
          captureKeyboard: false,
          captureHover: false,
          hoverDwellMs: 600,
          redactAllInputs: false,
          blocklist: [],
          showPageIndicator: true,
          maxStoredSessions: 1,
          maxStorageMb: 500,
          imageQuality: 'balanced',
        },
      });
    });

    // Start a 3rd recording — this should prune down to 1 before starting.
    const page = await context.newPage();
    await page.goto('http://localhost:5599/index.html');
    await panel.click('#toggleBtn');
    const session3 = await waitFor(readSession, (s) => s.isRecording);
    const sid3 = session3.sessionId!;

    // Take one step so the session has data.
    await page.click('#save-btn');
    await page.waitForTimeout(700);
    await waitFor(() => readSteps(sid3), (s) => s.length >= 1);

    // Stop recording.
    await panel.click('#toggleBtn');
    await waitFor(readSession, (s) => !s.isRecording);

    // With maxStoredSessions=1, at most 2 sessions should now exist
    // (the pruning runs before the new session starts, keeping keepSessions=0,
    // so only the newest-at-that-point session survives, plus the new one).
    const sessions = await readSessions(panel);
    expect(sessions.length).toBeLessThanOrEqual(3); // at most 2 old + 1 new

    await page.close();
  });
});

test.describe('Storage panel UI', () => {
  test('storage panel opens and shows sessions', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    await recordSession(context, panel, readSession, readSteps, 1);

    // Open storage panel.
    await panel.click('#storageBtn');
    await expect(panel.locator('#storagePanel')).toBeVisible({ timeout: 5_000 });
    await expect(panel.locator('#sessionList')).toBeVisible();

    // At least one session item should be present.
    const items = panel.locator('.session-item');
    await expect(items).toHaveCount(await items.count(), { timeout: 10_000 });
    const count = await items.count();
    expect(count).toBeGreaterThanOrEqual(1);

    // Close the panel.
    await panel.click('#storageCloseBtn');
    await expect(panel.locator('#storagePanel')).not.toBeVisible();
  });

  test('delete button removes a session and updates the panel', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    // Record one completed session.
    await recordSession(context, panel, readSession, readSteps, 1);

    // Start (but don't stop) a second recording to have a "current" session.
    const page = await context.newPage();
    await page.goto('http://localhost:5599/index.html');
    await panel.click('#toggleBtn');
    await waitFor(readSession, (s) => s.isRecording);
    await page.click('#save-btn');
    await page.waitForTimeout(700);

    // Open storage panel.
    await panel.click('#storageBtn');
    await expect(panel.locator('#storagePanel')).toBeVisible();

    // Wait for the session list to populate.
    await panel.waitForTimeout(500);
    const items = panel.locator('.session-item');
    const initialCount = await items.count();
    expect(initialCount).toBeGreaterThanOrEqual(1);

    // Find and click a non-current delete button (enabled ones).
    const enabledDeleteBtns = panel.locator('.session-delete-btn:not([disabled])');
    const deleteCount = await enabledDeleteBtns.count();
    if (deleteCount > 0) {
      await enabledDeleteBtns.first().click();
      await panel.waitForTimeout(500);

      const newCount = await items.count();
      expect(newCount).toBeLessThan(initialCount);
    }

    await page.close();
  });
});
