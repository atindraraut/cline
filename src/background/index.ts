/**
 * Background service worker — entry point.
 *
 * Top-level calls run every time the SW wakes (both fresh start and resume).
 * Event listeners registered here persist across SW sleep/wake cycles.
 */

import { onMessage } from '../messages.js';
import { start, stop, getState } from './session.js';
import { captureQueue } from './capture-queue.js';
import { NavRecorder } from './nav-recorder.js';
import { getSettings, isBlocked } from '../settings.js';
import {
  appendStep,
  getStep,
  replaceStepImage,
  updateStep,
  deleteStep,
  pruneSessions,
} from './store.js';
import { DEFAULT_ANNOTATION } from '../panel/annotate.js';

// ── Side panel behaviour ────────────────────────────────────────────────────
// Must be set at the top level so it applies immediately when the SW starts.
chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch((err: unknown) => console.error('[SW] setPanelBehavior failed:', err));

// ── storage.session access level ────────────────────────────────────────────
// Content scripts need to read the recording flag from storage.session.
// setAccessLevel must be called before any content script reads.
chrome.storage.session
  .setAccessLevel({ accessLevel: 'TRUSTED_AND_UNTRUSTED_CONTEXTS' })
  .catch((err: unknown) =>
    console.error('[SW] storage.session.setAccessLevel failed:', err),
  );

// ── Session toggle (from panel) ─────────────────────────────────────────────
onMessage('SESSION_TOGGLE', async ({ start: shouldStart }) => {
  if (shouldStart) {
    const state = await start();
    await backfillContentScript(state.sessionId);

    // Seed the active tab's current URL so the page the user is already on
    // isn't announced as a navigation the moment recording begins.
    try {
      const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (active?.id !== undefined && active.url) {
        navRecorder.primeTab(active.id, active.url);
      }
    } catch {
      // No active tab — nothing to prime.
    }

    return state;
  } else {
    navRecorder.reset();
    tabsWithSteps.clear();
    return stop();
  }
});

// ── Capture step (from content script) ──────────────────────────────────────
onMessage('CAPTURE_STEP', async (payload, sender) => {
  const tabId = sender.tab?.id;
  const windowId = sender.tab?.windowId;

  if (tabId === undefined || windowId === undefined) {
    console.warn('[SW] CAPTURE_STEP received without tab context — skipping.');
    return { stepId: null };
  }

  // Read the current session so we can associate the step.
  const session = await getState();
  if (!session.isRecording || !session.sessionId) {
    console.warn('[SW] CAPTURE_STEP received while not recording — skipping.');
    return { stepId: null };
  }

  // PRIVACY GATE. Re-checked here even though the content script already
  // checks: this is the last point before a screenshot is actually taken, and
  // the cost of a miss is capturing a page the user explicitly excluded.
  if (await isUrlBlocked(payload.url)) {
    console.log('[SW] blocklisted page — no capture:', payload.url);
    return { stepId: null };
  }

  try {
    const result = await captureQueue.enqueue(payload, tabId, windowId);
    const settings = await getSettings();
    const framing =
      settings.screenshotFraming === 'target' &&
      payload.interactionType !== 'navigate' &&
      payload.interactionType !== 'scroll' &&
      !result.stale
        ? 'target'
        : 'viewport';
    const hasImage = result.dataUrl.length > 0;

    const rawBlob = hasImage
      ? await fetch(result.dataUrl).then((r) => r.blob())
      : new Blob([], { type: 'image/png' });

    // Derive the true capture scale from the decoded bitmap width. This
    // absorbs Retina DPR, page zoom, and any browser-side downscaling, and
    // is the same formula annotate() uses at render time.
    const captureScale = hasImage
      ? await computeCaptureScale(rawBlob, payload.viewport.width, payload.dpr)
      : 1;

    const saved = await appendStep(
      {
        id: crypto.randomUUID(),
        sessionId: session.sessionId,
        type: payload.interactionType,
        title: payload.generatedTitle,
        generatedTitle: payload.generatedTitle,
        url: payload.url,
        // The content script cannot know its own frameId, but the sender
        // metadata is authoritative. Top frame is 0, so an empty chain means
        // "top-level"; anything else records which frame produced the step.
        frameChain:
          sender.frameId === undefined || sender.frameId === 0
            ? []
            : [sender.frameId],
        bounds: payload.bounds,
        viewport: payload.viewport,
        dpr: payload.dpr,
        captureScale,
        // Empty imageKey signals "no screenshot" so the panel skips
        // annotation instead of failing to decode a zero-byte blob.
        imageKey: hasImage ? crypto.randomUUID() : '',
        mimeType: result.mimeType,
        annotation: { ...DEFAULT_ANNOTATION, framing },
        stale: result.stale,
        redacted: false,
        createdAt: Date.now(),
      },
      rawBlob,
    );

    // Tell the navigation recorder that an interaction just happened here, so
    // any navigation it triggers is suppressed as redundant, and mark this tab
    // as in-scope for navigation recording.
    navRecorder.noteInteraction(tabId);
    tabsWithSteps.add(tabId);

    console.log(
      `[SW] Step persisted: "${payload.generatedTitle}"`,
      `scale=${captureScale.toFixed(2)} stale=${result.stale}`,
    );

    // The sender needs the id so it can finalise the title later (text inputs
    // only know their value on blur).
    return { stepId: saved.id };
  } catch (err: unknown) {
    console.error('[SW] Step capture/persist failed:', err);
    return { stepId: null };
  }
});

