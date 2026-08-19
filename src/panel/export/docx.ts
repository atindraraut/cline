/**
 * DOCX export using the `docx` library.
 * Produces a .docx file readable in Microsoft Word and Google Docs (via import).
 * Pure browser JS — no server, no eval. MV3-safe.
 */
import {
  Document,
  Footer,
  HeadingLevel,
  ImageRun,
  Packer,
  Paragraph,
  ShadingType,
  TextRun,
} from 'docx';
import {
  EXPORT_BRAND_NAME,
  EXPORT_COLORS,
  EXPORT_DOCUMENT_SUBJECT,
  EXPORT_FOOTER_ATTRIBUTION,
} from './brand.js';
import type { PreparedStep } from './prepare.js';

export interface DocxExportOptions {
  title: string;
  prepared: PreparedStep[];
  generatedAt?: string;
}

export async function buildDocx(options: DocxExportOptions): Promise<Blob> {
  const { title, prepared, generatedAt = new Date().toISOString() } = options;

  const dateStr = new Date(generatedAt).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });

  const children: Paragraph[] = [];

  // Guide title.
  children.push(new Paragraph({
    children: [new TextRun({
      text: title,
      bold: true,
      color: EXPORT_COLORS.craftInk.office,
      size: 40,
    })],
    heading: HeadingLevel.TITLE,
    spacing: { after: 120 },
  }));

  // Metadata.
  children.push(new Paragraph({
    children: [new TextRun({
      text: `${prepared.length} step${prepared.length !== 1 ? 's' : ''} · ${dateStr}`,
      color: EXPORT_COLORS.signalBlue.office,
      size: 20,
    })],
    spacing: { after: 240 },
  }));

  for (let i = 0; i < prepared.length; i++) {
    const { step, blob } = prepared[i]!;

    // Step heading: Route Lime marker, Craft Ink number/title, branded status colors.
    children.push(new Paragraph({
      children: [
        new TextRun({
          text: ` ${i + 1} `,
          bold: true,
          color: EXPORT_COLORS.craftInk.office,
          size: 24,
          shading: {
            fill: EXPORT_COLORS.routeLime.office,
            type: ShadingType.CLEAR,
          },
        }),
        new TextRun({
          text: `  ${step.title}`,
          bold: true,
          color: EXPORT_COLORS.craftInk.office,
          size: 28,
        }),
        ...(step.redacted ? [new TextRun({
          text: '  [REDACTED]',
          color: EXPORT_COLORS.signalBlue.office,
          size: 18,
        })] : []),
        ...(step.stale ? [new TextRun({
          text: '  [STALE]',
          color: EXPORT_COLORS.recordCoral.office,
          size: 18,
        })] : []),
      ],
      heading: HeadingLevel.HEADING_2,
      spacing: { before: 280, after: 80 },
    }));

    // Description.
    if (step.description) {
      children.push(new Paragraph({
        children: [new TextRun({
          text: step.description,
          color: EXPORT_COLORS.craftInk.office,
          size: 22,
        })],
        spacing: { after: 80 },
      }));
    }

    // URL.
    if (step.url) {
      children.push(new Paragraph({
        children: [new TextRun({
          text: step.url,
          color: EXPORT_COLORS.signalBlue.office,
          size: 18,
        })],
        spacing: { after: 120 },
      }));
    }

    // Screenshot.
    if (blob) {
      try {
        const ab = await blob.arrayBuffer();
        const dims = await getImageDimensions(blob);
        // Max width ~6 inches at 96dpi.
        const maxEmu = 6 * 914400;
        const aspect = dims.width / dims.height;
        const emuW = Math.min(maxEmu, dims.width * 9525);
        const emuH = Math.round(emuW / aspect);

        children.push(new Paragraph({
          children: [new ImageRun({
            data: ab,
            transformation: {
              width: Math.round(emuW / 9525),
              height: Math.round(emuH / 9525),
            },
          })],
          spacing: { after: 160 },
        }));
      } catch {
        children.push(new Paragraph({
          children: [new TextRun({
            text: '[Screenshot unavailable]',
            italics: true,
            color: EXPORT_COLORS.signalBlue.office,
            size: 18,
          })],
        }));
      }
    }
  }

  const footer = new Footer({
    children: [new Paragraph({
      children: [new TextRun({
        text: EXPORT_FOOTER_ATTRIBUTION,
        color: EXPORT_COLORS.craftInk.office,
        size: 18,
      })],
    })],
  });

  const doc = new Document({
    creator: EXPORT_BRAND_NAME,
    title,
    description: EXPORT_DOCUMENT_SUBJECT,
    background: { color: EXPORT_COLORS.warmPaper.office },
    sections: [{
      children,
      footers: { default: footer },
    }],
    styles: {
      default: {
        document: {
          run: {
            font: 'Calibri',
            size: 22,
            color: EXPORT_COLORS.craftInk.office,
          },
        },
      },
    },
  });

  const arrayBuffer = await Packer.toBuffer(doc);
  return new Blob([arrayBuffer], {
    type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  });
}

function getImageDimensions(blob: Blob): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve({ width: img.naturalWidth, height: img.naturalHeight });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('image load failed'));
    };
    img.src = url;
  });
}
