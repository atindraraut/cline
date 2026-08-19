/**
 * Playwright fixtures for MV3 extension testing.
 *
 * Loading an MV3 extension requires a persistent browser context launched with
 * --load-extension. We also need the extension's generated ID to open its
 * side panel page directly (the real side panel UI cannot be driven by
 * Playwright, but the panel document is a normal extension page, so we open it
 * in a tab — same code, same APIs, fully testable).
 */

import { test as base, chromium, type BrowserContext, type Page } from '@playwright/test';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

// The project is type: "module", so __dirname isn't available.
const HERE = path.dirname(fileURLToPath(import.meta.url));
const DIST_PATH = path.resolve(HERE, '../../dist');

export interface ExtensionFixtures {
  context: BrowserContext;
  extensionId: string;
  /** The extension's side panel opened as a regular tab. */
  panel: Page;
  /** Read the current step array straight out of the panel's IndexedDB. */
  readSteps: (sessionId?: string) => Promise<StepSnapshot[]>;
  /** Read the recording session state from chrome.storage.session. */
  readSession: () => Promise<SessionSnapshot>;
}

export interface StepSnapshot {
  id: string;
  order: number;
  type: string;
  title: string;
  generatedTitle: string;
  url: string;
  imageKey: string;
  stale: boolean;
  captureScale: number;
  viewport: { width: number; height: number };
  bounds: { x: number; y: number; width: number; height: number };
}

export interface SessionSnapshot {
  isRecording: boolean;
  sessionId: string | null;
}

export const test = base.extend<ExtensionFixtures>({
  // ── Persistent context with the extension loaded ────────────────────────────
  context: async ({}, use) => {
    if (!fs.existsSync(path.join(DIST_PATH, 'manifest.json'))) {
      throw new Error(
        `Extension build not found at ${DIST_PATH}. Run "npm run build" first.`,
      );
    }

    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ar-e2e-'));

    const context = await chromium.launchPersistentContext(userDataDir, {
      // IMPORTANT: channel 'chromium' selects the *full* Chromium build.
      // The default headless shell cannot load extensions at all — the
      // service worker simply never starts.
      channel: 'chromium',
      headless: true,
      args: [
        `--disable-extensions-except=${DIST_PATH}`,
        `--load-extension=${DIST_PATH}`,
        '--no-first-run',
        '--no-default-browser-check',
      ],
    });

    await use(context);
    await context.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  },

  // ── Resolve the extension ID from the service worker URL ────────────────────
  extensionId: async ({ context }, use) => {
    let [sw] = context.serviceWorkers();
    if (!sw) {
      sw = await context.waitForEvent('serviceworker', { timeout: 20_000 });
    }
    const id = new URL(sw.url()).host;
    await use(id);
  },

  // ── Open the side panel document as a normal tab ────────────────────────────
  panel: async ({ context, extensionId }, use) => {
    const page = await context.newPage();
    await page.goto(`chrome-extension://${extensionId}/src/panel/index.html`);
    await page.waitForLoadState('domcontentloaded');
    // Wait for the panel bootstrap to finish.
    await page.waitForFunction(
      () => document.getElementById('toggleBtn') !== null,
      { timeout: 10_000 },
    );
    await use(page);
    await page.close();
  },

  // ── Read steps out of IndexedDB from inside the extension origin ────────────
  readSteps: async ({ panel }, use) => {
    const fn = async (sessionId?: string): Promise<StepSnapshot[]> => {
      return panel.evaluate(async (sid) => {
        // Non-destructive read.
        //
        // Do NOT call indexedDB.open('action-recorder', 1) blindly: if the
        // extension hasn't created the DB yet, that call creates an empty
        // database at version 1 with no object stores, which permanently
        // prevents the extension's own onupgradeneeded from ever firing.
        const existing = await indexedDB.databases();
        if (!existing.some((d) => d.name === 'action-recorder')) {
          return [];
        }

        // Open without a version so no upgrade is ever triggered.
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const req = indexedDB.open('action-recorder');
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });

        if (!db.objectStoreNames.contains('steps')) {
          db.close();
          return [];
        }

        const all = await new Promise<Record<string, unknown>[]>((resolve, reject) => {
          const tx = db.transaction('steps', 'readonly');
          const r = tx.objectStore('steps').getAll();
          r.onsuccess = () => resolve(r.result as Record<string, unknown>[]);
          r.onerror = () => reject(r.error);
        });
        db.close();

        const filtered = sid ? all.filter((s) => s['sessionId'] === sid) : all;
        return filtered.sort(
          (a, b) => (a['order'] as number) - (b['order'] as number),
        ) as unknown as StepSnapshot[];
      }, sessionId);
    };
    await use(fn);
  },

  // ── Read chrome.storage.session state ───────────────────────────────────────
  readSession: async ({ panel }, use) => {
    const fn = async (): Promise<SessionSnapshot> => {
      return panel.evaluate(async () => {
        const r = await chrome.storage.session.get('recordingSession');
        const s = r['recordingSession'] as
          | { isRecording?: boolean; sessionId?: string | null }
          | undefined;
        return {
          isRecording: s?.isRecording ?? false,
          sessionId: s?.sessionId ?? null,
        };
      });
    };
    await use(fn);
  },
});

