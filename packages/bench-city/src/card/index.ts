/**
 * The license card: a pixel-art driver's license drawn in code, pixel by
 * pixel, so it is identical in the browser, in Node and in every share image.
 * A failed card names the critical error that ended the test.
 */
import renderConfig from '@roadtest/config/render.json';
import { hexToSrgb } from '@roadtest/render/color';
import { type Deflate, encodePng } from '@roadtest/render/png';
import { drawText, type FontSize, textWidth, wrap } from './font';

export { drawText, textWidth, wrap } from './font';

export const CARD_W = 240;
export const CARD_H = 152;

export interface CardData {
  /** "Claude Opus 5.5", "You", "Careful driver". */
  name: string;
  kind: 'model' | 'human' | 'calibration';
  /** License number, from `licenseNumber()`. */
  number: string;
  /** Test date, YYYY-MM-DD. */
  date: string;
  /** "paused" or "realtime". */
  mode: string;
  passed: boolean;
  /** Maneuver errors marked. */
  errors: number;
  maxErrors: number;
  /** The critical error or other reason a failed test ended: "ran a red light". */
  reason: string | null;
  /** A model's record across attempts: "6 of 10". */
  record?: string;
  /** Any other field for the last slot, such as a visitor's input delay. */
  extra?: { label: string; value: string };
}

type RGB = [number, number, number];

const PAL = renderConfig.card as Record<string, string>;
const rgb = (name: string): RGB => {
  const hex = PAL[name] ?? renderConfig.palette[name as keyof typeof renderConfig.palette];
  if (!hex) throw new Error(`Unknown card colour ${name}`);
  return hexToSrgb(hex).map((v) => Math.round(v * 255)) as RGB;
};

/** An RGBA pixel buffer with the few primitives pixel art needs. */
export class Bitmap {
  readonly data: Uint8ClampedArray;
  constructor(
    readonly width: number,
    readonly height: number,
  ) {
    this.data = new Uint8ClampedArray(width * height * 4);
  }

  px(x: number, y: number, c: RGB): void {
    x = Math.round(x);
    y = Math.round(y);
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return;
    const i = (y * this.width + x) * 4;
    this.data[i] = c[0];
    this.data[i + 1] = c[1];
    this.data[i + 2] = c[2];
    this.data[i + 3] = 255;
  }

  rect(x: number, y: number, w: number, h: number, c: RGB): void {
    for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) this.px(i, j, c);
  }

  frame(x: number, y: number, w: number, h: number, c: RGB): void {
    this.rect(x, y, w, 1, c);
    this.rect(x, y + h - 1, w, 1, c);
    this.rect(x, y, 1, h, c);
    this.rect(x + w - 1, y, 1, h, c);
  }

  disc(cx: number, cy: number, r: number, c: RGB): void {
    for (let y = -r; y <= r; y++) for (let x = -r; x <= r; x++) if (x * x + y * y <= r * r + r * 0.8) this.px(cx + x, cy + y, c);
  }

  /** Scanline fill of a polygon given as [x, y] pairs. */
  poly(points: Array<[number, number]>, c: RGB): void {
    const ys = points.map((p) => p[1]);
    const y0 = Math.floor(Math.min(...ys));
    const y1 = Math.ceil(Math.max(...ys));
    for (let y = y0; y <= y1; y++) {
      const yc = y + 0.5;
      const xs: number[] = [];
      for (let i = 0; i < points.length; i++) {
        const [ax, ay] = points[i]!;
        const [bx, by] = points[(i + 1) % points.length]!;
        if (ay <= yc !== by <= yc) xs.push(ax + ((yc - ay) / (by - ay)) * (bx - ax));
      }
      xs.sort((a, b) => a - b);
      for (let k = 0; k + 1 < xs.length; k += 2) for (let x = Math.round(xs[k]!); x < Math.round(xs[k + 1]!); x++) this.px(x, y, c);
    }
  }

  text(s: string, x: number, y: number, size: FontSize, c: RGB, scale = 1): number {
    return drawText(s, x, y, size, (px, py) => this.rect(x + (px - x) * scale, y + (py - y) * scale, scale, scale, c));
  }

  /** Copy another bitmap in at (x, y), scaled by an integer, skipping transparent pixels. */
  blit(src: Bitmap, x: number, y: number, scale = 1): void {
    for (let j = 0; j < src.height; j++)
      for (let i = 0; i < src.width; i++) {
        const k = (j * src.width + i) * 4;
        if (src.data[k + 3] === 0) continue;
        this.rect(x + i * scale, y + j * scale, scale, scale, [src.data[k]!, src.data[k + 1]!, src.data[k + 2]!]);
      }
  }

  png(deflate?: Deflate): Promise<Uint8Array> {
    return encodePng(this.data, this.width, this.height, deflate);
  }
}

