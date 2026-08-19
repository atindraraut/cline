/**
 * Side panel entry point.
 *
 * Task 3:  Session toggle.
 * Task 7:  Clear.
 * Task 8:  StepList live rendering.
 * Task 9:  Inline edit, delete+undo, move, reorder, re-capture.
 * Task 20: Storage panel + session list.
 * Task 22: SVG icon system wired in.
 * Task 23: Modern UI — toast system, redesigned layout.
 * Task 24: Ad gate architecture + StubAdProvider.
 * Task 25: Gate exports, disclosure, storage UI.
 */

import { sendMessage, onMessage } from '../messages.js';
import {
  listSteps,
  getBlob,
  clearSession,
  updateStep,
  deleteStep,
  reorderSteps,
  restoreStep,
  listSessions,
  deleteSession,
  getStorageUsage,
  type Step,
  type SessionMeta,
} from '../background/store.js';
import { StepList } from './step-list.js';
import {
  getSettings,
  setSettings,
  onSettingsChanged,
  parseBlocklistInput,
  type RecorderSettings,
} from '../settings.js';
import { renderHtml, htmlToBlob, buildFilename } from './export/html.js';
import {
  prepareSteps,
  downloadBlob,
  deriveGuideTitle,
} from './export/prepare.js';
import { buildMarkdownZip } from './export/zip.js';
import {
  buildClipboardPayload,
  writeToClipboard,
} from './export/clipboard.js';
import { setIcon } from './icons.js';
import { svgIcon } from './icons.js';
import {
  StubAdProvider,
  ensureEntitled,
  type AdProvider,
} from './ad-provider.js';
import { buildPdf } from './export/pdf.js';
import { buildDocx } from './export/docx.js';

// ─── Ad provider instance ─────────────────────────────────────────────────────

const adProvider: AdProvider = new StubAdProvider(5_000);

// ─── DOM refs ─────────────────────────────────────────────────────────────────

const toggleBtn = document.getElementById('toggleBtn') as HTMLButtonElement;
const clearBtn = document.getElementById('clearBtn') as HTMLButtonElement;
const statusBadge = document.getElementById('status-badge') as HTMLSpanElement;
const stepsContainer = document.getElementById('stepsContainer') as HTMLDivElement;
const undoBar = document.getElementById('undoBar') as HTMLDivElement;
const undoBtn = document.getElementById('undoBtn') as HTMLButtonElement;
const settingsBtn = document.getElementById('settingsBtn') as HTMLButtonElement;
const settingsPanel = document.getElementById('settingsPanel') as HTMLElement;
const settingsCloseBtn = document.getElementById('settingsCloseBtn') as HTMLButtonElement;
const storageBtn = document.getElementById('storageBtn') as HTMLButtonElement;
const storagePanel = document.getElementById('storagePanel') as HTMLElement;
const storageCloseBtn = document.getElementById('storageCloseBtn') as HTMLButtonElement;
const storageUsageLabel = document.getElementById('storageUsageLabel') as HTMLSpanElement;
const storageBar = document.getElementById('storageBar') as HTMLProgressElement;
const sessionList = document.getElementById('sessionList') as HTMLUListElement;
const deleteAllOldBtn = document.getElementById('deleteAllOldBtn') as HTMLButtonElement;
const setMaxSessions = document.getElementById('setMaxSessions') as HTMLInputElement;
const setMaxMb = document.getElementById('setMaxMb') as HTMLInputElement;
const setScroll = document.getElementById('setScroll') as HTMLInputElement;
const setKeyboard = document.getElementById('setKeyboard') as HTMLInputElement;
const setHover = document.getElementById('setHover') as HTMLInputElement;
const setDwell = document.getElementById('setDwell') as HTMLInputElement;
const setRedactAll = document.getElementById('setRedactAll') as HTMLInputElement;
const setIndicator = document.getElementById('setIndicator') as HTMLInputElement;
const setBlocklist = document.getElementById('setBlocklist') as HTMLTextAreaElement;
const setFraming = document.getElementById('setFraming') as HTMLSelectElement;
const setQuality = document.getElementById('setQuality') as HTMLSelectElement;
const framingTip = document.getElementById('framingTip') as HTMLParagraphElement;
const qualityTip = document.getElementById('qualityTip') as HTMLParagraphElement;
const blockCurrentBtn = document.getElementById('blockCurrentBtn') as HTMLButtonElement;
const blocklistCount = document.getElementById('blocklistCount') as HTMLSpanElement;
const exportHtmlBtn = document.getElementById('exportHtmlBtn') as HTMLButtonElement;
const exportMdBtn = document.getElementById('exportMdBtn') as HTMLButtonElement;
const exportPdfBtn = document.getElementById('exportPdfBtn') as HTMLButtonElement;
const exportDocxBtn = document.getElementById('exportDocxBtn') as HTMLButtonElement;
const copyBtn = document.getElementById('copyBtn') as HTMLButtonElement;
const exportStatus = document.getElementById('exportStatus') as HTMLDivElement;
const adContainer = document.getElementById('adContainer') as HTMLDivElement;
const exportBtn = document.getElementById('exportBtn') as HTMLButtonElement;
const exportModal = document.getElementById('exportModal') as HTMLDivElement;
const exportModalCloseBtn = document.getElementById('exportModalCloseBtn') as HTMLButtonElement;
const storageWarning = document.getElementById('storageWarning') as HTMLDivElement;
const storageWarningText = document.getElementById('storageWarningText') as HTMLSpanElement;
const storageWarningOpenBtn = document.getElementById('storageWarningOpenBtn') as HTMLButtonElement;
const storageWarningDismissBtn = document.getElementById('storageWarningDismissBtn') as HTMLButtonElement;

