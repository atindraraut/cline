/**
 * Side panel step list renderer.
 *
 * Task 8: Renders steps from IndexedDB; IntersectionObserver lazy thumbnails;
 *         blob-URL cache + revoke on re-render; stale badges; ARIA.
 * Task 9: Inline title edit, reset-to-generated, delete+undo,
 *         drag-and-drop reorder, keyboard move-up/down, re-capture button.
 */

import type { Step } from '../background/store.js';
import {
  annotate,
  getCachedBlobUrl,
  setCachedBlobUrl,
  DEFAULT_ANNOTATION,
} from './annotate.js';
import { svgIcon } from './icons.js';

// ─── Types ────────────────────────────────────────────────────────────────────

export type StepClickHandler = (step: Step) => void;
export type StepTitleChangeHandler = (id: string, title: string) => void;
export type StepDeleteHandler = (id: string) => void;
export type StepMoveHandler = (id: string, direction: 'up' | 'down') => void;
export type StepReorderHandler = (orderedIds: string[]) => void;
export type StepRecaptureHandler = (id: string) => void;

export interface StepListOptions {
  container: HTMLElement;
  loadSteps: (sessionId: string) => Promise<Step[]>;
  loadBlob: (imageKey: string) => Promise<Blob | undefined>;
  onStepClick?: StepClickHandler;
  onTitleChange?: StepTitleChangeHandler;
  onTitleReset?: (id: string) => void;
  onDescriptionChange?: (id: string, description: string) => void;
  onDelete?: StepDeleteHandler;
  onUndo?: () => void;
  onMove?: StepMoveHandler;
  onReorder?: StepReorderHandler;
  onRecapture?: StepRecaptureHandler;
}

// ─── Blob-URL tracking ────────────────────────────────────────────────────────

const activeBlobUrls = new Set<string>();

function trackBlobUrl(url: string): string {
  activeBlobUrls.add(url);
  return url;
}

function revokeOldBlobUrls(keep: Set<string>): void {
  for (const url of activeBlobUrls) {
    if (!keep.has(url)) {
      URL.revokeObjectURL(url);
      activeBlobUrls.delete(url);
    }
  }
}

// ─── StepList class ───────────────────────────────────────────────────────────

export class StepList {
  private container: HTMLElement;
  private opts: StepListOptions;
  private observer: IntersectionObserver | null = null;
  private sessionId: string | null = null;
  private lastFocusedStepId: string | null = null;

  // Drag-and-drop state.
  private dragSrcId: string | null = null;

  constructor(options: StepListOptions) {
    this.container = options.container;
    this.opts = options;
    this.setupObserver();
  }

  setSession(sessionId: string | null): void {
    this.sessionId = sessionId;
    void this.render();
  }

  refresh(): void {
    void this.render();
  }

  // ─── Rendering ─────────────────────────────────────────────────────────────

  private async render(): Promise<void> {
    const sessionId = this.sessionId;
    if (!sessionId) { this.renderEmpty(); return; }

    const steps = await this.opts.loadSteps(sessionId);
    if (steps.length === 0) { this.renderEmpty(); return; }

    // Preserve focus target.
    const focusedEl = document.activeElement;
    if (focusedEl instanceof HTMLElement) {
      const li = focusedEl.closest('[data-step-id]') as HTMLElement | null;
      if (li) this.lastFocusedStepId = li.dataset['stepId'] ?? null;
    }

    const newBlobUrls = new Set<string>();
    const list = this.buildList(steps, newBlobUrls);

    this.container.innerHTML = '';
    this.container.appendChild(list);

    revokeOldBlobUrls(newBlobUrls);

    if (this.lastFocusedStepId) {
      const el = this.container.querySelector<HTMLElement>(
        `[data-step-id="${this.lastFocusedStepId}"]`,
      );
      el?.focus();
    }

    this.observeThumbnails(list);
  }

