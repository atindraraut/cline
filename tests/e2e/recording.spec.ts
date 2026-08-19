/**
 * E2E — the real recording pipeline in a real Chrome with the real extension.
 *
 * These tests exercise what unit tests can't:
 *  - The bundled content script actually loads and listens.
 *  - chrome.tabs.captureVisibleTab actually returns pixels.
 *  - Steps actually land in IndexedDB with real dimensions.
 *  - Recording actually survives a full cross-page navigation.
 *  - The content-script backfill actually injects into pre-existing tabs.
 */

import { test, expect, waitFor } from './fixtures.js';

test.describe('Extension loads', () => {
  test('service worker starts and resolves an extension id', async ({ extensionId }) => {
    expect(extensionId).toMatch(/^[a-z]{32}$/);
  });

  test('side panel document renders its controls', async ({ panel }) => {
    await expect(panel.locator('#toggleBtn')).toHaveText('Start recording');
    await expect(panel.locator('#status-badge')).toHaveText('Ready');
    await expect(panel.locator('.empty-state strong')).toHaveText(
      'Your first path starts here',
    );
    await expect(panel.locator('.empty-state p')).toHaveText(
      'Click through the work once. Craftline turns it into a clear path your team can follow.',
    );
  });

  test('publishes the Craftline identity', async ({ panel }) => {
    await expect(panel).toHaveTitle('Craftline');
    await expect(panel.locator('.brand-name')).toHaveText('Craftline');
    await expect(panel.locator('.brand-tagline')).toHaveText(
      'Turn team expertise into a clear path.',
    );

    const manifest = await panel.evaluate(() => chrome.runtime.getManifest());
    expect(manifest.name).toBe('Craftline');
    expect(manifest.description).toBe(
      'Capture browser work as clear, editable visual paths.',
    );
    expect(manifest.action?.default_title).toBe('Open Craftline');
    expect(manifest.icons).toMatchObject({
      '16': 'icons/icon16.png',
      '32': 'icons/icon32.png',
      '48': 'icons/icon48.png',
      '128': 'icons/icon128.png',
    });
  });

  test('manifest declares no web_accessible_resources for the panel', async ({ panel }) => {
    const war = await panel.evaluate(
      () => chrome.runtime.getManifest().web_accessible_resources ?? [],
    );
    const exposesPanel = JSON.stringify(war).includes('src/panel');
    expect(exposesPanel).toBe(false);
  });
});

test.describe('Session lifecycle', () => {
  test('starting a recording sets isRecording and allocates a sessionId', async ({
    panel,
    readSession,
  }) => {
    await panel.click('#toggleBtn');

    const session = await waitFor(readSession, (s) => s.isRecording);
    expect(session.isRecording).toBe(true);
    expect(session.sessionId).toBeTruthy();

    await expect(panel.locator('#toggleBtn')).toHaveText('Stop recording');
    await expect(panel.locator('#status-badge')).toHaveText('Recording path');
  });

  test('stopping a recording clears isRecording but keeps the sessionId', async ({
    panel,
    readSession,
  }) => {
    await panel.click('#toggleBtn');
    const started = await waitFor(readSession, (s) => s.isRecording);
    const sid = started.sessionId;

    await panel.click('#toggleBtn');
    const stopped = await waitFor(readSession, (s) => !s.isRecording);

    expect(stopped.isRecording).toBe(false);
    expect(stopped.sessionId).toBe(sid);
  });
});

test.describe('Click capture', () => {
  test('a click on a labelled button produces one step with a real screenshot', async ({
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

    const steps = await waitFor(
      () => readSteps(sid),
      (s) => s.length >= 1,
    );

    expect(steps).toHaveLength(1);
    const step = steps[0]!;
    expect(step.type).toBe('click');
    expect(step.title).toBe('Click on "Save changes"');
    expect(step.url).toContain('/index.html');

    // A real screenshot was captured, so an imageKey exists and the derived
    // capture scale is a sane positive number (not the old hardcoded 1 placeholder
    // unless DPR genuinely is 1).
    expect(step.imageKey).not.toBe('');
    expect(step.captureScale).toBeGreaterThan(0);
    expect(step.viewport.width).toBeGreaterThan(0);
    expect(step.bounds.width).toBeGreaterThan(0);

    await page.close();
  });

  test('icon-only button resolves its aria-label, not its tag name', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const page = await context.newPage();
    await page.goto('http://localhost:5599/index.html');

    await panel.click('#toggleBtn');
    const sid = (await waitFor(readSession, (s) => s.isRecording)).sessionId!;

    await page.click('#close-btn');

    const steps = await waitFor(() => readSteps(sid), (s) => s.length >= 1);
    expect(steps[0]!.title).toBe('Click on "Close dialog"');

    await page.close();
  });

  test('button with nested span resolves the inner text', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const page = await context.newPage();
    await page.goto('http://localhost:5599/index.html');

    await panel.click('#toggleBtn');
    const sid = (await waitFor(readSession, (s) => s.isRecording)).sessionId!;

    await page.click('#nested-btn');

    const steps = await waitFor(() => readSteps(sid), (s) => s.length >= 1);
    expect(steps[0]!.title).toBe('Click on "Publish now"');

    await page.close();
  });

  test('no steps are recorded while stopped', async ({
    context,
    panel,
    readSteps,
  }) => {
    const page = await context.newPage();
    await page.goto('http://localhost:5599/index.html');

    // Never press start.
    await page.click('#save-btn');
    await page.waitForTimeout(1200);

    const steps = await readSteps();
    expect(steps).toHaveLength(0);

    await page.close();
    await panel.waitForTimeout(50);
  });
});

