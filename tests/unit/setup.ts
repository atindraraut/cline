/**
 * Global test setup — installs a fake `chrome` namespace on globalThis.
 *
 * Only the surfaces used in this codebase are mocked. Add new surfaces
 * as the relevant feature tasks land.
 */

import { vi } from 'vitest';
import { createFakeChrome } from './fake-chrome.js';

// Install before any test file imports extension source.
(globalThis as Record<string, unknown>)['chrome'] = createFakeChrome();
