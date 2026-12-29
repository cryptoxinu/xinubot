import { changedLines } from '../changed-lines.ts';
import type { Dots } from './draw.ts';
import type { Annotation } from './fields.ts';
import type { PageMark, Rect } from './marks.ts';
import { type SeenPage, linesOf, ownersPart, seenPages } from './read.ts';

/** What is not as it was, or what nobody can say. Pages from 1. */
export interface Unlike {
  page?: number;
  detail: string;
}
export interface Returned {
  pages: { was: number; now: number };
  changes: Unlike[];
  /** What could not be held against the file that was given out. */
  unsure: Unlike[];
  /** Whether something stands in a place to sign. Null: the file has none. It says nothing about who put it there. */
  isMarked: boolean | null;
}

/** Pages that are held against each other. */
const MOST_PAGES = 60;
/** What a pen writes over the edge of its place, in points. Nothing that stood there may be gone. */
const SPILL = 14;
/** Two places are one when they lie no further apart, in points. Another program writes its numbers a little rounded. */
const NEAR = 1.5;
/** The light of a dot, from 0 to 255: so much apart is another one, and something that is darker is ink. */
const [APART, INK] = [70, 150];
/** Squares of so many dots, and how many of them differ in one where something was changed. A digit fills more. */
const [SQUARE, FEW] = [8, 5];
/** What the drawing here leaves out. */
const UNDRAWN = ['shadingFill', 'paintSolidColorImageMask', 'rawFillPath'];
const MOST_LINES = 6;
const LONGEST = 80;

const dense = (text: string): string => text.normalize('NFKC').replaceAll(/\s+/g, '');
const cut = (text: string): string => (text.length > LONGEST ? `${text.slice(0, LONGEST)}…` : text);
const isIn = ([l = 0, b = 0, r = 0, t = 0]: readonly number[], place: Rect, by = 0): boolean =>
  l >= place[0] - by && b >= place[1] - by && r <= place[2] + by && t <= place[3] + by;
const isNear = (a: readonly number[], b: readonly number[]): boolean =>
  a.length === b.length && a.every((n, i) => Math.abs(n - (b[i] ?? Infinity)) <= NEAR);
const textsIn = (page: SeenPage): { str: string; x: number; y: number }[] =>
  page.items.flatMap((item) => {
    if (!('str' in item) || item.str.trim() === '') return [];
    const [, , , , x = 0, y = 0] = item.transform;
    return [{ str: item.str, x: x + item.width / 2, y: y + item.height / 3 }];
  });

/**
 * The boxes that a document of ours leaves empty for a signature: under a bar with the words of `labels`, down to the next
 * line. Where the box stands on the next page, so does its bar once more, and the first one has nothing under it.
 */
function boxesOf(page: SeenPage, labels: readonly string[]): Rect[] {
  const texts = textsIn(page);
  const wanted = new Set(labels.map(dense));
  const paths = page.marks.filter((m) => m.is === 'path');
  return paths.flatMap(({ fill, rect }): Rect[] => {
    const [left, bottom, right, top] = rect;
    if (fill === null || top - bottom < 10 || right - left < 100) return [];
    const inside = texts.filter((t) => t.x > left && t.x < right && t.y > bottom && t.y < top);
    if (!wanted.has(dense(inside.map((t) => t.str).join('')))) return [];
    const lines = paths.flatMap((p) => {
      const [l, b, r, t] = p.rect;
      const isLine = t - b < 2 && Math.abs(l - left) < 2 && Math.abs(r - right) < 2 && b < bottom - 10;
      return isLine ? [b] : [];
    });
    const foot = Math.max(...lines);
    if (!Number.isFinite(foot)) return [];
    const place: Rect = [left, foot, right, bottom];
    return texts.some((t) => isIn([t.x, t.y, t.x, t.y], place)) ? [] : [place];
  });
}

/** Where on a page something is, in words. */
function whereOf([l, b, r, t]: Rect, [left, bottom, right, top]: Rect): string {
  const part = (at: number, names: readonly [string, string, string]): string =>
    names[Math.min(2, Math.max(0, Math.floor(at * 3)))] ?? names[1];
  const down = part((top - (b + t) / 2) / (top - bottom), ['top', 'middle', 'foot']);
  const across = part(((l + r) / 2 - left) / (right - left), [' on the left', '', ' on the right']);
  return `${down === 'middle' ? 'in the' : 'at the'} ${down} of the page${across}`;
}

