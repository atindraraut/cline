/**
 * Persistence layer for the Action Recorder.
 *
 * All step data is stored in IndexedDB:
 *  - Object store "steps":    step metadata (everything except the raw image blob)
 *  - Object store "blobs":    raw image blobs keyed by step.imageKey
 *  - Object store "sessions": session index for pruning/usage UI (DB v2)
 *
 * After every mutation, a `stepsRevision` integer in chrome.storage.local is
 * incremented by exactly 1. The side panel subscribes to storage.onChanged so
 * it re-renders without polling.
 *
 * KEY INVARIANT: every logical write that touches steps/blobs ALSO updates the
 * sessions store in THE SAME idbWrite transaction. A separate transaction
 * desyncs on SW termination.
 */

import type { Bounds } from '../messages.js';
import type { AnnotationConfig } from '../panel/annotate.js';

// ─── Step type ────────────────────────────────────────────────────────────────

export type InteractionType =
  | 'click'
  | 'input'
  | 'navigate'
  | 'scroll'
  | 'key'
  | 'hover';

export interface Step {
  /** Stable UUID for this step. */
  id: string;
  /** Session this step belongs to. */
  sessionId: string;
  /** 0-based display order (dense, no gaps). */
  order: number;
  type: InteractionType;
  /** User-edited title (starts equal to generatedTitle). */
  title: string;
  /** Auto-generated title kept for "reset to generated" feature. */
  generatedTitle: string;
  /** Page URL when the interaction occurred. */
  url: string;
  /** Frame chain from the top frame to the frame that fired the event. */
  frameChain: number[];
  /** Element bounds in CSS pixels, top-level viewport coordinates. */
  bounds: Bounds;
  /** Top-level viewport size at capture time. */
  viewport: { width: number; height: number };
  /** window.devicePixelRatio at capture time. */
  dpr: number;
  /** Capture scale derived from the bitmap: bitmap.width / viewport.width. */
  captureScale: number;
  /** IndexedDB key for the raw image blob in the "blobs" object store. */
  imageKey: string;
  /** MIME type of the stored image blob. Defaults to 'image/png' for legacy records. */
  mimeType?: 'image/png' | 'image/webp';
  /** Annotation configuration for this step. */
  annotation: AnnotationConfig;
  /** True when the screenshot was deferred past STALE_THRESHOLD_MS. */
  stale: boolean;
  /** True when the step's input value was redacted (password, cc, etc.). */
  redacted: boolean;
  /** Unix timestamp (ms) when the step was created. */
  createdAt: number;
  /** Optional user-written description for this step. */
  description?: string;
}

// ─── Session index type ───────────────────────────────────────────────────────

export interface SessionMeta {
  id: string;
  createdAt: number;   // ms timestamp
  updatedAt: number;
  stepCount: number;
  bytes: number;
  firstUrl: string;
}

// ─── DB constants ─────────────────────────────────────────────────────────────

const DB_NAME = 'action-recorder';
const DB_VERSION = 2;
const STORE_STEPS = 'steps';
const STORE_BLOBS = 'blobs';
const STORE_SESSIONS = 'sessions';
const REVISION_KEY = 'stepsRevision';

// ─── IDB injection point (for testing) ───────────────────────────────────────

/** Allows tests to inject a fake IDB factory (e.g. fake-indexeddb). */
let _idbFactory: IDBFactory | null = null;

function getIdbFactory(): IDBFactory {
  return _idbFactory ?? (typeof indexedDB !== 'undefined' ? indexedDB : (() => { throw new Error('[store] No IDBFactory — call setIdbFactory() first (in tests) or run in a browser context'); })());
}

export function setIdbFactory(factory: IDBFactory): void {
  _idbFactory = factory;
}

