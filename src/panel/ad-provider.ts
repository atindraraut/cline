/**
 * Ad gate architecture for the panel.
 *
 * Downloads (HTML + MD) are gated behind a short ad viewing requirement.
 * Copy is always ungated (no modal before it) because awaiting a modal
 * destroys transient activation required for the clipboard API.
 *
 * Entitlement:
 *  - One ad grants 24 hours OR 5 downloads, whichever runs out first.
 *  - Stored in chrome.storage.local under ENTITLEMENT_KEY.
 *
 * Providers:
 *  - StubAdProvider: local countdown, zero network egress (ships now)
 *  - IframeAdProvider: scaffold for production HTTPS ad (domain required)
 */

// ─── Types ────────────────────────────────────────────────────────────────────

export interface AdGrant {
  /** Unix ms timestamp when the grant was issued. */
  grantedAt: number;
  /** grantedAt + 24 hours. */
  expiresAt: number;
  /** Starts at 5, decremented on each download. */
  downloadsRemaining: number;
  /** Nonce echoed from the provider for validation. */
  nonce?: string;
}

export type AdResult =
  | { ok: true; grant: AdGrant }
  | { ok: false; reason: 'dismissed' | 'no-fill' | 'timeout' | 'error' };

export interface AdProvider {
  isAvailable(): boolean;
  present(opts: { container: HTMLElement; nonce: string }): Promise<AdResult>;
}

export const ENTITLEMENT_KEY = 'adEntitlement';

// ─── Entitlement helpers ──────────────────────────────────────────────────────

/** Retrieve the stored entitlement, or null if none exists. */
export async function getEntitlement(): Promise<AdGrant | null> {
  try {
    const result = await chrome.storage.local.get(ENTITLEMENT_KEY);
    const raw = result[ENTITLEMENT_KEY] as AdGrant | undefined;
    return raw ?? null;
  } catch {
    return null;
  }
}

/** Persist an entitlement grant. */
export async function saveEntitlement(grant: AdGrant): Promise<void> {
  await chrome.storage.local.set({ [ENTITLEMENT_KEY]: grant });
}

/**
 * Decrement downloadsRemaining. Returns the updated grant if still valid,
 * or null if the grant is now exhausted or expired.
 */
export async function consumeDownload(grant: AdGrant): Promise<AdGrant | null> {
  if (!isEntitlementValid(grant)) return null;
  const updated: AdGrant = {
    ...grant,
    downloadsRemaining: grant.downloadsRemaining - 1,
  };
  if (updated.downloadsRemaining <= 0 || !isEntitlementValid(updated)) {
    // Expired or exhausted — remove from storage.
    await chrome.storage.local.remove(ENTITLEMENT_KEY);
    return null;
  }
  await saveEntitlement(updated);
  return updated;
}

/**
 * True when the grant is both not expired AND has downloads remaining.
 */
export function isEntitlementValid(grant: AdGrant): boolean {
  return grant.expiresAt > Date.now() && grant.downloadsRemaining > 0;
}

// ─── Entitlement flow ─────────────────────────────────────────────────────────

/**
 * Ensure the user is entitled to perform a download.
 *
 * 1. Check existing entitlement → if valid, consume one download → return true.
 * 2. Otherwise: show ad modal → await result.
 * 3. If granted: save, consume, return true.
 * 4. If not: return false.
 */
export async function ensureEntitled(
  provider: AdProvider,
  container: HTMLElement,
): Promise<boolean> {
  const existing = await getEntitlement();
  if (existing && isEntitlementValid(existing)) {
    const updated = await consumeDownload(existing);
    return updated !== null || existing.downloadsRemaining === 1;
  }

  if (!provider.isAvailable()) return false;

  const nonce = crypto.randomUUID();
  const result = await provider.present({ container, nonce });

  if (!result.ok) return false;

  await saveEntitlement(result.grant);
  const afterConsume = await consumeDownload(result.grant);
  return afterConsume !== null || result.grant.downloadsRemaining === 1;
}

// ─── StubAdProvider ───────────────────────────────────────────────────────────

/**
 * Stub provider for development and testing.
 * Renders a countdown modal inside the given container. Zero network egress.
 */
export class StubAdProvider implements AdProvider {
  constructor(private readonly countdownMs = 5_000) {}

  isAvailable(): boolean {
    return true;
  }

