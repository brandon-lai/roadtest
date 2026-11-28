/**
 * The frame renderer for batch runs. tools/runner drives this page in headless
 * Chromium: sessions and the model harness run in Node, and every frame a
 * model is sent is drawn here, by the same code that draws the site.
 *
 * `?preview=<variant>&t=<seconds>` drives the careful reference driver to that
 * time and shows every camera, for checking the renderer by eye.
 */
import { BenchSession, type CourseId, driveScripted, type Frame, type View } from '@roadtest/bench-city';
import { Bitmap, drawText, textWidth, wrap } from '@roadtest/bench-city/card';
import { BenchScene, frameOf, type SceneFrame } from '@roadtest/bench-city/scene';
import { type ClipOverlay, mirrorInset, type RendererApi, renderDriverView } from '@roadtest/bench-city/scene/frames';
import { ChaseCamera, encodePng, hexToSrgb, PALETTE, PixelRenderer, RENDER, toBase64, upscale } from '@roadtest/render';
import * as THREE from 'three';

const renderer = new PixelRenderer(document.createElement('canvas'));
let current: { key: string; session: BenchSession; scene: BenchScene } | null = null;

async function open(course: CourseId, variant: string): Promise<BenchScene> {
  const key = `${course}/${variant}`;
  if (current?.key === key) return current.scene;
  current?.session.free();
  const session = await BenchSession.create({ course, variant, mode: 'paused', driver: { kind: 'scripted', name: 'renderer', label: 'Renderer' } });
  current = { key, session, scene: new BenchScene(session.world, session.coneCourse) };
  clipCam = null;
  return current.scene;
}

function need(): BenchScene {
  if (!current) throw new Error('open(course, variant) first');
  return current.scene;
}

// --- Clip frames: 270 x 480, scaled to 1080 x 1920 by ffmpeg ------------------

const CW = 270;
const CH = 480;
const CHASE_H = 300;
let clipCam: ChaseCamera | null = null;
const rgb = (name: string): [number, number, number] => hexToSrgb(PALETTE[name] ?? (RENDER as unknown as { card: Record<string, string> }).card[name]!).map((v) => Math.round(v * 255)) as [number, number, number];

function blitRaw(dst: Bitmap, px: Uint8ClampedArray, w: number, h: number, x: number, y: number): void {
  for (let j = 0; j < h; j++) dst.data.set(px.subarray(j * w * 4, (j + 1) * w * 4), ((y + j) * dst.width + x) * 4);
}

async function decodeFrame(base64: string): Promise<{ px: Uint8ClampedArray; w: number; h: number }> {
  const blob = await (await fetch(`data:image/png;base64,${base64}`)).blob();
  const bmp = await createImageBitmap(blob);
  const w = RENDER.modelFrame.width;
  const h = RENDER.modelFrame.height;
  const c = new OffscreenCanvas(w, h);
  const ctx = c.getContext('2d')!;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(bmp, 0, 0, w, h);
  return { px: ctx.getImageData(0, 0, w, h).data, w, h };
}

/** A dark band with pixel text, for captions over the picture. */
function band(b: Bitmap, y: number, lines: string[], color: [number, number, number], bg: [number, number, number]): number {
  const lh = 9;
  const h = lines.length * lh + 6;
  for (let j = y; j < y + h; j++)
    for (let i = 0; i < CW; i++) {
      const k = (j * CW + i) * 4;
      b.data[k] = (b.data[k]! * 0.25 + bg[0] * 0.75) | 0;
      b.data[k + 1] = (b.data[k + 1]! * 0.25 + bg[1] * 0.75) | 0;
      b.data[k + 2] = (b.data[k + 2]! * 0.25 + bg[2] * 0.75) | 0;
    }
  lines.forEach((l, i) => b.text(l, 6, y + 4 + i * lh, 'big', color));
  return h;
}

async function clipFrame(f: SceneFrame, dt: number, o: ClipOverlay): Promise<string> {
  const scene = need();
  clipCam ??= new ChaseCamera(CW / CHASE_H);
  scene.apply(f, 0);
  clipCam.update(f.ego.cx, f.ego.cy, f.ego.heading, dt, 13, 10);
  const b = new Bitmap(CW, CH);
  const ink = rgb('cardInk');
  const paper = rgb('cardPaper');
  b.rect(0, 0, CW, CH, ink);
  // Title band.
  b.rect(0, 0, CW, 22, rgb('cardBand'));
  b.text('ROAD TEST', 6, 4, 'big', paper);
  b.text(o.clock, CW - 6 - textWidth(o.clock, 'big'), 4, 'big', paper);
  b.text(o.title.toUpperCase().slice(0, 44), 6, 14, 'small', paper);
  const sub = o.subtitle.toUpperCase();
  b.text(sub, CW - 6 - textWidth(sub, 'small'), 14, 'small', paper);
  // The chase camera.
  const chase = renderer.renderToPixels(scene.scene, clipCam.camera, CW, CHASE_H);
  blitRaw(b, chase, CW, CHASE_H, 0, 22);
  let top = 22;
  if (o.direction) top += band(b, top, wrap(`EXAMINER: ${o.direction}`.toUpperCase(), CW - 12, 'big').slice(0, 2), paper, ink);
  if (o.mark) band(b, top, wrap(o.mark.text.toUpperCase(), CW - 12, 'big').slice(0, 2), o.mark.critical ? rgb('cardPaper') : rgb('lampYellow'), o.mark.critical ? rgb('cardFail') : ink);
  if (o.caption) {
    const lines = wrap(`"${o.caption}"`.toUpperCase(), CW - 12, 'big').slice(0, 3);
    band(b, 22 + CHASE_H - (lines.length * 9 + 6), lines, paper, ink);
  }
  // What the driver saw.
  b.text(o.frame ? 'WHAT THE MODEL SAW' : "DRIVER'S SEAT", 7, CHASE_H + 26, 'small', rgb('cardMuted'));
  let view: { px: Uint8ClampedArray; w: number; h: number };
  if (o.frame) view = await decodeFrame(o.frame);
  else {
    const mf = RENDER.modelFrame;
    view = { px: renderer.renderToPixels(scene.scene, scene.rig.front, mf.width, mf.height, mirrorInset(scene)), w: mf.width, h: mf.height };
  }
  blitRaw(b, view.px, view.w, view.h, 7, CH - view.h - 4);
  void drawText;
  return toBase64(await b.png());
}