// ─── Wire SVG icons into buttons ──────────────────────────────────────────────

setIcon(settingsBtn, 'gear');
setIcon(storageBtn, 'database');
setIcon(clearBtn, 'trash');
setIcon(settingsCloseBtn, 'close');
setIcon(storageCloseBtn, 'close');
setIcon(exportModalCloseBtn, 'close');
setIcon(storageWarningDismissBtn, 'close');

// Wire icons into export option icon slots
document.querySelector('#exportHtmlBtn .export-option-icon')?.appendChild(svgIcon('download'));
document.querySelector('#exportMdBtn .export-option-icon')?.appendChild(svgIcon('download'));
document.querySelector('#exportPdfBtn .export-option-icon')?.appendChild(svgIcon('download'));
document.querySelector('#exportDocxBtn .export-option-icon')?.appendChild(svgIcon('download'));
document.querySelector('#copyBtn .export-option-icon')?.appendChild(svgIcon('copy'));

// ─── Toast system ─────────────────────────────────────────────────────────────

const toastRegion = document.getElementById('toast-region') as HTMLDivElement;

function showToast(msg: string, type: 'info' | 'success' | 'error' = 'info', durationMs = 3_000): void {
  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  toast.textContent = msg;
  toastRegion.appendChild(toast);
  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transition = 'opacity 0.3s';
    setTimeout(() => {
      try { toastRegion.removeChild(toast); } catch { /* already removed */ }
    }, 300);
  }, durationMs);
}

// ─── Undo state ───────────────────────────────────────────────────────────────

let pendingUndo: { step: Step; blob: Blob } | null = null;

function showUndoBar(): void {
  undoBar.classList.add('visible');
}

function hideUndoBar(): void {
  undoBar.classList.remove('visible');
  pendingUndo = null;
}

async function performUndo(): Promise<void> {
  if (!pendingUndo) return;
  const { step, blob } = pendingUndo;
  pendingUndo = null;
  undoBar.classList.remove('visible');
  await restoreStep(step, blob);
  stepList.refresh();
}

// ─── Storage warning ──────────────────────────────────────────────────────────

let storageWarningDismissed = false;

async function checkStorageWarning(): Promise<void> {
  if (storageWarningDismissed) return;
  try {
    const [usage, settings] = await Promise.all([getStorageUsage(), getSettings()]);
    const maxBytes = settings.maxStorageMb * 1024 * 1024;
    const ratio = maxBytes > 0 ? usage.trackedBytes / maxBytes : 0;
    if (ratio >= 0.85) {
      const pct = Math.round(ratio * 100);
      const usedMb = (usage.trackedBytes / (1024 * 1024)).toFixed(0);
      storageWarningText.textContent = `Storage ${pct}% full (${usedMb} MB) — old recordings will be auto-deleted soon.`;
      storageWarning.classList.add('visible');
    } else {
      storageWarning.classList.remove('visible');
    }
  } catch { /* silent */ }
}