  private renderEmpty(): void {
    this.container.innerHTML = `
      <div class="empty-state">
        <strong>Your first path starts here</strong>
        <p>Click through the work once. Craftline turns it into a clear path your team can follow.</p>
      </div>
      <section class="home-tips" aria-labelledby="homeTipsTitle">
        <div class="home-tips-heading">
          <span>Quick guide</span>
          <h2 id="homeTipsTitle">Make every path clearer</h2>
        </div>
        <ol class="home-tip-list">
          <li>
            <span class="home-tip-index" aria-hidden="true">1</span>
            <div><strong>Record naturally</strong><span>Click and type as usual. Enable scroll, shortcuts, or hover only when useful.</span></div>
          </li>
          <li>
            <span class="home-tip-index" aria-hidden="true">2</span>
            <div><strong>Frame the action</strong><span>Choose Focused element for clean steps or Full viewport for more context.</span></div>
          </li>
          <li>
            <span class="home-tip-index" aria-hidden="true">3</span>
            <div><strong>Refine each step</strong><span>Edit titles and descriptions, reorder, re-capture, delete, or undo.</span></div>
          </li>
          <li>
            <span class="home-tip-index" aria-hidden="true">4</span>
            <div><strong>Share anywhere</strong><span>Export HTML, Markdown, PDF, or Word—or copy directly into your docs.</span></div>
          </li>
        </ol>
        <p class="home-tips-note"><strong>Private by default.</strong> Recordings stay local. Redaction, site blocking, and session controls are built in.</p>
      </section>`;
  }

  private buildList(steps: Step[], newBlobUrls: Set<string>): HTMLOListElement {
    const ol = document.createElement('ol');
    ol.setAttribute('role', 'list');
    ol.className = 'step-list';
    for (const step of steps) {
      ol.appendChild(this.buildStepItem(step, steps.length, newBlobUrls));
    }
    return ol;
  }

