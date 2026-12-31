import type { PageArea } from '@xinu/proto';
import type { WordsLine } from '../../documents/pdf/words.ts';
import type { Place } from '../types.ts';
import type { MacWord } from './reading.ts';
import { type Target, hitsIn } from '../../documents/pdf/targets.ts';

/** Around a word, in parts of the page: letters reach a little out of the box that a reader gives them. */
const AROUND = 0.003;
/** Two places that share so much of the smaller one are one. */
const SHARED = 0.5;

const within = (n: number): number => Math.min(1, Math.max(0, n));
const wider = ({ left, top, right, bottom }: PageArea, by: number): PageArea => ({
  ...{ left: within(left - by), top: within(top - by) },
  ...{ right: within(right + by), bottom: within(bottom + by) },
});
const both = (a: PageArea, b: PageArea): PageArea => ({
  ...{ left: Math.min(a.left, b.left), top: Math.min(a.top, b.top) },
  ...{ right: Math.max(a.right, b.right), bottom: Math.max(a.bottom, b.bottom) },
});
const sizeOf = (a: PageArea): number => Math.max(0, a.right - a.left) * Math.max(0, a.bottom - a.top);
const sharedOf = (a: PageArea, b: PageArea): number =>
  sizeOf({
    ...{ left: Math.max(a.left, b.left), top: Math.max(a.top, b.top) },
    ...{ right: Math.min(a.right, b.right), bottom: Math.min(a.bottom, b.bottom) },
  });
/** Whether two words stand on one line, so that the blank between them goes too. */
function isBeside(a: PageArea, b: PageArea): boolean {
  const height = Math.min(a.bottom - a.top, b.bottom - b.top);
  const over = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  const gap = Math.max(a.left, b.left) - Math.min(a.right, b.right);
  return over > height / 2 && gap < 3 * Math.max(a.bottom - a.top, b.bottom - b.top);
}

/** Whether most of a place lies in one of these. */
export const isIn = (area: PageArea, all: readonly PageArea[]): boolean =>
  all.some((a) => sharedOf(area, a) >= SHARED * sizeOf(area));

/** The words of a text that a target touches, by the place of each in the text. */
function touched(words: readonly string[], targets: readonly Target[], isRecognised: boolean): number[][] {
  const starts: number[] = [];
  let text = '';
  for (const w of words) {
    starts.push(text.length);
    text += `${w} `;
  }
  return hitsIn(text, targets, isRecognised).map(({ from, to }) =>
    words.flatMap((w, i) => ((starts[i] ?? 0) < to && (starts[i] ?? 0) + w.length > from ? [i] : [])),
  );
}

export interface FoundOn {
  areas: PageArea[];
  /** How often a target stands here, also where nobody can tell the place. */
  count: number;
  /** How often every word of it has a place. */
  located: number;
}
/** Where the words of the file itself hold a target. */
export function inWords(words: readonly MacWord[], targets: readonly Target[]): FoundOn {
  const out: FoundOn = { areas: [], count: 0, located: 0 };
  for (const hit of touched(
    words.map((w) => w.text),
    targets,
    false,
  )) {
    const areas = hit.flatMap((i) => words[i]?.area ?? []);
    out.count++;
    if (areas.length === hit.length && hit.length > 0) out.located++;
    out.areas.push(...onLines(areas));
  }
  return out;
}
function onLines(areas: readonly PageArea[]): PageArea[] {
  const out: PageArea[] = [];
  for (const area of areas) {
    const last = out.at(-1);
    if (last !== undefined && isBeside(last, area)) out[out.length - 1] = both(last, area);
    else out.push(area);
  }
  return out;
}

/** Where the lines that a program has read off a picture hold a target. A line tells only where it begins and ends. */
export function inLines(lines: readonly WordsLine[], targets: readonly Target[]): FoundOn {
  const pieces = lines.flatMap((line, n) =>
    [...line.text.matchAll(/\S+/g)].map((m) => ({ n, from: m.index, text: m[0] })),
  );
  const out: FoundOn = { areas: [], count: 0, located: 0 };
  for (const hit of touched(
    pieces.map((p) => p.text),
    targets,
    true,
  )) {
    out.count++;
    out.located++;
    const byLine = new Map<number, { from: number; to: number }>();
    for (const piece of hit.flatMap((i) => pieces[i] ?? [])) {
      const [was, to] = [byLine.get(piece.n), piece.from + piece.text.length];
      byLine.set(piece.n, {
        from: Math.min(was?.from ?? piece.from, piece.from),
        to: Math.max(was?.to ?? 0, to),
      });
    }
    for (const [n, span] of byLine) {
      const line = lines[n];
      if (line !== undefined) out.areas.push(partOf(line, span));
    }
  }
  return out;
}
/** Letters are not all as wide, so what a part of a line takes is guessed with room at both ends. */
const ROOM = 1.5;
function partOf({ text, corners }: WordsLine, { from, to }: { from: number; to: number }): PageArea {
  const [a = [0, 0], b = [0, 0], c = [0, 0], d = [0, 0]] = corners;
  const at = (n: number): number => within(n / text.length);
  const [start, end] = [from === 0 ? 0 : at(from - ROOM), to >= text.length ? 1 : at(to + ROOM)];
  const between = (p: [number, number], q: [number, number], n: number): [number, number] => [
    p[0] + (q[0] - p[0]) * n,
    p[1] + (q[1] - p[1]) * n,
  ];
  // The corners go round from the upper left one, so the lower side runs the other way.
  const all = [between(a, b, start), between(a, b, end), between(d, c, start), between(d, c, end)];
  const [xs, ys] = [all.map((p) => p[0]), all.map((p) => p[1])];
  return {
    ...{ left: within(Math.min(...xs)), top: within(Math.min(...ys)) },
    ...{ right: within(Math.max(...xs)), bottom: within(Math.max(...ys)) },
  };
}

/** One list in the order of the pages, each place once. What both have found is shown as found in the text. */
export function together(all: readonly Place[]): Place[] {
  const out: Place[] = [];
  for (const place of all) {
    const area = place.by === 'owner' ? place.area : wider(place.area, AROUND);
    const at = out.findIndex(
      (o) =>
        o.page === place.page &&
        o.by !== 'owner' &&
        place.by !== 'owner' &&
        sharedOf(o.area, area) >= SHARED * Math.min(sizeOf(o.area), sizeOf(area)),
    );
    const same = out[at];
    if (same === undefined) out.push({ ...place, area });
    else out[at] = { ...same, area: both(same.area, area) };
  }
  const round = (n: number): number => Math.round(n * 1e5) / 1e5;
  return out
    .map((p) => ({
      ...p,
      area: {
        ...{ left: round(p.area.left), top: round(p.area.top) },
        ...{ right: round(p.area.right), bottom: round(p.area.bottom) },
      },
    }))
    .sort((a, b) => a.page - b.page || a.area.top - b.area.top || a.area.left - b.area.left);
}