// ─── Database open ────────────────────────────────────────────────────────────

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const req = getIdbFactory().open(DB_NAME, DB_VERSION);

    req.onupgradeneeded = (event) => {
      const db = (event.target as IDBOpenDBRequest).result;
      const oldVersion = event.oldVersion;
      const tx = (event.target as IDBOpenDBRequest).transaction!;

      // Always create steps/blobs if coming from a fresh install (v0→v2).
      if (oldVersion < 1) {
        if (!db.objectStoreNames.contains(STORE_STEPS)) {
          const stepStore = db.createObjectStore(STORE_STEPS, { keyPath: 'id' });
          stepStore.createIndex('sessionId', 'sessionId', { unique: false });
          stepStore.createIndex('order', 'order', { unique: false });
        }
        if (!db.objectStoreNames.contains(STORE_BLOBS)) {
          db.createObjectStore(STORE_BLOBS);
        }
      }

      // v1→v2: add the sessions store and backfill from existing data.
      if (oldVersion < 2) {
        if (!db.objectStoreNames.contains(STORE_SESSIONS)) {
          const sessionStore = db.createObjectStore(STORE_SESSIONS, { keyPath: 'id' });
          sessionStore.createIndex('updatedAt', 'updatedAt', { unique: false });
        }

        // Backfill from existing steps — only if upgrading (not fresh install).
        if (oldVersion === 1) {
          backfillSessionsFromUpgrade(tx);
        }
      }
    };

    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

  return dbPromise;
}

/**
 * Build SessionMeta records from existing steps/blobs data during v1→v2 upgrade.
 * All reads/writes happen inside the provided versionchange transaction.
 */
function backfillSessionsFromUpgrade(tx: IDBTransaction): void {
  const stepStore = tx.objectStore(STORE_STEPS);
  const blobStore = tx.objectStore(STORE_BLOBS);
  const sessionStore = tx.objectStore(STORE_SESSIONS);

  // Collect step metadata per session via a cursor.
  const sessionMap = new Map<string, {
    stepCount: number;
    imageKeys: string[];
    firstUrl: string;
    createdAt: number;
    updatedAt: number;
  }>();

  const stepCursorReq = stepStore.openCursor();
  stepCursorReq.onsuccess = () => {
    const cursor = stepCursorReq.result as IDBCursorWithValue | null;
    if (cursor) {
      const step = cursor.value as Step;
      const sid = step.sessionId;
      if (!sessionMap.has(sid)) {
        sessionMap.set(sid, {
          stepCount: 0,
          imageKeys: [],
          firstUrl: step.url,
          createdAt: step.createdAt,
          updatedAt: step.createdAt,
        });
      }
      const meta = sessionMap.get(sid)!;
      meta.stepCount += 1;
      if (step.imageKey) meta.imageKeys.push(step.imageKey);
      if (step.createdAt < meta.createdAt) {
        meta.createdAt = step.createdAt;
        meta.firstUrl = step.url;
      }
      if (step.createdAt > meta.updatedAt) meta.updatedAt = step.createdAt;
      cursor.continue();
    } else {
      // Steps cursor exhausted — now sum blob sizes.
      sumBlobsAndWrite(blobStore, sessionStore, sessionMap);
    }
  };
}

function sumBlobsAndWrite(
  blobStore: IDBObjectStore,
  sessionStore: IDBObjectStore,
  sessionMap: Map<string, {
    stepCount: number;
    imageKeys: string[];
    firstUrl: string;
    createdAt: number;
    updatedAt: number;
  }>,
): void {
  if (sessionMap.size === 0) return;

  // Build a flat list of all imageKeys across all sessions, remembering which
  // session each key belongs to.
  const keyToSession = new Map<string, string>();
  for (const [sid, meta] of sessionMap) {
    for (const key of meta.imageKeys) {
      keyToSession.set(key, sid);
    }
  }

  // Track total bytes per session.
  const sessionBytes = new Map<string, number>();
  for (const sid of sessionMap.keys()) sessionBytes.set(sid, 0);

  const keys = [...keyToSession.keys()];
  let remaining = keys.length;

  if (remaining === 0) {
    // No blobs — write sessions with bytes=0.
    writeBackfilledSessions(sessionStore, sessionMap, sessionBytes);
    return;
  }

  for (const key of keys) {
    const getReq = blobStore.get(key);
    getReq.onsuccess = () => {
      const blob = getReq.result as Blob | undefined;
      if (blob) {
        const sid = keyToSession.get(key)!;
        sessionBytes.set(sid, (sessionBytes.get(sid) ?? 0) + blob.size);
      }
      remaining -= 1;
      if (remaining === 0) {
        writeBackfilledSessions(sessionStore, sessionMap, sessionBytes);
      }
    };
    getReq.onerror = () => {
      remaining -= 1;
      if (remaining === 0) {
        writeBackfilledSessions(sessionStore, sessionMap, sessionBytes);
      }
    };
  }
}

