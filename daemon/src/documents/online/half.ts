import { endsOf, inOrder, joined } from '../patch/follow.ts';
import { type Names, rewritten } from '../patch/references.ts';
import { hasMarks } from './lost.ts';
import { type Holds, type Page, type Spot, rowOf } from './spots.ts';
import type { KeptCell, Run, Watched } from './steps.ts';
import { cellsOf } from './structure.ts';

type Block = Extract<Watched, { is: 'block' }>;

/** The number of a row once these are put in, from the top down. */
export const downBy = (runs: readonly Run[], at: number): number =>
  runs.reduce((n, { row, count }) => (n >= row ? n + count : n), at);

/**
 * How much of the rows that an undo puts back is there already. A workbook takes the rows and what they hold in several
 * requests, and may say no after some of them. `isIn`: these runs are there. Null: somebody has changed the rows since.
 */
export function backSoFar(page: Page, w: Block): { isIn: Run[]; missing: KeptCell[] } | null {
  const { runs } = w.back;
  const gone = w.gone ?? [];
  const kept = new Map(gone.map((c) => [`${c.row},${c.column}`, c.holds]));
  for (let n = 0; n <= runs.length; n++) {
    const [isIn, isOut] = [runs.slice(0, n), rowsIn(runs.slice(n))];
    const own = rowsIn(isIn);
    // Until the others are in as well, everything below them stands so much further up.
    const rows = w.before.map((print, i) => ({ print, row: w.top + i })).filter((r) => !isOut.has(r.row));
    if (!rows.every(({ print, row }, i) => own.has(row) || page.print(w.top + i) === print)) continue;
    if ([...own].some((row) => hasMarks(page, row))) continue;
    const there = cellsOf(page, isIn);
    if (!there.every((c) => kept.get(`${c.row},${c.column}`) === c.holds)) continue;
    const has = new Set(there.map((c) => `${c.row},${c.column}`));
    return { isIn, missing: gone.filter((c) => !has.has(`${c.row},${c.column}`)) };
  }
  return null;
}
const rowsIn = (runs: readonly Run[]): Set<number> =>
  new Set(runs.flatMap(({ row, count }) => Array.from({ length: count }, (_, i) => row + i)));

/**
 * Where a formula stands that the service has made shorter, and what it holds by itself once some of the rows are back.
 * `on`: the sheet of the formula, `page` that of the rows.
 */
export function shorterNow(
  sheets: readonly string[],
  page: Page,
  isIn: readonly Run[],
  { on, spot, after }: { on: Page; spot: Spot; after: Holds },
): { row: number | null; holds: Holds } {
  const row = rowOf(on, on === page ? { ...spot, row: downBy(isIn, spot.row) } : spot);
  if (isIn.length === 0) return { row, holds: after };
  const known: Names = { sheets: [...sheets], names: new Map(), tables: new Map() };
  const [own, index] = [on, page].map((p) => sheets.indexOf(p.name.toLowerCase())) as [number, number];
  const text = rewritten(after.slice(3), own, known, (cells, all) => {
    const found = all === 'outside' || !all.includes(index) ? null : endsOf(cells);
    if (found === null) return cells;
    const { top, bottom } = found.reach;
    return joined(found.ends, inOrder(found.ends, [downBy(isIn, top), downBy(isIn, bottom)]));
  });
  return { row, holds: `f:=${text}` };
}
