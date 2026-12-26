import type { Step } from '../../connections/files/steps.ts';
import { short } from '../answer.ts';
import { placeText, rangeText } from '../refs.ts';
import type { Book } from '../xlsx/workbook.ts';
import { inWords } from './cells.ts';
import { isInOrder } from './order.ts';
import { type Paired, markOf, paired } from './paired.ts';
import { type Mover, rowBefore } from './rows.ts';
import { type Holds, type Page, fromRow, nameOf, pagesOf } from './spots.ts';
import { inRows } from './structure.ts';

/**
 * What came of an edit beside what it was to do. `hit`: what it was not about and has lost something by it. `misplaced`:
 * new rows that stand in another place, by which nothing is lost. `notKnown`: what is not as it was meant, and nobody can
 * say here what became of it.
 */
export interface Strayed {
  hit: string[];
  misplaced: string[];
  notKnown: string[];
}
type Put = Extract<Step, { step: 'put' }>;
type Sort = Extract<Step, { step: 'sort' }>;
const isMover = (s: Step): s is Mover => s.step === 'insert' || s.step === 'delete';
const MOST = 50;

/** The number that a row has once these steps have moved it. Null: it has gone. */
function rowAfter(moves: readonly Mover[], row: number): number | null {
  let at = row;
  for (const s of moves) {
    if (at < s.row) continue;
    if (s.step === 'insert') at += s.count;
    else if (at < s.row + s.count) return null;
    else at -= s.count;
  }
  return at;
}
/** By what a person knows the row. */
function called(page: Page, row: number): string {
  const { used } = page.grid;
  let own = '';
  if (used !== null)
    page.grid.each({ ...used, top: row, bottom: row }, (cell) => {
      if (own === '') own = page.grid.textOf(cell) ?? '';
    });
  return own === '' ? '' : ` ("${short(own, 60)}")`;
}
const rowName = (page: Page, row: number): string =>
  `${placeText(page.name, inRows(row, 1))}${called(page, row)}`;
const upTo = (n: number): number[] => Array.from({ length: Math.max(0, n) }, (_, i) => i + 1);

/** One sheet before the edit and after it, with the steps of the edit on it. */
interface Case {
  was: Page;
  is: Page;
  steps: readonly Step[];
  /** The service has said that it carried the edit out, and what is read shows it at once. */
  isSure: boolean;
}

/**
 * What an edit has done that it was not to do. A service finds places by their numbers alone, so a row that somebody puts
 * in or takes out in the very moment sends everything below into the row beside its own. `before`: the sheet on which the
 * edit was planned. As long as nobody knows whether the edit has arrived, only that is said which nothing else explains.
 */
export async function strayed(
  before: Book,
  now: Book,
  steps: readonly Step[],
  isSure: boolean,
): Promise<Strayed> {
  const [old, pages] = [await pagesOf(before), await pagesOf(now)];
  const all: Strayed[] = [];
  for (const [id, was] of old) {
    const [own, is] = [steps.filter((s) => s.sheetId === id), pages.get(id)];
    if (is === undefined || own.length === 0) continue;
    const c = { was, is, steps: own, isSure };
    const sort = own.find((s) => s.step === 'sort');
    // Rows in another order stand beside others than before.
    all.push(sort === undefined ? moved(c) : sorted(c, sort));
  }
  const join = (key: keyof Strayed): string[] => all.flatMap((s) => s[key]).slice(0, MOST);
  return { hit: join('hit'), misplaced: join('misplaced'), notKnown: join('notKnown') };
}

function moved(c: Case): Strayed {
  const { was, is, steps } = c;
  const puts = putsOf(steps);
  const [far, written] = [Math.max(0, ...puts.map((p) => p.from ?? 0)), new Map<number, Set<number>>()];
  for (const { to, put } of puts) written.set(to, (written.get(to) ?? new Set()).add(put.column));
  const pairs = paired(was, is, written, {
    old: Math.max(was.bottom, far),
    now: Math.max(is.bottom, ...written.keys()),
  });
  const [a, b] = [ofPuts(c, puts, pairs), ofRows(c, pairs)];
  return {
    hit: [...a.hit, ...b.hit],
    misplaced: ofNew(c, puts, pairs),
    notKnown: [...a.notKnown, ...b.notKnown],
  };
}