function writeBackfilledSessions(
  sessionStore: IDBObjectStore,
  sessionMap: Map<string, {
    stepCount: number;
    imageKeys: string[];
    firstUrl: string;
    createdAt: number;
    updatedAt: number;
  }>,
  sessionBytes: Map<string, number>,
): void {
  for (const [sid, meta] of sessionMap) {
    const record: SessionMeta = {
      id: sid,
      createdAt: meta.createdAt,
      updatedAt: meta.updatedAt,
      stepCount: meta.stepCount,
      bytes: sessionBytes.get(sid) ?? 0,
      firstUrl: meta.firstUrl,
    };
    sessionStore.put(record);
  }
}

/** Reset the db singleton — only called by tests between cases. */
export function resetDbForTesting(): void {
  dbPromise = null;
}

// ─── Revision bump ────────────────────────────────────────────────────────────

async function bumpRevision(): Promise<void> {
  const result = await chrome.storage.local.get(REVISION_KEY);
  const current = (result[REVISION_KEY] as number | undefined) ?? 0;
  await chrome.storage.local.set({ [REVISION_KEY]: current + 1 });
}

// ─── Session index helpers ────────────────────────────────────────────────────

/**
 * Read a SessionMeta from the sessions store within an existing transaction.
 * Returns null if not found.
 */
function readSessionMeta(
  sessionStore: IDBObjectStore,
  sessionId: string,
): Promise<SessionMeta | null> {
  return new Promise((resolve, reject) => {
    const req = sessionStore.get(sessionId);
    req.onsuccess = () => resolve((req.result as SessionMeta | undefined) ?? null);
    req.onerror = () => reject(req.error);
  });
}

// ─── CRUD ─────────────────────────────────────────────────────────────────────

/**
 * Append a new step and store its raw image blob.
 * Assigns the next available `order` value within the session.
 * Also upserts the session index in the SAME transaction.
 */
export async function appendStep(
  step: Omit<Step, 'order'>,
  rawBlob: Blob,
): Promise<Step> {
  const db = await openDb();

  // Read current max order for this session.
  const existing = await listSteps(step.sessionId);
  const maxOrder = existing.reduce((m, s) => Math.max(m, s.order), -1);
  const newStep: Step = { ...step, order: maxOrder + 1 };

  // Read current session meta (may not exist yet).
  const existingMeta = await new Promise<SessionMeta | null>((resolve, reject) => {
    const tx = db.transaction(STORE_SESSIONS, 'readonly');
    const req = tx.objectStore(STORE_SESSIONS).get(step.sessionId);
    req.onsuccess = () => resolve((req.result as SessionMeta | undefined) ?? null);
    req.onerror = () => reject(req.error);
  });

  const blobSize = rawBlob.size;
  const now = Date.now();
  const updatedMeta: SessionMeta = existingMeta
    ? {
        ...existingMeta,
        stepCount: existingMeta.stepCount + 1,
        bytes: existingMeta.bytes + blobSize,
        updatedAt: now,
      }
    : {
        id: step.sessionId,
        createdAt: now,
        updatedAt: now,
        stepCount: 1,
        bytes: blobSize,
        firstUrl: step.url,
      };

  // Metadata, blob, and session index commit together atomically.
  await idbWrite(db, [STORE_STEPS, STORE_BLOBS, STORE_SESSIONS], (stores) => {
    stores[STORE_STEPS]!.put(newStep);
    if (step.imageKey) stores[STORE_BLOBS]!.put(rawBlob, step.imageKey);
    stores[STORE_SESSIONS]!.put(updatedMeta);
  });
  await bumpRevision();

  return newStep;
}

