import { defineConfig } from '@playwright/test';

/**
 * Playwright config for MV3 extension E2E tests.
 *
 * MV3 extensions require a persistent context launched with --load-extension,
 * which the extension fixture in tests/e2e/fixtures.ts sets up. Chromium's
 * new headless mode supports extensions, so no display server is needed.
 *
 * The fixture site is served by Playwright's built-in static web server.
 */
export default defineConfig({
  testDir: './tests/e2e',
  // Extension tests share one browser profile per worker, so run serially
  // to avoid cross-test interference in chrome.storage / IndexedDB.
  workers: 1,
  fullyParallel: false,
  reporter: process.env['CI'] ? 'line' : [['list']],
  timeout: 45_000,
  expect: { timeout: 10_000 },

  use: {
    baseURL: 'http://localhost:5599',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },

  // Two servers on two ports. The second is a genuinely different ORIGIN, which
  // is the only way to exercise the cross-origin iframe offset handshake —
  // same-origin frames could just walk window.parent.document.
  webServer: [
    {
      command: 'npx http-server tests/fixtures/site -p 5599 -s --cors',
      port: 5599,
      reuseExistingServer: true,
      timeout: 20_000,
    },
    {
      command: 'npx http-server tests/fixtures/cross-origin -p 5600 -s --cors',
      port: 5600,
      reuseExistingServer: true,
      timeout: 20_000,
    },
  ],
});