  private buildStepItem(
    step: Step,
    total: number,
    newBlobUrls: Set<string>,
  ): HTMLLIElement {
    const li = document.createElement('li');
    li.className = 'step-item';
    li.setAttribute('data-step-id', step.id);
    li.setAttribute('tabindex', '0');
    li.setAttribute('draggable', 'true');
    li.setAttribute('aria-label', `Step ${step.order + 1} of ${total}: ${step.title}`);

    // ── Badge ──────────────────────────────────────────────────────────────
    const badge = document.createElement('span');
    badge.className = 'step-badge';
    badge.setAttribute('aria-hidden', 'true');
    badge.textContent = String(step.order + 1);

    // ── Stale badge ────────────────────────────────────────────────────────
    if (step.stale) li.appendChild(this.buildStaleTag());

    // ── Thumbnail ──────────────────────────────────────────────────────────
    const img = document.createElement('img');
    img.className = 'step-thumbnail';
    img.alt = `Screenshot for step ${step.order + 1}: ${step.title}`;
    img.setAttribute('loading', 'lazy');

    const cacheKey = `${step.imageKey}::${JSON.stringify(step.annotation)}`;
    const cachedUrl = getCachedBlobUrl(cacheKey);
    if (cachedUrl) {
      img.src = cachedUrl;
      newBlobUrls.add(cachedUrl);
    } else if (step.imageKey) {
      img.setAttribute('data-image-key', step.imageKey);
      img.setAttribute('data-cache-key', cacheKey);
      img.setAttribute('data-annotation', JSON.stringify(step.annotation));
      img.setAttribute('data-bounds', JSON.stringify(step.bounds));
      img.setAttribute('data-viewport', JSON.stringify(step.viewport));
      img.setAttribute('data-dpr', String(step.dpr));
    } else {
      img.setAttribute('aria-hidden', 'true');
      img.style.display = 'none';
    }

    // ── Inline title edit ──────────────────────────────────────────────────
    const titleInput = document.createElement('input');
    titleInput.className = 'step-title-input';
    titleInput.type = 'text';
    titleInput.value = step.title;
    titleInput.setAttribute('aria-label', `Title for step ${step.order + 1}`);
    titleInput.placeholder = 'Click to rename…';
    titleInput.addEventListener('change', () => {
      this.opts.onTitleChange?.(step.id, titleInput.value.trim() || step.generatedTitle);
    });
    titleInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { titleInput.blur(); e.preventDefault(); }
      if (e.key === 'Escape') {
        titleInput.value = step.title;
        titleInput.blur();
        e.preventDefault();
      }
      // Stop step-item keydown from handling Enter/Space while editing.
      e.stopPropagation();
    });

    // Description textarea.
    const descInput = document.createElement('textarea');
    descInput.className = 'step-desc-input';
    descInput.placeholder = 'Add a description (optional)…';
    descInput.value = step.description ?? '';
    descInput.setAttribute('aria-label', `Description for step ${step.order + 1}`);
    descInput.setAttribute('rows', '2');
    descInput.addEventListener('change', () => {
      this.opts.onDescriptionChange?.(step.id, descInput.value.trim());
    });
    descInput.addEventListener('keydown', (e) => {
      e.stopPropagation(); // prevent step-item keydown handler
    });

    // Reset-to-generated button.
    const resetBtn = document.createElement('button');
    resetBtn.className = 'step-btn step-btn-reset';
    resetBtn.type = 'button';
    resetBtn.setAttribute('aria-label', `Reset title for step ${step.order + 1} to auto-generated`);
    resetBtn.dataset['tooltip'] = 'Reset title to auto-generated';
    resetBtn.title = 'Reset to auto-generated title';
    resetBtn.appendChild(svgIcon('reset'));
    resetBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.opts.onTitleReset?.(step.id);
    });

    // ── URL ────────────────────────────────────────────────────────────────
    const urlEl = document.createElement('p');
    urlEl.className = 'step-url';
    urlEl.textContent = truncateUrl(step.url);
    urlEl.title = step.url;
    urlEl.setAttribute('aria-hidden', 'true');

    // ── Action toolbar ─────────────────────────────────────────────────────
    const toolbar = document.createElement('div');
    toolbar.className = 'step-toolbar';
    toolbar.setAttribute('role', 'toolbar');
    toolbar.setAttribute('aria-label', `Actions for step ${step.order + 1}`);

    // Move up.
    const upBtn = document.createElement('button');
    upBtn.className = 'step-btn';
    upBtn.type = 'button';
    upBtn.appendChild(svgIcon('arrow-up'));
    upBtn.setAttribute('aria-label', `Move step ${step.order + 1} up`);
    upBtn.dataset['tooltip'] = 'Move step up';
    upBtn.disabled = step.order === 0;
    upBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.opts.onMove?.(step.id, 'up');
    });

    // Move down.
    const downBtn = document.createElement('button');
    downBtn.className = 'step-btn';
    downBtn.type = 'button';
    downBtn.appendChild(svgIcon('arrow-down'));
    downBtn.setAttribute('aria-label', `Move step ${step.order + 1} down`);
    downBtn.dataset['tooltip'] = 'Move step down';
    downBtn.disabled = step.order === total - 1;
    downBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.opts.onMove?.(step.id, 'down');
    });

    // Re-capture.
    const recaptureBtn = document.createElement('button');
    recaptureBtn.className = 'step-btn';
    recaptureBtn.type = 'button';
    recaptureBtn.appendChild(svgIcon('camera'));
    recaptureBtn.setAttribute('aria-label', `Re-capture screenshot for step ${step.order + 1}`);
    recaptureBtn.dataset['tooltip'] = 'Re-capture screenshot';
    recaptureBtn.title = 'Re-capture screenshot';
    recaptureBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.opts.onRecapture?.(step.id);
    });

    // Delete.
    const delBtn = document.createElement('button');
    delBtn.className = 'step-btn step-btn-delete';
    delBtn.type = 'button';
    delBtn.appendChild(svgIcon('trash'));
    delBtn.setAttribute('aria-label', `Delete step ${step.order + 1}`);
    delBtn.dataset['tooltip'] = 'Delete step (Ctrl+Z to undo)';
    delBtn.title = 'Delete step (Ctrl+Z to undo)';
    delBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.opts.onDelete?.(step.id);
    });

    toolbar.appendChild(upBtn);
    toolbar.appendChild(downBtn);
    toolbar.appendChild(recaptureBtn);
    toolbar.appendChild(resetBtn);
    toolbar.appendChild(delBtn);

    // ── Content area ───────────────────────────────────────────────────────
    const content = document.createElement('div');
    content.className = 'step-content';
    content.appendChild(titleInput);
    content.appendChild(descInput);
    content.appendChild(urlEl);
    content.appendChild(toolbar);

    // ── Assemble ───────────────────────────────────────────────────────────
    li.appendChild(badge);
    li.appendChild(img);
    li.appendChild(content);

    // ── Click / keyboard on the item itself ────────────────────────────────
    if (this.opts.onStepClick) {
      const handler = this.opts.onStepClick;
      li.addEventListener('click', (e) => {
        // Only fire if click wasn't on a child interactive element.
        if ((e.target as HTMLElement).closest('button,input')) return;
        handler(step);
      });
    }
    li.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        if ((e.target as HTMLElement).closest('button,input')) return;
        e.preventDefault();
        this.opts.onStepClick?.(step);
      }
    });

    // ── Drag-and-drop ──────────────────────────────────────────────────────
    this.wireDrag(li, step);

    return li;
  }

  private buildStaleTag(): HTMLSpanElement {
    const tag = document.createElement('span');
    tag.className = 'step-stale-badge';
    tag.textContent = 'Stale';
    tag.setAttribute('aria-label', 'Screenshot may not match the described action');
    tag.title = 'Screenshot captured with a delay — may not show exact state';
    return tag;
  }

  // ─── Drag-and-drop ─────────────────────────────────────────────────────────

  private wireDrag(li: HTMLLIElement, step: Step): void {
    li.addEventListener('dragstart', (e) => {
      this.dragSrcId = step.id;
      li.classList.add('dragging');
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', step.id);
      }
    });

    li.addEventListener('dragend', () => {
      this.dragSrcId = null;
      li.classList.remove('dragging');
      // Remove all over-classes.
      this.container.querySelectorAll('.drag-over').forEach((el) =>
        el.classList.remove('drag-over'),
      );
    });

    li.addEventListener('dragover', (e) => {
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
      if (this.dragSrcId && this.dragSrcId !== step.id) {
        li.classList.add('drag-over');
      }
    });

    li.addEventListener('dragleave', () => {
      li.classList.remove('drag-over');
    });

    li.addEventListener('drop', (e) => {
      e.preventDefault();
      li.classList.remove('drag-over');

      const srcId = this.dragSrcId;
      if (!srcId || srcId === step.id) return;

      // Build new order by swapping srcId to drop target's position.
      const items = Array.from(
        this.container.querySelectorAll<HTMLElement>('[data-step-id]'),
      );
      const orderedIds = items.map((el) => el.dataset['stepId']!);
      const fromIdx = orderedIds.indexOf(srcId);
      const toIdx = orderedIds.indexOf(step.id);
      if (fromIdx === -1 || toIdx === -1) return;

      orderedIds.splice(fromIdx, 1);
      orderedIds.splice(toIdx, 0, srcId);

      this.opts.onReorder?.(orderedIds);
    });
  }

  // ─── IntersectionObserver ───────────────────────────────────────────────────

  private setupObserver(): void {
    if (typeof IntersectionObserver === 'undefined') return;
    this.observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const img = entry.target as HTMLImageElement;
          this.observer?.unobserve(img);
          void this.loadThumbnail(img);
        }
      },
      { rootMargin: '200px' },
    );
  }

  private observeThumbnails(root: HTMLElement): void {
    if (!this.observer) return;
    root.querySelectorAll<HTMLImageElement>('img[data-image-key]').forEach((img) => {
      this.observer!.observe(img);
    });
  }

  private async loadThumbnail(img: HTMLImageElement): Promise<void> {
    const imageKey = img.getAttribute('data-image-key');
    const cacheKey = img.getAttribute('data-cache-key');
    if (!imageKey || !cacheKey) return;

    const cached = getCachedBlobUrl(cacheKey);
    if (cached) { img.src = cached; trackBlobUrl(cached); return; }

    try {
      const rawBlob = await this.opts.loadBlob(imageKey);
      if (!rawBlob) return;

      const boundsRaw = img.getAttribute('data-bounds');
      const viewportRaw = img.getAttribute('data-viewport');
      const dpr = parseFloat(img.getAttribute('data-dpr') ?? '1');
      const annotationRaw = img.getAttribute('data-annotation');
      if (!boundsRaw || !viewportRaw || !annotationRaw) return;

      const result = await annotate({
        source: rawBlob,
        bounds: JSON.parse(boundsRaw),
        viewport: JSON.parse(viewportRaw),
        dpr,
        annotation: JSON.parse(annotationRaw) ?? DEFAULT_ANNOTATION,
      });

      const url = URL.createObjectURL(result.blob);
      setCachedBlobUrl(cacheKey, url);
      trackBlobUrl(url);
      img.src = url;
    } catch (err) {
      console.warn('[StepList] thumbnail load failed:', err);
    }
  }
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function truncateUrl(url: string, maxLen = 50): string {
  try {
    const u = new URL(url);
    const d = u.hostname + u.pathname;
    return d.length > maxLen ? d.slice(0, maxLen) + '…' : d;
  } catch {
    return url.slice(0, maxLen);
  }
}
