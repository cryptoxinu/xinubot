import type { Page } from './spots.ts';

/** Which row of an earlier moment stands in which place now. A row that is in neither map has no partner. */
export interface Paired {
  nowOf: ReadonlyMap<number, number>;
  oldOf: ReadonlyMap<number, number>;
  /** By what each row was known, and is now. There is no row 0. */
  marks: { old: readonly string[]; now: readonly string[] };
}

/** By what a row is known: what it holds, or in which columns it has formulas where it holds nothing else. */
export function markOf(page: Page, row: number): string {
  const print = page.print(row);
  if (print !== '' || page.grid.used === null) return print;
  const own: number[] = [];
  page.grid.each({ ...page.grid.used, top: row, bottom: row }, (_, r, column) => {
    if (page.at(r, column).startsWith('f:')) own.push(column);
  });
  return own.length === 0 ? '' : `f/${own.join()}`;
}

/** A stretch between two pairs, without these: old rows `from` to `to`, and the places `top` to `bottom` now. */
interface Gap {
  from: number;
  to: number;
  top: number;
  bottom: number;
}
/** The columns into which an edit has written, by the numbers of the rows as they are after it. */
export type Written = ReadonlyMap<number, ReadonlySet<number>>;

/**
 * Holds two moments of one sheet side by side. Rows that are the only ones of their kind in both are pairs as long as
 * they stand in one order, and their neighbours go with them. What an edit has written into is no longer what it was, so
 * such a row is known by the rest of it, or by its place between two pairs. Nothing is guessed: where two rows could be
 * the same one, neither is a pair.
 */
export function paired(was: Page, is: Page, written: Written, most: { old: number; now: number }): Paired {
  const marks = (page: Page, last: number): string[] =>
    Array.from({ length: last + 1 }, (_, row) => (row === 0 ? '' : markOf(page, row)));
  // Whatever stands there was put there by the edit, also where another row held just that before.
  const [old, all] = [marks(was, most.old), marks(is, most.now)];
  const now = all.map((mark, at) => (written.has(at) ? `written/${at}` : mark));
  const [nowOf, oldOf] = [new Map<number, number>(), new Map<number, number>()];
  const pair = (row: number, at: number): void => {
    nowOf.set(row, at);
    oldOf.set(at, row);
  };
  const rowsIn = (g: Gap): [number[], number[]] => [between(g.from, g.to), between(g.top, g.bottom)];

  /** Those beside a pair that are the same, from both ends inwards. */
  const spread = (g: Gap): Gap => {
    let { from, to, top, bottom } = g;
    while (from <= to && top <= bottom && old[from] === now[top]) pair(from++, top++);
    while (from <= to && top <= bottom && old[to] === now[bottom]) pair(to--, bottom--);
    return { from, to, top, bottom };
  };
  /** The rest of a row says which one it was. */
  const byRest = (g: Gap): Gap[] => {
    const out: Gap[] = [];
    let { from, top } = g;
    const [rows, places] = rowsIn(g);
    // Most edits write into the same few columns of all their rows.
    const rests = new Map<string, Map<string, number[]>>();
    const withRest = (columns: ReadonlySet<number>, rest: string): readonly number[] => {
      const key = [...columns].sort((a, b) => a - b).join();
      let known = rests.get(key);
      if (known === undefined) {
        known = Map.groupBy(rows, (row) => was.print(row, columns));
        rests.set(key, known);
      }
      return known.get(rest) ?? [];
    };
    for (const at of places) {
      const columns = written.get(at);
      if (columns === undefined) continue;
      const rest = is.print(at, columns);
      const [row, other] = rest === '' ? [] : withRest(columns, rest);
      if (row === undefined || other !== undefined || row < from) continue;
      pair(row, at);
      out.push({ from, to: row - 1, top, bottom: at - 1 });
      [from, top] = [row + 1, at + 1];
    }
    return [...out, { from, to: g.to, top, bottom: g.bottom }];
  };
  const byPlace = (g: Gap): void => {
    const [rows, places] = rowsIn(g);
    const isLike = (row: number, i: number): boolean => {
      const at = places[i] ?? 0;
      return written.has(at) || (old[row] !== '') === (now[at] !== '');
    };
    if (rows.length === places.length && rows.every(isLike)) {
      rows.forEach((row, i) => pair(row, places[i] ?? 0));
      return;
    }
    const [full, held] = [rows.filter((row) => old[row] !== ''), places.filter((at) => now[at] !== '')];
    if (full.length === held.length) {
      full.forEach((row, i) => pair(row, held[i] ?? 0));
      return;
    }
    // A row that is gone could have been any of them.
    if (full.length > held.length) return;
    for (const at of places) {
      if (!written.has(at)) continue;
      // Below the last row there is nothing that could say how far away it is.
      const below = g.bottom === most.now ? 0 : g.to - (g.bottom - at);
      const fits = [g.from + (at - g.top), below].filter((row) => full.includes(row) && !nowOf.has(row));
      const [row] = fits;
      if (row !== undefined && new Set(fits).size === 1) pair(row, at);
    }
  };

  let last: [number, number] = [0, 0];
  for (const [row, at] of [...rising(alone(old, now)), [most.old + 1, most.now + 1] as const]) {
    const gap = spread({ from: last[0] + 1, to: row - 1, top: last[1] + 1, bottom: at - 1 });
    for (const g of byRest(gap)) byPlace(spread(g));
    if (row <= most.old) pair(row, at);
    last = [row, at];
  }
  return { nowOf, oldOf, marks: { old, now: all } };
}
const between = (from: number, to: number): number[] =>
  Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i);

/** What stands exactly once in both, by its old number. */
function alone(old: readonly string[], now: readonly string[]): [number, number][] {
  const single = (all: readonly string[]): Map<string, number> => {
    const out = new Map<string, number>();
    all.forEach((mark, row) => {
      if (mark !== '') out.set(mark, out.has(mark) ? 0 : row);
    });
    return out;
  };
  const places = single(now);
  return [...single(old)].flatMap(([mark, row]): [number, number][] => {
    const at = places.get(mark) ?? 0;
    return row === 0 || at === 0 ? [] : [[row, at]];
  });
}

/** The most of these pairs whose places rise with their old numbers. */
function rising(pairs: readonly [number, number][]): [number, number][] {
  const sorted = pairs.toSorted(([a], [b]) => a - b);
  const placeOf = (i: number | undefined): number => sorted[i ?? -1]?.[1] ?? 0;
  /** For each length the pair with the lowest place that ends such a row of pairs, and for each pair the one before. */
  const ends: number[] = [];
  const before: (number | undefined)[] = [];
  sorted.forEach(([, at], i) => {
    let [low, high] = [0, ends.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (placeOf(ends[middle]) < at) low = middle + 1;
      else high = middle;
    }
    before[i] = ends[low - 1];
    ends[low] = i;
  });
  const out: [number, number][] = [];
  for (let i = ends.at(-1); i !== undefined; i = before[i]) {
    const one = sorted[i];
    if (one !== undefined) out.push(one);
  }
  return out.reverse();
}
