/**
 * E2E — opt-in scroll / keyboard / hover capture (Task 13).
 *
 * The valuable assertions are the negative ones: with the toggles off the step
 * list must be byte-identical to before, and with hover on, a mouse merely
 * passing over a nav bar must produce nothing.
 */

import { test, expect, waitFor } from './fixtures.js';
import type { Page } from '@playwright/test';

const PAGE = 'http://localhost:5599/optional.html';

/** Write settings directly through the panel's own chrome.storage access. */
async function applySettings(
  panel: Page,
  patch: Record<string, unknown>,
): Promise<void> {
  await panel.evaluate(async (p) => {
    const existing = await chrome.storage.local.get('recorderSettings');
    const current = (existing['recorderSettings'] ?? {}) as Record<string, unknown>;
    await chrome.storage.local.set({ recorderSettings: { ...current, ...p } });
  }, patch);
  // Give storage.onChanged time to reach the content script in the page.
  await panel.waitForTimeout(400);
}

test.describe('Defaults — nothing extra is recorded', () => {
  test('scrolling, shortcuts and hovering produce no steps by default', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const page = await context.newPage();
    await page.goto(PAGE);

    await panel.click('#toggleBtn');
    const sid = (await waitFor(readSession, (s) => s.isRecording)).sessionId!;

    // Scroll a long way.
    await page.mouse.wheel(0, 1500);
    await page.waitForTimeout(900);

    // Press a shortcut.
    await page.keyboard.press('Control+s');

    // Dwell on a menu that really does open a dropdown.
    await page.hover('#products-btn');
    await page.waitForTimeout(1500);

    await page.waitForTimeout(1200);

    const steps = await readSteps(sid);
    expect(steps).toHaveLength(0);

    await page.close();
  });
});

test.describe('Scroll capture', () => {
  test('one wheel gesture yields exactly one scroll step', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const page = await context.newPage();
    await page.goto(PAGE);
    await applySettings(panel, { captureScroll: true });

    await panel.click('#toggleBtn');
    const sid = (await waitFor(readSession, (s) => s.isRecording)).sessionId!;

    // A real wheel gesture fires many scroll events.
    await page.mouse.move(400, 400);
    for (let i = 0; i < 10; i++) {
      await page.mouse.wheel(0, 150);
      await page.waitForTimeout(30);
    }

    const steps = await waitFor(
      () => readSteps(sid),
      (s) => s.some((x) => x.type === 'scroll'),
      { timeout: 20_000 },
    );

    const scrollSteps = steps.filter((s) => s.type === 'scroll');
    expect(scrollSteps).toHaveLength(1);
    expect(scrollSteps[0]!.title).toContain('Scroll down');

    await page.close();
  });

  test('a tiny scroll is ignored', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const page = await context.newPage();
    await page.goto(PAGE);
    await applySettings(panel, { captureScroll: true });

    await panel.click('#toggleBtn');
    const sid = (await waitFor(readSession, (s) => s.isRecording)).sessionId!;

    await page.mouse.move(400, 400);
    await page.mouse.wheel(0, 20); // well below the 80px threshold
    await page.waitForTimeout(1500);

    const steps = await readSteps(sid);
    expect(steps.filter((s) => s.type === 'scroll')).toHaveLength(0);

    await page.close();
  });
});

test.describe('Keyboard capture', () => {
  test('a Ctrl+S shortcut is recorded', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const page = await context.newPage();
    await page.goto(PAGE);
    await applySettings(panel, { captureKeyboard: true });

    await panel.click('#toggleBtn');
    const sid = (await waitFor(readSession, (s) => s.isRecording)).sessionId!;

    await page.keyboard.press('Control+s');

    const steps = await waitFor(
      () => readSteps(sid),
      (s) => s.some((x) => x.type === 'key'),
      { timeout: 20_000 },
    );

    const keySteps = steps.filter((s) => s.type === 'key');
    expect(keySteps).toHaveLength(1);
    expect(keySteps[0]!.title).toBe('Press Ctrl+S');

    await page.close();
  });

  test('plain typing produces no keyboard steps even when enabled', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const page = await context.newPage();
    await page.goto(PAGE);
    await applySettings(panel, { captureKeyboard: true });

    await panel.click('#toggleBtn');
    const sid = (await waitFor(readSession, (s) => s.isRecording)).sessionId!;

    // Type into the page body — no shortcut modifiers involved.
    await page.keyboard.type('hello there');
    await page.waitForTimeout(1500);

    const steps = await readSteps(sid);
    expect(steps.filter((s) => s.type === 'key')).toHaveLength(0);

    await page.close();
  });
});

