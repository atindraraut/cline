/**
 * E2E — navigation steps (Task 11) against the real extension.
 *
 * Verifies against real Chrome navigation events, which is the only place the
 * interaction between tabs.onUpdated, webNavigation.onHistoryStateUpdated,
 * debouncing and click-suppression can actually be observed.
 */

import { test, expect, waitFor } from './fixtures.js';

test.describe('Navigation steps', () => {
  test('a programmatic full navigation produces one Navigate step', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const page = await context.newPage();
    await page.goto('http://localhost:5599/index.html');

    await panel.click('#toggleBtn');
    const sid = (await waitFor(readSession, (s) => s.isRecording)).sessionId!;

    // Record one click first so this tab is in scope, then wait past the
    // click-suppression window so the navigation is not attributed to it.
    await page.click('#save-btn');
    await waitFor(() => readSteps(sid), (s) => s.length >= 1);
    await page.waitForTimeout(3000);

    // Navigate with no click involved.
    await page.evaluate(() => (window as unknown as { __navGo(u: string): void }).__navGo('./page2.html'));
    await page.waitForURL('**/page2.html');

    const steps = await waitFor(
      () => readSteps(sid),
      (s) => s.some((x) => x.type === 'navigate'),
      { timeout: 20_000 },
    );

    const navSteps = steps.filter((s) => s.type === 'navigate');
    expect(navSteps).toHaveLength(1);
    expect(navSteps[0]!.title).toContain('Navigate to');
    expect(navSteps[0]!.url).toContain('page2.html');

    await page.close();
  });

  test('clicking a link does NOT produce a duplicate Navigate step', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const page = await context.newPage();
    await page.goto('http://localhost:5599/index.html');

    await panel.click('#toggleBtn');
    const sid = (await waitFor(readSession, (s) => s.isRecording)).sessionId!;

    // Click the link — the click step already tells the reader where they went.
    await page.click('#next-link');
    await page.waitForURL('**/page2.html');
    await page.waitForLoadState('load');

    // Give the nav recorder well past its debounce window to (not) fire.
    await page.waitForTimeout(2500);

    const steps = await readSteps(sid);
    const clickSteps = steps.filter((s) => s.type === 'click');
    const navSteps = steps.filter((s) => s.type === 'navigate');

    expect(clickSteps.length).toBeGreaterThanOrEqual(1);
    expect(clickSteps.some((s) => s.title.includes('Go to page 2'))).toBe(true);
    // Suppressed as redundant.
    expect(navSteps).toHaveLength(0);

    await page.close();
  });

  test('a redirect chain collapses into a single Navigate step', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const page = await context.newPage();
    await page.goto('http://localhost:5599/index.html');

    await panel.click('#toggleBtn');
    const sid = (await waitFor(readSession, (s) => s.isRecording)).sessionId!;

    // Put the tab in scope, then wait out click suppression.
    await page.click('#save-btn');
    await waitFor(() => readSteps(sid), (s) => s.length >= 1);
    await page.waitForTimeout(3000);

    // redirect.html does replaceState then location.replace → page2.html
    await page.evaluate(() =>
      (window as unknown as { __navGo(u: string): void }).__navGo('./redirect.html'),
    );
    await page.waitForURL('**/page2.html', { timeout: 15_000 });
    await page.waitForTimeout(2500);

    const steps = await readSteps(sid);
    const navSteps = steps.filter((s) => s.type === 'navigate');

    // Exactly one step, pointing at the FINAL destination.
    expect(navSteps).toHaveLength(1);
    expect(navSteps[0]!.url).toContain('page2.html');
    expect(navSteps[0]!.url).not.toContain('redirect.html');

    await page.close();
  });

  test('an SPA route change is recorded via webNavigation', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const page = await context.newPage();
    await page.goto('http://localhost:5599/index.html');

    await panel.click('#toggleBtn');
    const sid = (await waitFor(readSession, (s) => s.isRecording)).sessionId!;

    await page.click('#save-btn');
    await waitFor(() => readSteps(sid), (s) => s.length >= 1);
    await page.waitForTimeout(3000);

    // pushState with no click.
    await page.evaluate(() =>
      (window as unknown as { __spaGo(p: string): void }).__spaGo('/index.html?view=settings'),
    );

    const steps = await waitFor(
      () => readSteps(sid),
      (s) => s.some((x) => x.type === 'navigate'),
      { timeout: 20_000 },
    );

    const navSteps = steps.filter((s) => s.type === 'navigate');
    expect(navSteps.length).toBeGreaterThanOrEqual(1);
    expect(navSteps[0]!.url).toContain('view=settings');

    await page.close();
  });

  test('the page already open when recording starts is not announced', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const page = await context.newPage();
    await page.goto('http://localhost:5599/index.html');
    await page.waitForLoadState('load');
    await page.bringToFront();

    await panel.click('#toggleBtn');
    const sid = (await waitFor(readSession, (s) => s.isRecording)).sessionId!;

    // Do nothing but wait — no navigation step should appear for the current page.
    await page.waitForTimeout(2500);

    const steps = await readSteps(sid);
    expect(steps.filter((s) => s.type === 'navigate')).toHaveLength(0);

    await page.close();
  });

  test('navigation steps interleave in the correct order with click steps', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const page = await context.newPage();
    await page.goto('http://localhost:5599/index.html');

    await panel.click('#toggleBtn');
    const sid = (await waitFor(readSession, (s) => s.isRecording)).sessionId!;

    // 1. click
    await page.click('#save-btn');
    await waitFor(() => readSteps(sid), (s) => s.length >= 1);
    await page.waitForTimeout(3000);

    // 2. navigate (programmatic, so not suppressed)
    await page.evaluate(() =>
      (window as unknown as { __navGo(u: string): void }).__navGo('./page2.html'),
    );
    await page.waitForURL('**/page2.html');
    await waitFor(() => readSteps(sid), (s) => s.some((x) => x.type === 'navigate'), {
      timeout: 20_000,
    });
    await page.waitForTimeout(1200);

    // 3. click on page 2
    await page.click('#confirm-btn');
    const steps = await waitFor(
      () => readSteps(sid),
      (s) => s.some((x) => x.title.includes('Confirm order')),
      { timeout: 20_000 },
    );

    const types = steps.map((s) => s.type);
    const firstClick = types.indexOf('click');
    const nav = types.indexOf('navigate');
    const lastClick = steps.findIndex((s) => s.title.includes('Confirm order'));

    // click → navigate → click, and order values stay dense.
    expect(firstClick).toBeLessThan(nav);
    expect(nav).toBeLessThan(lastClick);
    expect(steps.map((s) => s.order)).toEqual(steps.map((_, i) => i));

    await page.close();
  });
});