export const expect = test.expect;

/**
 * Find the bounding box of a given RGB colour in a real screenshot of the page.
 *
 * This exists because Playwright's frameLocator().boundingBox() reports
 * coordinates relative to an iframe's BORDER-box origin, ignoring the border
 * width — so it disagrees with where the element is actually rendered by
 * exactly the border width. The screenshot is what a highlight gets drawn on,
 * so its pixel coordinates are the authoritative ground truth.
 *
 * Returns CSS-pixel coordinates (pixel coords divided by devicePixelRatio).
 */
export async function findColorBBox(
  page: Page,
  rgb: [number, number, number],
  tolerance = 12,
): Promise<{ x: number; y: number; width: number; height: number } | null> {
  const shot = await page.screenshot({ type: 'png' });
  const dpr = await page.evaluate(() => window.devicePixelRatio);

  const { createCanvas, loadImage } = await import('canvas');
  const img = await loadImage(shot);
  const canvas = createCanvas(img.width, img.height);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0);
  const data = ctx.getImageData(0, 0, img.width, img.height).data;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -1;
  let maxY = -1;
  const near = (a: number, b: number) => Math.abs(a - b) <= tolerance;

  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      const i = (y * img.width + x) * 4;
      if (near(data[i]!, rgb[0]) && near(data[i + 1]!, rgb[1]) && near(data[i + 2]!, rgb[2])) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < 0) return null;

  return {
    x: minX / dpr,
    y: minY / dpr,
    width: (maxX - minX + 1) / dpr,
    height: (maxY - minY + 1) / dpr,
  };
}

/** Poll until `fn` returns a truthy value or the timeout elapses. */
export async function waitFor<T>(
  fn: () => Promise<T>,
  predicate: (v: T) => boolean,
  { timeout = 15_000, interval = 250 } = {},
): Promise<T> {
  const deadline = Date.now() + timeout;
  let last: T = await fn();
  while (Date.now() < deadline) {
    if (predicate(last)) return last;
    await new Promise((r) => setTimeout(r, interval));
    last = await fn();
  }
  return last;
}

/**
 * Choose an export through the panel's public Export / Share modal.
 *
 * A disabled export trigger means there is no active session. In that one
 * negative-test case, dispatch the hidden option's click so its defensive
 * "nothing to export" branch can still be asserted.
 */
export async function clickExportOption(
  panel: Page,
  selector: '#exportHtmlBtn' | '#exportMdBtn' | '#exportPdfBtn' | '#exportDocxBtn' | '#copyBtn',
): Promise<void> {
  const exportTrigger = panel.locator('#exportBtn');
  if (await exportTrigger.isEnabled()) {
    await exportTrigger.click();
    await panel.locator('#exportModal').waitFor({ state: 'visible' });
    await panel.locator(selector).click();
    return;
  }

  await panel.locator(selector).dispatchEvent('click');
}
