# Craftline

**Capture browser work as clear, editable visual paths.**

Craftline is a local-first Chrome extension (Manifest V3) that records browser
work, captures an annotated screenshot for each step, and turns the result into
an editable guide. Craftline stores recordings on your device and makes no
network requests.

## Load it in Chrome

```bash
npm install
npm run build
```

Then:

1. Open `chrome://extensions`.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked**.
4. Select the **`dist/`** folder inside this project, not the project root.

Chrome will warn that the extension can "read and change all your data on all
websites." That is accurate; see [Permissions](#permissions) for why each one is
needed.

While developing, `npm run dev` rebuilds on save. Click the reload icon on the
extension card in `chrome://extensions` to pick up service-worker or content
script changes; close and reopen the side panel to refresh it.

## Try it out

1. Click the extension toolbar icon. The Craftline side panel opens.
2. Open any website in a tab.
3. Press **Start recording**. The toolbar badge turns red and says `REC`, and a
   **Recording this tab** indicator appears at the top of the page.
4. Click buttons, fill in a form field, or follow a link to another page.
5. Steps appear in the panel with screenshots and a Route Lime highlight around
   the element you interacted with.
6. Press **Stop recording**.

Then edit and export the path:

- **Rename a step** — edit its title; use the reset control to restore the
  generated wording.
- **Reorder** — drag a step or use the accessible up/down controls.
- **Delete** — remove a step, then press `Ctrl`/`Cmd`+`Z` or click **Undo** to
  restore it with its screenshot.
- **Re-capture** — take a fresh screenshot of the active tab for a step.
- **HTML** — one self-contained file with every image embedded.
- **Markdown + ZIP** — `guide.md` plus a relative `images/` folder.
- **PDF** — a self-contained, print-ready document.
- **Word (.docx)** — an editable Microsoft Word document.
- **Copy to clipboard** — paste the guide with images into Google Docs, Notion,
  or Confluence.

Download formats require the in-product short ad; clipboard copy is always free.

### A local page to test against

The synthetic test fixtures make a useful playground:

```bash
npx http-server tests/fixtures/site -p 5599
```

Then visit `http://localhost:5599/`. It has labelled buttons, an icon-only
button, a login form (including a password field for redaction checks), a link
to a second page, an SPA route change, and a cross-origin iframe on
`iframe-page.html`.

## What gets recorded

Always on:

| Signal | Behaviour |
| --- | --- |
| Clicks | One step per click, captured on `pointerdown` so the screenshot shows the page *before* the click changed it |
| Typing | One step per field, no matter how many keystrokes. The screenshot shows the empty field; the wording includes what you typed unless redaction applies |
| Navigation | `Navigate to "…"` steps. Redirect chains collapse to one step, and navigation caused by an already-recorded click is skipped as redundant |

Off by default under **Recording settings**:

| Signal | Behaviour |
| --- | --- |
| Scroll | One step per gesture, not per event. Scrolls under 80px are ignored |
| Keyboard shortcuts | `Ctrl`/`Cmd` combinations, `Escape`, and function keys. Ordinary typing is not treated as a shortcut |
| Hover | Only when the pointer rests on something and the page reveals something; crossing a navigation bar records nothing |

## Privacy and local-first behavior

**Craftline stores recordings on your device and makes no network requests.**
Recordings, screenshots, settings, and generated guides are processed locally.

- **Passwords are never read.** Fields with `type="password"`, a payment-related
  `autocomplete` value, or a name that looks like a secret (`cvv`, `ssn`,
  `apiKey`, and similar) have their value ignored. The step is tagged
  `redacted` in exports.
- **Never record any typed value** extends redaction to every field.
- **Never record these sites** accepts hosts that must not be recorded, and
  **Block current site** adds the active host. Subdomains are included, and the
  check runs before any screenshot is taken.
- **Visible while recording** — the toolbar badge and on-page indicator show
  when capture is active. The page indicator is hidden during each screenshot
  so it does not appear in a guide.
- Recording stays **off** until you press **Start recording**.

## Permissions

| Permission | Why |
| --- | --- |
| `<all_urls>` (host) | A guide can be recorded on any site, and `captureVisibleTab` needs access to the page it photographs. This permission causes Chrome's broad install warning |
| `activeTab` | Lets the screenshot API reach pages that host permissions alone cannot |
| `scripting` | Injects the recorder into tabs that were already open when recording started |
| `tabs` | Reads tab URL/title for navigation steps and targets screenshots |
| `webNavigation` | `onHistoryStateUpdated` reliably observes SPA route changes that an isolated content script cannot intercept |
| `storage` | Stores session state and settings locally |
| `unlimitedStorage` | Screenshots are large; this prevents long recordings from failing at the normal IndexedDB quota |
| `sidePanel` | Provides the extension UI |
| `clipboardWrite` | Supports the fallback copy path when the async clipboard API is unavailable |

The panel is deliberately **not** listed in `web_accessible_resources`. It is an
extension page, never injected into a site, so exposing it would widen the
attack surface. Content-script loader entries visible in the built manifest are
added by the bundler when needed.

## Development

```bash
npm run generate:icons # regenerate PNG sizes from icons/craftline-mark.svg
npm run build          # production build into dist/
npm run dev            # rebuild on change
npm run typecheck      # tsc --noEmit
npm test               # unit tests (Vitest)
npm run test:e2e       # build, then run Playwright against real Chrome
npm run test:all       # typecheck + unit + e2e
```

`icons/craftline-mark.svg` is the canonical icon source. Do not hand-edit
`dist/`; rebuild it through `npm run build`.

### Layout

```text
src/
  manifest.config.ts     typed manifest, version synced with package.json
  messages.ts            discriminated union for cross-context messages
  settings.ts            user settings shared by extension contexts
  background/            service worker: sessions, capture queue, navigation, storage
  content/               injected recorder: descriptors, input, optional events, frames
  panel/                 side panel UI, annotation renderer, exporters
tests/
  unit/                  Vitest with a fake Chrome namespace and node-canvas
  e2e/                   Playwright driving the packaged extension
  fixtures/              synthetic local test sites on two origins
store-assets/
  listing.md              local Store copy, screenshot briefs, and release gates
```

### Notes for contributors

- **`chrome.runtime.sendMessage` does not reach content scripts.** Content
  scripts learn about state through `chrome.storage.session.onChanged`, with a
  `chrome.tabs.sendMessage` broadcast as a fast path.
- **Never hard-code a source path for injection.** The bundler renames content
  scripts, so `chrome.scripting.executeScript` reads the real path from
  `chrome.runtime.getManifest()`.
- **Use one IndexedDB transaction per logical operation.** Splitting a
  multi-record update can produce stale reads and duplicate ordering.
- **Derive coordinate scale from the screenshot.**
  `bitmap.width / viewport.width` accounts for Retina, page zoom, and browser
  downscaling.
- **`captureVisibleTab` is capped at two calls per second.** Captures use a
  serialized queue with backoff; delayed steps are flagged `stale`.

## Status

Working: Craftline identity and icons; click, typing, navigation, opt-in
scroll/keyboard/hover recording; cross-origin frames; editing; HTML,
Markdown/ZIP, PDF, and Word downloads; clipboard copy; storage and privacy
controls; and local Store-submission source material.

External release gates remain: verified publisher/domain setup, formal trademark
clearance, a reviewed public privacy policy, final packaged-build screenshots,
and completed Store privacy declarations. See [`store-assets/listing.md`](store-assets/listing.md).
