/**
 * E2E — text input steps and redaction (Task 10) in a real browser.
 *
 * The redaction test is the important one: it inspects the actual IndexedDB
 * contents to prove a password never gets persisted anywhere.
 */

import { test, expect, waitFor } from './fixtures.js';

test.describe('Text input steps', () => {
  test('filling a labelled field yields one step naming the field and value', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const page = await context.newPage();
    await page.goto('http://localhost:5599/index.html');

    await panel.click('#toggleBtn');
    const sid = (await waitFor(readSession, (s) => s.isRecording)).sessionId!;

    await page.click('#email');
    await page.fill('#email', 'jane@example.com');
    // Move focus away to finalise the step.
    await page.click('h1');

    const steps = await waitFor(
      () => readSteps(sid),
      (s) => s.some((x) => x.type === 'input' && x.title.includes('jane@example.com')),
      { timeout: 20_000 },
    );

    const inputStep = steps.find((s) => s.title.includes('jane@example.com'))!;
    expect(inputStep.type).toBe('input');
    expect(inputStep.title).toBe('Type "jane@example.com" into "Email address"');

    await page.close();
  });

  test('typing many characters still yields exactly one input step', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const page = await context.newPage();
    await page.goto('http://localhost:5599/index.html');

    await panel.click('#toggleBtn');
    const sid = (await waitFor(readSession, (s) => s.isRecording)).sessionId!;

    await page.click('#email');
    // pressSequentially fires a real input event per character.
    await page.locator('#email').pressSequentially('hello@test.dev', { delay: 15 });
    await page.click('h1');

    const steps = await waitFor(
      () => readSteps(sid),
      (s) => s.some((x) => x.title.includes('hello@test.dev')),
      { timeout: 20_000 },
    );

    const inputSteps = steps.filter((s) => s.type === 'input');
    expect(inputSteps).toHaveLength(1);

    await page.close();
  });

  test('focusing a field without typing leaves no phantom step', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const page = await context.newPage();
    await page.goto('http://localhost:5599/index.html');

    await panel.click('#toggleBtn');
    const sid = (await waitFor(readSession, (s) => s.isRecording)).sessionId!;

    // Tab through the field without entering anything.
    await page.focus('#email');
    await page.waitForTimeout(900); // let the focus capture land
    await page.focus('#password');
    await page.waitForTimeout(1500); // let the discard land

    const steps = await readSteps(sid);
    const emailSteps = steps.filter((s) => s.title.includes('Email address'));
    expect(emailSteps).toHaveLength(0);

    await page.close();
  });
});

test.describe('Redaction', () => {
  test('a password value never reaches IndexedDB in any form', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const SECRET = 'correct-horse-battery-staple-9871';

    const page = await context.newPage();
    await page.goto('http://localhost:5599/index.html');

    await panel.click('#toggleBtn');
    const sid = (await waitFor(readSession, (s) => s.isRecording)).sessionId!;

    await page.click('#password');
    await page.fill('#password', SECRET);
    await page.click('h1');

    const steps = await waitFor(
      () => readSteps(sid),
      (s) => s.some((x) => x.title.includes('password')),
      { timeout: 20_000 },
    );

    const pwStep = steps.find((s) => s.title.toLowerCase().includes('password'))!;
    expect(pwStep.title).toBe('Enter your password into "Password"');

    // Exhaustive sweep: dump EVERY record in the steps store and assert the
    // secret appears nowhere — not in a title, not in a stray field.
    const dump = await panel.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open('action-recorder');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      const all = await new Promise<unknown[]>((resolve, reject) => {
        const tx = db.transaction('steps', 'readonly');
        const r = tx.objectStore('steps').getAll();
        r.onsuccess = () => resolve(r.result as unknown[]);
        r.onerror = () => reject(r.error);
      });
      db.close();
      return JSON.stringify(all);
    });

    expect(dump).not.toContain(SECRET);
    expect(dump).not.toContain('correct-horse');
    expect(dump).not.toContain('battery');

    // And the step must be flagged so exports can be audited.
    const flagged = await panel.evaluate(async (stepId) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open('action-recorder');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      const rec = await new Promise<Record<string, unknown> | undefined>((resolve, reject) => {
        const tx = db.transaction('steps', 'readonly');
        const r = tx.objectStore('steps').get(stepId);
        r.onsuccess = () => resolve(r.result as Record<string, unknown> | undefined);
        r.onerror = () => reject(r.error);
      });
      db.close();
      return rec?.['redacted'];
    }, pwStep.id);

    expect(flagged).toBe(true);

    await page.close();
  });

  test('a heuristically-sensitive field (name contains cvv) is also redacted', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const page = await context.newPage();
    await page.goto('http://localhost:5599/index.html');

    // Inject a CVV field that is type=text (so only the name heuristic can
    // catch it) into the live page.
    await page.evaluate(() => {
      const input = document.createElement('input');
      input.type = 'text';
      input.name = 'cvv';
      input.id = 'cvv-field';
      input.setAttribute('aria-label', 'Security code');
      document.getElementById('login-form')!.appendChild(input);
    });

    await panel.click('#toggleBtn');
    const sid = (await waitFor(readSession, (s) => s.isRecording)).sessionId!;

    await page.click('#cvv-field');
    await page.fill('#cvv-field', '4321');
    await page.click('h1');

    const steps = await waitFor(
      () => readSteps(sid),
      (s) => s.some((x) => x.type === 'input'),
      { timeout: 20_000 },
    );

    const dump = JSON.stringify(steps);
    expect(dump).not.toContain('4321');

    await page.close();
  });
});

test.describe('Form controls', () => {
  test('a click on a text field does NOT also create a duplicate click step', async ({
    context,
    panel,
    readSession,
    readSteps,
  }) => {
    const page = await context.newPage();
    await page.goto('http://localhost:5599/index.html');

    await panel.click('#toggleBtn');
    const sid = (await waitFor(readSession, (s) => s.isRecording)).sessionId!;

    await page.click('#email');
    await page.fill('#email', 'a@b.co');
    await page.click('h1');

    const steps = await waitFor(
      () => readSteps(sid),
      (s) => s.some((x) => x.title.includes('a@b.co')),
      { timeout: 20_000 },
    );

    // No 'click' step should reference the email field — the input tracker
    // owns that element exclusively.
    const clickOnEmail = steps.filter(
      (s) => s.type === 'click' && s.title.includes('Email address'),
    );
    expect(clickOnEmail).toHaveLength(0);

    await page.close();
  });
});
