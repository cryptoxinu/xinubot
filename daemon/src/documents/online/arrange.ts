import { short } from '../answer.ts';
import { type ArrangePlan, linesOf, planArranged, staleAfter } from '../arrange.ts';
import { type ArrangeRows, MOST_ROWS } from '../edits.ts';
import { needsApp } from '../limits.ts';
import { letterOf } from '../refs.ts';
import { indexOf } from '../tables.ts';
import { MOST_LINES } from '../verify.ts';
import type { Book } from '../xlsx/workbook.ts';
import { changedMeanwhile, checkName } from './cells.ts';
import { inWords, lostBySort } from './lost.ts';
import { type Page, type Pages, nameOf, pagesOf } from './spots.ts';
import type { OnlinePlan, Run, SortStep, Watched } from './steps.ts';
import {
  canKeep,
  cellsOf,
  checkRows,
  deletesOf,
  inRows,
  namesOf,
  plain,
  printsOf,
  readersOn,
  taken,
  toldOf,
  wholesOf,
} from './structure.ts';

/** More rows than that are not sorted in their place. */
const LIMIT_SORTED = 20_000;

/**
 * Rows of a table that go and rows that stand in another order, by the service (rule 15b). Which ones is worked out as for
 * a file here. Every formula has to read the same afterwards: one of its own row, or all of the rows.
 */
export async function planArrange(now: Book, base: Book, change: ArrangeRows): Promise<OnlinePlan> {
  const plan = await planArranged(base, change);
  const [was, pages] = [await pagesOf(base), await pagesOf(now)];
  const old = [...was.values()].find((p) => p.name === plan.sheet);
  const page = old === undefined ? undefined : pages.get(old.online.id);
  if (old === undefined || page === undefined) throw changedMeanwhile([`the sheet "${plan.sheet}" is gone`]);
  checkName(old, page);
  const { table, first, last, gone, order } = plan;
  // Somebody may have added a row or changed one: then these are not the rows that were looked at.
  const rowsOf = (p: Page): string[] => [
    ...[p.print(first - 1), p.print(last + 1)],
    ...wholesOf(p, first, last),
  ];
  const all = rowsOf(old);
  if (rowsOf(page).some((p, i) => p !== all[i]))
    throw changedMeanwhile([`${table.id} does not hold what it held`]);
  if (gone.length > MOST_ROWS) throw needsApp(`one edit takes out at most ${MOST_ROWS} rows`);
  if (last - first >= LIMIT_SORTED) throw needsApp(`${table.id} has more than ${LIMIT_SORTED} rows`);
  if (page.grid.merges.some((m) => m.top <= last && m.bottom >= first))
    throw needsApp(`there are merged cells among the rows of ${table.id}`);
  checkRows(page, first, last);
  if ((change.sort ?? []).length > 0) checkSpills(page, plan);
  const by = keysOf(page, plan, change.sort ?? []);
  checkReaders(now, pages, page, plan, by.length > 0);

  const sheetId = page.online.id;
  const runs = runsOf(gone);
  const { left, right } = table.range;
  const step: SortStep = { step: 'sort', sheetId, top: first, bottom: last - gone.length, left, right, by };
  const goes = taken(now, pages, page, runs);
  const cells = cellsOf(page, [{ row: first, count: last - first + 1 }]);
  // Values can be put back where they stood. A formula reads its own row, and so another one than it did.
  const lost = by.length === 0 ? [] : lostBySort(page, { top: first, bottom: last, left, right });
  const isKept =
    canKeep(cells) && runs.length === 0 && lost.length === 0 && !cells.some((c) => c.holds.startsWith('f:'));
  const canUndo = by.length === 0 ? goes.watched.gone !== undefined : isKept;
  const name = by.length === 0 ? namesOf(runs) : `${letterOf(left)}${first}:${letterOf(right)}${last}`;
  const watched: Watched =
    by.length === 0
      ? goes.watched
      : {
          ...{ is: 'sorted', name: `${page.name}!${name}`, step },
          before: printsOf(page, first, step.bottom, { left, right }),
          ...(runs.length === 0
            ? {}
            : {
                stay: order
                  .toSorted((a, b) => a - b)
                  .flatMap((row) => printsOf(page, row, row, { left, right })),
              }),
          ...(canUndo ? { cells } : {}),
        };
  const diff = [
    ...linesOf({ ...plan, order: order.toSorted((a, b) => a - b) }),
    ...(by.length === 0 ? [] : [{ sheet: page.name, ref: name, before: '', after: orderIn(plan, by) }]),
  ];
  return {
    steps: [...deletesOf(runs, sheetId), ...(by.length === 0 ? [] : [step])],
    ...{
      watched: [...goneOf(page, runs, by.length > 0), watched],
      diff: diff.slice(0, MOST_LINES),
      counts: { cells: diff.length },
    },
    guard: ['arrange', sheetId, gone.map((row) => page.print(row)), by.map((b) => [b.column, b.isDown]), all],
    ...{ ...plain({ pages }), stale: staleAfter(plan), canUndo },
    notes: [
      ...plan.notes,
      ...(by.length === 0 ? toldOf(goes) : inWords(lost)),
      ...(canUndo || lost.length > 0
        ? []
        : ['Undo cannot bring the old rows back. The history of versions at the service has them']),
    ],
  };
}

