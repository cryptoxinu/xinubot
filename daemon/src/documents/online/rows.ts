import { ANY_FORMULA, type InBook, type RowHolds, type Step } from '../../connections/files/steps.ts';
import { needsApp } from '../limits.ts';
import type { Page, Pages } from './spots.ts';

export type Mover = Extract<Step, { step: 'insert' | 'delete' }>;
/**
 * The number that a row had before these steps moved it, for each step speaks of the rows that those before it have left.
 * Null: it is one of the new rows.
 */
export function rowBefore(moved: readonly Mover[], sheetId: number, row: number): number | null {
  let at = row;
  for (const s of moved.toReversed()) {
    if (s.sheetId !== sheetId || at < s.row) continue;
    if (s.step === 'delete') at += s.count;
    else if (at < s.row + s.count) return null;
    else at -= s.count;
  }
  return at;
}

/** Of one row: the columns that are written, and whether all of it goes or moves. */
interface Care {
  page: Page;
  row: number;
  puts: Set<number>;
  isWhole: boolean;
  isGone: boolean;
}
/** Letters of what the parser says of these rows. Its whole answer may have twice as many. */
const MOST_COMPARED = 2_000_000;
/** So many empty columns beside the last one have to be empty still in a row that goes. */
const BESIDE = 26;

/**
 * What the service has to hold still when the change goes out: the rows that it writes into, takes out or moves, and those
 * beside them, by the numbers that they have before it. A place is found by its number alone there, so a row that somebody
 * puts in at the last moment has to be seen (rule 34).
 */
export function rowsFor(pages: Pages, steps: readonly Step[]): RowHolds[] {
  const all = new Map<string, Care>();
  const moved: Mover[] = [];
  const care = (
    sheetId: number,
    now: number,
    how: Partial<Omit<Care, 'puts'>> & { column?: number },
  ): void => {
    const [page, row] = [pages.get(sheetId), rowBefore(moved, sheetId, now)];
    if (page === undefined || row === null || row < 1 || row > page.online.rows) return;
    const key = `${sheetId}/${row}`;
    const own = all.get(key) ?? { page, row, puts: new Set(), isWhole: false, isGone: false };
    if (how.column !== undefined) own.puts.add(how.column);
    all.set(key, {
      ...own,
      isWhole: own.isWhole || how.isWhole === true,
      isGone: own.isGone || how.isGone === true,
    });
  };
  const run = (
    sheetId: number,
    { from, to }: { from: number; to: number },
    how: Parameters<typeof care>[2],
  ): void => {
    care(sheetId, from - 1, {});
    for (let row = from; row <= to; row++) care(sheetId, row, how);
    care(sheetId, to + 1, {});
  };
  for (const s of steps)
    switch (s.step) {
      case 'put':
        care(s.sheetId, s.row, { column: s.column });
        break;
      case 'insert':
        run(s.sheetId, { from: s.row, to: s.row - 1 }, {});
        moved.push(s);
        break;
      case 'delete':
        run(s.sheetId, { from: s.row, to: s.row + s.count - 1 }, { isWhole: true, isGone: true });
        moved.push(s);
        break;
      case 'sort':
        run(s.sheetId, { from: s.top, to: s.bottom }, { isWhole: true });
        break;
      case 'add':
        run(s.sheetId, { from: s.row, to: s.row + s.rows.length - 1 }, { isWhole: true });
    }
  // A row in which nothing else stands is known by the two beside it.
  for (const { page, row, puts, isWhole } of [...all.values()])
    if (!isWhole && puts.size > 0 && page.print(row, puts) === '')
      for (const beside of [row - 1, row + 1]) {
        const key = `${page.online.id}/${beside}`;
        if (beside >= 1 && beside <= page.online.rows && !all.has(key))
          all.set(key, { page, row: beside, puts: new Set(), isWhole: false, isGone: false });
      }
  const out = [...all.values()].flatMap(holdsIn);
  const size = out.reduce((n, r) => n + r.holds.reduce((m, h) => m + h.length + 3, 0), 0);
  if (size > MOST_COMPARED)
    throw needsApp(
      'these are too many cells to compare all of them right before the change goes out. Take fewer rows',
    );
  return out;
}
function holdsIn({ page, row, puts, isWhole, isGone }: Care): RowHolds[] {
  const { used } = page.grid;
  const columns = [...puts, ...(used === null ? [] : [used.left, used.right])];
  if (columns.length === 0) return [];
  const left = Math.min(...columns);
  const right = Math.min(page.online.columns, Math.max(...columns) + (isGone ? BESIDE : 0));
  const holds = Array.from({ length: right - left + 1 }, (_, i) => {
    const own = page.at(row, left + i);
    return own.startsWith('f:') && !isWhole && !puts.has(left + i) ? ANY_FORMULA : own;
  });
  return [{ sheetId: page.online.id, row, left, holds }];
}

/** The names of the sheets that the steps are about. */
export function sheetsOf(pages: Pages, steps: readonly Step[]): InBook['sheets'] {
  const used = new Set(steps.map((s) => s.sheetId));
  return [...pages.values()]
    .filter((p) => used.has(p.online.id))
    .map((p) => ({ id: p.online.id, name: p.name }));
}
