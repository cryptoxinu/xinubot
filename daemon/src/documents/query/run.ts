import { fitting, numberIn, place, short, tokensOf } from '../answer.ts';
import { type Decimal, ZERO, add, average, compare, format, parse } from '../decimal.ts';
import { type Value, plain } from '../grid.ts';
import { ANSWER_TOKENS, wrong } from '../limits.ts';
import { type Table, rowText, tableBy } from '../tables.ts';
import type { CellValue, Measure, QueryResult, SheetQuery, Why } from '../types.ts';
import { SumCheck } from '../xlsx/check.ts';
import type { Book } from '../xlsx/workbook.ts';
import { type Verdict, folded, testOf } from './conditions.ts';
import { type Field, Fields, type Row, currencyColumns } from './fields.ts';
import { joinRows } from './join.ts';
import { FIRST, Skipped, keyOf } from './skipped.ts';

const DEFAULT_LIMIT = 50;
const MAX_NOTES = 12;
export const SHARE = 'a share: 0.25 is 25 %';

const isKnown = (v: Value): boolean => v.status === 'ok' || v.status === 'cached';
/** Why a value cannot be used, or null. */
const faultOf = (v: Value): Why | null =>
  isKnown(v) ? (v.kind === 'bad' ? 'not_a_number' : null) : v.status;

/** One figure over the rows of a group. */
class Figure {
  readonly #m: Measure;
  readonly #field: Field | null;
  readonly #skipped: Skipped;
  #count = 0;
  #sum: Decimal = ZERO;
  #best: Value | null = null;
  readonly #keys = new Set<string>();
  readonly units = new Set<string>();

  constructor(m: Measure, field: Field | null, skipped: Skipped) {
    this.#m = m;
    this.#field = field;
    this.#skipped = skipped;
  }