/** Read all steps for a session, sorted by `order`. */
export async function listSteps(sessionId: string): Promise<Step[]> {
  const db = await openDb();
  return new Promise<Step[]>((resolve, reject) => {
    const tx = db.transaction(STORE_STEPS, 'readonly');
    const index = tx.objectStore(STORE_STEPS).index('sessionId');
    const req = index.getAll(sessionId);
    req.onsuccess = () => {
      const steps = (req.result as Step[]).sort((a, b) => a.order - b.order);
      resolve(steps);
    };
    req.onerror = () => reject(req.error);
  });
}

/** Read a single step by id. */
export async function getStep(id: string): Promise<Step | undefined> {
  const db = await openDb();
  return idbGet<Step>(db, STORE_STEPS, id);
}

/** Read the raw image blob for a step. */
export async function getBlob(imageKey: string): Promise<Blob | undefined> {
  const db = await openDb();
  return idbGet<Blob>(db, STORE_BLOBS, imageKey);
}

/** Update mutable fields of a step. */
export async function updateStep(
  id: string,
  patch: Partial<
    Pick<
      Step,
      'title' | 'generatedTitle' | 'annotation' | 'bounds' | 'redacted' | 'stale' | 'description'
    >
  >,
): Promise<Step> {
  const db = await openDb();
  const existing = await idbGet<Step>(db, STORE_STEPS, id);
  if (!existing) throw new Error(`[store] Step not found: ${id}`);

  const updated: Step = { ...existing, ...patch };
  await idbPut(db, STORE_STEPS, updated);
  await bumpRevision();
  return updated;
}

/** Delete a step and its blob, then re-pack ordering — atomically. Also updates session index. */
export async function deleteStep(id: string): Promise<void> {
  const db = await openDb();
  const existing = await idbGet<Step>(db, STORE_STEPS, id);
  if (!existing) return; // idempotent

  // Compute the full resulting ordering BEFORE writing anything.
  const remaining = (await listSteps(existing.sessionId)).filter(
    (s) => s.id !== id,
  );

  // Read existing session meta.
  const existingMeta = await new Promise<SessionMeta | null>((resolve, reject) => {
    const tx = db.transaction(STORE_SESSIONS, 'readonly');
    const req = tx.objectStore(STORE_SESSIONS).get(existing.sessionId);
    req.onsuccess = () => resolve((req.result as SessionMeta | undefined) ?? null);
    req.onerror = () => reject(req.error);
  });

  // Get the blob size to subtract from byte count.
  let blobSize = 0;
  if (existing.imageKey) {
    const blob = await idbGet<Blob>(db, STORE_BLOBS, existing.imageKey);
    blobSize = blob?.size ?? 0;
  }

  const now = Date.now();
  const updatedMeta: SessionMeta | null = existingMeta
    ? {
        ...existingMeta,
        stepCount: Math.max(0, existingMeta.stepCount - 1),
        bytes: Math.max(0, existingMeta.bytes - blobSize),
        updatedAt: now,
      }
    : null;

  await idbWrite(db, [STORE_STEPS, STORE_BLOBS, STORE_SESSIONS], (stores) => {
    const steps = stores[STORE_STEPS]!;
    const blobs = stores[STORE_BLOBS]!;

    steps.delete(id);
    if (existing.imageKey) blobs.delete(existing.imageKey);

    // Dense re-numbering in the same transaction.
    remaining.forEach((s, i) => steps.put({ ...s, order: i }));

    // Update session index if it exists.
    if (updatedMeta) stores[STORE_SESSIONS]!.put(updatedMeta);
  });

  await bumpRevision();
}

/**
 * Reorder steps within a session by providing a new ordered list of step IDs.
 * The array must contain exactly the same IDs as the current steps for the
 * session — no additions or removals.
 */
