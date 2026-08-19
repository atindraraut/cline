/**
 * E2E — cross-origin iframe coordinate translation (Task 12).
 *
 * The host page is served from localhost:5599 and the widget from
 * 127.0.0.1:5600, so the frame is genuinely cross-origin and the postMessage
 * handshake is the ONLY way the child can learn its position.
 *
 * The host page deliberately pushes the iframe ~260px down and ~180px across.
 * A broken handshake yields bounds near the frame-local origin, which these
 * assertions detect.
 */

import { test, expect, waitFor, findColorBBox } from './fixtures.js';

const HOST = 'http://localhost:5599/iframe-page.html';

/** The iframe's on-page position, from the fixture's CSS. */
const FRAME_MIN_LEFT = 180; // gutter width
const FRAME_MIN_TOP = 260;  // spacer height

test.describe('Cross-origin iframe', () => {
  test('a click inside a cross-origin iframe is recorded with the right label', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const page = await context.newPage();
    await page.goto(HOST);
    // Wait for the cross-origin frame to attach and run its content script.
    await page.waitForTimeout(1200);

    await panel.click('#toggleBtn');
    const sid = (await waitFor(readSession, (s) => s.isRecording)).sessionId!;

    // Give the offset handshake time to complete inside the frame.
    await page.waitForTimeout(800);

    const frame = page.frameLocator('#xo-frame');
    await frame.locator('#widget-btn').click();

    const steps = await waitFor(
      () => readSteps(sid),
      (s) => s.length >= 1,
      { timeout: 20_000 },
    );

    expect(steps).toHaveLength(1);
    expect(steps[0]!.title).toBe('Click on "Cross origin action"');

    await page.close();
  });

  test('bounds are translated into TOP-LEVEL viewport coordinates', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const page = await context.newPage();
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(HOST);
    await page.waitForTimeout(1200);

    await panel.click('#toggleBtn');
    const sid = (await waitFor(readSession, (s) => s.isRecording)).sessionId!;
    await page.waitForTimeout(800);

    const frame = page.frameLocator('#xo-frame');
    await frame.locator('#widget-btn').click();

    const steps = await waitFor(() => readSteps(sid), (s) => s.length >= 1, {
      timeout: 20_000,
    });
    const bounds = steps[0]!.bounds;

    // Ground truth from the actual rendered pixels. The widget button is
    // #7c3aed. We do NOT use frameLocator().boundingBox() here: it reports
    // relative to the iframe's border-box origin and so is off by the border
    // width, which is precisely the detail this feature has to get right.
    const truth = await findColorBBox(page, [124, 58, 237]);
    expect(truth).not.toBeNull();

    expect(Math.abs(bounds.x - truth!.x)).toBeLessThanOrEqual(2);
    expect(Math.abs(bounds.y - truth!.y)).toBeLessThanOrEqual(2);
    expect(Math.abs(bounds.width - truth!.width)).toBeLessThanOrEqual(2);

    // Sanity: translation happened at all — the button is below/right of the
    // iframe's own origin on the host page.
    expect(bounds.x).toBeGreaterThan(FRAME_MIN_LEFT);
    expect(bounds.y).toBeGreaterThan(FRAME_MIN_TOP);

    await page.close();
  });

  test('the viewport recorded is the TOP-LEVEL viewport, not the frame size', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const page = await context.newPage();
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(HOST);
    await page.waitForTimeout(1200);

    await panel.click('#toggleBtn');
    const sid = (await waitFor(readSession, (s) => s.isRecording)).sessionId!;
    await page.waitForTimeout(800);

    await page.frameLocator('#xo-frame').locator('#widget-btn').click();

    const steps = await waitFor(() => readSteps(sid), (s) => s.length >= 1, {
      timeout: 20_000,
    });
    const step = steps[0]!;

    // The iframe is 520px wide; the top-level viewport is 1280.
    // Getting 520 here would mean captureScale is ~2.5x wrong.
    expect(step.viewport.width).toBeGreaterThan(1000);
    expect(step.viewport.width).not.toBe(520);

    // captureScale = bitmapWidth / viewport.width should land near the DPR (1).
    expect(step.captureScale).toBeGreaterThan(0.5);
    expect(step.captureScale).toBeLessThan(3);

    await page.close();
  });

  test('offsets compose through a nested (depth-2) cross-origin frame', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const page = await context.newPage();
    await page.setViewportSize({ width: 1280, height: 1000 });
    await page.goto(HOST);
    // Two levels of frames need longer to attach and handshake.
    await page.waitForTimeout(1800);

    await panel.click('#toggleBtn');
    const sid = (await waitFor(readSession, (s) => s.isRecording)).sessionId!;
    await page.waitForTimeout(1000);

    // host → #xo-frame (port 5600) → #inner-frame (port 5600)
    const inner = page.frameLocator('#xo-frame').frameLocator('#inner-frame');
    await inner.locator('#inner-btn').scrollIntoViewIfNeeded().catch(() => {});
    await inner.locator('#inner-btn').click();

    const steps = await waitFor(() => readSteps(sid), (s) => s.length >= 1, {
      timeout: 20_000,
    });

    expect(steps[0]!.title).toBe('Click on "Deeply nested action"');

    // Pixel ground truth — the nested button is #059669.
    const truth = await findColorBBox(page, [5, 150, 105]);
    expect(truth).not.toBeNull();

    // Both hops must have been summed. A single-hop bug would be off by the
    // inner frame's offset within the widget page (30px padding + 3px border).
    const bounds = steps[0]!.bounds;
    expect(Math.abs(bounds.x - truth!.x)).toBeLessThanOrEqual(2);
    expect(Math.abs(bounds.y - truth!.y)).toBeLessThanOrEqual(2);

    await page.close();
  });

  test('the step records which frame it came from', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const page = await context.newPage();
    await page.goto(HOST);
    await page.waitForTimeout(1200);

    await panel.click('#toggleBtn');
    const sid = (await waitFor(readSession, (s) => s.isRecording)).sessionId!;
    await page.waitForTimeout(800);

    await page.frameLocator('#xo-frame').locator('#widget-btn').click();

    const steps = await waitFor(() => readSteps(sid), (s) => s.length >= 1, {
      timeout: 20_000,
    });

    // Non-empty frameChain means "this did not come from the top frame".
    const step = steps[0] as unknown as { frameChain: number[] };
    expect(Array.isArray(step.frameChain)).toBe(true);
    expect(step.frameChain.length).toBeGreaterThan(0);

    await page.close();
  });

  test('top-frame clicks on the same page are still untranslated', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const page = await context.newPage();
    await page.goto(HOST);
    await page.waitForTimeout(1000);

    await panel.click('#toggleBtn');
    const sid = (await waitFor(readSession, (s) => s.isRecording)).sessionId!;

    // Click the H1 in the TOP frame — no offset should be applied.
    await page.click('h1');

    const steps = await waitFor(() => readSteps(sid), (s) => s.length >= 1, {
      timeout: 20_000,
    });

    // For a TOP-frame element, Playwright's boundingBox is reliable (no iframe
    // border is involved), and no offset should have been applied.
    const truth = await page.locator('h1').boundingBox();
    expect(Math.abs(steps[0]!.bounds.x - truth!.x)).toBeLessThanOrEqual(2);
    expect(Math.abs(steps[0]!.bounds.y - truth!.y)).toBeLessThanOrEqual(2);
    // frameChain must be empty for the top frame.
    expect((steps[0] as unknown as { frameChain: number[] }).frameChain).toEqual([]);

    await page.close();
  });
});
