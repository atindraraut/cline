/**
 * PDF export using jsPDF.
 * Produces a self-contained PDF with the guide title, per-step headings,
 * optional descriptions, URLs, and annotated screenshots.
 * No eval() used — MV3-safe.
 */
import { jsPDF } from 'jspdf';
import {
  EXPORT_BRAND_NAME,
  EXPORT_COLORS,
  EXPORT_DOCUMENT_SUBJECT,
  EXPORT_FOOTER_ATTRIBUTION,
} from './brand.js';
import type { PreparedStep } from './prepare.js';

export interface PdfExportOptions {
  title: string;
  prepared: PreparedStep[];
  generatedAt?: string;
}

type Rgb = readonly [number, number, number];

export async function buildPdf(options: PdfExportOptions): Promise<Blob> {
  const { title, prepared, generatedAt = new Date().toISOString() } = options;

  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  doc.setProperties({
    title,
    author: EXPORT_BRAND_NAME,
    creator: EXPORT_BRAND_NAME,
    subject: EXPORT_DOCUMENT_SUBJECT,
  });

  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const margin = 48;
  const contentW = pageW - margin * 2;
  let y = margin;

  function paintPageBackground(): void {
    setFillColor(doc, EXPORT_COLORS.warmPaper.rgb);
    doc.rect(0, 0, pageW, pageH, 'F');
  }

  // Helper: add page if needed.
  function ensureSpace(needed: number): void {
    if (y + needed > pageH - margin) {
      doc.addPage();
      paintPageBackground();
      y = margin;
    }
  }

  paintPageBackground();

  // Guide title.
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(20);
  setTextColor(doc, EXPORT_COLORS.craftInk.rgb);
  doc.text(title, margin, y);
  y += 28;

  // Metadata line.
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  setTextColor(doc, EXPORT_COLORS.signalBlue.rgb);
  const dateStr = new Date(generatedAt).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
  doc.text(`${prepared.length} step${prepared.length !== 1 ? 's' : ''} · ${dateStr}`, margin, y);
  y += 24;

  // Divider.
  setDrawColor(doc, EXPORT_COLORS.craftMist.rgb);
  doc.line(margin, y, pageW - margin, y);
  y += 20;

  for (let i = 0; i < prepared.length; i++) {
    const { step, blob } = prepared[i]!;

    ensureSpace(60);

    // Route Lime step badge with a high-contrast Craft Ink number.
    const stepNum = String(i + 1);
    setFillColor(doc, EXPORT_COLORS.routeLime.rgb);
    doc.circle(margin + 11, y + 2, 11, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    setTextColor(doc, EXPORT_COLORS.craftInk.rgb);
    doc.text(stepNum, margin + 11, y + 6, { align: 'center' });

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(13);
    setTextColor(doc, EXPORT_COLORS.craftInk.rgb);
    const titleLines = doc.splitTextToSize(step.title, contentW - 28);
    doc.text(titleLines, margin + 28, y + 6);
    y += Math.max(22, titleLines.length * 16 + 4);

    // Description.
    if (step.description) {
      ensureSpace(20);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(11);
      setTextColor(doc, EXPORT_COLORS.craftInk.rgb);
      const descLines = doc.splitTextToSize(step.description, contentW - 28);
      doc.text(descLines, margin + 28, y);
      y += descLines.length * 15 + 4;
    }

    // URL.
    if (step.url) {
      ensureSpace(16);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(9);
      setTextColor(doc, EXPORT_COLORS.signalBlue.rgb);
      const urlTrunc = step.url.length > 80 ? step.url.slice(0, 77) + '…' : step.url;
      doc.text(urlTrunc, margin + 28, y);
      y += 14;
    }

    // Screenshot.
    if (blob) {
      try {
        const dataUrl = await blobToDataUrl(blob);
        const img = await loadImageDimensions(dataUrl);
        const aspect = img.width / img.height;
        const imgW = Math.min(contentW - 28, img.width);
        const imgH = imgW / aspect;

        ensureSpace(imgH + 16);
        doc.addImage(dataUrl, 'PNG', margin + 28, y, imgW, imgH);
        y += imgH + 16;
      } catch {
        // Skip image on error.
        y += 8;
      }
    }

    // Divider between steps.
    ensureSpace(16);
    setDrawColor(doc, EXPORT_COLORS.craftMist.rgb);
    doc.line(margin, y, pageW - margin, y);
    y += 16;
  }

  // Footer.
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    setTextColor(doc, EXPORT_COLORS.craftInk.rgb);
    doc.text(EXPORT_FOOTER_ATTRIBUTION, margin, pageH - 24);
    setTextColor(doc, EXPORT_COLORS.signalBlue.rgb);
    doc.text(`${p} / ${totalPages}`, pageW - margin, pageH - 24, { align: 'right' });
  }

  return doc.output('blob');
}

function setTextColor(doc: jsPDF, [red, green, blue]: Rgb): void {
  doc.setTextColor(red, green, blue);
}

function setFillColor(doc: jsPDF, [red, green, blue]: Rgb): void {
  doc.setFillColor(red, green, blue);
}

function setDrawColor(doc: jsPDF, [red, green, blue]: Rgb): void {
  doc.setDrawColor(red, green, blue);
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

function loadImageDimensions(dataUrl: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = () => reject(new Error('image load failed'));
    img.src = dataUrl;
  });
}