storageWarningOpenBtn.addEventListener('click', () => {
  storagePanel.classList.add('open');
  storageBtn.setAttribute('aria-expanded', 'true');
  void refreshStoragePanel();
});

storageWarningDismissBtn.addEventListener('click', () => {
  storageWarningDismissed = true;
  storageWarning.classList.remove('visible');
});

// ─── Step list ────────────────────────────────────────────────────────────────

const stepList = new StepList({
  container: stepsContainer,
  loadSteps: (sid) => listSteps(sid),
  loadBlob: (key) => getBlob(key),

  onStepClick: (step) => {
    console.log('[Panel] step clicked:', step.id);
  },

  onTitleChange: (id, title) => {
    void updateStep(id, { title }).then(() => stepList.refresh());
  },

  onDescriptionChange: (id, description) => {
    void updateStep(id, { description }).then(() => stepList.refresh());
  },

  onTitleReset: (id) => {
    void listSteps(currentSessionId ?? '').then((steps) => {
      const step = steps.find((s) => s.id === id);
      if (step) void updateStep(id, { title: step.generatedTitle }).then(() => stepList.refresh());
    });
  },

  onDelete: (id) => {
    void (async () => {
      if (!currentSessionId) return;
      const steps = await listSteps(currentSessionId);
      const step = steps.find((s) => s.id === id);
      if (!step) return;

      const blob =
        (step.imageKey ? await getBlob(step.imageKey) : undefined) ??
        new Blob([], { type: 'image/png' });

      await deleteStep(id);
      pendingUndo = { step, blob };
      showUndoBar();
      stepList.refresh();
    })();
  },

  onUndo: () => { void performUndo(); },

  onMove: (id, direction) => {
    void listSteps(currentSessionId ?? '').then(async (steps) => {
      const idx = steps.findIndex((s) => s.id === id);
      if (idx === -1) return;
      const newOrder = [...steps.map((s) => s.id)];
      if (direction === 'up' && idx > 0) {
        [newOrder[idx - 1], newOrder[idx]] = [newOrder[idx]!, newOrder[idx - 1]!];
      } else if (direction === 'down' && idx < steps.length - 1) {
        [newOrder[idx], newOrder[idx + 1]] = [newOrder[idx + 1]!, newOrder[idx]!];
      } else {
        return;
      }
      await reorderSteps(currentSessionId ?? '', newOrder);
      stepList.refresh();
    });
  },

  onReorder: (orderedIds) => {
    void reorderSteps(currentSessionId ?? '', orderedIds).then(() => stepList.refresh());
  },

  onRecapture: (id) => {
    void (async () => {
      const result = await sendMessage<{ ok: boolean; reason?: string }>({
        type: 'RECAPTURE_STEP',
        payload: { stepId: id },
      });
      if (result && !result.ok) {
        console.warn('[Panel] re-capture failed:', result.reason);
      }
    })();
  },
});

// ─── Undo bar ─────────────────────────────────────────────────────────────────

undoBtn.addEventListener('click', () => { void performUndo(); });

document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && pendingUndo) {
    e.preventDefault();
    void performUndo();
  }
});

// ─── UI helpers ───────────────────────────────────────────────────────────────

function updateUI(recording: boolean): void {
  toggleBtn.textContent = recording ? 'Stop recording' : 'Start recording';
  toggleBtn.setAttribute('aria-pressed', String(recording));
  toggleBtn.classList.toggle('recording', recording);
  statusBadge.textContent = recording ? 'Recording path' : 'Ready';
  statusBadge.classList.toggle('recording', recording);

  // Footer buttons disabled when no steps (will be refined in storage.onChanged)
  updateFooterButtonState();
}

function updateFooterButtonState(): void {
  const hasSession = currentSessionId !== null;
  exportBtn.disabled = !hasSession;
}

// ─── Session state ────────────────────────────────────────────────────────────

let isRecording = false;
let currentSessionId: string | null = null;