/** `from`: the row for which it was meant, by its number before. Null: a new one. `to`: where it is written. */
interface Landed {
  put: Put;
  from: number | null;
  to: number;
}
const putsOf = (steps: readonly Step[]): Landed[] =>
  steps.flatMap((put, i): Landed[] => {
    if (put.step !== 'put') return [];
    const to = rowAfter(steps.slice(i + 1).filter(isMover), put.row);
    const from = rowBefore(steps.slice(0, i).filter(isMover), put.sheetId, put.row);
    return to === null ? [] : [{ put, from, to }];
  });
/** The rows that go, by their numbers before. */
function goneIn(steps: readonly Step[]): number[] {
  const out: number[] = [];
  steps.forEach((s, i) => {
    if (s.step !== 'delete') return;
    const before = steps.slice(0, i).filter(isMover);
    for (let row = s.row; row < s.row + s.count; row++) {
      const from = rowBefore(before, s.sheetId, row);
      if (from !== null) out.push(from);
    }
  });
  return out;
}

/** Values that came into other rows than their own. */
function ofPuts(
  { was, is, steps, isSure }: Case,
  puts: readonly Landed[],
  { nowOf, oldOf }: Paired,
): Omit<Strayed, 'misplaced'> {
  const [hit, notKnown]: [string[], string[]] = [[], []];
  const wanted = new Map(puts.map(({ from, put }) => [`${from ?? 'new'}/${put.column}`, put.holds]));
  const moves = steps.filter(isMover);
  /** Somebody else has put rows in, or taken some out. */
  const isMoved =
    [...nowOf].some(([row, at]) => rowAfter(moves, row) !== at && markOf(was, row) !== '') ||
    upTo(was.bottom).some(
      (row) => !nowOf.has(row) && rowAfter(moves, row) !== null && markOf(was, row) !== '',
    );
  for (const { put, from, to } of puts) {
    if (from === null) continue;
    const { column, holds } = put;
    const [name, own] = [nameOf(is, to, column), oldOf.get(to)];
    const isIn = is.at(to, column) === holds;
    const meant = `was meant for the row${called(was, from) || ` ${from}`}`;
    if (own !== undefined && isIn) {
      const held = was.at(own, column);
      const isLost = fromRow(held, own) !== fromRow(holds, to) && wanted.get(`${own}/${column}`) !== holds;
      if (own !== from && isLost) {
        const isNow = holds === '' ? 'is empty now, which' : 'has the value now that';
        hit.push(`${name}${called(was, own)} held ${inWords(held)} and ${isNow} ${meant}`);
        continue;
      }
    }
    // What a formula reads has other numbers after rows have moved, so its text says nothing.
    if (holds.startsWith('f:') || (own === from && isIn)) continue;
    const at = nowOf.get(from);
    if (at === to || (at !== undefined && is.at(at, column) === holds)) continue;
    const isAlone = own === undefined && isIn && holds !== '' && is.print(to, columnsAt(puts, to)) === '';
    if (isAlone && at !== undefined) hit.push(`${name} held nothing and has the value now that ${meant}`);
    else if (isSure && isMoved)
      notKnown.push(`${nameOf(was, from, column)}${called(was, from)} has not got what ${meant}`);
  }
  return { hit, notKnown };
}
const columnsAt = (puts: readonly Landed[], to: number): Set<number> =>
  new Set(puts.flatMap((p) => (p.to === to ? [p.put.column] : [])));

/**
 * Rows that went in the place of those that were to go. The steps are taken back on the sheet as it is now: where a row
 * has gone, a gap comes back, and the old rows that are missing between its two neighbours are the ones that went.
 */