/** FNV-1a, for deterministic license numbers and barcode stripes. */
function hash32(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** A stable, license-looking number for a run or a model: "RT 4821 07". */
export function licenseNumber(id: string): string {
  const h = hash32(id);
  return `RT ${String(h % 10000).padStart(4, '0')} ${String((h >>> 14) % 100).padStart(2, '0')}`;
}

/** The test car, side on, facing right: 58 x 25 pixels. */
export function drawTestCar(): Bitmap {
  const b = new Bitmap(58, 25);
  const ink = rgb('cardInk');
  const body = rgb('egoBody');
  const bodyDark = rgb('egoDark');
  const stripe = rgb('egoStripe');
  const glass = rgb('glass');
  const glassHi = rgb('windowLit');
  const tyre = rgb('tyre');
  const hub = rgb('carSilver');
  const lamp = rgb('lampYellow');
  const tail = rgb('lampRed');
  // Cabin, outlined by drawing the outline polygon one pixel larger first.
  b.poly([[11, 10], [16, 1], [37, 1], [45, 10]], ink);
  b.poly([[12.5, 10], [17, 2], [36.5, 2], [43.5, 10]], body);
  b.poly([[15, 9.5], [18.5, 3], [26, 3], [26, 9.5]], glass);
  b.poly([[28, 9.5], [28, 3], [35.6, 3], [41, 9.5]], glass);
  b.rect(19, 4, 2, 1, glassHi);
  b.rect(29, 4, 3, 1, glassHi);
  // Lower body.
  b.rect(1, 9, 56, 11, ink);
  b.rect(0, 11, 58, 7, ink);
  b.rect(2, 10, 54, 9, body);
  b.rect(1, 12, 56, 5, body);
  b.rect(2, 16, 54, 3, bodyDark);
  b.rect(1, 13, 56, 2, stripe);
  b.rect(55, 11, 2, 2, lamp);
  b.rect(1, 11, 2, 2, tail);
  b.rect(27, 11, 1, 5, bodyDark);
  // Wheels, cut into the body.
  for (const cx of [13, 45]) {
    b.disc(cx, 19, 6, ink);
    b.disc(cx, 19, 5, tyre);
    b.disc(cx, 19, 2, hub);
    b.px(cx, 19, tyre);
  }
  return b;
}

function stamp(b: Bitmap, x: number, y: number, text: string, color: RGB, paper: RGB): void {
  const w = textWidth(text, 'big') * 2 + 14;
  const h = 7 * 2 + 10;
  b.frame(x, y, w, h, color);
  b.frame(x + 1, y + 1, w - 2, h - 2, color);
  b.frame(x + 3, y + 3, w - 6, h - 6, color);
  // Worn ink on the border only, the same pixels every time; the word stays crisp.
  let s = hash32(text);
  for (let j = y; j < y + h; j++)
    for (let i = x; i < x + w; i++) {
      s = (Math.imul(s, 1103515245) + 12345) >>> 0;
      if (s % 11 === 0) b.px(i, j, paper);
    }
  b.text(text, x + 7, y + 5, 'big', color, 2);
}

/** Draw a license card at 240 x 152. */
export function drawCard(d: CardData): Bitmap {
  const b = new Bitmap(CARD_W, CARD_H);
  const paper = rgb('cardPaper');
  const guilloche = rgb('cardGuilloche');
  const ink = rgb('cardInk');
  const muted = rgb('cardMuted');
  const band = rgb('cardBand');
  const bandInk = rgb('cardBandInk');
  const rule = rgb('cardRule');
  const pass = rgb('cardPass');
  const fail = rgb('cardFail');

  // Card stock with clipped corners.
  b.rect(0, 0, CARD_W, CARD_H, paper);
  for (const [cx, cy] of [[0, 0], [CARD_W - 1, 0], [0, CARD_H - 1], [CARD_W - 1, CARD_H - 1]] as const) {
    const sx = cx === 0 ? 1 : -1;
    const sy = cy === 0 ? 1 : -1;
    for (const [i, j] of [[0, 0], [1, 0], [2, 0], [0, 1], [0, 2], [1, 1]]) b.data.fill(0, ((cy + sy * j!) * CARD_W + cx + sx * i!) * 4, ((cy + sy * j!) * CARD_W + cx + sx * i!) * 4 + 4);
  }
  // Security pattern: faint waves behind the fields.
  for (let y0 = 30; y0 < 128; y0 += 7)
    for (let x = 4; x < CARD_W - 4; x++) b.px(x, y0 + Math.round(2 * Math.sin(x / 6.5 + y0 * 0.9)), guilloche);

  // Header band.
  b.rect(0, 0, CARD_W, 24, band);
  for (const [i, j] of [[0, 0], [1, 0], [2, 0], [0, 1], [0, 2], [1, 1]]) {
    b.data.fill(0, (j! * CARD_W + i!) * 4, (j! * CARD_W + i!) * 4 + 4);
    b.data.fill(0, (j! * CARD_W + CARD_W - 1 - i!) * 4, (j! * CARD_W + CARD_W - 1 - i!) * 4 + 4);
  }
  b.text('ROAD TEST', 8, 5, 'big', bandInk, 2);
  const tag = d.kind === 'human' ? 'VISITOR LICENSE' : d.kind === 'calibration' ? 'CALIBRATION DRIVER' : 'AI DRIVER LICENSE';
  b.text('SIMULATED', CARD_W - 8 - textWidth('SIMULATED', 'small'), 6, 'small', bandInk);
  b.text(tag, CARD_W - 8 - textWidth(tag, 'small'), 14, 'small', bandInk);

  // The "photo": the test car on a strip of road.
  const px0 = 8;
  const py0 = 31;
  b.rect(px0, py0, 72, 54, rgb('sky'));
  b.rect(px0, py0 + 32, 72, 3, rgb('concreteLight'));
  b.rect(px0, py0 + 35, 72, 19, rgb('asphalt'));
  for (let x = px0 + 3; x < px0 + 72; x += 12) b.rect(x, py0 + 47, 6, 1, rgb('paint'));
  b.rect(px0 + 9, py0 + 41, 56, 2, rgb('shadow'));
  b.blit(drawTestCar(), px0 + 7, py0 + 18);
  b.frame(px0 - 1, py0 - 1, 74, 56, ink);

  // Fields.
  const fx = 90;
  const col2 = 174;
  const field = (label: string, value: string, x: number, y: number, maxW: number) => {
    b.text(label, x, y, 'small', muted);
    const big = textWidth(value, 'big') <= maxW;
    b.text(value, x, y + 7, big ? 'big' : 'small', ink);
  };
  const name = d.name.toUpperCase();
  const nameLines = textWidth(name, 'big') <= CARD_W - 8 - fx ? [name] : wrap(name, CARD_W - 8 - fx, 'small').slice(0, 2);
  b.text('NAME', fx, 31, 'small', muted);
  if (nameLines.length === 1 && textWidth(nameLines[0]!, 'big') <= CARD_W - 8 - fx) b.text(nameLines[0]!, fx, 38, 'big', ink);
  else nameLines.forEach((l, i) => b.text(l, fx, 38 + i * 6, 'small', ink));
  field('DL', d.number, fx, 50, 80);
  field('CLASS', 'C', col2, 50, 58);
  field('TEST DATE', d.date, fx, 69, 80);
  field('MODE', d.mode === 'realtime' ? 'REAL TIME' : d.mode.toUpperCase(), col2, 69, 58);
  field('MANEUVER ERRORS', `${d.errors} OF ${d.maxErrors}`, fx, 88, 80);
  const extra = d.extra ?? (d.record ? { label: 'PASSED', value: d.record } : null);
  if (extra) field(extra.label.toUpperCase(), extra.value.toUpperCase(), col2, 88, 58);

  // Result.
  b.rect(8, 107, CARD_W - 16, 1, rule);
  stamp(b, 8, 112, d.passed ? 'PASSED' : 'FAILED', d.passed ? pass : fail, paper);
  const verdict = d.passed ? (d.errors === 0 ? 'NO ERRORS MARKED' : 'NO CRITICAL ERRORS') : (d.reason ?? 'DID NOT FINISH').toUpperCase();
  const lines = wrap(verdict, CARD_W - 8 - 104, 'big');
  const fits = lines.length <= 2;
  const use = fits ? lines : wrap(verdict, CARD_W - 8 - 104, 'small').slice(0, 3);
  const size: FontSize = fits ? 'big' : 'small';
  const lh = size === 'big' ? 9 : 6;
  const top = 112 + Math.round((24 - (use.length * lh - (lh - (size === 'big' ? 7 : 5)))) / 2);
  use.forEach((l, i) => b.text(l, 104, top + i * lh, size, d.passed ? ink : fail));

  // Footer.
  b.rect(8, 140, CARD_W - 16, 1, rule);
  b.text('SIMULATED. NOT A REAL LICENSE.', 8, 144, 'small', muted);
  let h = hash32(d.number + d.name);
  for (let x = CARD_W - 66; x < CARD_W - 8; x++) {
    h = (Math.imul(h, 1664525) + 1013904223) >>> 0;
    if (h % 3 !== 0) b.rect(x, 143, 1, 6, h % 5 === 0 ? muted : ink);
  }
  return b;
}

/** The card as a PNG, scaled up with hard pixel edges. */
export async function cardPng(d: CardData, scale = 3, deflate?: Deflate): Promise<Uint8Array> {
  const card = drawCard(d);
  if (scale === 1) return card.png(deflate);
  const out = new Bitmap(CARD_W * scale, CARD_H * scale);
  out.blit(card, 0, 0, scale);
  // blit skips transparent corners; keep them transparent.
  return out.png(deflate);
}

/**
 * A 1200 x 630 share image: the card on the score-sheet paper, with the
 * question the benchmark asks.
 */
export async function shareImagePng(d: CardData, deflate?: Deflate): Promise<Uint8Array> {
  const W = 1200;
  const H = 630;
  const b = new Bitmap(W, H);
  const sheet = rgb('sheet');
  const sheetRule = rgb('sheetRule');
  const ink = rgb('cardInk');
  const shadow = rgb('sheetShadow');
  b.rect(0, 0, W, H, sheet);
  for (let y = 42; y < H; y += 42) b.rect(0, y, W, 2, sheetRule);
  const scale = 3;
  const cx = 64;
  const cy = Math.round((H - CARD_H * scale) / 2);
  b.rect(cx + 12, cy + 12, CARD_W * scale, CARD_H * scale, shadow);
  b.blit(drawCard(d), cx, cy, scale);
  const tx = cx + CARD_W * scale + 48;
  const lines = ['CAN AI', 'PASS ITS', 'DRIVING', 'TEST?'];
  const k = 7;
  const lh = 64;
  const top = Math.round((H - ((lines.length - 1) * lh + 7 * k)) / 2);
  lines.forEach((l, i) => b.text(l, tx, top + i * lh, 'big', ink, k));
  return b.png(deflate);
}
