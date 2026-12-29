import sharp from 'sharp';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

const inputOptions = { limitInputPixels: 44_000_000, failOn: 'warning', sequentialRead: true };

function watermark(width, height) {
  const size = Math.max(9, Math.floor(Math.min(width, height) * 0.056));
  const labels = [0.25, 0.53, 0.81].map((position) => `<text x="${width / 2}" y="${height * position}">CLARISA ROJAS / PRUEBA</text>`).join('');
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <g fill="white" fill-opacity="0.85" stroke="black" stroke-opacity="0.55" stroke-width="1" paint-order="stroke" text-anchor="middle"
      font-family="sans-serif" font-weight="bold" font-size="${size}" transform="rotate(-12 ${width / 2} ${height / 2})">${labels}</g></svg>`);
}

export async function portableJpeg(input, directory, edited) {
  const bytes = await readFile(input);
  const metadata = await sharp(bytes, inputOptions).metadata();
  if (metadata.format !== 'jpeg' || !metadata.width || !metadata.height || metadata.width > 10000 || metadata.height > 10000) {
    throw new Error('La imagen de pruebas debe ser JPG y respetar los limites de dimensiones.');
  }
  for (const [name, limit] of (edited ? [['edited', 10000]] : [['preview', 1400], ['thumb', 400]])) {
    const resized = sharp(bytes, inputOptions).autoOrient().resize({ width: limit, height: limit, fit: 'inside', withoutEnlargement: true });
    if (edited) await resized.jpeg({ quality: 94 }).toFile(join(directory, `${name}.jpg`));
    else {
      const { data, info } = await resized.removeAlpha().raw().toBuffer({ resolveWithObject: true });
      await sharp(data, { raw: info }).composite([{ input: watermark(info.width, info.height) }])
        .jpeg({ quality: name === 'thumb' ? 72 : 84 }).toFile(join(directory, `${name}.jpg`));
    }
  }
}
