import { fitting, numberIn, place, short, tokensOf } from '../answer.ts';
import { type Decimal, ZERO, add, average, compare, format, parse } from '../decimal.ts';
import { type Value, plain } from '../grid.ts';
import { ANSWER_TOKENS, wrong } from '../limits.ts';
import { type Table, rowText, rowsText, tableBy } from '../tables.ts';
import { Telling, listed, plural } from '../telling.ts';
import type { CellValue, Measure, QueryResult, SheetQuery, Why } from '../types.ts';
import { SumCheck } from '../xlsx/check.ts';
import type { Book } from '../xlsx/workbook.ts';
import { type Condition, type Verdict, checkOpen, folded, hintOf, testOf } from './conditions.ts';
import { type Field, Fields, type Row, comparedOf, currencyColumns } from './fields.ts';
import { joinRows } from './join.ts';
import { sayColumns } from './say.ts';
import { FIRST, Skipped, keyOf } from './skipped.ts';

const DEFAULT_LIMIT = 50;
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
  /** The lowest or highest; for other figures the first, whose kind all must have. */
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
    if (this.#best === null) this.#best = v;
    else if (fn === 'min' || fn === 'max') {
      const by = compareValues(v, this.#best);
      if (fn === 'min' ? by < 0 : by > 0) this.#best = v;
    }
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
        return this.#best === null ? null : withoutMinusZero(plain(this.#best));
    }
  }
}

/** A file may hold `-0.00`. */
const withoutMinusZero = (v: CellValue): CellValue =>
  typeof v === 'object' && v !== null && 'n' in v && /^-[0.]+$/.test(v.n) ? { n: v.n.slice(1) } : v;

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

/** Refuses a figure over a column that is not of numbers, and says what helps. */
function checkMeasure(m: Measure, f: Field | null): void {
  if (f === null) {
    if (m.fn !== 'count') throw wrong(`${m.fn} needs a column`);
    return;
  }
  if (m.fn === 'count' || m.fn === 'count_distinct') return;
  const { type } = f.info;
  if (type === 'number' || type === 'percent' || type === 'mixed' || type === 'empty') return;
  if ((type === 'date' || type === 'datetime') && (m.fn === 'min' || m.fn === 'max')) return;
  const hint = hintOf(f.info);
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
  telling: Telling,
): Output {
  const names = q.columns ?? [...fields.table.names, ...fields.taken];
  const shown = names.map((n) => fields.get(n));
  const order = (q.sort ?? []).map((s) => ({ field: fields.get(s.field), dir: s.dir }));
  for (const { field } of order) sayOrder(field, telling);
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
      telling.note(
        `"${f.label}" counts in ${f.column.units.map((u) => (u === '' ? 'no unit' : u)).join(', ')}. The column "${f.label}.unit" says which.`,
      );
    else if (unit !== undefined && unit !== '') units[f.label] = readableUnit(unit);
  }
  return {
    columns: shown.map((f) => f.label),
    rows: keyed.map((r) =>
      shown.map((f) => {
        const v = plain(shownIn(f, r, skipped));
        return typeof v === 'string' ? short(v) : v;
      }),
    ),
    units,
  };
}
/** Sorting by a column of which not every cell can be put into its place. */
function sayOrder(f: Field, telling: Telling): void {
  checkOpen(f.label, f.info, 'sorted');
  if (f.part !== null) return;
  const { type } = f.info;
  const total = f.table.rows.length;
  if (type === 'mixed')
    telling.doubt(
      `${plural(f.column.others, 'cell')} of "${f.label}" ${f.column.others === 1 ? 'is' : 'are'} of another kind than the most and sorted apart from them.`,
    );
  if (type !== 'text' || hintOf(f.info) !== undefined) return;
  const grid = f.table.grid;
  const front = f.table.rows.filter((at) =>
    /^[+-]?\d/.test(grid.textOf(grid.findIn(at, f.column.column)) ?? ''),
  );
  if (front.length * 2 < total) return;
  const isOrdered = comparedOf(f).every((v) => /^\d{4}-(?:\d{2}|[QW]\d{1,2})$/i.test(v.text));
  if (!isOrdered)
    telling.doubt(
      `${plural(front.length, 'cell')} of "${f.label}" ${front.length === 1 ? 'begins' : 'begin'} with a number, and the column was sorted by its letters.`,
    );
}
/** What is stored, also where the cells add up to something else. Its cell is listed then. */
function shownIn(f: Field, r: Row, skipped: Skipped): Value {
  const v = f.value(r);
  if (v.status !== 'differs') return usable(f, r, skipped);
  skipped.add(f.ref(r), v.status);
  return v;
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
  telling: Telling,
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
      telling.note(
        `The unit of "${m.as}" is another one in some rows. Group by "${field.label}.unit" to see it.`,
      );
  });
  sayVariants(by, all, telling);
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
function sayVariants(by: readonly Field[], groups: readonly { keys: CellValue[] }[], telling: Telling): void {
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
      telling.note(
        `"${f.label}" has ${twice.length} words in more than one spelling, as ${[...first].map((w) => JSON.stringify(short(w, 40))).join(' and ')}. They are separate groups.`,
      );
  });
}

