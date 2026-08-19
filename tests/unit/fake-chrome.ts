/**
 * Fake chrome namespace for unit tests.
 *
 * Uses vi.fn() so individual tests can assert calls and override return values.
 * Each call to createFakeChrome() returns a fresh instance — tests that mutate
 * chrome state should call this in beforeEach.
 */

import { vi } from 'vitest';

// ─── Storage ─────────────────────────────────────────────────────────────────

function makeFakeStorageArea() {
  const store: Record<string, unknown> = {};
  const listeners: Array<
    (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>) => void
  > = [];

  return {
    get: vi.fn(
      (
        keys: string | string[] | Record<string, unknown> | null,
      ): Promise<Record<string, unknown>> => {
        if (keys === null) return Promise.resolve({ ...store });
        const keyList =
          typeof keys === 'string'
            ? [keys]
            : Array.isArray(keys)
              ? keys
              : Object.keys(keys);
        const result: Record<string, unknown> = {};
        for (const k of keyList) {
          if (k in store) result[k] = store[k];
          else if (
            typeof keys === 'object' &&
            !Array.isArray(keys) &&
            k in keys
          ) {
            result[k] = (keys as Record<string, unknown>)[k];
          }
        }
        return Promise.resolve(result);
      },
    ),

    set: vi.fn((items: Record<string, unknown>): Promise<void> => {
      const changes: Record<string, { oldValue?: unknown; newValue: unknown }> =
        {};
      for (const [k, v] of Object.entries(items)) {
        changes[k] = { oldValue: store[k], newValue: v };
        store[k] = v;
      }
      listeners.forEach((l) => l(changes));
      return Promise.resolve();
    }),

    remove: vi.fn((keys: string | string[]): Promise<void> => {
      const keyList = typeof keys === 'string' ? [keys] : keys;
      const changes: Record<string, { oldValue: unknown; newValue: undefined }> =
        {};
      for (const k of keyList) {
        if (k in store) {
          changes[k] = { oldValue: store[k], newValue: undefined };
          delete store[k];
        }
      }
      listeners.forEach((l) => l(changes));
      return Promise.resolve();
    }),

    clear: vi.fn((): Promise<void> => {
      const changes: Record<
        string,
        { oldValue: unknown; newValue: undefined }
      > = {};
      for (const k of Object.keys(store)) {
        changes[k] = { oldValue: store[k], newValue: undefined };
        delete store[k];
      }
      listeners.forEach((l) => l(changes));
      return Promise.resolve();
    }),

    setAccessLevel: vi.fn((): Promise<void> => Promise.resolve()),

    onChanged: {
      addListener: vi.fn(
        (
          cb: (
            changes: Record<
              string,
              { oldValue?: unknown; newValue?: unknown }
            >,
          ) => void,
        ) => {
          listeners.push(cb);
        },
      ),
      removeListener: vi.fn(
        (
          cb: (
            changes: Record<
              string,
              { oldValue?: unknown; newValue?: unknown }
            >,
          ) => void,
        ) => {
          const idx = listeners.indexOf(cb);
          if (idx !== -1) listeners.splice(idx, 1);
        },
      ),
    },

    // Expose internal store for test assertions.
    _store: store,
  };
}

// ─── sidePanel ───────────────────────────────────────────────────────────────

function makeFakeSidePanel() {
  return {
    setPanelBehavior: vi.fn((): Promise<void> => Promise.resolve()),
    setOptions: vi.fn((): Promise<void> => Promise.resolve()),
    getOptions: vi.fn(
      (): Promise<{ path?: string; enabled?: boolean }> =>
        Promise.resolve({ path: 'src/panel/index.html', enabled: true }),
    ),
    open: vi.fn((): Promise<void> => Promise.resolve()),
  };
}

// ─── runtime ─────────────────────────────────────────────────────────────────