test.describe('Hover capture — intent detection', () => {
  test('dwelling on a menu that opens a dropdown records one hover step', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const page = await context.newPage();
    await page.goto(PAGE);
    await applySettings(panel, { captureHover: true, hoverDwellMs: 400 });

    await panel.click('#toggleBtn');
    const sid = (await waitFor(readSession, (s) => s.isRecording)).sessionId!;

    await page.hover('#products-btn');
    // Confirm the page really did reveal something.
    await expect(page.locator('#menu-products .dropdown')).toBeVisible();

    const steps = await waitFor(
      () => readSteps(sid),
      (s) => s.some((x) => x.type === 'hover'),
      { timeout: 20_000 },
    );

    const hovers = steps.filter((s) => s.type === 'hover');
    expect(hovers.length).toBeGreaterThanOrEqual(1);
    expect(hovers[0]!.title).toContain('Hover over');

    await page.close();
  });

  test('a mouse sweeping across the nav bar records NOTHING', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const page = await context.newPage();
    await page.goto(PAGE);
    await applySettings(panel, { captureHover: true, hoverDwellMs: 600 });

    await panel.click('#toggleBtn');
    const sid = (await waitFor(readSession, (s) => s.isRecording)).sessionId!;

    // Sweep left→right across the nav without resting anywhere.
    const nav = await page.locator('nav').boundingBox();
    const y = nav!.y + nav!.height / 2;
    for (let x = nav!.x; x < nav!.x + nav!.width; x += 12) {
      await page.mouse.move(x, y);
      await page.waitForTimeout(15); // far below the 600ms dwell
    }
    // Move away and let every timer expire.
    await page.mouse.move(10, 700);
    await page.waitForTimeout(2000);

    const steps = await readSteps(sid);
    expect(steps.filter((s) => s.type === 'hover')).toHaveLength(0);

    await page.close();
  });

  test('dwelling on an INERT element records nothing', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const page = await context.newPage();
    await page.goto(PAGE);
    await applySettings(panel, { captureHover: true, hoverDwellMs: 400 });

    await panel.click('#toggleBtn');
    const sid = (await waitFor(readSession, (s) => s.isRecording)).sessionId!;

    // This element has no hover behaviour — nothing is revealed.
    await page.hover('#inert-item');
    await page.waitForTimeout(2000);

    const steps = await readSteps(sid);
    expect(steps.filter((s) => s.type === 'hover')).toHaveLength(0);

    await page.close();
  });

  test('hover-then-click yields ONE step, not two', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const page = await context.newPage();
    await page.goto(PAGE);
    await applySettings(panel, { captureHover: true, hoverDwellMs: 300 });

    await panel.click('#toggleBtn');
    const sid = (await waitFor(readSession, (s) => s.isRecording)).sessionId!;

    // Rest on the menu long enough to earn a hover, then click it.
    await page.hover('#products-btn');
    await page.waitForTimeout(350);
    await page.click('#products-btn');

    await waitFor(() => readSteps(sid), (s) => s.length >= 1, { timeout: 20_000 });
    await page.waitForTimeout(1500);

    const steps = await readSteps(sid);
    const hovers = steps.filter((s) => s.type === 'hover');
    const clicks = steps.filter((s) => s.type === 'click');

    // The click supersedes the hover.
    expect(clicks.length).toBeGreaterThanOrEqual(1);
    expect(hovers).toHaveLength(0);

    await page.close();
  });
});

test.describe('Settings UI', () => {
  test('the settings panel toggles open and persists a change', async ({ panel }) => {
    await expect(panel.locator('#settingsPanel')).not.toBeVisible();

    await panel.click('#settingsBtn');
    await expect(panel.locator('#settingsPanel')).toBeVisible();
    await expect(panel.locator('#settingsBtn')).toHaveAttribute('aria-expanded', 'true');

    // All three start unchecked.
    await expect(panel.locator('#setScroll')).not.toBeChecked();
    await expect(panel.locator('#setKeyboard')).not.toBeChecked();
    await expect(panel.locator('#setHover')).not.toBeChecked();

    // The dwell control is disabled until hover capture is on.
    await expect(panel.locator('#setDwell')).toBeDisabled();

    await panel.check('#setHover');
    await expect(panel.locator('#setDwell')).toBeEnabled();

    // Persisted to storage.
    const stored = await panel.evaluate(async () => {
      const r = await chrome.storage.local.get('recorderSettings');
      return r['recorderSettings'] as { captureHover?: boolean };
    });
    expect(stored.captureHover).toBe(true);

    // And it survives a panel reload.
    await panel.reload();
    await panel.click('#settingsBtn');
    await expect(panel.locator('#setHover')).toBeChecked();
  });
});