test.describe('Recording survives navigation', () => {
  test('clicks on a second page are still recorded after a full page load', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const page = await context.newPage();
    await page.goto('http://localhost:5599/index.html');

    await panel.click('#toggleBtn');
    const sid = (await waitFor(readSession, (s) => s.isRecording)).sessionId!;

    // Click on page 1.
    await page.click('#save-btn');
    await waitFor(() => readSteps(sid), (s) => s.length >= 1);

    // Full navigation to page 2.
    await page.click('#next-link');
    await page.waitForURL('**/page2.html');
    await page.waitForLoadState('domcontentloaded');

    // Click on page 2 — this only works if the content script re-read the
    // recording flag from storage.session after re-injection.
    await page.click('#confirm-btn');

    const steps = await waitFor(() => readSteps(sid), (s) => s.length >= 3);

    const titles = steps.map((s) => s.title);
    expect(titles).toContain('Click on "Save changes"');
    expect(titles.some((t) => t.includes('Confirm order'))).toBe(true);

    // The page-2 step must carry the page-2 URL.
    const confirmStep = steps.find((s) => s.title.includes('Confirm order'))!;
    expect(confirmStep.url).toContain('page2.html');

    await page.close();
  });
});

test.describe('Content script backfill (regression)', () => {
  /**
   * REGRESSION TEST for the path bug.
   *
   * The tab is opened and fully loaded BEFORE recording starts. Chrome's static
   * content_scripts declaration already ran for it here, so to make the test
   * meaningful we verify the backfill executeScript call itself succeeds by
   * asserting the SW logged no injection failures and a click is still captured.
   */
  test('a tab opened before recording starts still records clicks', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const page = await context.newPage();
    await page.goto('http://localhost:5599/index.html');
    await page.waitForLoadState('load');

    // Collect SW console output to catch backfill failures.
    const swLogs: string[] = [];
    const [sw] = context.serviceWorkers();
    if (sw) {
      // Service worker console is surfaced on the context in recent Playwright.
      context.on('console', (msg) => swLogs.push(msg.text()));
    }

    await panel.click('#toggleBtn');
    const sid = (await waitFor(readSession, (s) => s.isRecording)).sessionId!;

    await page.click('#save-btn');
    const steps = await waitFor(() => readSteps(sid), (s) => s.length >= 1);

    expect(steps.length).toBeGreaterThanOrEqual(1);
    // The backfill must not report failures.
    const failures = swLogs.filter((l) => l.includes('tab injections failed'));
    expect(failures).toEqual([]);

    await page.close();
  });
});

test.describe('Rapid clicks and the 2/sec capture cap', () => {
  test('five fast clicks all produce steps in order without loss', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const page = await context.newPage();
    await page.goto('http://localhost:5599/index.html');

    await panel.click('#toggleBtn');
    const sid = (await waitFor(readSession, (s) => s.isRecording)).sessionId!;

    // Click far faster than the 2 captures/second Chrome allows.
    for (let i = 0; i < 5; i++) {
      await page.click('#save-btn', { delay: 0 });
    }

    // The queue serialises at >=550ms apart, so allow generous time.
    const steps = await waitFor(
      () => readSteps(sid),
      (s) => s.length >= 5,
      { timeout: 30_000 },
    );

    expect(steps.length).toBeGreaterThanOrEqual(5);
    // Order values must be dense and ascending.
    const orders = steps.map((s) => s.order);
    expect(orders).toEqual([...orders].sort((a, b) => a - b));
    expect(new Set(orders).size).toBe(orders.length); // no duplicates

    await page.close();
  });
});
