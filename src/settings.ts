/**
 * User settings, shared by the panel, the service worker and content scripts.
 *
 * Stored in chrome.storage.local (not .session) so preferences survive a
 * browser restart. storage.local is readable from content scripts by default
 * and fires onChanged there, so a toggle in the panel reaches every frame with
 * no message plumbing.
 *
 * Everything optional is OFF by default. Scroll, keyboard and hover capture all
 * add noise to a guide, so the user opts in per signal rather than getting them
 * imposed.
 */

export type ScreenshotFraming = 'viewport' | 'target';

export interface RecorderSettings {
  /** Record one step per scroll gesture. */
  captureScroll: boolean;
  /** Record modifier-key shortcuts (Ctrl+S, Cmd+K, Escape, F-keys). */
  captureKeyboard: boolean;
  /** Record deliberate hovers that actually reveal something. */
  captureHover: boolean;
  /** How long the pointer must rest before a hover counts, in ms. */
  hoverDwellMs: number;
  /** Never store any typed value, even from non-sensitive fields. */
  redactAllInputs: boolean;
  /** Hostnames on which recording is disabled entirely. */
  blocklist: string[];
  /** Draw a "Recording this tab" banner on the page while recording. */
  showPageIndicator: boolean;
  /** Maximum number of sessions to keep in storage (1–100). */
  maxStoredSessions: number;
  /** Maximum storage budget in MB (50–5000). */
  maxStorageMb: number;
  /** How screenshots are framed in thumbnails and exports. */
  screenshotFraming: ScreenshotFraming;
  /** Image compression quality setting. */
  imageQuality: 'lossless' | 'balanced' | 'compact';
}

export const SETTINGS_KEY = 'recorderSettings';

export const DEFAULT_SETTINGS: RecorderSettings = {
  captureScroll: false,
  captureKeyboard: false,
  captureHover: false,
  hoverDwellMs: 600,
  redactAllInputs: false,
  blocklist: [],
  // On by default: the user should always be able to see, on the page itself,
  // that it is being recorded. It is suppressed during captures so it never
  // ends up in a screenshot.
  showPageIndicator: true,
  maxStoredSessions: 10,
  maxStorageMb: 500,
  screenshotFraming: 'viewport',
  imageQuality: 'balanced',
};

/** Bounds for user-tunable numbers, so a bad value can't break capture. */
export const HOVER_DWELL_MIN_MS = 200;
export const HOVER_DWELL_MAX_MS = 3_000;
export const MAX_STORED_SESSIONS_MIN = 1;
export const MAX_STORED_SESSIONS_MAX = 100;
export const MAX_STORAGE_MB_MIN = 50;
export const MAX_STORAGE_MB_MAX = 5_000;

// ─── Normalisation ────────────────────────────────────────────────────────────

/**
 * Coerce whatever is in storage into a valid settings object.
 * Defensive because storage can hold values written by an older version.
 */
export function normaliseSettings(raw: unknown): RecorderSettings {
  const input = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<
    string,
    unknown
  >;

  const bool = (key: keyof RecorderSettings): boolean =>
    typeof input[key] === 'boolean'
      ? (input[key] as boolean)
      : (DEFAULT_SETTINGS[key] as boolean);

  const dwellRaw = input['hoverDwellMs'];
  const dwell =
    typeof dwellRaw === 'number' && Number.isFinite(dwellRaw)
      ? Math.min(HOVER_DWELL_MAX_MS, Math.max(HOVER_DWELL_MIN_MS, dwellRaw))
      : DEFAULT_SETTINGS.hoverDwellMs;

  const blocklistRaw = input['blocklist'];
  const blocklist = Array.isArray(blocklistRaw)
    ? blocklistRaw
        .filter((h): h is string => typeof h === 'string')
        .map((h) => h.trim().toLowerCase())
        .filter(Boolean)
    : [];

  const maxSessionsRaw = input['maxStoredSessions'];
  const maxStoredSessions =
    typeof maxSessionsRaw === 'number' && Number.isFinite(maxSessionsRaw)
      ? Math.min(MAX_STORED_SESSIONS_MAX, Math.max(MAX_STORED_SESSIONS_MIN, Math.round(maxSessionsRaw)))
      : DEFAULT_SETTINGS.maxStoredSessions;

  const maxMbRaw = input['maxStorageMb'];
  const maxStorageMb =
    typeof maxMbRaw === 'number' && Number.isFinite(maxMbRaw)
      ? Math.min(MAX_STORAGE_MB_MAX, Math.max(MAX_STORAGE_MB_MIN, Math.round(maxMbRaw)))
      : DEFAULT_SETTINGS.maxStorageMb;

  const framingRaw = input['screenshotFraming'];
  const screenshotFraming: ScreenshotFraming =
    framingRaw === 'target' ? 'target' : 'viewport';

  const qualityRaw = input['imageQuality'];
  const imageQuality: RecorderSettings['imageQuality'] =
    qualityRaw === 'lossless' || qualityRaw === 'balanced' || qualityRaw === 'compact'
      ? qualityRaw
      : 'balanced';

  return {
    captureScroll: bool('captureScroll'),
    captureKeyboard: bool('captureKeyboard'),
    captureHover: bool('captureHover'),
    hoverDwellMs: dwell,
    redactAllInputs: bool('redactAllInputs'),
    blocklist,
    showPageIndicator: bool('showPageIndicator'),
    maxStoredSessions,
    maxStorageMb,
    screenshotFraming,
    imageQuality,
  };
}

