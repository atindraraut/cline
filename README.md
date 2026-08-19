<p align="center">
  <img src="./icons/craftline-mark.svg" width="96" height="96" alt="Craftline logo" />
</p>

<h1 align="center">Craftline</h1>

<p align="center">
  <strong>Turn browser work into clear, editable visual guides.</strong><br />
  Record a workflow once. Refine the steps. Share it in the format your team already uses.
</p>

<p align="center">
  <img alt="Community preview" src="https://img.shields.io/badge/status-community_preview-C6F653?style=flat-square&labelColor=12201E" />
  <img alt="Chrome Manifest V3" src="https://img.shields.io/badge/Chrome-Manifest_V3-405CFF?style=flat-square&logo=googlechrome&logoColor=white" />
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-5.7-3178C6?style=flat-square&logo=typescript&logoColor=white" />
  <img alt="Local-first" src="https://img.shields.io/badge/data-local--first-C6F653?style=flat-square&labelColor=12201E" />
  <img alt="Vitest and Playwright" src="https://img.shields.io/badge/tested_with-Vitest_+_Playwright-6E9F18?style=flat-square" />
</p>

<p align="center">
  <a href="#install-locally">Install locally</a> ·
  <a href="#feature-tour">Features</a> ·
  <a href="#privacy-model">Privacy</a> ·
  <a href="#development">Development</a> ·
  <a href="#current-status">Project status</a>
</p>

