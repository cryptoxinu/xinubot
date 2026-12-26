import { short, tokensOf } from '../answer.ts';
import { compare, parse } from '../decimal.ts';
import { type Grid, type Value, plain } from '../grid.ts';
import { ANSWER_TOKENS, wrong } from '../limits.ts';
import type { Column } from '../columns.ts';
import { dateText, fullMoment } from '../dates.ts';
import { numberText } from '../numbers.ts';
import { type Table, indexOf, rowsText, spanOf, tableBy, tablesOf, unknown, unsureText } from '../tables.ts';
import { Telling, plural } from '../telling.ts';
import type { Cell, FindHit, TableRef } from '../types.ts';
import { SumCheck } from '../xlsx/check.ts';
import type { Book } from '../xlsx/workbook.ts';
import { folded } from './conditions.ts';
import { guessedText, sayColumns } from './say.ts';

const MAX_SHOWN = 200;
/** What rows that are only shown have to show. Nothing of them is put together or compared. */
const OF_ROWS = ['file', 'rows', 'totals', 'read', 'cells'] as const;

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
  /** True when every cell shown is sure and every row of the table is known for what it is. Else the notes say why. */
  exact: boolean;
  notes: string[];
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
  const t = await tableBy(book, o.table, new SumCheck(book));
  const picked = (o.columns ?? t.names).map((name) => {
    const i = o.columns === undefined ? t.names.indexOf(name) : indexOf(t, name);
    if (i < 0) throw unknown(t, name);
    return { name: t.names[i] ?? name, column: t.column(i) };
  });
  // The totals belong to what the owner sees.
  const places = [...t.rows, ...t.totalRows].sort((a, b) => a - b);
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
  const telling = new Telling(OF_ROWS);
  telling.settle('file', book.doubts);
  telling.settle('rows', [
    ...t.doubts,
    ...t.unsure.flatMap((u) => (u.kind === 'total' ? [] : [unsureText(t, u)])),
  ]);
  telling.settle(
    'totals',
    t.maybeRows.length === 0
      ? []
      : [`${plural(t.maybeRows.length, 'row')} may be a total and no data: ${rowsText(t, t.maybeRows)}.`],
  );
  telling.note(...t.notes, ...book.notes);
  if (t.totalRows.length > 0)
    telling.note(
      `${plural(t.totalRows.length, 'row')} ${t.totalRows.length === 1 ? 'is a total' : 'are totals'}: ${rowsText(t, t.totalRows)}.`,
    );
  sayColumns(
    picked.map(({ column }) => ({ column, table: t, isMeasured: true })),
    telling,
    { table: t, rows: new Set(chosen) },
  );
  const unsure = rows.flat().filter((c) => c.status !== 'ok' && c.status !== 'cached').length;
  telling.settle(
    'cells',
    unsure === 0
      ? []
      : [`${plural(unsure, 'cell')} here ${unsure === 1 ? 'has' : 'have'} no sure value; see status.`],
  );
  const answer: Sample = {
    ...{ columns: picked.map((p) => p.name), rows: [], total: places.length },
    ...{ exact: telling.isExact, notes: telling.lines().map((n) => short(n, 400)) },
  };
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
  /** True when every cell could be compared. Else the notes say how many could not. */
  exact: boolean;
  notes: string[];
  more?: string;
}