function ofRows({ was, is, steps, isSure }: Case, { nowOf, oldOf }: Paired): Omit<Strayed, 'misplaced'> {
  const goes = new Set(goneIn(steps));
  const isFull = (row: number): boolean => markOf(was, row) !== '';
  const left = [...goes].filter((row) => isFull(row) && nowOf.has(row));
  // As long as none of them is still there, nothing else can have gone in its place.
  if (goes.size === 0 || (left.length === 0 && [...goes].some(isFull))) return { hit: [], notKnown: [] };
  const rows: (number | 'gap' | null)[] = upTo(is.bottom).map((at) => oldOf.get(at) ?? null);
  for (const s of steps.toReversed())
    if (s.step === 'insert') rows.splice(s.row - 1, s.count);
    else if (s.step === 'delete') {
      while (rows.length < s.row - 1) rows.push(null);
      rows.splice(s.row - 1, 0, ...Array.from({ length: s.count }, () => 'gap' as const));
    }
  const hit: number[] = [];
  let [above, gaps] = [0, 0];
  for (const row of [...rows, was.bottom + 1]) {
    if (row === 'gap') gaps += 1;
    if (typeof row !== 'number') continue;
    const missing = upTo(row - above - 1)
      .map((n) => above + n)
      .filter((r) => isFull(r) && !nowOf.has(r));
    // More rows are missing than the edit took: somebody else has taken some, and nobody knows which.
    if (missing.length <= gaps) hit.push(...missing.filter((r) => !goes.has(r)));
    [above, gaps] = [row, 0];
  }
  return {
    hit: hit.map((row) => `${rowName(was, row)} is gone, though it was to stay`),
    notKnown:
      isSure && hit.length === 0
        ? left.map((row) => `${rowName(was, row)} was to go and is there still`)
        : [],
  };
}

/** New rows that stand between others than they were to. */
function ofNew(
  { was, is, steps, isSure }: Case,
  puts: readonly Landed[],
  { nowOf, oldOf }: Paired,
): string[] {
  const rows: (number | null)[] = upTo(Math.max(was.bottom, ...steps.map((s) => ('row' in s ? s.row : 0))));
  for (const s of steps)
    if (s.step === 'insert') rows.splice(s.row - 1, 0, ...Array.from({ length: s.count }, () => null));
    else if (s.step === 'delete') rows.splice(s.row - 1, s.count);
  const isFull = (row: number | null | undefined): row is number =>
    typeof row === 'number' && markOf(was, row) !== '' && nowOf.has(row);
  const out: string[] = [];
  for (let from = 0; from < rows.length; from++) {
    if (rows[from] !== null) continue;
    let to = from;
    while (rows[to + 1] === null) to++;
    const at = placeOf(is, { top: from + 1, bottom: to + 1 }, puts, oldOf, isSure);
    const above = rows.slice(0, from).findLast(isFull);
    const below = rows.slice(to + 1).find(isFull);
    from = to;
    if (at === null) continue;
    const name = `the new rows ${placeText(is.name, inRows(at.top, at.bottom - at.top + 1))}`;
    const [over, under] = [nowOf.get(above ?? 0), nowOf.get(below ?? 0)];
    if (above !== undefined && over !== undefined && over > at.bottom)
      out.push(`${name} stand above ${rowName(is, over)}, and were to stand below it`);
    else if (below !== undefined && under !== undefined && under < at.top)
      out.push(`${name} stand below ${rowName(is, under)}, and were to stand above it`);
    else {
      // A row from further up or down stands between them and the one beside which they were to be.
      const next = upTo(at.top - 1)
        .map((n) => oldOf.get(at.top - n))
        .find(isFull);
      if (above !== undefined && next !== undefined && next !== above)
        out.push(`${name} stand below ${rowName(was, next)}, and were to stand below ${rowName(was, above)}`);
    }
  }
  return out;
}
interface Place {
  top: number;
  bottom: number;
}
/** Where new rows of ours stand: at the numbers that they had, or where alone what they hold is found. */
function placeOf(
  is: Page,
  { top, bottom }: Place,
  puts: readonly Landed[],
  oldOf: Paired['oldOf'],
  isSure: boolean,
): Place | null {
  const own = puts.filter((p) => p.to >= top && p.to <= bottom && !/^(?:f:|$)/.test(p.put.holds));
  const isOurs = (by: number): boolean =>
    upTo(bottom - top + 1).every((n) => !oldOf.has(top + n - 1 + by)) &&
    own.every(({ put, to }) => is.at(to + by, put.column) === put.holds);
  const [first] = own;
  // Empty rows look like those of anybody else.
  if (first === undefined)
    return isSure && isOurs(0) && upTo(bottom - top + 1).every((n) => is.print(top + n - 1) === '')
      ? { top, bottom }
      : null;
  if (isOurs(0)) return { top, bottom };
  const found = is
    .rowsWith(first.put.column, first.put.holds)
    .map((row) => row - first.to)
    .filter(isOurs);
  const [by] = found;
  return by === undefined || found.length > 1 ? null : { top: top + by, bottom: bottom + by };
}

