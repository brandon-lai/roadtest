import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
/** The bench site's static files: published runs, data, cards, clips. */
export const PUBLIC = `${ROOT}apps/bench/public`;
/** Unpublished runs: model batches and dry runs land here first (gitignored). */
export const LOCAL_RUNS = `${ROOT}runs`;