/** Which rows count, by the totals that the table has and what the question says of them. */
function rowsOf(t: Table, q: SheetQuery, telling: Telling): { rows: number[]; leftOut: number[] } {
  const isGrouped = q.measures !== undefined || q.groupBy !== undefined;
  const maybe = rowsText(t, t.maybeRows);
  const are = `${maybe} of ${t.id} ${t.maybeRows.length === 1 ? 'looks like a total' : 'look like totals'}`;
  if (t.totals === 'maybe' && q.totals === undefined) {
    if (isGrouped)
      throw wrong(
        `${are} of other rows, and the numbers do not prove it. Say totals: "leave_out" or "keep". sample with rows "tail" shows the last ones`,
      );
    telling.doubt(`${plural(t.maybeRows.length, 'row')} may be no data: ${are} of other rows.`);
  }
  if (q.totals === 'keep') return { rows: [...t.rows, ...t.totalRows].sort((a, b) => a - b), leftOut: [] };
  const open = new Set(q.totals === 'leave_out' ? t.maybeRows : []);
  const leftOut = [...t.totalRows, ...open].sort((a, b) => a - b);
  if (leftOut.length > 0)
    telling.note(`${plural(leftOut.length, 'total row')} left out: ${rowsText(t, leftOut)}.`);
  return { rows: open.size === 0 ? t.rows : t.rows.filter((at) => !open.has(at)), leftOut };
}

