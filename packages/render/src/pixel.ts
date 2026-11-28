/**
 * The pixel-art pipeline. A scene renders into a small target, a full-screen
 * pass snaps every pixel to the nearest palette colour, and the result is shown
 * (or read back) at that small size and scaled up with nearest-neighbour
 * filtering. The model's view and the viewer's view are two cameras on one
 * scene, so they always agree.
 */
import renderConfig from '@roadtest/config/render.json';
import * as THREE from 'three';
import { hexToSrgb } from './color';

export const PALETTE: Record<string, string> = renderConfig.palette;
export const RENDER = renderConfig;

export function paletteColor(name: string): THREE.Color {
  const hex = PALETTE[name];
  if (!hex) throw new Error(`Unknown palette colour ${name}`);
  return new THREE.Color(hex);
}

const MAX_COLORS = 128;

const vertex = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const fragment = /* glsl */ `
  precision highp float;
  uniform sampler2D tScene;
  uniform sampler2D tInset;
  uniform vec4 insetRect;
  uniform float useInset;
  uniform vec3 frameColor;
  uniform vec3 palette[${MAX_COLORS}];
  uniform int paletteSize;
  uniform vec2 size;
  varying vec2 vUv;

  vec3 toSrgb(vec3 c) {
    vec3 lo = c * 12.92;
    vec3 hi = 1.055 * pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055;
    return mix(lo, hi, step(vec3(0.0031308), c));
  }

  vec3 nearest(vec3 c) {
    float best = 1e9;
    vec3 pick = c;
    for (int i = 0; i < ${MAX_COLORS}; i++) {
      if (i >= paletteSize) break;
      vec3 d = c - palette[i];
      // Weighted toward green, as eyes are.
      float dist = dot(d * d, vec3(0.30, 0.59, 0.11));
      if (dist < best) { best = dist; pick = palette[i]; }
    }
    return pick;
  }

  void main() {
    vec2 px = vUv * size;
    vec3 c = toSrgb(texture2D(tScene, vUv).rgb);
    if (useInset > 0.5) {
      vec2 lo = insetRect.xy;
      vec2 hi = insetRect.xy + insetRect.zw;
      // Pixel rows count down from the top, as images do.
      vec2 p = vec2(px.x, size.y - px.y);
      if (p.x >= lo.x - 1.0 && p.x < hi.x + 1.0 && p.y >= lo.y - 1.0 && p.y < hi.y + 1.0) {
        if (p.x < lo.x || p.x >= hi.x || p.y < lo.y || p.y >= hi.y) {
          c = frameColor;
        } else {
          // A mirror: flipped left to right.
          vec2 uv = vec2(1.0 - (p.x - lo.x) / insetRect.z, 1.0 - (p.y - lo.y) / insetRect.w);
          c = toSrgb(texture2D(tInset, uv).rgb);
        }
      }
    }
    gl_FragColor = vec4(nearest(c), 1.0);
  }
`;

export interface Inset {
  camera: THREE.Camera;
  /** Pixel rectangle from the top-left of the frame. */
  x: number;
  y: number;
  width: number;
  height: number;
}

function target(w: number, h: number): THREE.WebGLRenderTarget {
  return new THREE.WebGLRenderTarget(w, h, {
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    depthBuffer: true,
    type: THREE.UnsignedByteType,
  });
}

export class PixelRenderer {
  readonly renderer: THREE.WebGLRenderer;
  private readonly quad: THREE.Mesh;
  private readonly quadScene = new THREE.Scene();
  private readonly quadCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly material: THREE.ShaderMaterial;
  private targets = new Map<string, THREE.WebGLRenderTarget>();