// ── Finalise a step's title (from content script, after blur) ────────────────
onMessage('UPDATE_STEP', async ({ stepId, title, redacted }) => {
  try {
    await updateStep(stepId, {
      title,
      generatedTitle: title,
      ...(redacted === undefined ? {} : { redacted }),
    });
    return { ok: true };
  } catch (err: unknown) {
    console.warn('[SW] UPDATE_STEP failed:', err);
    return { ok: false };
  }
});

// ── Discard a step that turned out to be noise ───────────────────────────────
onMessage('DISCARD_STEP', async ({ stepId }) => {
  try {
    await deleteStep(stepId);
    return { ok: true };
  } catch (err: unknown) {
    console.warn('[SW] DISCARD_STEP failed:', err);
    return { ok: false };
  }
});

/**
 * Decode the screenshot just far enough to read its pixel width, so the
 * capture scale can be stored alongside the step.
 * Falls back to the reported DPR if decoding fails.
 */
async function computeCaptureScale(
  blob: Blob,
  viewportWidth: number,
  dpr: number,
): Promise<number> {
  if (viewportWidth <= 0) return dpr || 1;
  try {
    const bitmap = await createImageBitmap(blob);
    const scale = bitmap.width / viewportWidth;
    bitmap.close();
    return scale;
  } catch {
    return dpr || 1;
  }
}

// ── Re-capture a single step's screenshot (from panel) ───────────────────────
onMessage('RECAPTURE_STEP', async ({ stepId }) => {
  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!activeTab?.id || activeTab.windowId === undefined) {
    return { ok: false, reason: 'no-active-tab' };
  }

  const step = await getStep(stepId);
  if (!step) return { ok: false, reason: 'step-not-found' };

  // Re-capture takes a fresh screenshot of the ACTIVE tab, so it must respect
  // the blocklist for wherever the user currently is.
  if (activeTab.url && (await isUrlBlocked(activeTab.url))) {
    return { ok: false, reason: 'capture-failed' };
  }

  try {
    const result = await captureQueue.enqueue(
      {
        generatedTitle: step.generatedTitle,
        interactionType: step.type,
        bounds: step.bounds,
        viewport: step.viewport,
        dpr: step.dpr,
        frameChain: step.frameChain,
        url: step.url,
      },
      activeTab.id,
      activeTab.windowId,
    );

    if (!result.dataUrl) return { ok: false, reason: 'capture-failed' };

    const blob = await fetch(result.dataUrl).then((r) => r.blob());
    await replaceStepImage(stepId, blob);
    return { ok: true };
  } catch (err: unknown) {
    console.error('[SW] Re-capture failed:', err);
    return { ok: false, reason: 'error' };
  }
});

// ── Re-broadcast session state when the SW wakes ─────────────────────────────
// If the SW was terminated and re-wakes, the panel may have missed a state
// change. Re-reading and broadcasting ensures the panel is in sync.
getState()
  .then((state) => {
    if (state.isRecording) {
      // Re-send SESSION_CHANGED so any re-opened panel can pick up live state.
      return chrome.runtime.sendMessage({
        type: 'SESSION_CHANGED',
        payload: { isRecording: true },
      }).catch(() => {
        // Panel not open — fine.
      });
    }
  })
  .catch((err: unknown) => console.error('[SW] state re-broadcast failed:', err));

// ─── Content script backfill ─────────────────────────────────────────────────