type Found = boolean | 'ambiguous';
/** Whether a cell holds the sought value, whatever its column is. A cell that may hold it is counted, not passed over. */
function valueTest(value: string | number | boolean): (v: Value) => Found {
  const text = String(value).trim();
  const own = typeof value === 'boolean' ? null : parse(text);
  // A number or a day in the form of a country can mean two of them.
  const written = own !== null || typeof value === 'boolean' ? null : numberText(text);
  const numbers =
    own !== null
      ? [own]
      : [...new Set([written?.point, written?.comma])].flatMap((d) => (d == null ? [] : (parse(d) ?? [])));
  const moment = typeof value === 'string' ? dateText(text) : null;
  const [days, time] = [[...new Set(Object.values(moment?.days ?? {}))], moment?.time ?? ''];
  const clockOf = (at: string): string => fullMoment(at).slice(10);
  const meets = <T>(all: readonly T[], is: (one: T) => boolean): Found =>
    all.some(is) && (all.length === 1 || 'ambiguous');
  return (v) => {
    if (v.kind === 'number') {
      const n = parse(v.text);
      return n !== null && meets(numbers, (x) => compare(n, x) === 0);
    }
    if (v.kind === 'date' || v.kind === 'datetime') {
      const isDay = v.text === text || meets(days, (d) => v.text.slice(0, 10) === d);
      if (time === '' || isDay === false) return isDay;
      // A cell with the day alone does not say whether it is that time of it.
      if (v.kind === 'date') return 'ambiguous';
      return clockOf(v.text) === clockOf(`T${time}`) && isDay;
    }
    if (v.kind !== 'text') return v.kind !== 'empty' && folded(v.text) === folded(text);
    if (folded(v.text) === folded(text)) return true;
    const n = numbers.length === 0 ? null : numberText(v.text);
    const isIt = [n?.point, n?.comma].some((d) => {
      const x = d == null ? null : parse(d);
      return x !== null && numbers.some((y) => compare(x, y) === 0);
    });
    if (isIt) return 'ambiguous';
    const said = days.length === 0 ? null : dateText(v.text);
    if (said === null || (time !== '' && said.time !== '' && said.time !== time)) return false;
    const isIn = (d: string): boolean =>
      days.includes(d) || (said.isShort === true && days.some((x) => isButForCentury(x, d)));
    return Object.values(said.days).some(isIn) && 'ambiguous';
  };
}
/** One day, whatever its century: `1945-03-12` and `2045-03-12`. */
const isButForCentury = (a: string, b: string): boolean => a.slice(2, 10) === b.slice(2, 10);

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
  const telling = new Telling(['file', 'rows', 'cells', 'compared']);
  telling.settle('file', book.doubts);
  telling.note(...book.notes);
  let [unsure, open] = [0, 0];
  const soughtDays = typeof o.value === 'string' ? Object.values(dateText(o.value.trim())?.days ?? {}) : [];
  /** Columns in which a day that is sought may stand under another century. */
  const guessed = new Set<Column>();
  const answer: Omit<Hits, 'exact' | 'notes'> = { hits: [], total: 0 };
  let left = ANSWER_TOKENS - 400;
  const look = (grid: Grid, row: number, column: number, cell: number, t: Table | null): void => {
    const i = t === null ? -1 : column - t.range.left;
    const own = t?.column(i) ?? null;
    const v = own === null ? grid.value(cell) : own.value(cell);
    if (own?.guessed != null && v.text > book.today && soughtDays.some((d) => isButForCentury(d, v.text)))
      guessed.add(own);
    const isHit =
      isValue !== null
        ? isValue(v)
        : folded(v.text).includes(part) || folded(grid.shown(cell)).includes(part);
    if (v.status !== 'ok' && v.status !== 'cached') unsure++;
    if (isHit === 'ambiguous') open++;
    if (isHit !== true) return;
    answer.total++;
    if (answer.hits.length >= limit || left < 0) return;
    const hit: FindHit = {
      ...{ sheet: grid.name, ...told(grid, row, column, v) },
      ...(t === null ? {} : { column: t.names[i] ?? '', table: t.id }),
    };
    left -= tokensOf(hit) + 1;
    if (left >= 0) answer.hits.push(hit);
  };
  if (o.table !== undefined) {
    const t = await tableBy(book, o.table, check);
    telling.settle('rows', t.doubts);
    telling.note(...t.notes);
    t.grid.each(spanOf(t.range, t.below), (cell, row, column) => look(t.grid, row, column, cell, t));
  } else {
    telling.settle('rows');
    for (const { name } of book.entries) {
      const sheet = await book.sheet(name);
      if (sheet?.grid.used == null) continue;
      const { grid } = sheet;
      await check.check(grid);
      const { tables } = tablesOf(book, sheet);
      let last: Table | null = null;
      grid.each(sheet.grid.used, (cell, row, column) => {
        const isInside = (t: Table): boolean =>
          row >= t.range.top &&
          row <= spanOf(t.range, t.below).bottom &&
          column >= t.range.left &&
          column <= t.range.right;
        if (last === null || !isInside(last)) last = tables.find(isInside) ?? null;
        look(grid, row, column, cell, last);
      });
    }
  }
  const doubt = (n: number, line: () => string): string[] => (n === 0 ? [] : [line()]);
  telling.settle(
    'cells',
    doubt(
      unsure,
      () =>
        `${plural(unsure, 'cell')} of those searched ${unsure === 1 ? 'has' : 'have'} no sure value: an error, none at all, or one from before the last change. Only what is stored was compared.`,
    ),
  );
  telling.settle('compared', [
    ...doubt(
      open,
      () =>
        `${plural(open, 'cell')} may hold it in another form and ${open === 1 ? 'is' : 'are'} not among the hits. Seek the text as the file writes it.`,
    ),
    ...[...guessed].flatMap((c) => (c.guessed === null ? [] : [guessedText(c, c.guessed)])),
  ]);
  const said = { ...answer, exact: telling.isExact, notes: telling.lines().map((n) => short(n, 300)) };
  return answer.total === answer.hits.length
    ? said
    : {
        ...said,
        more: `${answer.total - answer.hits.length} more. Name a table, seek something longer, or use query with a condition`,
      };
}
