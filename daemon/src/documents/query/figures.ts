import { type Decimal, ZERO, add, average, compare, format, parse } from '../decimal.ts';
import { type Value, plain } from '../grid.ts';
import { wrong } from '../limits.ts';
import type { CellValue, Measure, Why } from '../types.ts';
import { folded, hintOf } from './conditions.ts';
import type { Field, Row } from './fields.ts';
import { type Skipped, keyOf } from './skipped.ts';

export const isKnown = (v: Value): boolean => v.status === 'ok' || v.status === 'cached';
/** Why a value cannot be used, or null. */
export const faultOf = (v: Value): Why | null =>
  isKnown(v) ? (v.kind === 'bad' ? 'not_a_number' : null) : v.status;

/** One figure over the rows of a group. */
export class Figure {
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
/** As a dictionary has them: `Ärmel` stands near `Arm`, and not behind `Zelt`. */
const LETTERS = new Intl.Collator('en');
function compareValues(a: Value, b: Value): number {
  if (RANK[a.kind] !== RANK[b.kind]) return RANK[a.kind] - RANK[b.kind];
  const [x, y] = [a.kind === 'number' ? parse(a.text) : null, b.kind === 'number' ? parse(b.text) : null];
  if (x !== null && y !== null) return compare(x, y);
  if (a.kind === 'text') return LETTERS.compare(folded(a.text), folded(b.text));
  return a.text < b.text ? -1 : a.text > b.text ? 1 : 0;
}

/** The plain value again as one that can be compared. */
export function valueOf(v: CellValue): Value {
  const ok = { status: 'ok' } as const;
  if (v === null) return { ...ok, kind: 'empty', text: '' };
  if (typeof v === 'string') return { ...ok, kind: 'text', text: v };
  if (typeof v === 'boolean') return { ...ok, kind: 'bool', text: String(v) };
  if ('n' in v) return { ...ok, kind: 'number', text: v.n };
  return 'date' in v ? { ...ok, kind: 'date', text: v.date } : { ...ok, kind: 'datetime', text: v.datetime };
}

/** Refuses a figure over a column that is not of numbers, and says what helps. */
export function checkMeasure(m: Measure, f: Field | null): void {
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

export function sorted<T>(
  items: readonly T[],
  by: { dir: 'asc' | 'desc'; value: (item: T) => Value }[],
): T[] {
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