/** Which part of two drawings of one page differs beside these places. Null: none. */
function differs(a: Dots, b: Dots, view: Rect, places: readonly Rect[]): Rect | null {
  const across = Math.ceil(a.wide / SQUARE);
  const count = new Uint8Array(across * Math.ceil(a.high / SQUARE));
  for (let row = 0; row < a.high; row++)
    for (let col = 0; col < a.wide; col++) {
      const [was, now] = [a.bytes[row * a.wide + col] ?? 255, b.bytes[row * a.wide + col] ?? 255];
      if (Math.abs(was - now) <= APART) continue;
      const [x, y] = [view[0] + (col + 0.5) / a.scale, view[3] - (row + 0.5) / a.scale];
      if (places.some((p) => isIn([x, y, x, y], p))) continue;
      // Around a place there may be more ink than there was, and none that is gone.
      if (now < was && places.some((p) => isIn([x, y, x, y], p, SPILL))) continue;
      const at = Math.floor(row / SQUARE) * across + Math.floor(col / SQUARE);
      count[at] = Math.min(255, (count[at] ?? 0) + 1);
    }
  let [left, top, right, foot] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [i, n] of count.entries()) {
    if (n < FEW) continue;
    const [u, v] = [i % across, Math.floor(i / across)];
    [left, right] = [Math.min(left, u), Math.max(right, u + 1)];
    [top, foot] = [Math.min(top, v), Math.max(foot, v + 1)];
  }
  if (left === Infinity) return null;
  const at = (n: number): number => (n * SQUARE) / a.scale;
  return [view[0] + at(left), view[3] - at(foot), view[0] + at(right), view[3] - at(top)];
}

const NAMES: Readonly<Record<string, string>> = {
  ...{ FreeText: 'a text', Stamp: 'a stamp', Ink: 'a drawing', Highlight: 'a highlight', Text: 'a remark' },
  ...{
    StrikeOut: 'a line through words',
    Underline: 'a line under words',
    Redact: 'a mark for blacking out',
  },
};
/** Of what lies over a page these say nothing that somebody reads on it. */
const SILENT = new Set(['Link', 'Popup']);
const seenOver = (page: SeenPage): Annotation[] =>
  page.over.filter((a) => !SILENT.has(a.subtype) && a.hidden !== true);

/** What of one page is not as it was, beside what stands in the places to sign. */
function heldAgainst(
  was: SeenPage,
  now: SeenPage,
  places: readonly Rect[],
): Pick<Returned, 'changes' | 'unsure'> {
  const page = now.page;
  const [changes, unsure]: [Unlike[], Unlike[]] = [[], []];
  const change = (detail: string): void => void changes.push({ page, detail });
  const free = (rect: readonly number[]): boolean => places.some((p) => isIn(rect, p, SPILL));
  if (now.isDamaged)
    return { changes, unsure: [{ page, detail: 'it is damaged, so it could not be read whole' }] };
  if (!isNear(was.view, now.view))
    return { changes: [{ page, detail: 'the page has another size' }], unsure };

  const pictures = now.marks.filter((m) => m.is === 'picture' && m.on === null);
  const [texts, before] = [textsIn(now), textsIn(was)];
  if (texts.length === 0 && before.length > 0 && pictures.length > 0) {
    const detail =
      'it is a picture, as a scan is, so its words could not be held against those that were given out';
    return { changes, unsure: [{ page, detail }] };
  }
  const outside = (p: SeenPage): string =>
    linesOf(
      p.items.filter((item) => {
        if (!('str' in item)) return true;
        const [, , , , x = 0, y = 0] = item.transform;
        const middle = [x + item.width / 2, y + item.height / 3];
        return !places.some((place) => isIn([...middle, ...middle], place));
      }),
    );
  const { gone, added } = changedLines(outside(was), outside(now));
  for (let i = 0; i < Math.min(MOST_LINES, Math.max(gone.length, added.length)); i++) {
    const [old, fresh] = [gone[i], added[i]];
    if (old === undefined) change(`new: "${cut(fresh ?? '')}"`);
    else change(fresh === undefined ? `gone: "${cut(old)}"` : `"${cut(old)}" now says "${cut(fresh)}"`);
  }
  const more = Math.max(gone.length, added.length) - MOST_LINES;
  if (more > 0) change(`and ${more} more ${more === 1 ? 'line' : 'lines'}`);

  const known = seenOver(was);
  for (const a of seenOver(now)) {
    const old = known.find((k) => k.subtype === a.subtype && isNear(k.rect, a.rect));
    const isSigned = a.fieldType === 'Sig' || free(a.rect);
    if (a.subtype === 'Widget') {
      // An empty field that a program for signing puts there shows nothing. The drawing below sees each one that does.
      if (old !== undefined && !isSigned && JSON.stringify(old.fieldValue) !== JSON.stringify(a.fieldValue))
        change(`the field "${cut(a.fieldName ?? '')}" has another value`);
    } else if (old === undefined && !isSigned)
      change(
        `${NAMES[a.subtype] ?? 'something'} was put on it, ${whereOf(a.rect as unknown as Rect, now.view)}`,
      );
  }
  const drawn = was.marks.filter((m) => m.is === 'picture');
  const isNew = (m: PageMark): boolean => !drawn.some((d) => isNear(d.rect, m.rect)) && !free(m.rect);
  const fresh = pictures.find(isNew);
  if (fresh !== undefined) change(`a picture was put on it, ${whereOf(fresh.rect, now.view)}`);

  if (changes.length === 0) {
    const other = differs(was.dots, now.dots, now.view, places);
    if (other !== null) change(`it looks different ${whereOf(other, now.view)}, with the same words`);
  }
  if (UNDRAWN.some((step) => now.steps.has(step) && !was.steps.has(step)))
    unsure.push({ page, detail: 'something is drawn on it that cannot be judged here' });
  return { changes, unsure };
}

