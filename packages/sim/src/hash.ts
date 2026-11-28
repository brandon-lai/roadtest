/**
 * State hashing for replay verification.
 *
 * The hash runs over the exact IEEE 754 bit patterns, not rounded values: a
 * replay either reproduces the run bit for bit or it diverged. Two independent
 * 32-bit lanes (FNV-1a and a multiply-xorshift) give a 64-bit digest.
 */
const f64 = new Float64Array(1);
const u32 = new Uint32Array(f64.buffer);

export class StateHasher {
  private h1 = 0x811c9dc5;
  private h2 = 0x9747b28c;

  u32(v: number): this {
    const x = v >>> 0;
    this.h1 = Math.imul(this.h1 ^ x, 0x01000193) >>> 0;
    let k = Math.imul(x, 0xcc9e2d51);
    k = (k << 15) | (k >>> 17);
    k = Math.imul(k, 0x1b873593);
    this.h2 ^= k;
    this.h2 = (this.h2 << 13) | (this.h2 >>> 19);
    this.h2 = (Math.imul(this.h2, 5) + 0xe6546b64) >>> 0;
    return this;
  }

  f64(v: number): this {
    f64[0] = v;
    return this.u32(u32[0]!).u32(u32[1]!);
  }

  bool(v: boolean): this {
    return this.u32(v ? 1 : 0);
  }

  str(s: string): this {
    for (let i = 0; i < s.length; i++) this.u32(s.charCodeAt(i));
    return this.u32(s.length);
  }

  digest(): string {
    return (this.h1 >>> 0).toString(16).padStart(8, '0') + (this.h2 >>> 0).toString(16).padStart(8, '0');
  }
}