/** The rows that go, each stretch of them for itself: a service that stops in the middle has taken out some. */
function goneOf(page: Page, runs: readonly Run[], isSorted: boolean): Watched[] {
  if (runs.length < 2 && !isSorted) return [];
  return runs.flatMap(({ row, count }): Watched[] => {
    const wanted = new Map<string, number>();
    for (const print of printsOf(page, row, row + count - 1))
      if (print !== '') wanted.set(print, (wanted.get(print) ?? 0) + 1);
    const rows = [...wanted.keys()];
    if (rows.length === 0) return [];
    return [
      {
        ...{
          is: 'gone',
          name: `${page.name}!${inRows(row, count)}, to be taken out`,
          sheetId: page.online.id,
        },
        ...{ rows, had: rows.map((r) => page.rowsLike(r).length), wanted: [...wanted.values()] },
      },
    ];
  });
}
/** A formula that fills cells beside or below it does so from one row, and an order would tear that apart. */
function checkSpills(page: Page, { first, last, table }: ArrangePlan): void {
  page.grid.each({ ...table.range, top: first, bottom: last }, (cell, row, column) => {
    if (page.online.filled.has(cell))
      throw needsApp(
        `the formula of another cell fills ${nameOf(page, row, column)}, so these rows cannot be sorted. Sort what it reads`,
      );
  });
}

const runsOf = (rows: readonly number[]): Run[] => {
  const out: Run[] = [];
  for (const row of rows.toSorted((a, b) => a - b)) {
    const run = out.at(-1);
    if (run !== undefined && run.row + run.count === row) run.count += 1;
    else out.push({ row, count: 1 });
  }
  return out;
};
const orderIn = ({ table }: ArrangePlan, by: SortStep['by']): string =>
  `sorted by ${by
    .map(
      ({ column, isDown }) =>
        `"${short(table.names[column - table.range.left] ?? '', 80)}", ${isDown ? 'the largest or last' : 'the smallest or first'} on top`,
    )
    .join(', then by ')}`;

/** The columns of an order. The service sorts what the cells hold, so that has to be what was read out of them. */
function keysOf(
  page: Page,
  { table, order }: ArrangePlan,
  sort: NonNullable<ArrangeRows['sort']>,
): SortStep['by'] {
  return sort.map(({ field, dir }) => {
    const i = indexOf(table, field);
    if (i < 0) throw needsApp(`a sheet online is sorted by whole columns, and "${field}" is a part of one`);
    const column = table.range.left + i;
    const kinds = new Set<string>();
    for (const row of order) {
      const holds = page.at(row, column);
      const read = table.column(i).value(page.grid.find(row, column)).kind;
      if (holds.startsWith('s:') && read !== 'text')
        throw needsApp(
          `${nameOf(page, row, column)} holds a text that is read as something else, and the service sorts it as a text`,
        );
      if (holds !== '') kinds.add(read);
    }
    if (kinds.size > 1)
      throw needsApp(`"${field}" holds values of several kinds, which each program sorts in its own way`);
    return { column, isDown: dir === 'desc' };
  });
}
/** Refuses what would make a formula read other cells than it did. */
function checkReaders(now: Book, pages: Pages, on: Page, plan: ArrangePlan, isSorted: boolean): void {
  const { first, last } = plan;
  const gone = new Set(plan.gone);
  for (const { page, row, column, reads } of readersOn(now, pages, on))
    for (const { top, bottom, moves } of reads) {
      if (bottom < first || top > last) continue;
      const isInside = page === on && row >= first && row <= last;
      if (isInside && gone.has(row)) continue;
      const [isNear, isFast] = [moves[0] || moves[2], !moves[0] || !moves[2]];
      const isOwn = isInside && top === row && bottom === row;
      if (isOwn && !(isSorted && isFast)) continue;
      // One that moves with its row would read as many rows further on.
      if (top <= first && bottom >= last && !(isInside && isSorted && isNear)) continue;
      throw needsApp(
        `the formula in ${nameOf(page, row, column)} reads some of the rows that would move or go, and not all of them`,
      );
    }
}
