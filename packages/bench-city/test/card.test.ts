import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { CARD_H, CARD_W, type CardData, cardPng, drawCard, licenseNumber, shareImagePng } from '../src/card';
import { hasGlyph, plainText } from '../src/card/font';

const deflate = async (raw: Uint8Array) => new Uint8Array(deflateSync(raw));
const base: CardData = { name: 'Careful driver', kind: 'calibration', number: licenseNumber('cal-careful-license-01'), date: '2026-11-28', mode: 'paused', passed: true, errors: 0, maxErrors: 15, reason: null };

function pngSize(png: Uint8Array): [number, number] {
  const v = new DataView(png.buffer, png.byteOffset);
  return [v.getUint32(16), v.getUint32(20)];
}

describe('license card', () => {
  it('renders as a PNG at whole-number scales of 240 x 152', async () => {
    const png = await cardPng(base, 3, deflate);
    expect([...png.slice(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    expect(pngSize(png)).toEqual([CARD_W * 3, CARD_H * 3]);
    expect(pngSize(await shareImagePng(base, deflate))).toEqual([1200, 630]);
  });

  it('is the same image every time, and a failed card is a different one', () => {
    const a = drawCard(base);
    const b = drawCard({ ...base });
    expect(Buffer.from(a.data).equals(Buffer.from(b.data))).toBe(true);
    const failed = drawCard({ ...base, passed: false, reason: 'ran a red light' });
    expect(Buffer.from(failed.data).equals(Buffer.from(a.data))).toBe(false);
  });

  it('stamps a failed card in the examiner’s red and names the reason', () => {
    const red = [0xc0, 0x2c, 0x29];
    const count = (d: Uint8ClampedArray) => {
      let n = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i] === red[0] && d[i + 1] === red[1] && d[i + 2] === red[2]) n++;
      return n;
    };
    const pass = count(drawCard(base).data);
    const fail = count(drawCard({ ...base, passed: false, reason: 'ran a red light' }).data);
    expect(pass).toBe(0);
    expect(fail).toBeGreaterThan(400);
  });

  it('can draw any reason a model writes, typographic punctuation included', () => {
    const printable = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)).join('');
    const text = plainText(`${printable} \u201cIt\u2019s clear\u201d \u2014 turning\u2026`);
    const missing = [...new Set(text)].filter((c) => !hasGlyph(c, 'big'));
    expect(missing).toEqual([]);
  });

  it('gives a run a stable license number', () => {
    expect(licenseNumber('x')).toBe(licenseNumber('x'));
    expect(licenseNumber('x')).toMatch(/^RT \d{4} \d{2}$/);
  });
});