export async function reorderSteps(
  sessionId: string,
  orderedIds: string[],
): Promise<Step[]> {
  const db = await openDb();
  const existing = await listSteps(sessionId);

  if (existing.length !== orderedIds.length) {
    throw new Error(
      `[store] reorderSteps: id count mismatch (got ${orderedIds.length}, expected ${existing.length})`,
    );
  }
  const existingIds = new Set(existing.map((s) => s.id));
  for (const id of orderedIds) {
    if (!existingIds.has(id)) {
      throw new Error(`[store] reorderSteps: unknown step id "${id}"`);
    }
  }

  // Build the complete target ordering, then commit it in ONE transaction so
  // no intermediate state exists where two steps share an `order`.
  const updated: Step[] = orderedIds.map((id, i) => ({
    ...existing.find((s) => s.id === id)!,
    order: i,
  }));

  await writeOrdering(db, updated);
  await bumpRevision();
  return updated;
}

/**
 * Replace a step's raw screenshot blob (used by re-capture).
 * Also refreshes captureScale so the highlight stays aligned.
 * Updates session byte count in the SAME transaction.
 */
export async function replaceStepImage(
  id: string,
  rawBlob: Blob,
  mimeType?: 'image/png' | 'image/webp',
): Promise<Step> {
  const db = await openDb();
  const existing = await idbGet<Step>(db, STORE_STEPS, id);
  if (!existing) throw new Error(`[store] Step not found: ${id}`);

  // A step captured on a restricted page has no imageKey — allocate one now.
  const imageKey = existing.imageKey || crypto.randomUUID();

  let captureScale = existing.captureScale;
  try {
    const bitmap = await createImageBitmap(rawBlob);
    if (existing.viewport.width > 0) {
      captureScale = bitmap.width / existing.viewport.width;
    }
    bitmap.close();
  } catch {
    // Keep the previous scale if the new blob can't be decoded.
  }

  // Get old blob size to compute delta.
  let oldBlobSize = 0;
  if (existing.imageKey) {
    const oldBlob = await idbGet<Blob>(db, STORE_BLOBS, existing.imageKey);
    oldBlobSize = oldBlob?.size ?? 0;
  }

  const updatedStep: Step = {
    ...existing,
    imageKey,
    captureScale,
    stale: false,
    ...(mimeType !== undefined ? { mimeType } : {}),
  };

  // Read current session meta for byte accounting.
  const existingMeta = await new Promise<SessionMeta | null>((resolve, reject) => {
    const tx = db.transaction(STORE_SESSIONS, 'readonly');
    const req = tx.objectStore(STORE_SESSIONS).get(existing.sessionId);
    req.onsuccess = () => resolve((req.result as SessionMeta | undefined) ?? null);
    req.onerror = () => reject(req.error);
  });

  const now = Date.now();
  const updatedMeta: SessionMeta | null = existingMeta
    ? {
        ...existingMeta,
        bytes: Math.max(0, existingMeta.bytes - oldBlobSize + rawBlob.size),
        updatedAt: now,
      }
    : null;

  await idbWrite(db, [STORE_STEPS, STORE_BLOBS, STORE_SESSIONS], (stores) => {
    stores[STORE_BLOBS]!.put(rawBlob, imageKey);
    stores[STORE_STEPS]!.put(updatedStep);
    if (updatedMeta) stores[STORE_SESSIONS]!.put(updatedMeta);
  });
  await bumpRevision();
  return updatedStep;
}

/**
 * Re-insert a previously deleted step (undo).
 *
 * The step is placed back at its original `order`, shifting later steps down,
 * and the whole session is repacked so ordering stays dense.
 * Also updates session index in the SAME transaction.
 */