  present(opts: { container: HTMLElement; nonce: string }): Promise<AdResult> {
    return new Promise<AdResult>((resolve) => {
      const { container, nonce } = opts;

      // Show the container.
      container.classList.add('open');

      // Build the modal UI.
      const modal = document.createElement('div');
      modal.style.cssText = `
        background: var(--c-surface, #1e293b);
        border: 1px solid var(--c-border, #475569);
        border-radius: var(--r-lg, 16px);
        padding: 24px;
        text-align: center;
        box-shadow: var(--shadow-md, 0 4px 12px rgba(0,0,0,.5));
        font-family: var(--font, system-ui, sans-serif);
        color: var(--c-text, #f1f5f9);
      `;

      const title = document.createElement('p');
      title.style.cssText = 'font-size:14px;font-weight:600;margin:0 0 8px;';
      title.textContent = 'Watch a short ad to export';

      const sub = document.createElement('p');
      sub.style.cssText = 'font-size:12px;color:var(--c-text-muted,#94a3b8);margin:0 0 16px;';
      sub.textContent = 'This grants 5 exports valid for 24 hours.';

      const countdownDisplay = document.createElement('p');
      countdownDisplay.style.cssText = 'font-size:24px;font-weight:700;margin:0 0 16px;color:var(--c-accent,#6366f1);';

      const btnRow = document.createElement('div');
      btnRow.style.cssText = 'display:flex;gap:8px;justify-content:center;';

      const watchBtn = document.createElement('button');
      watchBtn.type = 'button';
      watchBtn.style.cssText = `
        padding:8px 16px;border-radius:8px;border:1px solid transparent;
        background:var(--c-accent,#6366f1);color:#fff;font-size:13px;
        font-weight:600;cursor:pointer;font-family:inherit;
      `;
      watchBtn.textContent = 'Watch complete';
      watchBtn.disabled = true;

      const skipBtn = document.createElement('button');
      skipBtn.type = 'button';
      skipBtn.style.cssText = `
        padding:8px 16px;border-radius:8px;border:1px solid var(--c-border,#475569);
        background:transparent;color:var(--c-text-muted,#94a3b8);font-size:13px;
        cursor:pointer;font-family:inherit;
      `;
      skipBtn.textContent = 'Skip';

      btnRow.appendChild(skipBtn);
      btnRow.appendChild(watchBtn);
      modal.appendChild(title);
      modal.appendChild(sub);
      modal.appendChild(countdownDisplay);
      modal.appendChild(btnRow);
      container.appendChild(modal);

      const cleanup = () => {
        container.classList.remove('open');
        try { container.removeChild(modal); } catch { /* already removed */ }
      };

      // Countdown timer.
      const totalSecs = Math.ceil(this.countdownMs / 1_000);
      let remaining = totalSecs;
      countdownDisplay.textContent = `${remaining}s`;

      const interval = setInterval(() => {
        remaining -= 1;
        countdownDisplay.textContent = `${remaining}s`;
        if (remaining <= 0) {
          clearInterval(interval);
          watchBtn.disabled = false;
          watchBtn.style.opacity = '1';
          skipBtn.textContent = 'Skip';
        }
      }, 1_000);

      // Auto-complete after full countdown.
      const autoTimer = setTimeout(() => {
        clearInterval(interval);
        cleanup();
        const now = Date.now();
        resolve({
          ok: true,
          grant: {
            grantedAt: now,
            expiresAt: now + 24 * 60 * 60 * 1_000,
            downloadsRemaining: 5,
            nonce,
          },
        });
      }, this.countdownMs);

      watchBtn.addEventListener('click', () => {
        clearInterval(interval);
        clearTimeout(autoTimer);
        cleanup();
        const now = Date.now();
        resolve({
          ok: true,
          grant: {
            grantedAt: now,
            expiresAt: now + 24 * 60 * 60 * 1_000,
            downloadsRemaining: 5,
            nonce,
          },
        });
      });

      skipBtn.addEventListener('click', () => {
        clearInterval(interval);
        clearTimeout(autoTimer);
        cleanup();
        resolve({ ok: false, reason: 'dismissed' });
      });
    });
  }
}

// ─── IframeAdProvider (scaffold) ──────────────────────────────────────────────

/**
 * Production ad provider using an HTTPS iframe.
 * Requires your own ad server at `adOrigin` that posts a reward message.
 *
 * IMPORTANT: MV3 content-security-policy does not allow widening script-src,
 * so the iframe must use allow-scripts only. The ad origin must be HTTPS.
 */
export class IframeAdProvider implements AdProvider {
  constructor(
    private readonly adOrigin: string,
    private readonly timeoutMs = 30_000,
  ) {}

  isAvailable(): boolean {
    return true;
  }

  present(opts: { container: HTMLElement; nonce: string }): Promise<AdResult> {
    return new Promise<AdResult>((resolve) => {
      const { container, nonce } = opts;

      container.classList.add('open');

      const iframe = document.createElement('iframe');
      iframe.src = `${this.adOrigin}/reward?nonce=${encodeURIComponent(nonce)}`;
      iframe.setAttribute('sandbox', 'allow-scripts allow-forms');
      iframe.style.cssText = 'width:100%;height:100%;border:none;max-width:360px;border-radius:12px;';
      iframe.setAttribute('title', 'Ad');
      container.appendChild(iframe);

      const cleanup = () => {
        container.classList.remove('open');
        try { container.removeChild(iframe); } catch { /* already removed */ }
        window.removeEventListener('message', onMessage);
        clearTimeout(timer);
      };

      const onMessage = (event: MessageEvent) => {
        // Strict origin, source, and nonce validation.
        if (event.origin !== this.adOrigin) return;
        if (event.source !== iframe.contentWindow) return;
        const data = event.data as { nonce?: string; type?: string } | undefined;
        if (!data || data.nonce !== nonce) return;
        if (data.type !== 'reward') return;

        cleanup();
        const now = Date.now();
        resolve({
          ok: true,
          grant: {
            grantedAt: now,
            expiresAt: now + 24 * 60 * 60 * 1_000,
            downloadsRemaining: 5,
            nonce,
          },
        });
      };

      const timer = setTimeout(() => {
        cleanup();
        resolve({ ok: false, reason: 'timeout' });
      }, this.timeoutMs);

      window.addEventListener('message', onMessage);
    });
  }
}