const api: RendererApi & { previewDone?: boolean; previewError?: string } = {
  ready: true,
  open: async (course, variant) => {
    await open(course, variant);
    return true;
  },
  frame: async (f, view): Promise<Frame> => {
    const scene = need();
    scene.apply(f, 0);
    return renderDriverView(renderer, scene, view);
  },
  clipFrame,
};

declare global {
  interface Window {
    roadtest: typeof api;
  }
}
window.roadtest = api;

// --- Preview for checking the renderer by eye ------------------------------------

const q = new URLSearchParams(location.search);

async function preview(variant: string, t: number): Promise<void> {
  const course: CourseId = variant.startsWith('cone') ? 'cone-course' : 'license-test';
  const session = await BenchSession.create({ course, variant, mode: 'paused', driver: { kind: 'scripted', name: 'careful', label: 'Careful driver' } });
  const advance = session.advance.bind(session);
  session.advance = () => {
    if (session.world.t >= t) session.stop('error', 'preview time reached');
    else advance();
  };
  await driveScripted(session);
  const scene = new BenchScene(session.world, session.coneCourse);
  const f = frameOf(session.world);
  const out = document.getElementById('out')!;
  const show = (label: string, fr: Frame, k = 1) => {
    const fig = document.createElement('figure');
    const img = new Image();
    img.src = `data:image/png;base64,${fr.base64}`;
    img.width = fr.width * k;
    img.height = fr.height * k;
    const cap = document.createElement('figcaption');
    cap.textContent = label;
    fig.append(img, cap);
    out.append(fig);
  };
  // For pixel checks from a probe: hide meshes, re-render the front view, compare.
  (window as unknown as { dbg: unknown }).dbg = { scene, front: () => renderer.renderToPixels(scene.scene, scene.rig.front, RENDER.modelFrame.width, RENDER.modelFrame.height) };
  const only = q.get('only');
  const views: View[] = only === 'front' ? ['front'] : only ? [] : ['front', 'left', 'right', 'rear'];
  for (const v of views) {
    scene.apply(f, 0);
    show(`${v} @ ${session.world.t.toFixed(1)} s`, await renderDriverView(renderer, scene, v), 1);
  }
  if (only === 'clip') {
    current = { key: `${course}/${variant}`, session, scene };
    const png = await clipFrame(f, 0, { title: 'Careful driver', subtitle: 'paused', caption: 'Following the lane at the limit.', direction: 'At the next light, turn left.', mark: { text: 'Critical: ran a red light', critical: true }, clock: '0:42' });
    show('clip', { base64: png, width: CW, height: CH }, 2);
    return;
  }
  scene.apply(f, 0);
  const px = renderer.renderToPixels(scene.scene, scene.chase.camera, RENDER.viewer.width, RENDER.viewer.height);
  show('chase', { base64: toBase64(await encodePng(px, RENDER.viewer.width, RENDER.viewer.height)), width: RENDER.viewer.width, height: RENDER.viewer.height }, 2);
  if (q.get('top')) {
    const span = Number(q.get('top'));
    const cam = new THREE.OrthographicCamera(-span / 2, span / 2, span / 3, -span / 3, 1, 500);
    cam.position.set(f.ego.cx, 120, -f.ego.cy);
    cam.up.set(0, 0, -1);
    cam.lookAt(f.ego.cx, 0, -f.ego.cy);
    cam.layers.enable(1);
    const fog = scene.scene.fog;
    scene.scene.fog = null;
    const tp = renderer.renderToPixels(scene.scene, cam, 480, 320);
    scene.scene.fog = fog;
    show(`top ${JSON.stringify({ x: +f.ego.x.toFixed(1), y: +f.ego.y.toFixed(1), h: +f.ego.heading.toFixed(2) })}`, { base64: toBase64(await encodePng(upscale(tp, 480, 320, 1), 480, 320)), width: 480, height: 320 }, 2);
  }
}

const pv = q.get('preview');
if (pv) {
  preview(pv, Number(q.get('t') ?? 0)).then(
    () => (window.roadtest.previewDone = true),
    (e: unknown) => {
      window.roadtest.previewError = String(e instanceof Error ? e.stack : e);
      document.getElementById('out')!.textContent = window.roadtest.previewError;
    },
  );
}