  constructor(canvas: HTMLCanvasElement, opts: { preserveDrawingBuffer?: boolean } = {}) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, preserveDrawingBuffer: opts.preserveDrawingBuffer ?? false, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(1);
    // Uniform values are raw, so the palette stays in sRGB, the space the shader compares in.
    const colors = Object.values(PALETTE).map((h) => new THREE.Vector3(...hexToSrgb(h)));
    while (colors.length < MAX_COLORS) colors.push(new THREE.Vector3(0, 0, 0));
    this.material = new THREE.ShaderMaterial({
      vertexShader: vertex,
      fragmentShader: fragment,
      uniforms: {
        tScene: { value: null },
        tInset: { value: null },
        insetRect: { value: new THREE.Vector4() },
        useInset: { value: 0 },
        frameColor: { value: new THREE.Vector3(...hexToSrgb(PALETTE.mirrorFrame!)) },
        palette: { value: colors },
        paletteSize: { value: Object.keys(PALETTE).length },
        size: { value: new THREE.Vector2(1, 1) },
      },
      depthTest: false,
      depthWrite: false,
    });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.material);
    this.quad.frustumCulled = false;
    this.quadScene.add(this.quad);
  }

  private rt(key: string, w: number, h: number): THREE.WebGLRenderTarget {
    let t = this.targets.get(key);
    if (!t || t.width !== w || t.height !== h) {
      t?.dispose();
      t = target(w, h);
      this.targets.set(key, t);
    }
    return t;
  }

  private compose(scene: THREE.Scene, camera: THREE.Camera, w: number, h: number, inset?: Inset): void {
    const r = this.renderer;
    // Keyed by size too: a chase view and an inset drawn in one frame must not trade one target back and forth.
    const main = this.rt(`main:${w}x${h}`, w, h);
    r.setRenderTarget(main);
    r.render(scene, camera);
    this.material.uniforms.tScene!.value = main.texture;
    this.material.uniforms.size!.value.set(w, h);
    if (inset) {
      const it = this.rt(`inset:${inset.width}x${inset.height}`, inset.width, inset.height);
      r.setRenderTarget(it);
      r.render(scene, inset.camera);
      this.material.uniforms.tInset!.value = it.texture;
      this.material.uniforms.insetRect!.value.set(inset.x, inset.y, inset.width, inset.height);
      this.material.uniforms.useInset!.value = 1;
    } else {
      this.material.uniforms.useInset!.value = 0;
    }
  }

  /** Draw to the canvas at w x h; CSS scales it up with `image-rendering: pixelated`. */
  renderToCanvas(scene: THREE.Scene, camera: THREE.Camera, w: number, h: number, inset?: Inset): void {
    const r = this.renderer;
    const canvas = r.domElement;
    if (canvas.width !== w || canvas.height !== h) r.setSize(w, h, false);
    this.compose(scene, camera, w, h, inset);
    r.setRenderTarget(null);
    r.setViewport(0, 0, w, h);
    r.render(this.quadScene, this.quadCamera);
  }

  /** Render and read back RGBA rows, top row first. */
  renderToPixels(scene: THREE.Scene, camera: THREE.Camera, w: number, h: number, inset?: Inset): Uint8ClampedArray {
    const r = this.renderer;
    this.compose(scene, camera, w, h, inset);
    const readout = this.rt(`readout:${w}x${h}`, w, h);
    r.setRenderTarget(readout);
    r.render(this.quadScene, this.quadCamera);
    const raw = new Uint8Array(w * h * 4);
    r.readRenderTargetPixels(readout, 0, 0, w, h, raw);
    r.setRenderTarget(null);
    // GL rows run bottom-up; images run top-down.
    const out = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) out.set(raw.subarray((h - 1 - y) * w * 4, (h - y) * w * 4), y * w * 4);
    return out;
  }

  dispose(): void {
    for (const t of this.targets.values()) t.dispose();
    this.material.dispose();
    this.renderer.dispose();
  }
}

export { hexToSrgb };

/** Nearest-neighbour upscale of RGBA pixels. */
export function upscale(px: Uint8ClampedArray, w: number, h: number, k: number): Uint8ClampedArray {
  if (k === 1) return px;
  const out = new Uint8ClampedArray(w * k * h * k * 4);
  const W = w * k;
  for (let y = 0; y < h * k; y++) {
    const sy = Math.floor(y / k);
    for (let x = 0; x < W; x++) {
      const si = (sy * w + Math.floor(x / k)) * 4;
      const di = (y * W + x) * 4;
      out[di] = px[si]!;
      out[di + 1] = px[si + 1]!;
      out[di + 2] = px[si + 2]!;
      out[di + 3] = 255;
    }
  }
  return out;
}