> [!IMPORTANT]
> Craftline is currently a **community preview installed from source**. It is not yet published in the Chrome Web Store. The extension is functional today; the remaining Store work is tracked under [Current status](#current-status).

## Why Craftline?

Important workflows often live in one person's memory. Traditional documentation asks that person to stop working, reconstruct every action, take screenshots, annotate them, and maintain several output formats.

Craftline captures the path while the work is happening:

1. Start recording from Chrome's side panel.
2. Complete the workflow normally.
3. Review the automatically generated steps and screenshots.
4. Edit, reorder, describe, or re-capture anything that needs refinement.
5. Export a standalone guide or copy it directly into your documentation tool.

Everything in the current preview is processed on your device—no account, backend, or cloud workspace is required.

## At a glance

| | Capability | What it gives you |
| --- | --- | --- |
| **Capture** | Clicks, fields, controls, navigation, and optional intent signals | A chronological path generated from real work |
| **Explain** | Accessible element names, source URLs, descriptions, and highlighted screenshots | Steps that are understandable without replaying the workflow |
| **Focus** | Full-viewport or target-focused framing | Page context when you need it; cleaner close-ups when you do not |
| **Refine** | Edit, reset, reorder, delete, undo, and re-capture | A guide you can polish before sharing |
| **Share** | HTML, Markdown ZIP, PDF, Word, and rich clipboard output | Documentation that fits your team's existing tools |
| **Protect** | Sensitive-value handling, site blocking, local retention controls | Practical privacy controls before and after recording |

## Install locally

### Prerequisites

- **Chrome or Chromium with Side Panel support** (Chrome 114 or newer recommended)
- **Node.js:** 20.19+, 22.12+, or 24+
- **npm**, included with Node.js
- macOS, Linux, or Windows

### 1. Clone and build

```bash
git clone https://github.com/atindraraut/cline.git
cd cline
npm ci
npm run build
```

The production extension is generated in `dist/`. That folder is intentionally excluded from Git; always build it locally.

### 2. Load Craftline in Chrome

1. Open `chrome://extensions` in Chrome.
2. Enable **Developer mode** in the top-right corner.
3. Click **Load unpacked**.
4. Select the repository's **`dist/` folder**—not the repository root or `src/`.
5. Optionally pin Craftline from Chrome's extensions menu.
6. Click the Craftline toolbar icon to open the side panel.

Chrome will show a broad “read and change data” warning because the recorder must run on sites where you choose to document a workflow. Every requested permission is explained in [Permissions](#permissions).

### Update your local installation

After pulling changes or editing source:

```bash
npm ci          # only needed when dependencies changed
npm run build
```

Then:

1. Return to `chrome://extensions`.
2. Click **Reload** on the Craftline extension card.
3. Refresh any website tabs you plan to record.
4. Close and reopen the side panel if it was already open.

You do **not** need to select `dist/` again. Reloading the extension stops an active recording. Settings and recording data remain stored locally, although old sessions cannot yet be reopened for editing.

For continuous rebuilding while developing:

```bash
npm run dev
```

This watches source files and rebuilds `dist/`; Chrome still requires the manual **Reload** step.

## Your first path

1. Open the site or local fixture you want to document.
2. Open Craftline from the toolbar.
3. Review **Settings** if you want focused screenshots, a different image quality, or optional scroll/shortcut/hover steps.
4. Click **Start recording**.
5. Complete the browser workflow normally.
6. Watch steps appear in the side panel with titles, URLs, and annotated screenshots.
7. Click **Stop recording**.
8. Edit titles and descriptions, reorder steps, remove noise, or re-capture screenshots.
9. Choose **Export / Share** and select an output format.

The empty homepage includes a compact feature guide, so first-time users can discover recording, framing, editing, privacy, storage, and sharing without opening Settings.

> [!NOTE]
> Recording state is extension-wide. If you switch to another injectable tab while recording, interactions there can join the same path. Chrome internal pages such as `chrome://`, the Chrome Web Store, DevTools, and other restricted pages cannot be recorded.

## Feature tour

### Workflow capture

#### Always available

- **Clicks and pointer actions** — capture starts at `pointerdown` so Craftline requests the screenshot as early as possible without blocking the page.
- **Keyboard activation** — pressing `Enter` on a focused interactive control is recorded as an action.
- **Text fields** — typing is coalesced into one step per field instead of one step per keypress.
- **Selects and toggles** — dropdown choices, checkboxes, and radio buttons produce meaningful state-based wording without duplicate click steps.
- **Navigation** — full-page loads and top-frame single-page application route changes become navigation steps, with nearby click-triggered navigation deduplicated.
- **Accessible descriptions** — labels prefer ARIA names, form labels, alt/title text, placeholders, visible text, roles, and semantic fallbacks.
- **Nested and cross-origin frames** — target coordinates are translated into the top-level viewport so highlights stay aligned across iframe boundaries.
- **Open-tab backfill** — starting a recording injects the packaged content script into eligible tabs that were already open.

#### Optional signals, off by default

| Setting | Behavior |
| --- | --- |
| **Scroll gestures** | Creates one step after a meaningful scroll settles; tiny movements are ignored |
| **Keyboard shortcuts** | Captures Ctrl/Cmd/Alt combinations plus Escape, function keys, Page Up/Down, Home, and End—not ordinary typing |
| **Reveal-on-hover** | Records deliberate hovers only when the pointer dwells and the page visibly changes |
| **Hover dwell** | Tunes how long the pointer must rest before a reveal can become a step |

### Screenshots and framing

- **Route Lime annotation** highlights the element associated with each action.
- **Full viewport** is the default and preserves surrounding page context.
- **Focused element** crops the rendered thumbnail/export around the interacted control with useful padding and a practical minimum context area.
- **Safe fallback** keeps navigation, scroll, delayed, missing-target, or unusable-target captures at full viewport.
- **Non-destructive framing** retains the original full screenshot locally and applies the crop when rendering thumbnails or exports.
- **Three quality levels:**
  - **Lossless PNG** — sharpest output and largest storage footprint.
  - **Balanced WebP** — recommended default for clear text with smaller files.
  - **Compact WebP** — smallest files with slightly softer fine detail.
- **Capture queue and stale warnings** serialize screenshots around Chrome's rate limits, retry temporary quota failures, and label captures that waited too long.
- **DPR and zoom handling** derives coordinate scaling from the actual screenshot bitmap rather than assuming device pixel ratio is exact.

### Review and editing

Every recorded step can include:

- An automatically generated title
- A manually edited title
- A reset-to-generated-title action
- A user-written description
- The source URL
- An annotated screenshot or a text-only fallback
- A stale/redacted status where applicable

Editing controls include:

- Drag-and-drop reordering
- Accessible move-up and move-down buttons
- Delete with single-level **Undo**
- `Ctrl+Z` / `Cmd+Z` undo shortcut
- Re-capture from the currently active tab
- Clear the current recording

### Homepage guidance

Before the first step is recorded, Craftline presents a concise guide to:

1. Record naturally and enable optional signals only when useful.
2. Choose focused or full-viewport framing.
3. Refine titles, descriptions, order, screenshots, and unwanted steps.
4. Export or copy the finished path.
5. Find local privacy, blocking, and session controls.

The guidance disappears once steps exist and returns when the current recording is cleared.

### Export and sharing

All output is generated locally from the same ordered steps and annotated images.

| Format | Result | Good for |
| --- | --- | --- |
| **HTML** | One standalone file with embedded CSS and base64 images | Sharing a portable guide that opens in any browser |
| **Markdown + ZIP** | `guide.md` plus relative `images/step-N.png` files | GitHub, documentation repositories, and wikis |
| **PDF** | Self-contained A4 document with titles, screenshots, URLs, footer, and page numbers | Review, printing, and fixed-layout sharing |
| **Word (.docx)** | Editable document with Craftline metadata, text, links, images, and statuses | Teams that maintain documentation in Microsoft Word |
| **Clipboard** | Rich HTML with inline images plus readable plain text | Pasting into standards-based rich-text editors and documentation tools |

> [!WARNING]
> Download formats currently pass through a **five-second local demo countdown** implemented by `StubAdProvider`. It is not a real advertisement, does not contact an ad network, and should not be represented as production monetization. Clipboard copy is ungated. The gate will be removed or replaced with a reviewed, policy-compliant approach before Store publication.

### Storage and retention

- Recordings and raw screenshots are stored in extension-owned **IndexedDB**.
- Settings, the site blocklist, quality/framing choices, and render revision signals use `chrome.storage.local`.
- Active recording state uses `chrome.storage.session`.
- Default retention is **10 sessions** and an application budget of **500 MB**.
- Retention can be tuned from 1–100 sessions and 50–5000 MB.
- Craftline warns when tracked usage reaches 85% of the configured budget.
- Oldest unprotected sessions are pruned when limits are exceeded.
- The Storage panel shows usage and session metadata and can delete individual old sessions or all old sessions.

## Privacy model

Craftline is designed around local processing. The active preview has:

- No Craftline account
- No analytics SDK
- No cloud sync
- No backend API
- No production ad network
- No remote execution of extension code

### What Craftline stores

A step can contain its title, description, source URL, interaction type, target bounds, viewport metadata, timestamps, status flags, annotation configuration, and a raw screenshot blob. Generated exports leave extension storage only when you download them or copy them to the system clipboard.

### Controls available to users

- **Sensitive-field value handling** — Craftline does not read DOM values from password fields or fields identified as payment, OTP, secret, token, PIN, SSN, tax-ID, or similar sensitive inputs.
- **Never record any typed value** — applies the no-read behavior to every text-entry field.
- **Never record these sites** — blocks an exact host and its subdomains before interaction and screenshot capture.
- **Block current site** — adds the active host without manually typing it.
- **Recording indicators** — the toolbar badge and optional in-page banner show when capture is active.
- **Local deletion and retention** — clear the current path, delete old sessions, or automatically prune by count/size limits.

> [!CAUTION]
> Value redaction and screenshot redaction are different things. Craftline avoids reading sensitive DOM values, but a visible screenshot can still contain account details, messages, prefilled fields, or previously entered information. Focused framing also retains the original full viewport locally. Block highly sensitive sites, review every step, and inspect exports before sharing them.

Ordinary non-sensitive values may appear in generated step titles. Exports can include screenshots, source URLs, edited descriptions, and those titles. Deleting a Craftline session cannot delete a file already downloaded or content already pasted elsewhere.

## Permissions

Craftline requests only capabilities used by the current extension, but workflow recording necessarily requires broad site access.

| Permission | Why it is needed |
| --- | --- |
| **`<all_urls>`** | Runs the recorder on ordinary sites and their frames so users can document workflows across the web; also supports visible-tab capture on those pages |
| **`activeTab`** | Provides temporary current-tab authority associated with toolbar use and capture |
| **`scripting`** | Injects the packaged recorder into eligible tabs that were already open when recording began |
| **`tabs`** | Finds the active tab, reads URL/title/viewport metadata, broadcasts recording state, and targets captures |
| **`webNavigation`** | Observes top-frame SPA history changes that an isolated content script cannot reliably detect |
| **`storage`** | Persists settings, revision notifications, preview entitlement, and ephemeral session state locally |
| **`unlimitedStorage`** | Prevents screenshot-heavy IndexedDB sessions from failing at Chrome's ordinary extension quota; Craftline still enforces its own configured budget |
| **`sidePanel`** | Hosts the Craftline interface in Chrome's side panel |
| **`clipboardWrite`** | Supports the legacy copy fallback when rich async clipboard writing is unavailable or denied |

Craftline does not request `identity`, `history`, `downloads`, account, or analytics-specific permissions. Downloads use a temporary local object URL and a normal `<a download>` action.

## Development

### Install developer dependencies

```bash
npm ci
```

Install Playwright's Chromium binary once per machine or CI cache:

```bash
npx playwright install chromium
```

On Linux CI environments that also need system dependencies:

```bash
npx playwright install --with-deps chromium
```

### Commands

| Command | Purpose |
| --- | --- |
| `npm run build` | Create the production MV3 extension in `dist/` |
| `npm run dev` | Rebuild on source changes; Chrome still needs a manual extension reload |
| `npm run typecheck` | Run TypeScript without emitting files |
| `npm test` | Run the Vitest unit suite once |
| `npm run test:watch` | Run Vitest interactively in watch mode |
| `npm run test:e2e` | Build and run Playwright against a packaged extension in full Chromium |
| `npm run test:all` | Run typecheck, unit tests, build, and E2E tests |
| `npm run generate:icons` | Regenerate 16/32/48/128px PNGs from `icons/craftline-mark.svg` |

The repository currently contains 24 Vitest test files and 12 Playwright E2E spec files covering recording, inputs, privacy, navigation, frames, capture limits, storage, editing, annotations, exports, icons, and the preview gate.

### Local fixture playground

Playwright starts both fixture origins automatically. For manual testing, run these in separate terminals:

```bash
npx http-server tests/fixtures/site -p 5599 -s --cors
```

```bash
npx http-server tests/fixtures/cross-origin -p 5600 -s --cors
```

Open <http://localhost:5599/>. The fixture includes labelled and icon-only buttons, nested text, text/password inputs, toggles, navigation, SPA changes, optional-event surfaces, and same-/cross-origin iframe scenarios.

### Architecture

```text
Web pages
  └─ src/content/index.ts (document_start, all frames)
       ├─ describe.ts          accessible action wording + sensitivity rules
       ├─ input-tracker.ts     one-step-per-field input lifecycle
       ├─ optional-events.ts   opt-in scroll, shortcut, and hover intent
       ├─ frame-offset.ts      nested/cross-origin coordinate translation
       └─ indicator.ts         isolated recording banner
                │ typed messages + storage signals
                ▼
MV3 service worker
  └─ src/background/index.ts
       ├─ session.ts           start/stop state and broadcasts
       ├─ capture-queue.ts     visible-tab capture, throttle, retries, quality
       ├─ nav-recorder.ts      full-load/SPA debounce and deduplication
       └─ store.ts             IndexedDB steps, blobs, sessions, and pruning
                │ IndexedDB + chrome.storage notifications
                ▼
Chrome side panel
  └─ src/panel/main.ts
       ├─ step-list.ts         render, edit, reorder, delete, undo, re-capture
       ├─ annotate.ts          lazy crop, coordinate transform, and highlight
       ├─ ad-provider.ts       local preview gate + inactive provider scaffold
       └─ export/              HTML, Markdown ZIP, PDF, DOCX, clipboard

Shared contracts: src/messages.ts
Shared normalized settings: src/settings.ts
Manifest/build entry: src/manifest.config.ts → Vite + CRXJS → dist/
```

### Repository layout

```text
icons/              canonical Craftline mark and generated PNG sizes
scripts/            icon generation
src/
  background/       MV3 service worker, capture queue, sessions, storage
  content/          injected interaction recorder and frame coordination
  panel/            side-panel UI, annotations, editing, and exports
  manifest.config.ts
  messages.ts
  settings.ts
store-assets/       Store listing copy, screenshot briefs, and release gates
tests/
  unit/             Vitest, fake Chrome APIs, fake IndexedDB, canvas checks
  e2e/              Playwright packaged-extension scenarios
  fixtures/         synthetic sites on two local origins
```

### Engineering guidelines

- Do not hand-edit `dist/`; rebuild it with Vite.
- Do not hard-code built content-script filenames; CRXJS hashes them, so the service worker reads them from the runtime manifest.
- Keep cross-context communication typed through `src/messages.ts`.
- Keep each logical IndexedDB mutation in one transaction.
- Preserve local-first behavior and fail closed around privacy blocklists.
- Derive screenshot coordinates from actual bitmap dimensions, not DPR alone.
- Add permissions only when an implemented user-facing feature requires them.

## Current status

### Working today

- Craftline identity, icon system, responsive side-panel UI, and homepage guidance
- Start/stop lifecycle with toolbar and optional page indicators
- Click, field, select/toggle, navigation, and opt-in scroll/keyboard/hover capture
- Nested and cross-origin iframe coordinate translation
- Full-viewport and focused-element framing
- PNG/WebP quality controls and local screenshot retention
- Titles, descriptions, reset, drag/drop, accessible reordering, delete/undo, re-capture
- HTML, Markdown ZIP, PDF, Word, and rich clipboard outputs
- Storage usage, automatic pruning, blocklists, and typed-value privacy controls
- Unit and packaged-extension E2E coverage
- Draft Chrome Web Store listing copy and screenshot briefs

### Preview limitations

- The extension is not yet available in the Chrome Web Store.
- Download exports use a local five-second demo gate, not a real advertisement.
- Old sessions can be listed and deleted, but cannot yet be reopened for editing.
- Re-capture uses the currently active tab while retaining the step's original target geometry; use it only when the expected page/control is active.
- Guide titles are derived from the first step's hostname and are not separately editable.
- Highlight color/shape and screenshot redaction regions are not user-editable.
- Clipboard output does not currently include user-written descriptions.
- Focused framing changes rendered output but does not reduce raw local screenshot storage.
- Chrome/Chromium is the only supported browser today.
- No public privacy-policy page, production monetization provider, signed Store package, or final Store artwork has been published yet.

### Before Chrome Web Store publication

The release checklist includes:

- Publish and review a privacy policy matching the implemented data behavior.
- Complete Chrome Web Store privacy, Limited Use, and permission declarations.
- Remove or replace the local demo export gate with a reviewed approach.
- Produce final fixture-only listing screenshots and promotional artwork.
- Complete publisher setup, name/mark review, packaged-build QA, and Store submission.

See [`store-assets/listing.md`](store-assets/listing.md) for the current listing draft and asset checklist.

## Contributing

Thoughtful issues and pull requests are welcome during the preview.

1. Search existing [issues](https://github.com/atindraraut/cline/issues) before opening a new one.
2. For substantial product or privacy changes, open an issue first so the approach can be discussed.
3. Create a focused branch from `master`.
4. Keep changes scoped and do not include generated `dist/` output.
5. Run the full validation command before requesting review:

   ```bash
   npm run test:all
   ```

6. Explain user-visible behavior, permission changes, privacy implications, and manual verification in the pull request.

High-value contribution areas include accessibility, export fidelity, privacy UX, session reopening, browser compatibility, documentation, and Store-readiness tooling.

## License

A project license has not been selected yet. The repository is available for community inspection and local testing, but no general reuse or redistribution rights are granted until a license is added.

---

<p align="center">
  <strong>Craftline</strong><br />
  Turn team expertise into a clear path.
</p>
