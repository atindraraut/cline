/**
 * E2E — SVG icon system (Task 22 + 26).
 *
 * Verifies:
 *  - Every step toolbar button has a non-empty aria-label
 *  - Every <svg> in the panel has aria-hidden="true" and focusable="false"
 *  - No emoji characters remain in the panel DOM
 */

import { test, expect, waitFor } from './fixtures.js';

// Unicode ranges for common emoji: Emoticons, Misc Symbols, Extended-A, Extended-B,
// Supplemental Symbols, Symbols and Pictographs.
const EMOJI_REGEX =
  /[\u{1F300}-\u{1F9FF}|\u{2600}-\u{27BF}|\u{2702}-\u{27B0}|\u{FE00}-\u{FE0F}]/u;

test.describe('SVG icon system', () => {
  test('every step toolbar button has a non-empty aria-label', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const page = await context.newPage();
    await page.goto('http://localhost:5599/index.html');

    await panel.click('#toggleBtn');
    const session = await waitFor(readSession, (s) => s.isRecording);
    const sid = session.sessionId!;

    await page.click('#save-btn');
    await page.waitForTimeout(700);

    await waitFor(() => readSteps(sid), (s) => s.length >= 1);
    await expect(panel.locator('.step-item')).toHaveCount(1, { timeout: 15_000 });

    // Reveal toolbar by hovering.
    await panel.locator('.step-item').first().hover();

    const toolbarBtns = panel.locator('.step-toolbar button');
    const count = await toolbarBtns.count();
    expect(count).toBeGreaterThanOrEqual(4); // at least up, down, camera, trash

    for (let i = 0; i < count; i++) {
      const label = await toolbarBtns.nth(i).getAttribute('aria-label');
      expect(label, `toolbar button ${i} is missing aria-label`).toBeTruthy();
      expect(label!.length, `toolbar button ${i} aria-label is empty`).toBeGreaterThan(0);
    }

    await page.close();
  });

  test('every <svg> in the panel has aria-hidden="true" and focusable="false"', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const page = await context.newPage();
    await page.goto('http://localhost:5599/index.html');

    await panel.click('#toggleBtn');
    const session = await waitFor(readSession, (s) => s.isRecording);
    const sid = session.sessionId!;

    await page.click('#save-btn');
    await page.waitForTimeout(700);

    await waitFor(() => readSteps(sid), (s) => s.length >= 1);
    await expect(panel.locator('.step-item')).toHaveCount(1, { timeout: 15_000 });

    // Check all SVGs that are icon elements (not the hidden sprite defs).
    const badSvgs = await panel.evaluate(() => {
      const svgs = Array.from(document.querySelectorAll('svg.icon'));
      const bad: string[] = [];
      for (const svg of svgs) {
        if (
          svg.getAttribute('aria-hidden') !== 'true' ||
          svg.getAttribute('focusable') !== 'false'
        ) {
          bad.push(svg.outerHTML.slice(0, 100));
        }
      }
      return bad;
    });

    expect(badSvgs, `SVGs missing aria-hidden/focusable: ${badSvgs.join(', ')}`).toHaveLength(0);

    await page.close();
  });

  test('no emoji characters remain in the panel DOM', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const page = await context.newPage();
    await page.goto('http://localhost:5599/index.html');

    await panel.click('#toggleBtn');
    const session = await waitFor(readSession, (s) => s.isRecording);
    const sid = session.sessionId!;

    await page.click('#save-btn');
    await page.waitForTimeout(700);

    await waitFor(() => readSteps(sid), (s) => s.length >= 1);
    await expect(panel.locator('.step-item')).toHaveCount(1, { timeout: 15_000 });

    const panelText = await panel.evaluate(() => document.body.textContent ?? '');

    // Strip common non-emoji unicode that could false-positive.
    const hasEmoji = EMOJI_REGEX.test(panelText);
    expect(hasEmoji, `Panel DOM contains emoji characters. Sample: "${panelText.slice(0, 200)}"`).toBe(false);

    await page.close();
  });
});
