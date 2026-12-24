import { type Decimal, add, compare, format, isClose, magnitude, negate, parse, slackOf } from './decimal.ts';
import type { Placed } from './fit.ts';
import { placeText, refOf } from './refs.ts';
import type { Table } from './tables.ts';

/** Rows and columns that are looked at for figures that somebody worked out and typed. */
const [MOST_ROWS, MOST_COLUMNS] = [500, 24];
/** So many rows have to agree before two columns count as belonging together. */
const LEAST_ROWS = 3;

/**
 * Figures that no formula works out: a typed total, and a typed product or difference in the row of a changed cell. If
 * they fitted before the change they are old after it, and nobody but us can say so.
 */
export function staleBeside(placed: readonly Placed[]): string[] {
  const out = new Set<string>();
  const changed = new Set(placed.map((p) => `${p.cell.sheet}!${p.cell.ref}`));
  for (const p of placed) {
    const { table, holds, grid } = p;
    if (table === undefined || holds === undefined) continue;
    const at = grid.placeOf(p.row);
    if (!table.rows.includes(at)) continue;
    const say = (row: number, column: number, what: string): void => {
      const cell = grid.findIn(row, column);
      if (cell < 0 || grid.formulas.has(cell)) return;
      const ref = refOf(grid.rowNumber(row), column);
      if (changed.has(`${grid.name}!${ref}`)) return;
      out.add(`${placeText(grid.name, ref)} (${grid.shown(cell)}) ${what}`);
    };
    for (const row of table.totalRows) {
      const cell = grid.findIn(row, p.column);
      if (cell >= 0 && holds.value(cell).kind === 'number')
        say(row, p.column, `is a typed total of "${holds.info.name}" and still counts the old value`);
    }
    for (const { column, name, how } of workedOut(table, p.column - table.range.left))
      say(at, table.range.left + column, `is typed and was ${how}; "${name}" was not worked out again`);
  }
  return [...out];
}

const times = (a: Decimal, b: Decimal): Decimal => ({ c: a.c * b.c, e: a.e + b.e });
/** Whether a typed figure is this one, rounded to as many places as it has. */
function isRounded(typed: Decimal, exact: Decimal): boolean {
  const off = magnitude(add(typed, negate(exact)));
  return (
    compare({ c: off.c * 2n, e: off.e }, { c: 1n, e: typed.e }) <= 0 ||
    isClose(typed, exact, slackOf(exact, 1))
  );
}
const WAYS: [how: string, make: (a: Decimal, b: Decimal) => Decimal][] = [
  ['times', times],
  ['plus', add],
  ['minus', (a, b) => add(a, negate(b))],
  ['taken from', (a, b) => add(b, negate(a))],
];

/** The typed columns that are made of this one and another in every row that has all three. */
function workedOut(t: Table, own: number): { column: number; name: string; how: string }[] {
  const count = Math.min(MOST_COLUMNS, t.names.length);
  const numbers = new Map<number, (Decimal | null)[]>();
  for (let i = 0; i < count || i === own; i++) {
    const { type } = t.column(i).info;
    if (type !== 'number' && type !== 'percent') continue;
    const column = t.column(i);
    numbers.set(
      i,
      t.rows.slice(0, MOST_ROWS).map((row) => {
        const v = column.value(t.grid.findIn(row, t.range.left + i));
        return v.kind === 'number' ? parse(v.text) : null;
      }),
    );
  }
  const mine = numbers.get(own);
  if (mine === undefined) return [];
  const out: { column: number; name: string; how: string }[] = [];
  for (const [y, made] of numbers) {
    if (y === own) continue;
    search: for (const [z, other] of numbers) {
      if (z === own || z === y) continue;
      for (const [how, make] of WAYS) {
        let [same, all, telling] = [0, 0, 0];
        made.forEach((typed, i) => {
          const [a, b] = [mine[i], other[i]];
          if (typed == null || a == null || b == null) return;
          all++;
          if (isRounded(typed, make(a, b))) same++;
          // A row of zeros or ones fits every way.
          if (format(typed) !== format(a) && format(typed) !== format(b) && a.c !== 0n && b.c !== 0n)
            telling++;
        });
        if (all < LEAST_ROWS || telling < LEAST_ROWS || same < all * 0.98) continue;
        const [mineName, otherName] = [t.names[own] ?? '', t.names[z] ?? ''];
        out.push({ column: y, name: t.names[y] ?? '', how: `"${mineName}" ${how} "${otherName}"` });
        break search;
      }
    }
  }
  return out;
}