/**
 * Inject the content script into tabs that were already open when the extension
 * was installed or when recording starts. Static content_script injection only
 * fires for tabs opened *after* the extension loads.
 *
 * We use executeScript rather than registerContentScripts so the injection is
 * one-shot and doesn't accumulate on reload.
 */
async function backfillContentScript(_sessionId: string | null): Promise<void> {
  // IMPORTANT: read the script path from the *runtime* manifest, not a
  // hard-coded source path. The bundler rewrites content_scripts[].js to a
  // hashed asset name, so injecting 'src/content/index.ts' silently fails
  // in a production build.
  const scriptFiles = getContentScriptFiles();
  if (scriptFiles.length === 0) {
    console.warn('[SW] backfill: no content script files found in manifest.');
    return;
  }

  let tabs: chrome.tabs.Tab[];
  try {
    tabs = await chrome.tabs.query({});
  } catch {
    return; // tabs API not available in some contexts
  }

  const injectable = tabs.filter((tab) => {
    const id = tab.id;
    const url = tab.url ?? '';
    return (
      id !== undefined &&
      id !== chrome.tabs.TAB_ID_NONE &&
      !url.startsWith('chrome://') &&
      !url.startsWith('chrome-extension://') &&
      !url.startsWith('devtools://') &&
      !url.startsWith('about:') &&
      url !== ''
    );
  });

  const results = await Promise.allSettled(
    injectable.map((tab) =>
      chrome.scripting.executeScript({
        target: { tabId: tab.id!, allFrames: true },
        files: scriptFiles,
      }),
    ),
  );

  // Surface failures instead of swallowing them — a silent catch here is what
  // hid the original path bug.
  const failed = results.filter((r) => r.status === 'rejected');
  if (failed.length > 0) {
    console.warn(
      `[SW] backfill: ${failed.length}/${injectable.length} tab injections failed`,
      failed.map((f) => (f as PromiseRejectedResult).reason),
    );
  } else {
    console.log(`[SW] backfill: injected into ${injectable.length} tab(s).`);
  }
}

/** Resolve the built content-script file paths from the runtime manifest. */
function getContentScriptFiles(): string[] {
  const manifest = chrome.runtime.getManifest();
  const scripts = manifest.content_scripts ?? [];
  return scripts.flatMap((cs) => cs.js ?? []);
}

// ─── Privacy gate (Task 17) ───────────────────────────────────────────────────

/**
 * True when a URL is on the user's blocklist.
 *
 * Read fresh from settings each time rather than cached, so removing a site
 * from the blocklist takes effect immediately and — more importantly — adding
 * one does too.
 */
async function isUrlBlocked(url: string): Promise<boolean> {
  try {
    const settings = await getSettings();
    return isBlocked(url, settings.blocklist);
  } catch {
    // If settings cannot be read, fail CLOSED for privacy: better to miss a
    // step than to capture a page the user may have excluded.
    return true;
  }
}

// ─── Recording indicator: toolbar badge (Task 17) ─────────────────────────────

/**
 * Reflect recording state on the toolbar icon.
 *
 * The badge is the always-visible indicator: it is present regardless of which
 * tab is active, whether the side panel is open, or whether the page allows an
 * in-page banner.
 */
async function updateBadge(recording: boolean): Promise<void> {
  try {
    if (recording) {
      await chrome.action.setBadgeText({ text: 'REC' });
      await chrome.action.setBadgeBackgroundColor({ color: '#dc2626' });
      await chrome.action.setTitle({
        title: 'Action Recorder — recording. Click to open the panel.',
      });
    } else {
      await chrome.action.setBadgeText({ text: '' });
      await chrome.action.setTitle({ title: 'Open Action Recorder' });
    }
  } catch (err) {
    console.warn('[SW] could not update the badge:', err);
  }
}

// Keep the badge correct across service-worker restarts.
getState()
  .then((s) => updateBadge(s.isRecording))
  .catch(() => { /* nothing to reflect */ });

// And whenever the session flips, from wherever.
chrome.storage.session.onChanged.addListener((changes) => {
  const change = changes['recordingSession'];
  if (!change) return;
  const next = change.newValue as { isRecording?: boolean } | undefined;
  void updateBadge(next?.isRecording === true);
});

// ─── Prune old sessions on SW startup ────────────────────────────────────────

