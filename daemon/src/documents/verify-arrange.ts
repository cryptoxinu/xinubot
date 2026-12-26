import { type ArrangePlan, areaAfter, linesOf, movedIn, planArranged, staleAfter } from './arrange.ts';
import type { ArrangeRows, DiffLine } from './edits.ts';
import type { Grid } from './grid.ts';
import { failed } from './limits.ts';
import type { Package } from './package.ts';
import { type Range, overlap, parseRange, rangeText, refOf } from './refs.ts';
import {
  MOST_LINES,
  type Side,
  type StatedSpan,
  type Verified,
  cellsOf,
  checkCells,
  checkOutside,
  checkPlaces,
  checkSums,
  valueOf,
} from './verify.ts';
import { FORMULAS, type Mark, PIECES, compareMarks, mapList, marksOf } from './verify-marks.ts';
import type { Book } from './xlsx/workbook.ts';

const NONE: ReadonlySet<string> = new Set();
/** The new number of every row of the old sheet, and nothing for one that is gone. */
function numbersAfter({ first, last, order, gone }: ArrangePlan): (row: number) => number | undefined {
  const own = new Map(order.map((row, i) => [row, first + i]));
  return (row) => (row < first ? row : row > last ? row - gone.length : own.get(row));
}

/** Each row of the old sheet stands at its new place with all that it holds, and no other cell is there. */
function checkGrid(old: Grid, next: Grid, plan: ArrangePlan): void {
  const after = numbersAfter(plan);
  let count = 0;
  for (const { row, column, cell } of cellsOf(old)) {
    const now = after(row);
    if (now === undefined) continue;
    count++;
    const there = next.find(now, column);
    const isSame =
      there >= 0 &&
      valueOf(old, cell) === valueOf(next, there) &&
      old.formulas.get(cell) === next.formulas.get(there);
    if (!isSame)
      throw failed(`${old.name}!${refOf(now, column)} does not hold what stood at ${refOf(row, column)}`);
  }
  for (const _ of cellsOf(next)) count--;
  if (count !== 0) throw failed(`"${old.name}" has more cells than before`);
}