async function toggleRecording(): Promise<void> {
  toggleBtn.disabled = true;
  try {
    await sendMessage({ type: 'SESSION_TOGGLE', payload: { start: !isRecording } });
  } catch (err) {
    console.error('[Panel] SESSION_TOGGLE failed:', err);
  } finally {
    toggleBtn.disabled = false;
  }
}

onMessage('SESSION_CHANGED', ({ isRecording: recording }) => {
  if (!recording && isRecording) {
    // Session just ended — reset dismiss flag so the warning can show again.
    storageWarningDismissed = false;
  }
  isRecording = recording;
  updateUI(isRecording);
});

chrome.storage.session.onChanged.addListener(
  (changes: Record<string, chrome.storage.StorageChange>) => {
    const change = changes['recordingSession'];
    if (!change) return;
    const newVal = change.newValue as
      | { isRecording?: boolean; sessionId?: string | null }
      | undefined;
    if (!newVal) return;
    if (typeof newVal.isRecording === 'boolean') {
      isRecording = newVal.isRecording;
      updateUI(isRecording);
    }
    if ('sessionId' in newVal) {
      const sid = newVal.sessionId ?? null;
      if (sid !== currentSessionId) {
        currentSessionId = sid;
        hideUndoBar();
        stepList.setSession(currentSessionId);
        updateFooterButtonState();
      }
    }
  },
);

chrome.storage.local.onChanged.addListener(
  (changes: Record<string, chrome.storage.StorageChange>) => {
    if ('stepsRevision' in changes) stepList.refresh();
  },
);

// ─── Events ───────────────────────────────────────────────────────────────────

toggleBtn.addEventListener('click', () => { void toggleRecording(); });

clearBtn.addEventListener('click', () => {
  if (!currentSessionId) return;
  void clearSession(currentSessionId).then(() => {
    hideUndoBar();
    stepList.refresh();
  });
});

// ─── Export modal ─────────────────────────────────────────────────────────────

exportBtn.addEventListener('click', () => {
  exportModal.style.display = 'block';
});
exportModalCloseBtn.addEventListener('click', () => {
  exportModal.style.display = 'none';
});
// Close on backdrop click
exportModal.querySelector('.modal-backdrop')?.addEventListener('click', () => {
  exportModal.style.display = 'none';
});

// ─── Export (gated) ───────────────────────────────────────────────────────────

function showExportStatus(message: string, isError = false): void {
  exportStatus.textContent = message;
  exportStatus.classList.toggle('error', isError);
  exportStatus.classList.add('visible');
}

function hideExportStatus(delayMs = 2500): void {
  setTimeout(() => exportStatus.classList.remove('visible'), delayMs);
}

/**
 * Shared export flow. Gate is checked BEFORE any annotation work.
 * Copy is NOT routed through here — it is always ungated.
 */
async function runExport(
  label: string,
  button: HTMLButtonElement,
  pack: (
    title: string,
    prepared: Awaited<ReturnType<typeof prepareSteps>>,
  ) => Promise<{ blob: Blob; filename: string }>,
): Promise<void> {
  if (!currentSessionId) {
    showToast('Nothing to export yet.', 'error');
    return;
  }

  const steps = await listSteps(currentSessionId);
  if (steps.length === 0) {
    showToast('Nothing to export yet.', 'error');
    return;
  }

  // ── Ad gate ──────────────────────────────────────────────────────────────
  const entitled = await ensureEntitled(adProvider, adContainer);
  if (!entitled) {
    showToast('Export cancelled.', 'info');
    return;
  }

  exportHtmlBtn.disabled = true;
  exportMdBtn.disabled = true;
  exportPdfBtn.disabled = true;
  exportDocxBtn.disabled = true;
  showExportStatus(`Rendering 0/${steps.length} screenshots…`);

  try {
    const prepared = await prepareSteps({
      steps,
      loadBlob: (key) => getBlob(key),
      onProgress: (done, total) =>
        showExportStatus(`Rendering ${done}/${total} screenshots…`),
    });

    const title = deriveGuideTitle(steps);
    const { blob, filename } = await pack(title, prepared);

    downloadBlob(blob, filename);
    showToast(`Exported ${steps.length} steps as ${label}.`, 'success');
    hideExportStatus();
  } catch (err) {
    console.error(`[Panel] ${label} export failed:`, err);
    showToast('Export failed. See the console for details.', 'error');
    hideExportStatus(5000);
  } finally {
    exportHtmlBtn.disabled = false;
    exportMdBtn.disabled = false;
    exportPdfBtn.disabled = false;
    exportDocxBtn.disabled = false;
    void checkStorageWarning();
  }
}