/** An order that took in other rows than those that it was for, or left some of them out. */
function sorted({ was, is, steps, isSure }: Case, sort: Sort): Strayed {
  const of = { left: sort.left, right: sort.right };
  const goes = new Set(goneIn(steps));
  const before = steps.slice(0, steps.indexOf(sort)).filter(isMover);
  const own = new Set(
    upTo(sort.bottom - sort.top + 1).flatMap((n) => rowBefore(before, sort.sheetId, sort.top + n - 1) ?? []),
  );
  const [old, now] = [placesOf(was, of), placesOf(is, of)];
  /** Every row that stands once in both, with its old number and its place now, from the top down. */
  const both = [...old]
    .flatMap(([print, row]) => {
      const at = now.get(print) ?? null;
      return row === null || at === null ? [] : [{ row, at }];
    })
    .sort((a, b) => a.at - b.at);
  const [hit, notKnown]: [string[], string[]] = [[], []];
  // The service took rows out by their numbers first.
  const isThere = (row: number): boolean => both.some((b) => b.row === row);
  const left = [...goes].filter(isThere);
  const missing = [...old].flatMap(([print, row]) =>
    row === null || goes.has(row) || now.has(print) ? [] : [row],
  );
  if (isSure && left.length > 0) {
    if (missing.length === left.length)
      hit.push(...missing.map((row) => `${rowName(was, row)} is gone, though it was to stay`));
    else notKnown.push(...left.map((row) => `${rowName(was, row)} was to go and is there still`));
  }

  const ours = both.filter((b) => own.has(b.row));
  const [first, last] = [ours[0]?.at ?? 0, ours.at(-1)?.at ?? 0];
  const [lowest, highest] = [Math.min(...own), Math.max(...own)];
  const among = both.filter(
    ({ row, at }) =>
      !own.has(row) && !goes.has(row) && at > first && at < last && (row < lowest || row > highest),
  );
  const isOld = ours.every(({ row }, i) => i === 0 || row > (ours[i - 1]?.row ?? 0));
  const isDone = isInOrder(
    is,
    ours.map((b) => b.at),
    sort.by,
    isOld,
  );
  hit.push(
    ...among.map(({ row }) => `${rowName(was, row)} was sorted among the rows, though it is none of them`),
  );
  if (isDone || (isOld && !isSure)) return { hit, misplaced: [], notKnown };
  const out = ours.filter(({ at }) => at < sort.top || at > sort.bottom);
  if (out.length > 0)
    hit.push(...out.map(({ row }) => `${rowName(was, row)} was left out when the rows were sorted`));
  else if (isSure && among.length === 0)
    notKnown.push(`${placeText(is.name, rangeText(sort))} is not in the order that was asked for`);
  return { hit, misplaced: [], notKnown };
}
/** The row of everything that these columns hold, or null where several rows hold the same. */
function placesOf(page: Page, of: { left: number; right: number }): Map<Holds, number | null> {
  const out = new Map<Holds, number | null>();
  for (const row of upTo(page.bottom)) {
    const print = page.print(row, undefined, of);
    if (print !== '') out.set(print, out.has(print) ? null : row);
  }
  return out;
}