/**
 * Parse a user-entered blocklist (one host per line, or comma separated) into
 * normalised hostnames.
 *
 * People paste whole URLs, so a pasted "https://bank.example.com/login" is
 * reduced to its hostname rather than being rejected.
 */
export function parseBlocklistInput(raw: string): string[] {
  const seen = new Set<string>();
  for (const piece of raw.split(/[\n,]/)) {
    const trimmed = piece.trim().toLowerCase();
    if (!trimmed) continue;

    let host = trimmed;
    if (trimmed.includes('://')) {
      try {
        host = new URL(trimmed).hostname;
      } catch {
        // Fall through and use the raw text.
      }
    } else {
      // Strip any path, port or leading wildcard the user typed.
      host = trimmed.replace(/^\*\./, '').split('/')[0]!.split(':')[0]!;
    }

    host = host.replace(/^www\./, '');
    if (host) seen.add(host);
  }
  return [...seen];
}

// ─── Read / write ─────────────────────────────────────────────────────────────

export async function getSettings(): Promise<RecorderSettings> {
  try {
    const result = await chrome.storage.local.get(SETTINGS_KEY);
    return normaliseSettings(result[SETTINGS_KEY]);
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export async function setSettings(
  patch: Partial<RecorderSettings>,
): Promise<RecorderSettings> {
  const current = await getSettings();
  const next = normaliseSettings({ ...current, ...patch });
  await chrome.storage.local.set({ [SETTINGS_KEY]: next });
  return next;
}

/**
 * Subscribe to settings changes. Returns a disposer.
 * Fires in every context that calls it, including content scripts.
 */
export function onSettingsChanged(
  callback: (settings: RecorderSettings) => void,
): () => void {
  const listener = (
    changes: Record<string, chrome.storage.StorageChange>,
    areaName?: string,
  ): void => {
    if (areaName !== undefined && areaName !== 'local') return;
    const change = changes[SETTINGS_KEY];
    if (!change) return;
    callback(normaliseSettings(change.newValue));
  };

  // storage.onChanged passes (changes, areaName); storage.local.onChanged
  // passes only (changes). Prefer the area-scoped listener when available.
  if (chrome.storage.local.onChanged) {
    const scoped = (changes: Record<string, chrome.storage.StorageChange>) =>
      listener(changes);
    chrome.storage.local.onChanged.addListener(scoped);
    return () => chrome.storage.local.onChanged.removeListener(scoped);
  }

  chrome.storage.onChanged.addListener(listener);
  return () => chrome.storage.onChanged.removeListener(listener);
}

// ─── Blocklist matching ───────────────────────────────────────────────────────

/**
 * True when a URL's host is blocked.
 * Matches the exact host and any subdomain of a blocked entry, so adding
 * "example.com" also covers "app.example.com".
 */
export function isBlocked(url: string, blocklist: string[]): boolean {
  if (blocklist.length === 0) return false;
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  return blocklist.some(
    (entry) => host === entry || host.endsWith(`.${entry}`),
  );
}
