import { othersFirst } from '../../clock.ts';

/** A pair of pages, from 0. Without one side the page is new, or gone. */
export interface Pairing {
  was?: number;
  now?: number;
}
/**
 * Puts the pages of two versions side by side in their order, so that their scores add up to the most. A pair with the
 * score 0 is none.
 */
export async function align(
  was: number,
  now: number,
  score: (was: number, now: number) => number,
): Promise<Pairing[]> {
  const wide = now + 1;
  const scores = new Float64Array(was * now);
  const best = new Float64Array((was + 1) * wide);
  for (let i = was - 1; i >= 0; i--) {
    for (let j = now - 1; j >= 0; j--) {
      const own = score(i, j);
      scores[i * now + j] = own;
      const pair = own > 0 ? own + (best[(i + 1) * wide + j + 1] ?? 0) : 0;
      best[i * wide + j] = Math.max(pair, best[(i + 1) * wide + j] ?? 0, best[i * wide + j + 1] ?? 0);
    }
    await othersFirst();
  }
  const out: Pairing[] = [];
  for (let [i, j] = [0, 0]; i < was || j < now;) {
    const own = i < was && j < now ? (scores[i * now + j] ?? 0) : 0;
    const here = best[i * wide + j] ?? 0;
    if (own > 0 && here === own + (best[(i + 1) * wide + j + 1] ?? 0)) out.push({ was: i++, now: j++ });
    else if (i < was && (j >= now || here === (best[(i + 1) * wide + j] ?? 0))) out.push({ was: i++ });
    else out.push({ now: j++ });
  }
  return out;
}

/** Longer texts than this are not held against each other line by line: all between the first and the last change is given. */
const MOST_LINES = 600;

/** The lines that are gone and those that are new, without what stands around them. */
export function changedLines(was: string, now: string): { gone: string[]; added: string[] } {
  const lines = (text: string): string[] =>
    text.split('\n').flatMap((l) => (l.trim() === '' ? [] : [l.trim().replaceAll(/\s+/g, ' ')]));
  const [a, b] = [lines(was), lines(now)];
  let from = 0;
  while (from < a.length && from < b.length && a[from] === b[from]) from++;
  let end = 0;
  while (end < a.length - from && end < b.length - from && a.at(-1 - end) === b.at(-1 - end)) end++;
  const [x, y] = [a.slice(from, a.length - end), b.slice(from, b.length - end)];
  if (x.length > MOST_LINES || y.length > MOST_LINES) return { gone: x, added: y };
  const wide = y.length + 1;
  const most = new Uint16Array((x.length + 1) * wide);
  const at = (i: number, j: number): number => most[i * wide + j] ?? 0;
  for (let i = x.length - 1; i >= 0; i--)
    for (let j = y.length - 1; j >= 0; j--)
      most[i * wide + j] = x[i] === y[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
  const out = { gone: [] as string[], added: [] as string[] };
  for (let [i, j] = [0, 0]; i < x.length || j < y.length;) {
    if (i < x.length && j < y.length && x[i] === y[j]) [i, j] = [i + 1, j + 1];
    else if (i < x.length && (j >= y.length || at(i + 1, j) >= at(i, j + 1))) out.gone.push(x[i++] ?? '');
    else out.added.push(y[j++] ?? '');
  }
  return out;
}

/** How much of the words of two pages is the same, from 0 to 1. */
export function likeness(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  const [small, large] = a.size < b.size ? [a, b] : [b, a];
  let both = 0;
  for (const word of small) if (large.has(word)) both++;
  return both / (a.size + b.size - both);
}
