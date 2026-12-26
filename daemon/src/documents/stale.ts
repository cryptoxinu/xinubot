import {
  type Decimal,
  add,
  compare,
  format,
  isClose,
  magnitude,
  multiply,
  negate,
  parse,
  slackOf,
} from './decimal.ts';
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
  // What belongs together does not hang on the row, so it is worked out once for each column that is changed.
  const known = new Map<Table, Map<number, Made[]>>();
  const madeOf = (table: Table, own: number): Made[] => {
    const of = known.get(table) ?? new Map<number, Made[]>();
    known.set(table, of);
    const made = of.get(own) ?? workedOut(table, own);
    of.set(own, made);
    return made;
  };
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
    for (const { column, name, how } of madeOf(table, p.column - table.range.left))
      say(at, table.range.left + column, `is typed and was ${how}; "${name}" was not worked out again`);
  }
  return [...out];
}

/** Whether a typed figure is this one, rounded to as many places as it has. */
function isRounded(typed: Decimal, exact: Decimal): boolean {
  const off = magnitude(add(typed, negate(exact)));
  return (
    compare({ c: off.c * 2n, e: off.e }, { c: 1n, e: typed.e }) <= 0 ||
    isClose(typed, exact, slackOf(exact, 1))
  );
}
const WAYS: [how: string, make: (a: Decimal, b: Decimal) => Decimal][] = [
  ['times', multiply],
  ['plus', add],
  ['minus', (a, b) => add(a, negate(b))],
  ['taken from', (a, b) => add(b, negate(a))],
];

/** A typed column, and of what it is made. */
interface Made {
  column: number;
  name: string;
  how: string;
}
/** The typed columns that are made of this one and another in every row that has all three. */
function workedOut(t: Table, own: number): Made[] {
  const count = Math.min(MOST_COLUMNS, t.names.length);
  const numbers = new Map<number, (Decimal | null)[]>();
  // The column that is changed counts, however far to the right it stands.
  for (const i of [...Array(count).keys(), ...(own < count ? [] : [own])]) {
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
  const out: Made[] = [];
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
