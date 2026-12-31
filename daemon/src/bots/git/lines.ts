import type { JsonObject } from '@xinu/proto';

/** What to put in the place of the lines `from` to `to` (not included) of the old text. */
export interface Hunk {
  from: number;
  to: number;
  lines: readonly string[];
}

/** With each line keeps its end, so that putting them together gives the same bytes. */
export const linesOf = (text: string): string[] => (text === '' ? [] : text.split(/(?<=\n)/));

/** Beyond this many changes the rest counts as one change: a rewritten text needs no fine comparison. */
const MAX_EDITS = 2000;

/** The changes that lead from one text to the other, in order (Myers, the greedy form). */
export function hunksOf(a: readonly string[], b: readonly string[]): Hunk[] {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let [endA, endB] = [a.length, b.length];
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) [endA, endB] = [endA - 1, endB - 1];
  const [left, right] = [a.slice(start, endA), b.slice(start, endB)];
  if (left.length === 0 && right.length === 0) return [];
  const kept = samePairs(left, right);
  if (kept === null) return [{ from: start, to: endA, lines: right }];
  const hunks: Hunk[] = [];
  let [i, j] = [0, 0];
  for (const [x, y] of [...kept, [left.length, right.length] as const]) {
    if (x > i || y > j) hunks.push({ from: start + i, to: start + x, lines: right.slice(j, y) });
    [i, j] = [x + 1, y + 1];
  }
  return hunks;
}

/** The lines that both keep, as pairs of their places; null when there are too many changes to say. */
function samePairs(a: readonly string[], b: readonly string[]): [number, number][] | null {
  const most = Math.min(a.length + b.length, MAX_EDITS);
  const middle = most + 1;
  const reach = new Int32Array(2 * most + 3);
  const steps: Int32Array[] = [];
  for (let edits = 0; edits <= most; edits++) {
    steps.push(reach.slice(middle - edits - 1, middle + edits + 2));
    for (let k = -edits; k <= edits; k += 2) {
      const down = k === -edits || (k !== edits && at(reach, middle + k - 1) < at(reach, middle + k + 1));
      let x = down ? at(reach, middle + k + 1) : at(reach, middle + k - 1) + 1;
      while (x < a.length && x - k < b.length && a[x] === b[x - k]) x += 1;
      reach[middle + k] = x;
      if (x >= a.length && x - k >= b.length) return pathBack(steps, a.length, b.length);
    }
  }
  return null;
}
const at = (v: Int32Array, i: number): number => v[i] ?? 0;

function pathBack(steps: readonly Int32Array[], endA: number, endB: number): [number, number][] {
  const pairs: [number, number][] = [];
  let [x, y] = [endA, endB];
  for (let edits = steps.length - 1; edits >= 0; edits--) {
    const reach = steps[edits] ?? new Int32Array();
    // The place of diagonal 0 in this copy, which holds the diagonals -edits - 1 to edits + 1.
    const middle = edits + 1;
    const k = x - y;
    const down = k === -edits || (k !== edits && at(reach, middle + k - 1) < at(reach, middle + k + 1));
    const before = down ? k + 1 : k - 1;
    const fromX = edits === 0 ? 0 : at(reach, middle + before);
    const fromY = edits === 0 ? 0 : fromX - before;
    while (x > fromX && y > fromY) pairs.push([--x, --y]);
    [x, y] = [fromX, fromY];
  }
  return pairs.reverse();
}

/**
 * The text of `mine` with the change from `base` to `theirs` made in it too. Null when both changed the same lines, or
 * lines next to each other, unless they made the same change.
 */
export function merged(base: string, mine: string, theirs: string): string | null {
  const lines = linesOf(base);
  const [left, right] = [hunksOf(lines, linesOf(mine)), hunksOf(lines, linesOf(theirs))];
  const all: Hunk[] = [...left];
  for (const h of right) {
    const near = left.filter((l) => l.from <= h.to && h.from <= l.to);
    if (near.length === 0) all.push(h);
    else if (near.length > 1 || !near.every((l) => isSame(l, h))) return null;
  }
  return written(lines, all);
}

/**
 * The same where both changed the same lines: those are taken as `theirs` has them, and everything else that `mine`
 * changed stays, also a line that was put in beside them.
 */
export function mergedTaking(base: string, mine: string, theirs: string): string {
  const lines = linesOf(base);
  const [left, right] = [hunksOf(lines, linesOf(mine)), hunksOf(lines, linesOf(theirs))];
  const stays = left.filter((l) => !right.some((h) => isSame(l, h) || (l.from < h.to && h.from < l.to)));
  return written(lines, [...stays, ...right]);
}