export async function restoreStep(step: Step, rawBlob: Blob): Promise<Step[]> {
  const db = await openDb();

  const current = await listSteps(step.sessionId);
  const insertAt = Math.max(0, Math.min(step.order, current.length));

  // Build the complete target sequence up front: splice the restored step back
  // in at its original index. Numbering is applied once, from this array, so
  // there is never a moment where two steps claim the same `order`.
  const target: Step[] = [...current];
  target.splice(insertAt, 0, step);

  // Read existing session meta for byte accounting.
  const existingMeta = await new Promise<SessionMeta | null>((resolve, reject) => {
    const tx = db.transaction(STORE_SESSIONS, 'readonly');
    const req = tx.objectStore(STORE_SESSIONS).get(step.sessionId);
    req.onsuccess = () => resolve((req.result as SessionMeta | undefined) ?? null);
    req.onerror = () => reject(req.error);
  });

  const now = Date.now();
  const updatedMeta: SessionMeta | null = existingMeta
    ? {
        ...existingMeta,
        stepCount: existingMeta.stepCount + 1,
        bytes: existingMeta.bytes + rawBlob.size,
        updatedAt: now,
      }
    : null;

  await idbWrite(db, [STORE_STEPS, STORE_BLOBS, STORE_SESSIONS], (stores) => {
    const steps = stores[STORE_STEPS]!;
    const blobs = stores[STORE_BLOBS]!;

    if (step.imageKey) blobs.put(rawBlob, step.imageKey);
    target.forEach((s, i) => steps.put({ ...s, order: i }));
    if (updatedMeta) stores[STORE_SESSIONS]!.put(updatedMeta);
  });

  await bumpRevision();
  return listSteps(step.sessionId);
}

/** Delete all steps and blobs for a session — atomically. Also removes session record. */
export async function clearSession(sessionId: string): Promise<void> {
  const db = await openDb();
  const steps = await listSteps(sessionId);
  if (steps.length === 0) {
    // Still remove the session record if it exists, then bump.
    await idbWrite(db, [STORE_STEPS, STORE_BLOBS, STORE_SESSIONS], (stores) => {
      stores[STORE_SESSIONS]!.delete(sessionId);
    });
    await bumpRevision();
    return;
  }

  await idbWrite(db, [STORE_STEPS, STORE_BLOBS, STORE_SESSIONS], (stores) => {
    const stepStore = stores[STORE_STEPS]!;
    const blobStore = stores[STORE_BLOBS]!;
    for (const step of steps) {
      stepStore.delete(step.id);
      if (step.imageKey) blobStore.delete(step.imageKey);
    }
    stores[STORE_SESSIONS]!.delete(sessionId);
  });

  await bumpRevision();
}

// ─── Session index API ────────────────────────────────────────────────────────

/** List all sessions, newest-first by updatedAt. */
export async function listSessions(): Promise<SessionMeta[]> {
  const db = await openDb();
  return new Promise<SessionMeta[]>((resolve, reject) => {
    const tx = db.transaction(STORE_SESSIONS, 'readonly');
    const req = tx.objectStore(STORE_SESSIONS).getAll();
    req.onsuccess = () => {
      const sessions = (req.result as SessionMeta[]).sort(
        (a, b) => b.updatedAt - a.updatedAt,
      );
      resolve(sessions);
    };
    req.onerror = () => reject(req.error);
  });
}

/**
 * Delete a session and all its steps/blobs.
 */
export async function deleteSession(id: string): Promise<void> {
  const db = await openDb();
  const steps = await listSteps(id);

  await idbWrite(db, [STORE_STEPS, STORE_BLOBS, STORE_SESSIONS], (stores) => {
    const stepStore = stores[STORE_STEPS]!;
    const blobStore = stores[STORE_BLOBS]!;
    for (const step of steps) {
      stepStore.delete(step.id);
      if (step.imageKey) blobStore.delete(step.imageKey);
    }
    stores[STORE_SESSIONS]!.delete(id);
  });

  await bumpRevision();
}

/**
 * Prune sessions to stay within count and byte limits.
 * The protectSessionId (current recording) is never deleted.
 * Returns array of deleted session ids.
 */
