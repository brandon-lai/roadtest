/** The favicon and touch icon: the guide sign, in the card's pixel font. */
import { writeFile } from 'node:fs/promises';
import { deflateSync } from 'node:zlib';
import { Bitmap, textWidth } from '@roadtest/bench-city/card';
import { hexToSrgb } from '@roadtest/render/color';
import renderConfig from '@roadtest/config/render.json';
import { PUBLIC } from './paths';

const card = renderConfig.card as Record<string, string>;
const rgb = (hex: string) => hexToSrgb(hex).map((v) => Math.round(v * 255)) as [number, number, number];

function sign(size: number, font: 'big' | 'small', textScale: number): Bitmap {
  const b = new Bitmap(size, size);
  const green = rgb(card.cardBand!);
  const white = rgb(card.cardBandInk!);
  b.rect(0, 0, size, size, green);
  const inset = Math.max(1, Math.round(size / 16));
  b.frame(inset, inset, size - inset * 2, size - inset * 2, white);
  const w = textWidth('RT', font) * textScale;
  const h = (font === 'big' ? 7 : 5) * textScale;
  b.text('RT', Math.round((size - w) / 2), Math.round((size - h) / 2), font, white, textScale);
  return b;
}

/** Pixel art as SVG rects, so the favicon stays crisp at any size. */
function svg(b: Bitmap): string {
  const rects: string[] = [];
  for (let y = 0; y < b.height; y++)
    for (let x = 0; x < b.width; x++) {
      const i = (y * b.width + x) * 4;
      const hex = `#${[b.data[i], b.data[i + 1], b.data[i + 2]].map((v) => v!.toString(16).padStart(2, '0')).join('')}`;
      rects.push(`<rect x="${x}" y="${y}" width="1" height="1" fill="${hex}"/>`);
    }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${b.width} ${b.height}" shape-rendering="crispEdges">${rects.join('')}</svg>\n`;
}

export async function writeIcons(): Promise<void> {
  const deflate = async (raw: Uint8Array) => new Uint8Array(deflateSync(raw, { level: 9 }));
  await writeFile(`${PUBLIC}/favicon.svg`, svg(sign(16, 'small', 1)));
  const touch = sign(36, 'big', 2);
  const big = new Bitmap(180, 180);
  big.blit(touch, 0, 0, 5);
  await writeFile(`${PUBLIC}/apple-touch-icon.png`, await big.png(deflate));
  const ico = new Bitmap(32, 32);
  ico.blit(sign(16, 'small', 1), 0, 0, 2);
  await writeFile(`${PUBLIC}/favicon-32.png`, await ico.png(deflate));
}