/** Whether there is more ink in these places than there was. */
function isInked(was: SeenPage, now: SeenPage, places: readonly Rect[]): boolean {
  if (seenOver(now).some((a) => places.some((p) => isIn(a.rect, p, SPILL)) && a.subtype !== 'Widget'))
    return true;
  const { bytes, wide, high, scale } = now.dots;
  if (was.dots.wide !== wide || was.dots.high !== high) return false;
  let n = 0;
  for (const [l, b, r, t] of places)
    for (let row = Math.ceil((now.view[3] - t) * scale) + 2; row < (now.view[3] - b) * scale - 2; row++)
      for (let col = Math.ceil((l - now.view[0]) * scale); col < (r - now.view[0]) * scale; col++) {
        const at = row * wide + col;
        if ((bytes[at] ?? 255) < INK && (was.dots.bytes[at] ?? 255) >= INK) n++;
      }
  return n >= FEW;
}

/**
 * Holds a file that came back against the one that was given out: every page by its words, by what lies over it and by how
 * it looks, all but the places to sign. `labels`: the words over the empty boxes of a document of ours.
 */
export async function returnedPages(old: Buffer, next: Buffer, labels: readonly string[]): Promise<Returned> {
  const before = new Map<number, SeenPage>();
  const first = (count: number): number[] =>
    Array.from({ length: Math.min(count, MOST_PAGES) }, (_, i) => i + 1);
  const was = await seenPages(old, first, (page) => before.set(page.page, page));
  const { owners } = await ownersPart(old, (n) => n <= MOST_PAGES);
  const out: Returned = { pages: { was, now: 0 }, changes: [], unsure: [], isMarked: null };
  const { changes, unsure } = out;
  const now = await seenPages(next, first, (page) => {
    const own = before.get(page.page);
    if (own === undefined) return;
    const places = [
      ...boxesOf(own, labels),
      ...[...owners.values()].flatMap((o) => (o.page === page.page ? [o.rect as unknown as Rect] : [])),
    ];
    const found = heldAgainst(own, page, places);
    changes.push(...found.changes);
    unsure.push(...found.unsure);
    if (places.length > 0) out.isMarked = out.isMarked === true || isInked(own, page, places);
    before.delete(page.page);
  });
  out.pages.now = now;
  if (now > was) changes.push({ detail: `it has ${now - was} more ${now - was === 1 ? 'page' : 'pages'}` });
  if (now < was)
    changes.push({ detail: `${was - now} ${was - now === 1 ? 'page is' : 'pages are'} missing` });
  if (Math.min(was, now) > MOST_PAGES)
    unsure.push({ detail: `only the first ${MOST_PAGES} pages were looked at` });
  return out;
}

/** A word with a letter, a figure or a sign of money in it. The rest are lines of a table and signs of a list. */
const SAYS = /[\p{L}\p{N}\p{Sc}]/u;
const wordsIn = (pages: readonly string[]): string =>
  pages
    .join('\n')
    .split(/\s+/)
    .filter((word) => SAYS.test(word))
    .join('\n');
/** The same for two files that are not both PDF files: by their words alone, one after the other. */
export function returnedWords(old: readonly string[], next: readonly string[]): Returned {
  const { gone, added } = changedLines(wordsIn(old), wordsIn(next));
  const say = (what: string, words: readonly string[]): Unlike[] =>
    words.length === 0 ? [] : [{ detail: `${what}: "${cut(words.join(' '))}"` }];
  const [pages, unsure] = [{ was: old.length, now: next.length }, []];
  return { pages, changes: [...say('gone', gone), ...say('new', added)], unsure, isMarked: null };
}
