/** Formatting in the examiner's voice: plain numbers, sentence case, no template punctuation. */

export function clock(t: number): string {
  const s = Math.max(0, Math.floor(t));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function seconds(t: number | null | undefined): string {
  if (t === null || t === undefined) return '—';
  return t < 60 ? `${t.toFixed(1)} s` : `${clock(t)}`;
}

export function percent(x: number): string {
  return `${Math.round(x * 100)}%`;
}

export function routeName(variant: string): string {
  const m = /^(license|cone)-(\d+)$/.exec(variant);
  if (!m) return variant;
  return `${m[1] === 'cone' ? 'Cone course' : 'Route'} ${Number(m[2])}`;
}

export function courseName(course: string): string {
  return course === 'cone-course' ? 'Cone course' : 'License test';
}

export function modeName(mode: string): string {
  return mode === 'realtime' ? 'Real time' : 'Paused';
}

export function longDate(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });
}

export function usd(v: number | null): string {
  if (v === null) return 'Not priced';
  return v < 0.01 ? '< $0.01' : `$${v.toFixed(2)}`;
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

export function capitalise(s: string): string {
  return s ? s[0]!.toUpperCase() + s.slice(1) : s;
}

export function driverKindName(kind: string): string {
  return kind === 'model' ? 'AI model' : kind === 'human' ? 'Visitor' : 'Calibration driver';
}

export const REPO = 'https://github.com/brandon-lai/roadtest';
