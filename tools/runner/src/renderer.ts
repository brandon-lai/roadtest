/**
 * Frames come from a real browser. The runner starts the bench site's Vite
 * server, opens runner.html in headless Chrome (SwiftShader WebGL, so a
 * machine without a GPU renders the same pixels), and asks it to draw the
 * scene for each `observe`. Sessions and the model harness stay in Node, so
 * provider keys never reach the page.
 */
import { fileURLToPath } from 'node:url';
import type { BenchSession, CourseId, Frame, FrameSource, View } from '@roadtest/bench-city';
import { frameOf, type SceneFrame } from '@roadtest/bench-city/scene';
import type { ClipOverlay, RendererApi } from '@roadtest/bench-city/scene/frames';
import { type Browser, chromium, type Page } from 'playwright-core';
import { createServer, type ViteDevServer } from 'vite';

const BENCH_ROOT = fileURLToPath(new URL('../../../apps/bench', import.meta.url));

export const CHROME_ARGS = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--use-gl=angle', '--ignore-gpu-blocklist'];

declare global {
  interface Window {
    roadtest: RendererApi;
  }
}

export type { ClipOverlay };

export class Renderer {
  private constructor(
    readonly server: ViteDevServer,
    readonly browser: Browser,
    readonly url: string,
  ) {}

  static async start(): Promise<Renderer> {
    const server = await createServer({
      root: BENCH_ROOT,
      configFile: `${BENCH_ROOT}/vite.config.ts`,
      logLevel: 'warn',
      // No HMR or file watching: an edit in the repo must never reload a page mid-batch.
      server: { host: '127.0.0.1', port: 5300 + Math.floor(Math.random() * 400), strictPort: false, hmr: false, watch: null },
    });
    await server.listen();
    const url = server.resolvedUrls?.local[0];
    if (!url) throw new Error('The renderer server did not report a URL');
    const executablePath = process.env.CHROME_PATH;
    const browser = await chromium.launch({ headless: true, args: CHROME_ARGS, ...(executablePath ? { executablePath } : { channel: 'chrome' }) });
    return new Renderer(server, browser, url);
  }

  async page(): Promise<RendererPage> {
    const page = await this.browser.newPage({ viewport: { width: 640, height: 400 } });
    page.on('pageerror', (e) => console.error(`[renderer] ${e.message}`));
    await page.goto(`${this.url}runner.html`);
    await page.waitForFunction(() => window.roadtest?.ready === true, undefined, { timeout: 120_000 });
    return new RendererPage(page);
  }

  async close(): Promise<void> {
    await this.browser.close().catch(() => {});
    await this.server.close().catch(() => {});
  }
}

/** One page renders one session at a time. */
export class RendererPage {
  private openKey: string | null = null;
  constructor(readonly page: Page) {}

  async open(course: CourseId, variant: string): Promise<void> {
    const key = `${course}/${variant}`;
    if (this.openKey === key) return;
    await this.page.evaluate(([c, v]) => window.roadtest.open(c as CourseId, v!), [course, variant] as const);
    this.openKey = key;
  }

  frame(f: SceneFrame, view: View): Promise<Frame> {
    return this.page.evaluate(([fr, v]) => window.roadtest.frame(fr, v), [f, view] as const);
  }

  clipFrame(f: SceneFrame, dt: number, overlay: ClipOverlay): Promise<string> {
    return this.page.evaluate(([fr, d, o]) => window.roadtest.clipFrame(fr, d, o), [f, dt, overlay] as const);
  }

  close(): Promise<void> {
    return this.page.close();
  }
}

/** A FrameSource that snapshots the world when the model asks, then has the page draw it. */
export class BrowserFrameSource implements FrameSource {
  constructor(private readonly page: RendererPage) {}

  async frame(session: BenchSession, view: View): Promise<Frame> {
    // Snapshot first: in real time the world keeps moving while the page draws.
    const f = frameOf(session.world);
    await this.page.open(session.course, session.variant);
    return this.page.frame(f, view);
  }
}
