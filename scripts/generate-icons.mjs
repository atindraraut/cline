import { readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCanvas, loadImage } from 'canvas';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const iconsDir = resolve(root, 'icons');
const sourcePath = resolve(iconsDir, 'craftline-mark.svg');
const svg = await readFile(sourcePath);
const mark = await loadImage(svg);

for (const size of [16, 32, 48, 128]) {
  const canvas = createCanvas(size, size);
  const context = canvas.getContext('2d');
  context.drawImage(mark, 0, 0, size, size);
  await writeFile(resolve(iconsDir, `icon${size}.png`), canvas.toBuffer('image/png'));
}

console.log('Generated Craftline icons: 16, 32, 48, and 128 px.');