/**
 * What both have left of `base`, with all that either has put in. No two changes stand against each other here: a line that
 * one of them took away is gone, and nothing that somebody wrote is lost. What both have put in at one place stands once.
 */
export function mergedKeeping(base: string, mine: string, theirs: string): string {
  const lines = linesOf(base);
  const taken = new Set<number>();
  const [left, right] = [mine, theirs].map((text) => {
    const put = new Map<number, readonly string[]>();
    for (const h of hunksOf(lines, linesOf(text))) {
      put.set(h.from, h.lines);
      for (let n = h.from; n < h.to; n++) taken.add(n);
    }
    return put;
  }) as [Map<number, readonly string[]>, Map<number, readonly string[]>];
  const parts: string[] = [];
  for (let n = 0; n <= lines.length; n++) {
    const [own, news] = [left.get(n) ?? [], right.get(n) ?? []];
    parts.push(...own, ...news.filter((line) => line.trim() === '' || !own.includes(line)));
    const line = lines[n];
    if (line !== undefined && !taken.has(n)) parts.push(line);
  }
  // A line that ended the one text stands in the middle of the other.
  return parts.map((x, n) => (n < parts.length - 1 && !x.endsWith('\n') ? `${x}\n` : x)).join('');
}

function written(lines: readonly string[], hunks: readonly Hunk[]): string {
  const out: string[] = [];
  const put = (some: readonly string[]): void => {
    // A line that ended the one text stands in the middle of the other.
    if (some.length > 0 && out.length > 0 && out.at(-1)?.endsWith('\n') === false) out.push('\n');
    if (some.length > 0) out.push(some.join(''));
  };
  let from = 0;
  for (const h of [...hunks].sort((a, b) => a.from - b.from || a.to - b.to)) {
    put(lines.slice(from, h.from));
    put(h.lines);
    from = h.to;
  }
  put(lines.slice(from));
  return out.join('');
}
const isSame = (a: Hunk, b: Hunk): boolean =>
  a.from === b.from &&
  a.to === b.to &&
  a.lines.length === b.lines.length &&
  a.lines.every((l, i) => l === b.lines[i]);

/** What a change does, wherever its lines stand by now: the lines it takes, those it puts there, and their neighbours. */
export function wishOf(before: string | null, after: string | null): JsonObject {
  const [a, b] = [linesOf(before ?? ''), linesOf(after ?? '')];
  return {
    ...{ isNew: before === null, isGone: after === null },
    hunks: hunksOf(a, b).map((h) => ({
      ...{ after: a[h.from - 1] ?? null, takes: a.slice(h.from, h.to) },
      ...{ puts: [...h.lines], before: a[h.to] ?? null },
    })),
  };
}

const CONTEXT = 3;
/** Follows a line that ends its file without a line break. */
export const NO_END = '\\ No newline at end of file';
/** The change of one file as people read it. A null stands for a file that is not there. */
export function diffOf(path: string, before: string | null, after: string | null): string {
  const [a, b] = [linesOf(before ?? ''), linesOf(after ?? '')];
  const out = [`--- ${before === null ? '/dev/null' : path}`, `+++ ${after === null ? '/dev/null' : path}`];
  const shown = (sign: string, line: string): string =>
    line.endsWith('\n') ? `${sign}${line.slice(0, -1)}` : `${sign}${line}\n${NO_END}`;
  let shift = 0;
  for (const group of groupsOf(hunksOf(a, b))) {
    const [first, last] = [group[0] as Hunk, group.at(-1) as Hunk];
    const from = Math.max(0, first.from - CONTEXT);
    const to = Math.min(a.length, last.to + CONTEXT);
    const body: string[] = [];
    // One by one, as a file may have more lines than a call takes arguments.
    const put = (sign: string, some: readonly string[]): void => {
      for (const line of some) body.push(shown(sign, line));
    };
    let at = from;
    let added = 0;
    for (const h of group) {
      put(' ', a.slice(at, h.from));
      put('-', a.slice(h.from, h.to));
      put('+', h.lines);
      added += h.lines.length - (h.to - h.from);
      at = h.to;
    }
    put(' ', a.slice(at, to));
    const count = to - from;
    const place = (start: number, n: number): string => `${n === 0 ? start : start + 1},${n}`;
    out.push(`@@ -${place(from, count)} +${place(from + shift, count + added)} @@`, body.join('\n'));
    shift += added;
  }
  return `${out.join('\n')}\n`;
}
function groupsOf(hunks: readonly Hunk[]): Hunk[][] {
  const groups: Hunk[][] = [];
  for (const h of hunks) {
    const last = groups.at(-1);
    if (last !== undefined && h.from - (last.at(-1)?.to ?? 0) <= 2 * CONTEXT) last.push(h);
    else groups.push([h]);
  }
  return groups;
}