exportHtmlBtn.addEventListener('click', () => {
  void runExport('HTML', exportHtmlBtn, async (title, prepared) => {
    const html = renderHtml({
      title,
      steps: prepared.map((p) => ({ step: p.step, dataUri: p.dataUri })),
    });
    return { blob: htmlToBlob(html), filename: buildFilename(title, 'html') };
  });
});

exportMdBtn.addEventListener('click', () => {
  void runExport('Markdown', exportMdBtn, async (title, prepared) => {
    showExportStatus('Building the archive…');
    const result = await buildMarkdownZip({
      title,
      prepared,
      onProgress: (percent) => showExportStatus(`Zipping… ${percent}%`),
    });
    return { blob: result.blob, filename: buildFilename(title, 'zip') };
  });
});

exportPdfBtn.addEventListener('click', () => {
  void runExport('PDF', exportPdfBtn, async (title, prepared) => {
    const blob = await buildPdf({ title, prepared });
    return { blob, filename: buildFilename(title, 'pdf') };
  });
});

exportDocxBtn.addEventListener('click', () => {
  void runExport('Word', exportDocxBtn, async (title, prepared) => {
    const blob = await buildDocx({ title, prepared });
    return { blob, filename: buildFilename(title, 'docx') };
  });
});

// ─── Copy to clipboard (ungated, Task 16) ─────────────────────────────────────

async function copyToClipboard(): Promise<void> {
  if (!currentSessionId) {
    showToast('Nothing to copy yet.', 'error');
    return;
  }

  const steps = await listSteps(currentSessionId);
  if (steps.length === 0) {
    showToast('Nothing to copy yet.', 'error');
    return;
  }

  copyBtn.disabled = true;
  showExportStatus(`Rendering 0/${steps.length} screenshots…`);

  try {
    const prepared = await prepareSteps({
      steps,
      loadBlob: (key) => getBlob(key),
      onProgress: (done, total) =>
        showExportStatus(`Rendering ${done}/${total} screenshots…`),
    });

    const payload = buildClipboardPayload({
      title: deriveGuideTitle(steps),
      steps: prepared.map((p) => ({ step: p.step, dataUri: p.dataUri })),
    });

    window.focus();
    const result = await writeToClipboard(payload);

    if (result.ok) {
      showToast(`Copied ${steps.length} steps. Paste into Docs, Notion or Confluence.`, 'success', 4000);
      hideExportStatus();
    } else {
      showToast('Copy was blocked. Click inside the panel and try again.', 'error');
      hideExportStatus(5000);
    }
  } catch (err) {
    console.error('[Panel] copy failed:', err);
    showToast('Copy failed. See the console for details.', 'error');
    hideExportStatus(5000);
  } finally {
    copyBtn.disabled = false;
  }
}

copyBtn.addEventListener('click', () => { void copyToClipboard(); });

// ─── Settings UI ──────────────────────────────────────────────────────────────

settingsBtn.addEventListener('click', () => {
  const open = settingsPanel.classList.toggle('open');
  settingsBtn.setAttribute('aria-expanded', String(open));
  if (open) storagePanel.classList.remove('open');
});

settingsCloseBtn.addEventListener('click', () => {
  settingsPanel.classList.remove('open');
  settingsBtn.setAttribute('aria-expanded', 'false');
});

// Close settings on backdrop click
document.getElementById('settingsPanelBackdrop')?.addEventListener('click', () => {
  settingsPanel.classList.remove('open');
  settingsBtn.setAttribute('aria-expanded', 'false');
});

const framingTips: Record<RecorderSettings['screenshotFraming'], string> = {
  viewport:
    'Keeps the whole page visible when surrounding layout and nearby controls matter. Applies to new steps.',
  target:
    'Crops around the interacted element with useful context. Navigation, scrolling, stale captures, and missing targets stay full viewport.',
};