  add(row: Row): void {
    const { fn } = this.#m;
    if (this.#field === null) {
      this.#count++;
      return;
    }
    const v = this.#field.value(row);
    const fault = faultOf(v);
    if (fault !== null) return this.#skipped.add(this.#field.ref(row), fault);
    // An empty cell is known to hold nothing. It is no zero and no part of an average.
    if (v.kind === 'empty') return;
    if (fn === 'count_distinct') this.#keys.add(keyOf(v));
    if (fn === 'count' || fn === 'count_distinct') {
      this.#count++;
      return;
    }
    const n = v.kind === 'number' ? parse(v.text) : null;
    const isMoment = (v.kind === 'date' || v.kind === 'datetime') && (fn === 'min' || fn === 'max');
    if (n === null && !isMoment) return this.#skipped.add(this.#field.ref(row), 'not_a_number');
    if (this.#best !== null && (this.#best.kind === 'number') !== (n !== null))
      throw wrong(
        `"${this.#field.label}" holds days and numbers, so there is no ${fn} of it. Add a condition that keeps one kind`,
      );
    this.#count++;
    if (n !== null) {
      this.units.add(this.#field.column.unitOf(v));
      this.#sum = add(this.#sum, n);
    }
    const by = this.#best === null ? 1 : compareValues(v, this.#best);
    if (this.#best === null || (fn === 'min' ? by < 0 : by > 0)) this.#best = v;
  }

  /** Null when no value was there: a sum of nothing is not known to be zero. */
  get value(): CellValue {
    switch (this.#m.fn) {
      case 'count':
        return { n: String(this.#count) };
      case 'count_distinct':
        return { n: String(this.#keys.size) };
      case 'sum':
        return this.#count === 0 ? null : { n: format(this.#sum) };
      case 'avg':
        return this.#count === 0 ? null : { n: format(average(this.#sum, this.#count)) };
      case 'min':
      case 'max':
        return this.#best === null ? null : plain(this.#best);
    }
  }
}

const RANK: Record<Value['kind'], number> = {
  number: 0,
  date: 1,
  datetime: 1,
  text: 2,
  bool: 3,
  empty: 4,
  bad: 4,
};
function compareValues(a: Value, b: Value): number {
  if (RANK[a.kind] !== RANK[b.kind]) return RANK[a.kind] - RANK[b.kind];
  const [x, y] = [a.kind === 'number' ? parse(a.text) : null, b.kind === 'number' ? parse(b.text) : null];
  if (x !== null && y !== null) return compare(x, y);
  const [s, t] = a.kind === 'text' ? [folded(a.text), folded(b.text)] : [a.text, b.text];
  return s < t ? -1 : s > t ? 1 : 0;
}

/** The plain value again as one that can be compared. */
function valueOf(v: CellValue): Value {
  const ok = { status: 'ok' } as const;
  if (v === null) return { ...ok, kind: 'empty', text: '' };
  if (typeof v === 'string') return { ...ok, kind: 'text', text: v };
  if (typeof v === 'boolean') return { ...ok, kind: 'bool', text: String(v) };
  if ('n' in v) return { ...ok, kind: 'number', text: v.n };
  return 'date' in v ? { ...ok, kind: 'date', text: v.date } : { ...ok, kind: 'datetime', text: v.datetime };
}

const READ_HINT: Partial<Record<string, string>> = {
  ambiguous_decimal:
    'Its commas and points can be read two ways. Say how with read: [{column, decimal: "," or "."}]',
  ambiguous_date:
    'Its days can be read two ways. Say how with read: [{column, dates: "dmy", "mdy" or "ymd"}]',
  leading_zeros: 'It has numbers with a zero in front, so they are marks and not amounts',
  long_digits: 'It has numbers of more than 15 digits, so they are marks and not amounts',
};

/** Refuses a figure over a column that is not of numbers, and says what helps. */
function checkMeasure(m: Measure, f: Field | null): void {
  if (f === null) {
    if (m.fn !== 'count') throw wrong(`${m.fn} needs a column`);
    return;
  }
  if (m.fn === 'count' || m.fn === 'count_distinct') return;
  const { type, note } = f.info;
  if (type === 'number' || type === 'percent' || type === 'mixed' || type === 'empty') return;
  if ((type === 'date' || type === 'datetime') && (m.fn === 'min' || m.fn === 'max')) return;
  const hint = note === undefined ? undefined : READ_HINT[note];
  throw wrong(
    `"${f.label}" is a column of ${type}, so there is no ${m.fn} of it.${hint === undefined ? '' : ` ${hint}.`}`,
  );
}

interface Output {
  columns: string[];
  rows: CellValue[][];
  units: Record<string, string>;
}

const readableUnit = (unit: string): string => (unit === '%' ? SHARE : unit);

/** The rows as they stand, each value by its column. */
function listing(
  q: SheetQuery,
  fields: Fields,
  rows: readonly Row[],
  skipped: Skipped,
  notes: Set<string>,
): Output {
  const names = q.columns ?? [...fields.table.names, ...fields.taken];
  const shown = names.map((n) => fields.get(n));
  const order = (q.sort ?? []).map((s) => ({ field: fields.get(s.field), dir: s.dir }));
  const keyed =
    order.length === 0
      ? [...rows]
      : sorted(
          rows,
          order.map(({ field, dir }) => ({ dir, value: (r: Row) => usable(field, r, skipped) })),
        );
  const units: Record<string, string> = {};
  for (const f of shown) {
    const [unit, more] = f.part === null ? f.column.units : [];
    if (more !== undefined)
      notes.add(
        `"${f.label}" counts in ${f.column.units.map((u) => (u === '' ? 'no unit' : u)).join(', ')}. The column "${f.label}.unit" says which.`,
      );
    else if (unit !== undefined && unit !== '') units[f.label] = readableUnit(unit);
  }
  return {
    columns: shown.map((f) => f.label),
    rows: keyed.map((r) =>
      shown.map((f) => {
        const v = plain(usable(f, r, skipped));
        return typeof v === 'string' ? short(v) : v;
      }),
    ),
    units,
  };
}
/** A value that is not sure is told as nothing, and its cell is listed. */
function usable(f: Field, r: Row, skipped: Skipped): Value {
  const v = f.value(r);
  if (isKnown(v)) return v;
  skipped.add(f.ref(r), v.status);
  return { kind: 'empty', text: '', status: 'ok' };
}

function sorted<T>(items: readonly T[], by: { dir: 'asc' | 'desc'; value: (item: T) => Value }[]): T[] {
  const keyed = items.map((item) => ({ item, keys: by.map((b) => b.value(item)) }));
  keyed.sort((a, b) => {
    for (const [i, { dir }] of by.entries()) {
      const [x, y] = [a.keys[i], b.keys[i]];
      if (x === undefined || y === undefined) continue;
      // Nothing comes last in both directions.
      if ((x.kind === 'empty') !== (y.kind === 'empty')) return x.kind === 'empty' ? 1 : -1;
      const order = compareValues(x, y);
      if (order !== 0) return dir === 'asc' ? order : -order;
    }
    return 0;
  });
  return keyed.map((k) => k.item);
}

function grouped(
  q: SheetQuery,
  fields: Fields,
  rows: readonly Row[],
  skipped: Skipped,
  notes: Set<string>,
): Output {
  const by = (q.groupBy ?? []).map((n) => fields.get(n));
  const measures = (q.measures ?? []).map((m) => ({
    m,
    field: m.column === undefined ? null : fields.get(m.column),
  }));
  for (const { m, field } of measures) checkMeasure(m, field);
  const labels = [...by.map((f) => f.label), ...measures.map(({ m }) => m.as)];
  if (new Set(labels).size !== labels.length)
    throw wrong('two columns of the answer have one name. Give each measure its own "as"');
  if (q.columns !== undefined)
    throw wrong('columns is for rows as they stand. With groupBy or measures the answer has those columns');
  const groups = new Map<string, { keys: CellValue[]; figures: Figure[] }>();
  const make = (keys: CellValue[]): { keys: CellValue[]; figures: Figure[] } => ({
    keys,
    figures: measures.map(({ m, field }) => new Figure(m, field, skipped)),
  });
  if (by.length === 0) groups.set('', make([]));
  for (const row of rows) {
    const values = by.map((f) => f.value(row));
    const faults = values.map(faultOf);
    // Without its key nobody knows to which group a row belongs.
    if (faults.some((f) => f !== null)) {
      faults.forEach((fault, i) => fault !== null && skipped.add(by[i]?.ref(row) ?? '', fault));
      continue;
    }
    const key = values.map(keyOf).join('\u0000');
    let group = groups.get(key);
    if (group === undefined) groups.set(key, (group = make(values.map(plain))));
    for (const f of group.figures) f.add(row);
  }
  const all = [...groups.values()];
  const units: Record<string, string> = {};
  measures.forEach(({ m, field }, i) => {
    if (field === null || m.fn === 'count' || m.fn === 'count_distinct') return;
    const seen = all.map((g) => [...(g.figures[i]?.units ?? [])]);
    const mixed = seen.find((u) => u.length > 1);
    if (mixed !== undefined)
      throw wrong(
        `"${field.label}" counts in ${mixed.map((u) => (u === '' ? 'no unit' : u)).join(' and ')}, which cannot be put together. Group by "${field.label}.unit", or keep one with a condition on it`,
      );
    const one = new Set(seen.flat());
    const [unit] = one;
    if (one.size === 1 && unit !== undefined && unit !== '') units[m.as] = readableUnit(unit);
    else if (one.size > 1)
      notes.add(
        `The unit of "${m.as}" is another one in some rows. Group by "${field.label}.unit" to see it.`,
      );
  });
  sayVariants(by, all, notes);
  const table = all.map((g) => [
    ...g.keys.map((k) => (typeof k === 'string' ? short(k) : k)),
    ...g.figures.map((f) => f.value),
  ]);
  const order = (q.sort ?? []).map((s) => {
    const i = labels.findIndex((l) => l.toLowerCase() === s.field.toLowerCase());
    if (i < 0)
      throw wrong(
        `the answer has no column "${s.field}" to sort by. It has ${labels.map((l) => `"${l}"`).join(', ')}`,
      );
    return { dir: s.dir, value: (r: CellValue[]) => valueOf(r[i] ?? null) };
  });
  return { columns: labels, rows: order.length === 0 ? table : sorted(table, order), units };
}

/** `Lamp` and `lamp ` are two groups. Nobody joins them, but nobody hides it either. */
function sayVariants(
  by: readonly Field[],
  groups: readonly { keys: CellValue[] }[],
  notes: Set<string>,
): void {
  by.forEach((f, i) => {
    const forms = new Map<string, Set<string>>();
    for (const { keys } of groups) {
      const k = keys[i];
      if (typeof k !== 'string') continue;
      const own = forms.get(folded(k)) ?? new Set<string>();
      forms.set(folded(k), own.add(k));
    }
    const twice = [...forms.values()].filter((s) => s.size > 1);
    const [first] = twice;
    if (first !== undefined)
      notes.add(
        `"${f.label}" has ${twice.length} words in more than one spelling, as ${[...first].map((w) => JSON.stringify(short(w, 40))).join(' and ')}. They are separate groups.`,
      );
  });
}

/** Which rows count, by the totals that the table has and what the question says of them. */
function rowsOf(t: Table, q: SheetQuery): { rows: number[]; leftOut: string[] } {
  const isGrouped = q.measures !== undefined || q.groupBy !== undefined;
  if (t.totals === 'none') return { rows: t.rows, leftOut: [] };
  const names = t.totalRows.map((at) => rowText(t, at));
  if (t.totals === 'marked')
    return q.totals === 'keep'
      ? { rows: [...t.rows, ...t.totalRows], leftOut: [] }
      : { rows: t.rows, leftOut: names };
  if (q.totals === undefined && isGrouped)
    throw wrong(
      `${names.slice(0, 5).join(', ')} of ${t.id} looks like a total of the rows above. Say totals: "leave_out" or "keep". sample with rows "tail" shows it`,
    );
  const totals = new Set(t.totalRows);
  return q.totals === 'leave_out'
    ? { rows: t.rows.filter((at) => !totals.has(at)), leftOut: names }
    : { rows: t.rows, leftOut: [] };
}

/** Keeps the rows that meet all conditions. A row that nobody can judge is left out and its cell is listed. */
function filtered(q: SheetQuery, fields: Fields, rows: readonly Row[], skipped: Skipped): Row[] {
  const tests = (q.where ?? []).map((c) => {
    const field = fields.get(c.field);
    const { note, type } = field.info;
    if (
      type === 'text' &&
      (note === 'ambiguous_date' || note === 'ambiguous_decimal') &&
      !['empty', 'not_empty', 'contains', 'eq', 'ne', 'in'].includes(c.op)
    )
      throw wrong(`"${field.label}" cannot be compared as it is. ${READ_HINT[note] ?? ''}`);
    return { field, test: testOf(c, field.info) };
  });
  if (tests.length === 0) return [...rows];
  return rows.filter((row) => {
    const verdicts: Verdict[] = tests.map(({ field, test }) => test(field.value(row)));
    // One condition that surely fails settles it, whatever the others are.
    if (verdicts.includes(false)) return false;
    verdicts.forEach((v, i) => typeof v === 'string' && skipped.add(tests[i]?.field.ref(row) ?? '', v));
    return verdicts.every((v) => v === true);
  });
}

/** What a reader of the figures has to know of the columns that were used. */
function sayColumns(
  book: Book,
  used: readonly Field[],
  isAdded: boolean,
  table: Table,
  grouping: readonly string[],
  notes: Set<string>,
): void {
  for (const f of new Set(used)) {
    const { column, table: t } = f;
    if (column.fromText > 0)
      notes.add(
        `${column.fromText} cells of "${column.info.name}" hold text. They were read as numbers, because the texts of the column can be read that way. The app itself does not add them.`,
      );
    const body = t.range.top + t.headerRows;
    if (
      t.grid.merges.some(
        (m) =>
          m.bottom > m.top &&
          m.top >= body &&
          m.bottom <= t.range.bottom &&
          column.column >= m.left &&
          column.column <= m.right,
      )
    )
      notes.add(
        `"${column.info.name}" has merged cells over several rows. Only the first row of each has the value, the others count as empty.`,
      );
  }
  if (!isAdded) return;
  const low = grouping.map((g) => g.toLowerCase());
  for (const { name, found } of currencyColumns(table))
    if (!low.includes(name.toLowerCase()))
      notes.add(
        `"${name}" says ${found.slice(0, 5).join(', ')}. Figures over all rows mix them; group by "${name}" or keep one.`,
      );
  if (book.calc === 'manual')
    notes.add('The workbook calculates by hand, so results of formulas were not used.');
}

/** Answers a typed question about one table. All arithmetic is decimal, and all of it is here. */
export async function runQuery(book: Book, tag: string, q: SheetQuery): Promise<QueryResult> {
  const table = await tableBy(book, q.table, q.read);
  const check = new SumCheck(book);
  await check.check(table.grid, table.range);
  const [skipped, notes, fields] = [new Skipped(), new Set<string>(), new Fields(table)];
  const { rows: places, leftOut: totalsLeftOut } = rowsOf(table, q);
  const { grid } = table;
  let rows: Row[] = places
    .filter((at) => q.visibleOnly !== true || !grid.isHidden(grid.rowNumber(at)))
    .map((at) => ({ at, other: null }));
  if (q.lookup !== undefined) {
    const other = await tableBy(book, q.lookup.table);
    await check.check(other.grid, other.range);
    rows = joinRows({ lookup: q.lookup, fields, other, rows, skipped, notes });
  }
  rows = filtered(q, fields, rows, skipped);
  const isGrouped = q.measures !== undefined || q.groupBy !== undefined;
  const out = (isGrouped ? grouped : listing)(q, fields, rows, skipped, notes);
  if (!isGrouped && table.totals === 'maybe' && q.totals === undefined)
    notes.add(
      `${table.totalRows
        .slice(0, 5)
        .map((at) => rowText(table, at))
        .join(', ')} looks like a total of the rows above.`,
    );
  const usedNames = [
    ...[...(q.where ?? []).map((c) => c.field), ...(q.groupBy ?? [])],
    ...(q.measures ?? []).flatMap((m) => m.column ?? []),
    ...(isGrouped ? [] : out.columns),
  ];
  const isAdded = (q.measures ?? []).some((m) => m.fn === 'sum' || m.fn === 'avg');
  const single = (q.where ?? []).filter((c) => c.op === 'eq').map((c) => c.field);
  sayColumns(
    book,
    usedNames.map((n) => fields.get(n)),
    isAdded,
    table,
    [...(q.groupBy ?? []), ...single],
    notes,
  );
  return page(q, tag, out, {
    skipped,
    notes,
    totalsLeftOut,
    hidden: rows.filter((r) => grid.isHidden(grid.rowNumber(r.at))).length,
  });
}

/** Cuts the answer to what a model may get at once, and says how to read on. */
function page(
  q: SheetQuery,
  tag: string,
  out: Output,
  o: { skipped: Skipped; notes: Set<string>; totalsLeftOut: string[]; hidden: number },
): QueryResult {
  const [from, skippedFrom] = [numberIn(q.after, tag, 'r'), numberIn(q.after, tag, 'l')];
  const isList = q.after !== undefined && skippedFrom > 0;
  const first = o.skipped.part(skippedFrom);
  const base: QueryResult = {
    ...{ columns: out.columns, rows: [], total: out.rows.length },
    ...{ exact: o.skipped.count === 0, units: out.units, hiddenRowsIncluded: o.hidden },
    totalsLeftOut: o.totalsLeftOut.slice(0, FIRST),
    leftOut: {
      ...{ count: o.skipped.count, first },
      ...(skippedFrom + first.length < o.skipped.count
        ? { next: place(tag, 'l', skippedFrom + first.length) }
        : {}),
    },
    notes: [...o.notes].slice(0, MAX_NOTES).map((n) => short(n, 400)),
  };
  if (isList) return base;
  const asked = out.rows.slice(from, from + (q.limit ?? DEFAULT_LIMIT));
  const rows = fitting(asked, ANSWER_TOKENS - tokensOf(base) - 40);
  if (rows.length === 0 && asked.length > 0)
    throw wrong('one row is too long for an answer. Name the columns you need');
  const next = from + rows.length;
  return { ...base, rows, ...(next < out.rows.length ? { next: place(tag, 'r', next) } : {}) };
}
