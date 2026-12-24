import { short, tokensOf } from '../answer.ts';
import { compare, parse } from '../decimal.ts';
import { type Grid, type Value, plain } from '../grid.ts';
import { ANSWER_TOKENS, wrong } from '../limits.ts';
import { type Table, indexOf, tableBy, tablesOf, unknown } from '../tables.ts';
import type { Cell, FindHit, TableRef } from '../types.ts';
import { SumCheck } from '../xlsx/check.ts';
import type { Book } from '../xlsx/workbook.ts';
import { folded } from './conditions.ts';

const MAX_SHOWN = 200;

/** One cell for a reader: its value by the rule of its column, and how the app shows it. */
function told(grid: Grid, row: number, column: number, value: Value | null): Cell {
  const cell = grid.cell(row, column);
  const own = value === null ? cell.value : plain(value);
  return {
    ...cell,
    value: typeof own === 'string' ? short(own, MAX_SHOWN) : own,
    shown: short(cell.shown, MAX_SHOWN),
    ...(cell.formula === undefined ? {} : { formula: short(cell.formula, MAX_SHOWN) }),
  };
}

export interface Sample {
  columns: string[];
  rows: Cell[][];
  total: number;
  /** Said when not all that was asked for fits. */
  more?: string;
}
export interface SampleArgs {
  table: TableRef;
  rows?: 'head' | 'tail' | 'spread';
  count?: number;
  columns?: string[];
}
export async function sample(book: Book, o: SampleArgs): Promise<Sample> {
  const t = await tableBy(book, o.table);
  await new SumCheck(book).check(t.grid, t.range);
  const picked = (o.columns ?? t.names).map((name) => {
    const i = o.columns === undefined ? t.names.indexOf(name) : indexOf(t, name);
    if (i < 0) throw unknown(t, name);
    return { name: t.names[i] ?? name, column: t.column(i) };
  });
  // A marked total belongs to what the owner sees at the end.
  const places = t.totals === 'marked' ? [...t.rows, ...t.totalRows] : t.rows;
  const count = Math.min(o.count ?? 5, places.length);
  const last = places.length - 1;
  const chosen =
    o.rows === 'tail'
      ? places.slice(places.length - count)
      : o.rows === 'spread' && count > 1
        ? Array.from({ length: count }, (_, i) => places[Math.round((i * last) / (count - 1))] ?? 0)
        : places.slice(0, count);
  const rows = chosen.map((at) =>
    picked.map(({ column }) => {
      const row = t.grid.rowNumber(at);
      return told(t.grid, row, column.column, column.value(t.grid.findIn(at, column.column)));
    }),
  );
  const answer: Sample = { columns: picked.map((p) => p.name), rows: [], total: places.length };
  let left = ANSWER_TOKENS - tokensOf(answer) - 60;
  for (const row of rows) {
    if ((left -= tokensOf(row) + 1) < 0) break;
    answer.rows.push(row);
  }
  if (answer.rows.length === 0 && rows.length > 0)
    throw wrong('one row is too long for an answer. Name the columns you need');
  return answer.rows.length === rows.length
    ? answer
    : {
        ...answer,
        more: `${rows.length - answer.rows.length} of the rows did not fit. Name the columns you need`,
      };
}

export interface Hits {
  hits: FindHit[];
  total: number;
  more?: string;
}

/** Whether a cell holds the sought value, whatever its column is. */
function valueTest(value: string | number | boolean): (v: Value) => boolean {
  const text = String(value).trim();
  const n = typeof value === 'boolean' ? null : parse(text);
  return (v) => {
    if (n !== null && v.kind === 'number') {
      const own = parse(v.text);
      return own !== null && compare(own, n) === 0;
    }
    if (v.kind === 'date' || v.kind === 'datetime') return v.text === text || v.text.slice(0, 10) === text;
    return v.kind !== 'empty' && folded(v.text) === folded(text);
  };
}

export interface FindArgs {
  text?: string;
  value?: string | number | boolean;
  table?: TableRef;
  limit?: number;
}
/** Looks for a text or a value in every cell, hidden ones included. */
export async function find(book: Book, o: FindArgs): Promise<Hits> {
  if ((o.text === undefined) === (o.value === undefined)) throw wrong('find takes either text or value');
  const part = folded(o.text ?? '');
  if (o.text !== undefined && part === '') throw wrong('text may not be empty');
  const isValue = o.value === undefined ? null : valueTest(o.value);
  const check = new SumCheck(book);
  const limit = o.limit ?? 20;
  const answer: Hits = { hits: [], total: 0 };
  let left = ANSWER_TOKENS - 80;
  const look = (grid: Grid, row: number, column: number, cell: number, t: Table | null): void => {
    const i = t === null ? -1 : column - t.range.left;
    const v = t === null ? grid.value(cell) : t.column(i).value(cell);
    const isHit =
      isValue !== null
        ? isValue(v)
        : folded(v.text).includes(part) || folded(grid.shown(cell)).includes(part);
    if (!isHit) return;
    answer.total++;
    if (answer.hits.length >= limit || left < 0) return;
    const hit: FindHit = {
      ...{ sheet: grid.name, ...told(grid, row, column, v) },
      ...(t === null ? {} : { column: t.names[i] ?? '', table: t.id }),
    };
    left -= tokensOf(hit) + 1;
    if (left >= 0) answer.hits.push(hit);
  };
  const lookIn = async (t: Table): Promise<void> => {
    await check.check(t.grid, t.range);
    t.grid.each(t.range, (cell, row, column) => look(t.grid, row, column, cell, t));
  };
  if (o.table !== undefined) await lookIn(await tableBy(book, o.table));
  else
    for (const { name } of book.entries) {
      const sheet = await book.sheet(name);
      if (sheet?.grid.used == null) continue;
      const { grid } = sheet;
      await check.check(grid);
      const { tables } = tablesOf(book, sheet);
      let last: Table | null = null;
      grid.each(sheet.grid.used, (cell, row, column) => {
        const isInside = (t: Table): boolean =>
          row >= t.range.top && row <= t.range.bottom && column >= t.range.left && column <= t.range.right;
        if (last === null || !isInside(last)) last = tables.find(isInside) ?? null;
        look(grid, row, column, cell, last);
      });
    }
  return answer.total === answer.hits.length
    ? answer
    : {
        ...answer,
        more: `${answer.total - answer.hits.length} more. Name a table, seek something longer, or use query with a condition`,
      };
}