const qualityTips: Record<RecorderSettings['imageQuality'], string> = {
  lossless: 'Sharpest text and details, with the largest local storage and export size.',
  balanced: 'Recommended for most guides: crisp text with a smaller file size.',
  compact: 'Smallest files for long guides, with slightly softer fine text.',
};

function renderSettings(s: RecorderSettings): void {
  setScroll.checked = s.captureScroll;
  setKeyboard.checked = s.captureKeyboard;
  setHover.checked = s.captureHover;
  setDwell.value = String(s.hoverDwellMs);
  setDwell.disabled = !s.captureHover;
  setRedactAll.checked = s.redactAllInputs;
  setIndicator.checked = s.showPageIndicator;
  setFraming.value = s.screenshotFraming;
  setQuality.value = s.imageQuality;
  framingTip.textContent = framingTips[s.screenshotFraming];
  qualityTip.textContent = qualityTips[s.imageQuality];
  setMaxSessions.value = String(s.maxStoredSessions);
  setMaxMb.value = String(s.maxStorageMb);

  if (document.activeElement !== setBlocklist) {
    setBlocklist.value = s.blocklist.join('\n');
  }
  const n = s.blocklist.length;
  blocklistCount.textContent =
    n === 0 ? 'No sites blocked' : `${n} site${n === 1 ? '' : 's'} blocked`;
}

setScroll.addEventListener('change', () => {
  void setSettings({ captureScroll: setScroll.checked });
});
setKeyboard.addEventListener('change', () => {
  void setSettings({ captureKeyboard: setKeyboard.checked });
});
setHover.addEventListener('change', () => {
  setDwell.disabled = !setHover.checked;
  void setSettings({ captureHover: setHover.checked });
});
setDwell.addEventListener('change', () => {
  const parsed = Number.parseInt(setDwell.value, 10);
  if (Number.isFinite(parsed)) {
    void setSettings({ hoverDwellMs: parsed }).then(renderSettings);
  }
});
setFraming.addEventListener('change', () => {
  const value = setFraming.value as RecorderSettings['screenshotFraming'];
  void setSettings({ screenshotFraming: value }).then(renderSettings);
});
setQuality.addEventListener('change', () => {
  const v = setQuality.value as 'lossless' | 'balanced' | 'compact';
  void setSettings({ imageQuality: v }).then(renderSettings);
});

// ─── Privacy controls ─────────────────────────────────────────────────────────

setRedactAll.addEventListener('change', () => {
  void setSettings({ redactAllInputs: setRedactAll.checked });
});
setIndicator.addEventListener('change', () => {
  void setSettings({ showPageIndicator: setIndicator.checked });
});
setBlocklist.addEventListener('change', () => {
  void setSettings({ blocklist: parseBlocklistInput(setBlocklist.value) }).then(renderSettings);
});

blockCurrentBtn.addEventListener('click', () => {
  void (async () => {
    try {
      const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!active?.url) {
        showToast('No site to block from here.', 'error');
        return;
      }
      const host = new URL(active.url).hostname.replace(/^www\./, '');
      const current = await getSettings();
      if (current.blocklist.includes(host)) {
        showToast(`${host} is already blocked.`, 'info');
        return;
      }
      const next = await setSettings({ blocklist: [...current.blocklist, host] });
      renderSettings(next);
      showToast(`${host} will no longer be recorded.`, 'success', 3500);
    } catch (err) {
      console.error('[Panel] could not block the current site:', err);
      showToast('Could not block that site.', 'error');
    }
  })();
});

onSettingsChanged(renderSettings);

// ─── Storage panel ────────────────────────────────────────────────────────────

storageBtn.addEventListener('click', () => {
  const open = storagePanel.classList.toggle('open');
  storageBtn.setAttribute('aria-expanded', String(open));
  if (open) {
    settingsPanel.classList.remove('open');
    void refreshStoragePanel();
  }
});

storageCloseBtn.addEventListener('click', () => {
  storagePanel.classList.remove('open');
  storageBtn.setAttribute('aria-expanded', 'false');
});

