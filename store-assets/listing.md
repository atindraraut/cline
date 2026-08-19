# Craftline Chrome Web Store listing source

> Local release-planning material only. This file does not authorize an upload,
> domain purchase, legal conclusion, or trademark claim. Reconfirm the current
> Chrome Web Store dashboard fields and policies before submission.

## Listing fields

**Store title:** Craftline

**Primary descriptor / short description:**

> Capture browser work as clear, editable visual paths.

**Category:** Productivity — confirm the available category and final selection
in the Store dashboard.

## Long description

> Craftline turns browser work into a clear visual path your team can follow,
> edit, and share. Capture a process once, refine the instructions, and create a
> useful guide without rebuilding the workflow from memory.
>
> Start recording, work through a site, and Craftline builds an ordered path
> from clicks, typing, and navigation. Each captured step can include an
> annotated screenshot. Optional scroll, keyboard-shortcut, and revealing-hover
> capture stays off until you enable it.
>
> Review the path in the side panel: rename steps, add descriptions, reorder or
> delete steps, undo a deletion, and re-capture a screenshot. Export the result
> as self-contained HTML, Markdown with an images ZIP, PDF, or an editable Word
> document. You can also copy the guide with images for pasting into tools such
> as Google Docs, Notion, or Confluence. Download formats require the in-product
> short ad; clipboard copy is always free.
>
> Privacy controls include automatic sensitive-field redaction, an option to
> omit every typed value, a site blocklist, and visible recording indicators.
> Craftline stores recordings on your device and makes no network requests.

## Approved privacy line

> Craftline stores recordings on your device and makes no network requests.

The Store privacy declaration must still accurately disclose local handling of
page content, screenshots, and browsing activity such as page URLs. Confirm the
final declarations against the packaged build and the current dashboard; this
note is not legal advice.

## Screenshot briefs

Create exactly five **1280 × 800** screenshots from a freshly built, unpacked
extension. Use only synthetic content from `tests/fixtures/site`; do not show
real accounts, customer sites, credentials, personal data, internal URLs, or
browser-profile details. Keep the Craftline panel and synthetic fixture page
readable, and crop out unrelated browser chrome.

### 1. Start a clear path — empty state

- Open `http://localhost:5599/` and the Craftline side panel.
- Show **Ready**, **Start recording**, the Craftline lockup, and the empty-path
  message.
- Keep fixture controls such as **Save changes** or **Publish now** visible in
  the page area.
- Intended caption: **Capture a process once. Start with a clear, editable path.**

### 2. See recording state — active capture

- Start recording on the same fixture page.
- Show **Stop recording**, **Recording path**, the `REC` toolbar state where it
  can be included safely, and the on-page **Recording this tab** indicator.
- Do not type into the password field or expose any non-fixture value.
- Intended caption: **Know when capture is active while you work.**

### 3. Refine an editable path

- Capture fixture-only actions such as **Save changes**, **Publish now**, and
  **Go to page 2**.
- Show the ordered step cards, Route Lime path treatment, editable title and
  description controls, and reorder/delete/re-capture actions.
- Retain generated fixture wording such as `Click on "Save changes"`; do not add
  company or customer names.
- Intended caption: **Edit each step before you share the guide.**

### 4. Choose the right export

- Open **Export / Share** after capturing fixture steps.
- Show HTML, Markdown + ZIP, PDF, Word (.docx), and Copy to clipboard choices,
  including truthful ad/free labels.
- Keep the synthetic fixture path visible behind the modal where practical.
- Intended caption: **Share the same path in the format your team needs.**

### 5. Keep sensitive work out

- Open **Recording settings** on the local fixture.
- Show **Never record any typed value**, **Never record these sites**, and
  **Block current site**. If a host is displayed, use only `localhost`.
- Do not show a real domain, email address, password, token, payment value, or
  browsing history.
- Intended caption: **Redact typed values or block a site before capture.**

## Asset checklist

- [ ] **128 × 128 icon:** use `icons/icon128.png`, generated from the canonical
      `icons/craftline-mark.svg`; inspect the packaged result for sharp edges and
      correct transparency.
- [ ] **Five 1280 × 800 screenshots:** produce from the final packaged build
      using the briefs above; maximum five for this release set.
- [ ] **440 × 280 promo tile:** create locally with Warm Paper, Craft Ink, Route
      Lime, the Craftline mark/name, and the approved descriptor. Avoid tiny UI,
      unsupported rankings, customer logos, or claims not proven by the build.
- [ ] **Marquee tile:** optional; omit unless a reviewed asset is available.
- [ ] **Video:** optional; omit unless a reviewed, fixture-only walkthrough is
      available.
- [ ] Verify spelling, safe-area cropping, contrast, and legibility at Store
      thumbnail size.

## Pre-submission gates

These gates are external to this repository and remain incomplete until a
release owner records evidence:

- [ ] Publish and review a public privacy policy that matches actual handling of
      screenshots, page content, URLs, settings, local storage, exports, and any
      ad behavior.
- [ ] Complete the Store privacy and user-data declarations, including local
      processing/storage of page content and browsing activity. Recheck Limited
      Use applicability and all permission justifications.
- [ ] Complete publisher/domain verification in the relevant accounts; do not
      purchase or claim a domain based on this file.
- [ ] Obtain formal trademark clearance for the Craftline name and mark; this
      repository makes no availability or ownership claim.
- [ ] Build a fresh `dist/`, load that packaged output in Chrome, and capture the
      final screenshots from it rather than from mocks or source markup.
- [ ] Review every listing claim against the packaged behavior, permissions,
      export gating, and local storage paths.
- [ ] Re-review the privacy line and Store declarations before release if any
      network request, remote ad, analytics, synchronization, account, or cloud
      behavior is introduced.
- [ ] Confirm **Productivity** remains the appropriate category in the current
      Store dashboard.

## Final packaged-build review

Before upload, a release owner should verify start/stop recording, fixture-step
capture, editing, each download format, clipboard copy, local storage controls,
sensitive-field redaction, the site blocklist, and offline HTML opening. Inspect
PDF and DOCX properties/footer attribution and confirm the HTML contains no
external references.

Policy references to recheck at submission time:

- [Chrome Web Store listing guidance](https://developer.chrome.com/docs/webstore/cws-dashboard-listing/)
- [Listing requirements](https://developer.chrome.com/docs/webstore/program-policies/listing-requirements)
- [User-data FAQ](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq)
- [Limited Use requirements](https://developer.chrome.com/docs/webstore/program-policies/limited-use?hl=en)