export async function pruneSessions(opts: {
  keepSessions: number;
  maxBytes: number;
  protectSessionId: string | null;
}): Promise<string[]> {
  const { keepSessions, maxBytes, protectSessionId } = opts;
  const sessions = await listSessions(); // newest-first

  // Separate protected session from candidates.
  const candidates = sessions.filter((s) => s.id !== protectSessionId);

  const toDelete: SessionMeta[] = [];

  // Enforce count limit: keep at most `keepSessions` from the candidates list.
  // candidates is already newest-first, so we drop from the end.
  while (candidates.length - toDelete.length > keepSessions) {
    const oldest = candidates[candidates.length - 1 - toDelete.length];
    if (oldest) toDelete.push(oldest);
    else break;
  }

  // Enforce byte limit.
  let totalBytes = sessions.reduce((sum, s) => sum + s.bytes, 0);
  if (totalBytes > maxBytes) {
    // Work oldest-first through sessions not already scheduled for deletion.
    const notYetDeleted = candidates.filter((s) => !toDelete.includes(s));
    // Sort oldest-first for pruning.
    notYetDeleted.sort((a, b) => a.updatedAt - b.updatedAt);
    for (const session of notYetDeleted) {
      if (totalBytes <= maxBytes) break;
      toDelete.push(session);
      totalBytes -= session.bytes;
    }
  }

  // Delete the chosen sessions.
  for (const session of toDelete) {
    await deleteSession(session.id);
  }

  return toDelete.map((s) => s.id);
}

/** Get storage usage statistics. */
export async function getStorageUsage(): Promise<{
  estimatedBytes: number;
  trackedBytes: number;
  sessionCount: number;
}> {
  const sessions = await listSessions();
  const trackedBytes = sessions.reduce((sum, s) => sum + s.bytes, 0);

  let estimatedBytes = 0;
  if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
    try {
      const estimate = await navigator.storage.estimate();
      estimatedBytes = estimate.usage ?? 0;
    } catch {
      estimatedBytes = trackedBytes;
    }
  } else {
    estimatedBytes = trackedBytes;
  }

  return {
    estimatedBytes,
    trackedBytes,
    sessionCount: sessions.length,
  };
}

// ─── IDB helpers ─────────────────────────────────────────────────────────────

/**
 * Run a set of writes inside ONE readwrite transaction and resolve only when
 * the transaction has fully COMMITTED (tx.oncomplete), not merely when the
 * individual requests succeeded.
 *
 * This matters: a request's onsuccess fires before the transaction commits, so
 * code that awaits request-success and then opens a fresh readonly transaction
 * can read stale data. Splitting a logically-atomic multi-record update across
 * many transactions produced duplicate `order` values in real IndexedDB
 * (fake-indexeddb masked it by being more permissive).
 *
 * The rule for this module: one transaction per LOGICAL operation.
 */
function idbWrite(
  db: IDBDatabase,
  storeNames: string | string[],
  work: (stores: Record<string, IDBObjectStore>) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const names = Array.isArray(storeNames) ? storeNames : [storeNames];
    const tx = db.transaction(names, 'readwrite');

    const stores: Record<string, IDBObjectStore> = {};
    for (const n of names) stores[n] = tx.objectStore(n);

    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('[store] transaction aborted'));

    try {
      work(stores);
    } catch (err) {
      try { tx.abort(); } catch { /* already aborting */ }
      reject(err);
    }
  });
}

function idbPut(
  db: IDBDatabase,
  storeName: string,
  value: unknown,
  key?: IDBValidKey,
): Promise<void> {
  return idbWrite(db, storeName, (stores) => {
    const store = stores[storeName]!;
    if (key !== undefined) store.put(value, key);
    else store.put(value);
  });
}

function idbGet<T>(
  db: IDBDatabase,
  storeName: string,
  key: IDBValidKey,
): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).get(key);
    req.onsuccess = () => resolve(req.result as T | undefined);
    req.onerror = () => reject(req.error);
  });
}

// idbDelete is unused externally but kept for internal use if needed.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
function _idbDelete(
  db: IDBDatabase,
  storeName: string,
  key: IDBValidKey,
): Promise<void> {
  return idbWrite(db, storeName, (stores) => {
    stores[storeName]!.delete(key);
  });
}

/**
 * Write an explicit, already-computed ordering in a single committed
 * transaction. Callers compute the full desired sequence first, so there is no
 * intermediate state in which two steps share an `order`.
 */
function writeOrdering(db: IDBDatabase, ordered: Step[]): Promise<void> {
  return idbWrite(db, STORE_STEPS, (stores) => {
    const store = stores[STORE_STEPS]!;
    ordered.forEach((step, i) => {
      store.put({ ...step, order: i });
    });
  });
}