async function refreshStoragePanel(): Promise<void> {
  const [usage, sessions, settings] = await Promise.all([
    getStorageUsage(),
    listSessions(),
    getSettings(),
  ]);

  const maxBytes = settings.maxStorageMb * 1024 * 1024;
  const usedMb = (usage.trackedBytes / (1024 * 1024)).toFixed(1);
  const maxMbDisplay = settings.maxStorageMb;
  storageUsageLabel.textContent = `${usedMb} MB used of ${maxMbDisplay} MB`;
  storageBar.max = 100;
  storageBar.value = maxBytes > 0 ? Math.min(100, (usage.trackedBytes / maxBytes) * 100) : 0;

  // Render session list.
  sessionList.innerHTML = '';
  for (const session of sessions) {
    const li = buildSessionItem(session);
    sessionList.appendChild(li);
  }

  if (sessions.length === 0) {
    const empty = document.createElement('li');
    empty.style.cssText = 'font-size:12px;color:var(--c-text-muted);text-align:center;padding:16px 0;';
    empty.textContent = 'No recordings yet.';
    sessionList.appendChild(empty);
  }

  void checkStorageWarning();
}

function buildSessionItem(session: SessionMeta): HTMLLIElement {
  const li = document.createElement('li');
  li.className = 'session-item';

  const info = document.createElement('div');
  info.className = 'session-info';

  const date = document.createElement('div');
  date.className = 'session-date';
  date.textContent = formatSessionDate(session.createdAt);

  const meta = document.createElement('div');
  meta.className = 'session-meta';
  const sizeMb = (session.bytes / (1024 * 1024)).toFixed(2);
  meta.textContent = `${session.stepCount} step${session.stepCount !== 1 ? 's' : ''} · ${sizeMb} MB`;

  info.appendChild(date);
  info.appendChild(meta);
  li.appendChild(info);

  if (session.id === currentSessionId) {
    const badge = document.createElement('span');
    badge.className = 'session-current-badge';
    badge.textContent = 'current';
    li.appendChild(badge);
  }

  const delBtn = document.createElement('button');
  delBtn.className = 'session-delete-btn';
  delBtn.type = 'button';
  delBtn.setAttribute('aria-label', `Delete recording from ${formatSessionDate(session.createdAt)}`);
  delBtn.setAttribute('title', 'Delete this recording');
  // Add trash icon
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', '#i-trash');
  svg.appendChild(use);
  delBtn.appendChild(svg);

  if (session.id === currentSessionId) {
    delBtn.disabled = true;
  } else {
    delBtn.addEventListener('click', () => {
      void deleteSession(session.id).then(() => refreshStoragePanel());
    });
  }
  li.appendChild(delBtn);

  return li;
}

function formatSessionDate(ts: number): string {
  return new Date(ts).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

deleteAllOldBtn.addEventListener('click', () => {
  void (async () => {
    const sessions = await listSessions();
    const toDelete = sessions.filter((s) => s.id !== currentSessionId);
    await Promise.all(toDelete.map((s) => deleteSession(s.id)));
    await refreshStoragePanel();
    showToast(`Deleted ${toDelete.length} old recording${toDelete.length !== 1 ? 's' : ''}.`, 'success');
  })();
});

setMaxSessions.addEventListener('change', () => {
  const v = parseInt(setMaxSessions.value, 10);
  if (Number.isFinite(v)) void setSettings({ maxStoredSessions: v });
});
setMaxMb.addEventListener('change', () => {
  const v = parseInt(setMaxMb.value, 10);
  if (Number.isFinite(v)) void setSettings({ maxStorageMb: v });
});

// ─── Bootstrap ────────────────────────────────────────────────────────────────

async function bootstrap(): Promise<void> {
  renderSettings(await getSettings());

  try {
    const result = await chrome.storage.session.get('recordingSession');
    const state = result['recordingSession'] as
      | { isRecording?: boolean; sessionId?: string | null }
      | undefined;
    isRecording = state?.isRecording ?? false;
    currentSessionId = state?.sessionId ?? null;
  } catch {
    isRecording = false;
    currentSessionId = null;
  }
  updateUI(isRecording);
  stepList.setSession(currentSessionId);
  updateFooterButtonState();
  void checkStorageWarning();
  console.log('[Panel] ready — isRecording:', isRecording, '| session:', currentSessionId);
}

void bootstrap();