// Best-effort: prune on every SW wake so storage doesn't drift over the limit
// if the extension was updated or sessions accumulated across multiple starts.
Promise.all([getState(), getSettings()])
  .then(([state, settings]) => {
    return pruneSessions({
      keepSessions: settings.maxStoredSessions,
      maxBytes: settings.maxStorageMb * 1024 * 1024,
      protectSessionId: state.sessionId,
    });
  })
  .catch((err: unknown) => console.warn('[SW] startup prune failed:', err));

// ─── Navigation steps (Task 11) ──────────────────────────────────────────────

/**
 * Tabs that have produced at least one step in the current session.
 *
 * This scopes navigation recording to the tab the user is actually documenting,
 * so route changes in unrelated background tabs don't pollute the guide.
 */
const tabsWithSteps = new Set<number>();

const navRecorder = new NavRecorder({
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (id) => clearTimeout(id),

  isRecording: async () => {
    const s = await getState();
    return s.isRecording && s.sessionId !== null;
  },

  shouldRecordTab: async (tabId) => {
    // In scope if the tab already contributed a step, or is the active tab.
    if (tabsWithSteps.has(tabId)) return true;
    try {
      const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
      return active?.id === tabId;
    } catch {
      return false;
    }
  },

  emitStep: async ({ tabId, url, title }) => {
    const session = await getState();
    if (!session.isRecording || !session.sessionId) return;

    // Navigation steps go through the same privacy gate as interactions.
    if (await isUrlBlocked(url)) {
      console.log('[SW] blocklisted page — no navigation step:', url);
      return;
    }

    let windowId: number | undefined;
    let viewport = { width: 0, height: 0 };
    try {
      const tab = await chrome.tabs.get(tabId);
      windowId = tab.windowId;
      if (tab.width && tab.height) viewport = { width: tab.width, height: tab.height };
    } catch {
      return; // tab closed mid-flight
    }
    if (windowId === undefined) return;

    // A navigation step has no target element, so there's nothing to highlight.
    // Capture the page as-is and store zero bounds; annotate() will simply not
    // draw a ring over a zero-area box.
    try {
      const result = await captureQueue.enqueue(
        {
          generatedTitle: title,
          interactionType: 'navigate',
          bounds: { x: 0, y: 0, width: 0, height: 0 },
          viewport,
          dpr: 1,
          frameChain: [],
          url,
        },
        tabId,
        windowId,
      );

      const hasImage = result.dataUrl.length > 0;
      const rawBlob = hasImage
        ? await fetch(result.dataUrl).then((r) => r.blob())
        : new Blob([], { type: 'image/png' });

      const captureScale = hasImage
        ? await computeCaptureScale(rawBlob, viewport.width, 1)
        : 1;

      await appendStep(
        {
          id: crypto.randomUUID(),
          sessionId: session.sessionId,
          type: 'navigate',
          title,
          generatedTitle: title,
          url,
          frameChain: [],
          bounds: { x: 0, y: 0, width: 0, height: 0 },
          viewport,
          dpr: 1,
          captureScale,
          imageKey: hasImage ? crypto.randomUUID() : '',
          mimeType: result.mimeType,
          annotation: { ...DEFAULT_ANNOTATION },
          stale: result.stale,
          redacted: false,
          createdAt: Date.now(),
        },
        rawBlob,
      );

      tabsWithSteps.add(tabId);
      console.log(`[SW] Navigation step: ${title}`);
    } catch (err: unknown) {
      console.warn('[SW] navigation step failed:', err);
    }
  },
});

// Full page loads.
chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (info.status !== 'complete') return;
  const url = tab.url ?? '';
  if (!url) return;
  navRecorder.handleCandidate({
    tabId,
    url,
    title: tab.title,
    kind: 'load',
  });
});

// SPA route changes (history.pushState / replaceState).
if (chrome.webNavigation?.onHistoryStateUpdated) {
  chrome.webNavigation.onHistoryStateUpdated.addListener((details) => {
    // Only the top frame — nested frame route changes aren't user-visible
    // navigations for guide purposes.
    if (details.frameId !== 0) return;
    navRecorder.handleCandidate({
      tabId: details.tabId,
      url: details.url,
      title: undefined, // resolved from the tab at emit time
      kind: 'spa',
    });
  });
}

// Housekeeping.
chrome.tabs.onRemoved.addListener((tabId) => {
  navRecorder.forgetTab(tabId);
  tabsWithSteps.delete(tabId);
});

console.log('[SW] Action Recorder service worker started.');

export {};
