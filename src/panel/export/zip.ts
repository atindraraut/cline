/**
 * ZIP packaging for the Markdown export.
 *
 * JSZip is BUNDLED into the extension from a pinned dependency, never loaded
 * from a CDN. MV3's content security policy forbids remote code outright, so a
 * `<script src="https://...jszip.js">` would simply be blocked. Bundling also
 * means the exact version that was tested is the version that ships.
 */

import JSZip from 'jszip';
import {
  renderMarkdown,
  imageRelativePath,
  imageFilename,
  IMAGES_DIR,
  GUIDE_FILENAME,
  type MarkdownStep,
} from './markdown.js';
import type { PreparedStep } from './prepare.js';

// ─── Types ────────────────────────────────────────────────────────────────────

export interface ZipExportOptions {
  title: string;
  prepared: PreparedStep[];
  includeUrls?: boolean;
  onProgress?: (percent: number) => void;
}

export interface ZipExportResult {
  blob: Blob;
  /** Paths written into the archive, for assertions and logging. */
  entries: string[];
  /** How many steps had no screenshot to write. */
  missingImages: number;
}

// ─── Build ────────────────────────────────────────────────────────────────────

/**
 * Assemble guide.md plus an images/ folder into a single ZIP blob.
 *
 * Image paths in the Markdown are derived from the SAME helper used to name the
 * files in the archive, so a link can never point at a file that isn't there.
 */
export async function buildMarkdownZip(
  options: ZipExportOptions,
): Promise<ZipExportResult> {
  const { title, prepared, includeUrls = true, onProgress } = options;

  const zip = new JSZip();
  const entries: string[] = [];
  let missingImages = 0;

  const total = prepared.length;

  // Pair each step with the path its image will live at — or null if there
  // is no image, so the Markdown renders a note instead of a broken link.
  // Prepared screenshots are re-encoded by the annotation pipeline, so the
  // actual Blob type — not the stored source screenshot metadata — determines
  // the archive extension.
  const markdownSteps: MarkdownStep[] = prepared.map((entry, index) => {
    if (!entry.blob) {
      missingImages += 1;
      return { step: entry.step, imagePath: null };
    }
    return {
      step: entry.step,
      imagePath: imageRelativePath(index, total, { mimeType: entry.blob.type }),
    };
  });

  // Write the images.
  //
  // Blobs are converted to ArrayBuffer first. JSZip's Blob support depends on
  // browser-only plumbing, so handing it a Blob throws "Can't read the data of
  // ..." outside a browser. ArrayBuffer is accepted everywhere, which keeps the
  // same code path working in the extension and under test.
  for (let index = 0; index < prepared.length; index++) {
    const entry = prepared[index]!;
    if (!entry.blob) continue;
    const path = `${IMAGES_DIR}/${imageFilename(index, total, { mimeType: entry.blob.type })}`;
    zip.file(path, await entry.blob.arrayBuffer());
    entries.push(path);
  }

  // Write the guide.
  const markdown = renderMarkdown({ title, steps: markdownSteps, includeUrls });
  zip.file(GUIDE_FILENAME, markdown);
  entries.push(GUIDE_FILENAME);

  const blob = await zip.generateAsync(
    {
      type: 'blob',
      compression: 'DEFLATE',
      // PNGs are already compressed; level 6 is a reasonable balance that
      // avoids burning CPU for a negligible size win.
      compressionOptions: { level: 6 },
    },
    (meta) => onProgress?.(Math.round(meta.percent)),
  );

  return { blob, entries, missingImages };
}
