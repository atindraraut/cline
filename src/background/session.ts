/**
 * Session state management for the Action Recorder.
 *
 * All state lives in chrome.storage.session so it:
 *  - survives page navigations (the SW persists across navigations in a tab)
 *  - is available to content scripts (setAccessLevel is called at SW startup)
 *  - is cleared automatically when the browser closes or the extension reloads
 *
 * The session id is generated once per start() call so downstream code can
 * group steps that belong to the same recording session.
 */

import { sendMessage } from '../messages.js';
import { pruneSessions } from './store.js';
import { getSettings } from '../settings.js';

// ─── Types ────────────────────────────────────────────────────────────────────

export interface SessionState {
  isRecording: boolean;
  /** Unique ID for the current recording session, or null when stopped. */
  sessionId: string | null;
  /** ISO timestamp of when the current session started, or null. */
  startedAt: string | null;
}

const SESSION_KEY = 'recordingSession';

const DEFAULT_STATE: SessionState = {
  isRecording: false,
  sessionId: null,
  startedAt: null,
};

// ─── Public API ───────────────────────────────────────────────────────────────

/** Read the current session state. Always returns a valid SessionState. */
export async function getState(): Promise<SessionState> {
  const result = await chrome.storage.session.get(SESSION_KEY);
  const stored = result[SESSION_KEY] as SessionState | undefined;
  return stored ?? { ...DEFAULT_STATE };
}

/**
 * Start a new recording session.
 * Idempotent — calling start() when already recording has no effect.
 */
export async function start(): Promise<SessionState> {
  const current = await getState();
  if (current.isRecording) return current;

  // Prune old sessions before minting a new one, so the new session is never
  // counted against the limit (keepSessions = limit - 1 reserves a slot for it).
  try {
    const settings = await getSettings();
    await pruneSessions({
      keepSessions: settings.maxStoredSessions - 1,
      maxBytes: settings.maxStorageMb * 1024 * 1024,
      protectSessionId: null,
    });
  } catch (err) {
    // Pruning is best-effort — don't block the recording start.
    console.warn('[session] prune on start failed:', err);
  }

  const next: SessionState = {
    isRecording: true,
    sessionId: generateSessionId(),
    startedAt: new Date().toISOString(),
  };

  await chrome.storage.session.set({ [SESSION_KEY]: next });
  await broadcastChange(next);
  return next;
}

/**
 * Stop the current recording session.
 * Idempotent — calling stop() when not recording has no effect.
 */
export async function stop(): Promise<SessionState> {
  const current = await getState();
  if (!current.isRecording) return current;

  const next: SessionState = {
    isRecording: false,
    sessionId: current.sessionId, // kept so the panel can still reference steps
    startedAt: current.startedAt,
  };

  await chrome.storage.session.set({ [SESSION_KEY]: next });
  await broadcastChange(next);
  return next;
}

// ─── Internal helpers ─────────────────────────────────────────────────────────

function generateSessionId(): string {
  // crypto.randomUUID() is available in MV3 service workers (Chrome 92+).
  return crypto.randomUUID();
}

/**
 * Notify all listening contexts that the session state has changed.
 *
 * Two distinct delivery mechanisms are required:
 *
 *  1. chrome.runtime.sendMessage → reaches EXTENSION PAGES only
 *     (side panel, popup, options). It does NOT reach content scripts.
 *
 *  2. chrome.tabs.sendMessage(tabId) → reaches CONTENT SCRIPTS in that tab.
 *
 * Content scripts also watch chrome.storage.session.onChanged as the primary,
 * restart-safe mechanism (see src/content/index.ts); this broadcast is the
 * low-latency path.
 */
async function broadcastChange(state: SessionState): Promise<void> {
  const payload = { isRecording: state.isRecording };

  // 1. Extension pages (side panel).
  await sendMessage({ type: 'SESSION_CHANGED', payload });

  // 2. Content scripts in every open tab, every frame.
  try {
    const tabs = await chrome.tabs.query({});
    await Promise.allSettled(
      tabs
        .filter((t) => t.id !== undefined && t.id !== chrome.tabs.TAB_ID_NONE)
        .map((t) =>
          chrome.tabs.sendMessage(t.id!, { type: 'SESSION_CHANGED', payload }),
        ),
    );
  } catch {
    // tabs API unavailable, or no tab has a listener yet — the storage
    // listener in the content script covers this case.
  }
}