const ROW = /<((?:[\w.-]+:)?)row(?=[\s/>])[^>]*?(?:\/>|>[^]*?<\/\1row>)/g;
/** A row without its number, which it and each of its cells have. */
const withoutNumber = (row: string): string =>
  row
    .replace(/^(<[^>]*?\sr\s*=\s*["'])\d+/, '$1')
    .replaceAll(/(<(?:[\w.-]+:)?c(?=\s)[^>]*?\sr\s*=\s*["'][A-Z]+)\d+/g, '$1');
/** The rows are the same ones to the last letter, but for their numbers: with their heights, formats and marks. */
function areRows(plan: ArrangePlan, was: string, now: string): boolean {
  const [old, next] = [was, now].map((x) => [...x.matchAll(ROW)].map(([row]) => withoutNumber(row)));
  const { first, last, order } = plan;
  if (old?.length !== last - first + 1 || next?.length !== order.length) return false;
  return order.every((row, i) => old[row - first] === next[i]);
}

/** Every place of a text at which it names cells of our sheet. */
function* namedIn(text: string, sheet: string, plan: ArrangePlan): Generator<Range> {
  for (const m of text.matchAll(PIECES)) {
    const { sheet: named, cells } = m.groups ?? {};
    if (cells === undefined) continue;
    const on = named?.replaceAll(/^'|'$/g, '').replaceAll("''", "'") ?? sheet;
    // Several sheets at once hold ours, or may.
    if (on.toLowerCase() !== plan.sheet.toLowerCase() && !on.includes(':')) continue;
    const range = parseRange(cells.replaceAll('$', ''));
    if (range !== null) yield range;
  }
}
/** No formula may read rows that have changed places: its result would be old, and maybe its cells as well. */
async function checkFormulas(old: Book, plan: ArrangePlan): Promise<void> {
  const { first, last } = plan;
  const rows: Range = { top: first, bottom: last, left: 1, right: Infinity };
  const tables = old.tables
    .filter((t) => t.sheet === plan.sheet && overlap(t.range, rows) !== null)
    .map((t) => t.name.toLowerCase());
  for (const { name, part } of old.entries) {
    const grid = part === null ? undefined : (await old.sheet(name))?.grid;
    for (const [cell, text] of grid?.formulas ?? []) {
      const ref = grid?.refOf(cell) ?? '';
      const row = Number(/\d+$/.exec(ref)?.[0]);
      const isInside = name === plan.sheet && row >= first && row <= last;
      const isReading =
        [...namedIn(text, name, plan)].some((r) => overlap(r, rows) !== null) ||
        tables.some((t) => text.toLowerCase().includes(`${t}[`));
      if (isInside || isReading) throw failed(`${name}!${ref} reads rows that have changed places`);
    }
  }
}

const NAMING: Record<string, 'ref' | 'sqref' | undefined> = {
  ...{ dimension: 'ref', mergeCell: 'ref', hyperlink: 'ref', autoFilter: 'ref', table: 'ref' },
  ...{ sortState: 'ref', sortCondition: 'ref', protectedRange: 'sqref', ignoredError: 'sqref' },
  ...{ conditionalFormatting: 'sqref', dataValidation: 'sqref' },
};
/** All that names cells beside the cells themselves speaks of the same rows, or of all of them. */
async function checkAround(
  o: { old: Package; next: Package },
  main: string,
  plan: ArrangePlan,
  book: Book,
): Promise<void> {
  const isOfRows = (r: Range): boolean => r.bottom >= plan.first && r.top <= plan.last;
  const rowsAfter = (r: Range, where: string): [number, number] => {
    const rows = areaAfter(plan, r);
    if (rows === null) throw failed(`${rangeText(r)} in ${where} names some of the rows, and not all`);
    return rows;
  };
  const check = async (part: string, after: (m: Mark) => Mark): Promise<void> => {
    const old = await marksOf(o.old, part);
    compareMarks(part, old.map(after), old, await marksOf(o.next, part));
  };
  const said = await marksOf(o.old, main);
  const names = said.filter((m) => m.name === 'sheet').map((m) => m.attributes['name'] ?? '');
  await check(main, (m) => {
    if (m.name !== 'definedName') return m;
    const scope = names[Number(m.attributes['localSheetId'] ?? 0)] ?? '';
    const text = m.text.replaceAll(PIECES, (...found) => {
      const all = found[0];
      const [range] = namedIn(all, scope, plan);
      if (range === undefined) return all;
      const [top, bottom] = rowsAfter(range, main);
      const next = [
        range.top === top ? [] : [[range.top, top]],
        range.bottom === bottom ? [] : [[range.bottom, bottom]],
      ].flat();
      // The sheet can have a number in its name.
      const at = all.lastIndexOf('!') + 1;
      return (
        all.slice(0, at) +
        all
          .slice(at)
          .replaceAll(/\d+/g, (row) => String(next.find(([was]) => was === Number(row))?.[1] ?? row))
      );
    });
    return { ...m, text };
  });
  for (const { name, part } of book.entries) {
    if (part === null) continue;
    const isOurs = name === plan.sheet;
    const follow =
      (where: string) =>
      (m: Mark): Mark => {
        const key = isOurs ? NAMING[m.name] : undefined;
        const value = key === undefined ? undefined : m.attributes[key];
        if (key !== undefined && value !== undefined) {
          const isHint =
            m.name === 'dimension' &&
            [parseRange(value)].some((r) => r !== null && areaAfter(plan, r) === null);
          if (!isHint)
            return {
              ...m,
              attributes: { ...m.attributes, [key]: mapList(value, (r) => rowsAfter(r, where)) },
            };
        }
        if (isOurs && m.name === 'sqref') return { ...m, text: mapList(m.text, (r) => rowsAfter(r, where)) };
        const leadsTo = m.name === 'hyperlink' ? m.attributes['location'] : undefined;
        if (leadsTo !== undefined && [...namedIn(leadsTo, name, plan)].some(isOfRows))
          throw failed(`a link in ${where} leads to rows that have changed places`);
        // A rule of another sheet that looks at ours.
        if (!isOurs && FORMULAS.has(m.name))
          for (const r of namedIn(m.text, name, plan))
            if (isOfRows(r)) throw failed(`<${m.name}> in ${where} reads rows that have changed places`);
        return m;
      };
    await check(part, follow(part));
    for (const { type, part: to } of o.old.relations(part))
      if (type === 'table' && to !== null) await check(to, follow(to));
  }
}

/**
 * Compares a file whose rows were arranged with the old one (rule 18): the rows that were to go are gone, each other one
 * stands at its new place as it was, and nothing else differs or speaks of a row that is another one now.
 */
export async function verifyArranged(o: {
  old: Book;
  next: Book;
  sides: { old: Side; next: Side };
  /** Missing for a text file. */
  packages?: { old: Package; next: Package };
  main: string;
  change: ArrangeRows;
  manifest: readonly StatedSpan[];
  derived: readonly { sheet: string; ref: string }[];
  /** Parts that went with a signature. */
  gone?: ReadonlySet<string>;
}): Promise<Verified> {
  const { old, next, change, manifest, packages } = o;
  const plan = await planArranged(old, change);
  const places = await checkOutside(o.sides.old, o.sides.next, manifest, o.gone);
  const isMoved = places.filter((p) => p.span.kind === 'row').length === 1;
  if (!isMoved || o.derived.length > 0) throw failed('the rows were not moved in one piece');
  if (packages === undefined) {
    if (places.length !== 1) throw failed('more than one place of the text was changed');
  } else
    checkPlaces(places, o.main, ({ span, was, now }) =>
      span.kind === 'row'
        ? areRows(plan, was, now)
        : span.kind === 'range' && was !== '' && !/[<>"]/.test(now),
    );
  await checkFormulas(old, plan);
  for (const { name, part } of old.entries) {
    if (part === null && packages !== undefined) continue;
    const [a, b] = [await old.sheet(name), await next.sheet(name)];
    if (a === null || b === null) throw failed(`the sheet "${name}" is gone`);
    if (name === plan.sheet) checkGrid(a.grid, b.grid, plan);
    else checkCells(a.grid, b.grid, NONE, NONE);
  }
  if (packages !== undefined) await checkAround(packages, o.main, plan, old);
  await checkSums(old, next);
  const diff: DiffLine[] = [];
  for (const line of linesOf(plan)) {
    if (diff.length >= MOST_LINES) break;
    diff.push(line);
  }
  const counts = { removed: plan.gone.length, moved: movedIn(plan).length };
  return { diff, counts, stale: staleAfter(plan) };
}