/** Keeps the rows that meet all conditions. A row that nobody can judge is left out and its cell is listed. */
function filtered(q: SheetQuery, fields: Fields, rows: readonly Row[], skipped: Skipped): Row[] {
  const tests = (q.where ?? []).map((c) => {
    const field = fields.get(c.field);
    return { field, test: testOf(c.op, c.value, comparedOf(field)) };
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

/** Two currencies in a column of words beside the figures that were added. */
function sayCurrencies(table: Table, single: readonly string[], telling: Telling): void {
  const low = single.map((g) => g.toLowerCase());
  for (const { name, found } of currencyColumns(table))
    if (!low.includes(name.toLowerCase()))
      telling.doubt(
        `"${name}" says ${listed(found)}: ${found.length} currencies. Figures over all rows mix them; group by "${name}" or keep one.`,
      );
}
/** Conditions compare the numbers alone, whatever they count. */
function sayUnits(q: SheetQuery, fields: Fields, telling: Telling): void {
  const conditions = q.where ?? [];
  for (const c of conditions) {
    const f = fields.get(c.field);
    if (f.part !== null || c.op === 'empty' || c.op === 'not_empty' || f.column.units.length < 2) continue;
    const isOne = conditions.some((o) => o.field.toLowerCase() === `${c.field.toLowerCase()}.unit`);
    if (!isOne)
      telling.doubt(
        `The condition on "${f.label}" compares ${f.column.units.length} units as if they were one: ${listed(f.column.units.map((u) => (u === '' ? 'no unit' : u)))}. Add one on "${f.label}.unit".`,
      );
  }
}

/**
 * Answers a typed question about one table. All arithmetic is decimal, and all of it is here. `second`: the other file
 * that a lookup reads its table from.
 */
export async function runQuery(book: Book, tag: string, q: SheetQuery, second?: Book): Promise<QueryResult> {
  const check = new SumCheck(book);
  const table = await tableBy(book, q.table, check, q.read);
  const [skipped, telling, fields] = [new Skipped(), new Telling(), new Fields(table)];
  telling.add(table);
  telling.add(book);
  const { rows: places, leftOut } = rowsOf(table, q, telling);
  const { grid } = table;
  const toRow = (at: number): Row => ({ at, other: null });
  let rows: Row[] = places
    .filter((at) => q.visibleOnly !== true || !grid.isHidden(grid.rowNumber(at)))
    .map(toRow);
  const isGrouped = q.measures !== undefined || q.groupBy !== undefined;
  const namesOfFigures = [...(q.groupBy ?? []), ...(q.measures ?? []).flatMap((m) => m.column ?? [])];
  const usedNames = [...(q.where ?? []).map((c) => c.field), ...namesOfFigures];
  if (q.lookup !== undefined) {
    const { lookup } = q;
    const other = await tableBy(
      second ?? book,
      lookup.table,
      second === undefined ? check : new SumCheck(second),
    );
    telling.add(other);
    if (second !== undefined) telling.add(second);
    const before = new Fields(table);
    // Whoever only asks whether there is a partner gets just that from a row without one.
    const isAskedFor = ({ op }: Condition): boolean => op === 'empty' || op === 'not_empty';
    const isUsed = [
      ...(q.where ?? []).filter((c) => !isAskedFor(c)).map((c) => c.field),
      ...namesOfFigures,
    ].some((n) => !before.has(n));
    rows = joinRows({ lookup, fields, other, rows, skipped, telling, isUsed });
    if (other.maybeRows.length > 0)
      telling.doubt(
        `${plural(other.maybeRows.length, 'row')} of ${other.id} may be a total and no partner: ${rowsText(other, other.maybeRows)}.`,
      );
  }
  rows = filtered(q, fields, rows, skipped);
  if (rows.length === 0 && q.totals === undefined && q.lookup === undefined && (q.where ?? []).length > 0) {
    // Whoever asks for the total by its name gets it, or hears where it is.
    const totals = filtered(q, fields, leftOut.map(toRow), new Skipped());
    if (totals.length > 0)
      throw wrong(
        `only totals meet these conditions: ${rowsText(
          table,
          totals.map((r) => r.at),
        )}. Say totals: "keep" to read them`,
      );
  }
  const out = (isGrouped ? grouped : listing)(q, fields, rows, skipped, telling);
  sayColumns(
    [...usedNames, ...(isGrouped ? [] : out.columns)].map((n) => fields.get(n)),
    telling,
  );
  sayUnits(q, fields, telling);
  if ((q.measures ?? []).some((m) => m.fn !== 'count' && m.fn !== 'count_distinct')) {
    const kept = (q.where ?? []).filter((c) => c.op === 'eq').map((c) => c.field);
    sayCurrencies(table, [...(q.groupBy ?? []), ...kept], telling);
  }
  if (book.calc === 'manual')
    telling.note('The workbook calculates by hand, so results of formulas were not used.');
  if (!check.isWhole)
    telling.doubt('1 check was not finished: there are more sums than one call works out again.');
  if (q.visibleOnly === true && grid.hidesRows)
    telling.doubt(
      `The sheet hides every row that does not say otherwise, and ${plural(rows.length, 'row')} here ${rows.length === 1 ? 'says' : 'say'} nothing.`,
    );
  if (skipped.count > 0)
    telling.doubt(
      `${plural(skipped.count, 'cell')} could not be used as ${skipped.count === 1 ? 'it stands' : 'they stand'}. leftOut lists ${skipped.count === 1 ? 'it' : 'them'}.`,
    );
  return page(q, tag, out, {
    skipped,
    telling,
    totalsLeftOut: leftOut.slice(0, FIRST).map((at) => rowText(table, at)),
    hidden: rows.filter((r) => grid.isHidden(grid.rowNumber(r.at))).length,
  });
}

/** Cuts the answer to what a model may get at once, and says how to read on. */
function page(
  q: SheetQuery,
  tag: string,
  out: Output,
  o: { skipped: Skipped; telling: Telling; totalsLeftOut: string[]; hidden: number },
): QueryResult {
  const [from, skippedFrom] = [numberIn(q.after, tag, 'r'), numberIn(q.after, tag, 'l')];
  const isList = q.after !== undefined && skippedFrom > 0;
  const first = o.skipped.part(skippedFrom);
  const base: QueryResult = {
    ...{ columns: out.columns, rows: [], total: out.rows.length },
    ...{ exact: o.telling.isExact, units: out.units, hiddenRowsIncluded: o.hidden },
    totalsLeftOut: o.totalsLeftOut,
    leftOut: {
      ...{ count: o.skipped.count, first },
      ...(skippedFrom + first.length < o.skipped.count
        ? { next: place(tag, 'l', skippedFrom + first.length) }
        : {}),
    },
    notes: o.telling.lines().map((n) => short(n, 400)),
  };
  if (isList) return base;
  const asked = out.rows.slice(from, from + (q.limit ?? DEFAULT_LIMIT));
  const rows = fitting(asked, ANSWER_TOKENS - tokensOf(base) - 40);
  if (rows.length === 0 && asked.length > 0)
    throw wrong('one row is too long for an answer. Name the columns you need');
  const next = from + rows.length;
  return { ...base, rows, ...(next < out.rows.length ? { next: place(tag, 'r', next) } : {}) };
}
