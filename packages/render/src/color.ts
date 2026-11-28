/** sRGB hex to 0..1 channels. Kept apart from the WebGL code so cards and icons don't pull in three.js. */
export function hexToSrgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}
