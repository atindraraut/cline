import { defineManifest } from '@crxjs/vite-plugin';
import packageJson from '../package.json';

export default defineManifest({
  manifest_version: 3,
  name: 'Craftline',
  version: packageJson.version,
  description: 'Capture browser work as clear, editable visual paths.',

  permissions: [
    'activeTab',
    'scripting',
    'storage',
    'sidePanel',
    'unlimitedStorage',
    'tabs',
    // Needed for onHistoryStateUpdated — the only reliable way to observe SPA
    // route changes. A content script cannot intercept the page's
    // history.pushState from an isolated world.
    'webNavigation',
    // Needed by the legacy document.execCommand('copy') fallback used when the
    // async clipboard API is unavailable or rejects (e.g. transient focus loss).
    'clipboardWrite',
  ],

  host_permissions: ['<all_urls>'],

  background: {
    service_worker: 'src/background/index.ts',
    type: 'module',
  },

  content_scripts: [
    // CRXJS's ContentScript type doesn't include match_origin_as_fallback yet,
    // but Chrome MV3 supports it. Cast to any to pass it through.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    {
      matches: ['<all_urls>'],
      js: ['src/content/index.ts'],
      all_frames: true,
      match_origin_as_fallback: true,
      run_at: 'document_start',
    } as any,
  ],

  side_panel: {
    default_path: 'src/panel/index.html',
  },

  action: {
    default_title: 'Open Craftline',
    default_icon: {
      '16': 'icons/icon16.png',
      '32': 'icons/icon32.png',
      '48': 'icons/icon48.png',
      '128': 'icons/icon128.png',
    },
  },

  icons: {
    '16': 'icons/icon16.png',
    '32': 'icons/icon32.png',
    '48': 'icons/icon48.png',
    '128': 'icons/icon128.png',
  },

  // NOTE: no web_accessible_resources declared on purpose.
  // The side panel is loaded by Chrome as an extension page, never injected
  // into a web page, so exposing src/panel/* to <all_urls> would widen the
  // attack surface for zero benefit. CRXJS adds its own content-script loader
  // entry automatically when it needs one.
});