function makeFakeRuntime() {
  const messageListeners: Array<
    (
      message: unknown,
      sender: chrome.runtime.MessageSender,
      sendResponse: (response?: unknown) => void,
    ) => boolean | undefined | void
  > = [];

  return {
    onMessage: {
      addListener: vi.fn(
        (
          cb: (
            message: unknown,
            sender: chrome.runtime.MessageSender,
            sendResponse: (response?: unknown) => void,
          ) => boolean | undefined | void,
        ) => {
          messageListeners.push(cb);
        },
      ),
      removeListener: vi.fn(),
    },

    sendMessage: vi.fn((): Promise<unknown> => Promise.resolve()),

    onInstalled: {
      addListener: vi.fn(),
    },

    /**
     * Returns a manifest whose content_scripts[].js uses a *hashed bundle*
     * path, mirroring what the bundler emits. This is deliberate: the SW must
     * read the path from here rather than hard-coding a source path.
     */
    getManifest: vi.fn(() => ({
      manifest_version: 3 as const,
      name: 'Action Recorder',
      version: '1.0.0',
      content_scripts: [
        {
          matches: ['<all_urls>'],
          js: ['assets/index.ts-loader-abc123.js'],
          all_frames: true,
          run_at: 'document_start' as const,
        },
      ],
    })),

    getURL: vi.fn((path: string) => `chrome-extension://fake-id/${path}`),

    lastError: undefined as chrome.runtime.LastError | undefined,

    // Helper for tests: simulate an incoming message.
    _simulateMessage(
      message: unknown,
      sender: Partial<chrome.runtime.MessageSender> = {},
    ) {
      messageListeners.forEach((l) => {
        l(
          message,
          { tab: undefined, frameId: 0, ...sender } as chrome.runtime.MessageSender,
          () => {},
        );
      });
    },
  };
}

// ─── tabs ─────────────────────────────────────────────────────────────────────

function makeFakeTabs() {
  return {
    captureVisibleTab: vi.fn(
      (): Promise<string> => Promise.resolve('data:image/png;base64,abc123'),
    ),
    onUpdated: {
      addListener: vi.fn(),
      removeListener: vi.fn(),
    },
    onRemoved: {
      addListener: vi.fn(),
      removeListener: vi.fn(),
    },
    onActivated: {
      addListener: vi.fn(),
      removeListener: vi.fn(),
    },
    query: vi.fn((): Promise<chrome.tabs.Tab[]> => Promise.resolve([])),
    get: vi.fn(
      (tabId: number): Promise<chrome.tabs.Tab> =>
        Promise.resolve({
          id: tabId,
          windowId: 1,
          width: 1280,
          height: 800,
          url: 'https://example.com',
          title: 'Example',
        } as chrome.tabs.Tab),
    ),
    sendMessage: vi.fn((): Promise<unknown> => Promise.resolve()),
    TAB_ID_NONE: -1,
  };
}

// ─── webNavigation ────────────────────────────────────────────────────────────

function makeFakeWebNavigation() {
  return {
    onHistoryStateUpdated: {
      addListener: vi.fn(),
      removeListener: vi.fn(),
    },
    onCommitted: {
      addListener: vi.fn(),
      removeListener: vi.fn(),
    },
    onCompleted: {
      addListener: vi.fn(),
      removeListener: vi.fn(),
    },
  };
}

// ─── action (badge) ───────────────────────────────────────────────────────────

function makeFakeAction() {
  return {
    setBadgeText: vi.fn((): Promise<void> => Promise.resolve()),
    setBadgeBackgroundColor: vi.fn((): Promise<void> => Promise.resolve()),
    setTitle: vi.fn((): Promise<void> => Promise.resolve()),
  };
}

// ─── scripting ───────────────────────────────────────────────────────────────

function makeFakeScripting() {
  return {
    executeScript: vi.fn((): Promise<chrome.scripting.InjectionResult[]> =>
      Promise.resolve([]),
    ),
  };
}

// ─── Assemble ─────────────────────────────────────────────────────────────────

export function createFakeChrome() {
  const local = makeFakeStorageArea();
  const session = makeFakeStorageArea();

  return {
    storage: {
      local,
      session,
      onChanged: {
        addListener: vi.fn(),
        removeListener: vi.fn(),
      },
    },
    sidePanel: makeFakeSidePanel(),
    runtime: makeFakeRuntime(),
    tabs: makeFakeTabs(),
    scripting: makeFakeScripting(),
    webNavigation: makeFakeWebNavigation(),
    action: makeFakeAction(),
  };
}

export type FakeChrome = ReturnType<typeof createFakeChrome>;
