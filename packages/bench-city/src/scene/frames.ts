/**
 * Frames for the driver: the scene drawn from the driver's seat through the
 * pixel pipeline, read back and encoded as PNG. This is exactly what a model
 * receives from `observe`, and the browser is the only place it is drawn, so
 * batch runs (headless Chromium) and the site produce the same pixels.
 */
import { encodePng, type Inset, PixelRenderer, RENDER, toBase64, upscale } from '@roadtest/render';
import type { Frame, FrameSource } from '../session';
import type { BenchSession, View } from '../session';
import { BenchScene, frameOf } from './index';

const mf = RENDER.modelFrame;

export function mirrorInset(scene: BenchScene): Inset {
  return { camera: scene.rig.mirror, x: mf.mirror.x, y: mf.mirror.y, width: mf.mirror.width, height: mf.mirror.height };
}

/** Draw one driver's-seat view of the scene as it stands, mirror inset included for "front". */
export async function renderDriverView(renderer: PixelRenderer, scene: BenchScene, view: View): Promise<Frame> {
  const cam = scene.rig.camera(view);
  const px = renderer.renderToPixels(scene.scene, cam, mf.width, mf.height, view === 'front' ? mirrorInset(scene) : undefined);
  const k = mf.scale;
  const png = await encodePng(upscale(px, mf.width, mf.height, k), mf.width * k, mf.height * k);
  return { base64: toBase64(png), width: mf.width * k, height: mf.height * k };
}

/** A FrameSource for a session running in this page. */
export class PixelFrameSource implements FrameSource {
  private readonly renderer: PixelRenderer;
  private readonly scenes = new WeakMap<BenchSession, BenchScene>();

  constructor(canvas: HTMLCanvasElement = document.createElement('canvas')) {
    this.renderer = new PixelRenderer(canvas);
  }

  sceneFor(session: BenchSession): BenchScene {
    let scene = this.scenes.get(session);
    if (!scene) {
      scene = new BenchScene(session.world, session.coneCourse);
      this.scenes.set(session, scene);
    }
    return scene;
  }

  async frame(session: BenchSession, view: View): Promise<Frame> {
    const scene = this.sceneFor(session);
    scene.apply(frameOf(session.world), 0);
    return renderDriverView(this.renderer, scene, view);
  }

  dispose(): void {
    this.renderer.dispose();
  }
}

/** What the batch runner's page (apps/bench runner.html) exposes as `window.roadtest`. */
export interface ClipOverlay {
  title: string;
  subtitle: string;
  caption: string | null;
  direction: string | null;
  mark: { text: string; critical: boolean } | null;
  clock: string;
  /** A logged frame (base64 PNG) to show as the driver's view; otherwise it is rendered live. */
  frame?: string | null;
}

export interface RendererApi {
  ready: boolean;
  open(course: 'license-test' | 'cone-course', variant: string): Promise<boolean>;
  frame(f: import('./index').SceneFrame, view: View): Promise<Frame>;
  /** One 270 x 480 clip frame (scaled up later), base64 PNG. */
  clipFrame(f: import('./index').SceneFrame, dt: number, overlay: ClipOverlay): Promise<string>;
}
