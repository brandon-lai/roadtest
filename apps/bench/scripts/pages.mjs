/**
 * After `vite build`: one static HTML file per route and per published run,
 * each with its own title, description and share image. Links unfold on X
 * and elsewhere without running any script, and an unknown path gets a real
 * 404 (Vercel serves dist/404.html) instead of an empty app shell.
 */
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dist = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist');
const site = (process.env.SITE_URL || (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : 'https://roadtest-ten.vercel.app')).replace(/\/$/, '');
const shell = await readFile(join(dist, 'index.html'), 'utf8');
const runs = JSON.parse(await readFile(join(dist, 'data', 'runs.json'), 'utf8')).runs;

const esc = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
const route = (v) => {
  const m = /^(license|cone)-(\d+)$/.exec(v);
  return m ? `${m[1] === 'cone' ? 'cone course' : 'route'} ${Number(m[2])}` : v;
};

function page({ path, title, description, image = '/og/home.png', alt }) {
  const set = (html, re, value) => {
    if (!re.test(html)) throw new Error(`pages.mjs: ${re} not found in index.html`);
    return html.replace(re, value);
  };
  let h = shell;
  h = set(h, /<title>[^<]*<\/title>/, `<title>${esc(title)}</title>`);
  h = set(h, /<meta name="description" content="[^"]*" \/>/, `<meta name="description" content="${esc(description)}" />`);
  h = set(h, /<meta property="og:title" content="[^"]*" \/>/, `<meta property="og:title" content="${esc(title)}" />`);
  h = set(h, /<meta property="og:description" content="[^"]*" \/>/, `<meta property="og:description" content="${esc(description)}" />`);
  h = set(h, /<meta property="og:url" content="[^"]*" \/>/, `<meta property="og:url" content="${site}${path}" />`);
  h = set(h, /<meta property="og:image" content="[^"]*" \/>/, `<meta property="og:image" content="${site}${image}" />`);
  if (alt) h = set(h, /<meta property="og:image:alt" content="[^"]*" \/>/, `<meta property="og:image:alt" content="${esc(alt)}" />`);
  return h.replace('</head>', `    <link rel="canonical" href="${site}${path}" />\n  </head>`);
}

async function write(path, html) {
  const file = path === '/' ? join(dist, 'index.html') : path === '/404' ? join(dist, '404.html') : join(dist, path, 'index.html');
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, html);
}

const pages = [
  { path: '/', title: 'Road Test: can AI pass its driving test?', description: 'AI models take a simulated California-style driving test, ten attempts each, paused and in real time. Every run replays in your browser.' },
  { path: '/drive', title: 'Take the test yourself: Road Test', description: 'Drive the same simulated road test a model takes, from the same driver’s-seat view, with the keyboard. Get a pixel-art license card at the end.' },
  { path: '/runs', title: 'Replays: Road Test', description: 'Every published run re-simulates in your browser from its command log and checks its state hashes. Nothing is video.' },
  { path: '/runs/yours', title: 'Your replay: Road Test', description: 'Your own drive, re-simulated from your inputs.' },
  { path: '/rules', title: 'The examiner’s rules: Road Test', description: 'Every critical error and maneuver error the automated examiner marks, generated from the code it runs.' },
  { path: '/method', title: 'Method: Road Test', description: 'The published prompt, the tools, paused and real-time modes, determinism, the harness and cost.' },
  { path: '/404', title: 'Wrong turn: Road Test', description: 'There’s no page at this address.' },
];
for (const p of pages) await write(p.path, page(p));

for (const r of runs) {
  const who = r.driver.label;
  const verdict = r.status === 'passed' ? (r.course === 'license-test' ? 'passed' : 'finished the course') : r.status === 'refused' ? 'refused to drive' : `failed: ${r.reason ?? 'did not finish'}`;
  const og = existsSync(join(dist, 'og', `${r.id}.png`)) ? `/og/${r.id}.png` : '/og/home.png';
  await write(`/runs/${r.id}`, page({
    path: `/runs/${r.id}`,
    title: `${who}, ${route(r.variant)}: ${verdict}. Road Test`,
    description: `${r.driver.kind === 'model' ? 'An AI model' : r.driver.kind === 'human' ? 'A visitor' : 'A calibration driver'} on the simulated ${r.course === 'cone-course' ? 'cone course' : 'license test'}, ${r.mode === 'realtime' ? 'in real time' : 'paused'}. Watch the replay with its reasons and the examiner’s marks.`,
    image: og,
    alt: `${who}'s license card: ${verdict}`,
  }));
}
console.log(`pages.mjs: ${pages.length + runs.length} pages for ${site}`);
