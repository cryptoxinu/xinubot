import { type Measure, measureOf } from './measure.ts';

/** One row of a result, as code wrote it. L89d adds what it needs to be drawn (`Offer`). */
export interface ResultRow {
  id: string;
  /** The id of its place in the task. */
  source: string;
  /** What is compared: flights with flights, cars with cars. */
  kind: string;
  /** As read. */
  fields: Record<string, string>;
  total?: { amount: string; currency: string; taxes: 'in' | 'before' | 'unknown' };
  /** Whether the place took the owner's code. */
  code?: 'yes' | 'no' | 'unknown';
}
export interface Result {
  rows: ResultRow[];
  /** What is shown of each row, in this order. */
  fields: string[];
}

const same = (x: string, y: string): boolean => x.trim().toLowerCase() === y.trim().toLowerCase();
const PRICES = ['price', 'fare', 'cost', 'preis', 'precio'];
export const IS_PRICE: ReadonlySet<string> = new Set([...PRICES, 'total']);
/** Names of one and the same field. A total is a price, but a price need not be the total. */
const NAMES: readonly (readonly string[])[] = [PRICES, ['rating', 'stars'], ['duration', 'travel time']];
const namesOf = (field: string): readonly string[] =>
  NAMES.find((of) => of.includes(field.trim().toLowerCase())) ?? [field];
/** Whether two names mean the same field. */
export const isSameField = (x: string, y: string): boolean => namesOf(x).some((n) => same(n, y));
export function textOf(row: ResultRow, field: string): string | undefined {
  const given = Object.entries(row.fields);
  const [, text] =
    given.find(([name]) => same(name, field)) ??
    given.find(([name]) => namesOf(field).some((n) => same(n, name))) ??
    [];
  if (text !== undefined && text.trim() !== '') return text;
  return IS_PRICE.has(field.toLowerCase()) && row.total !== undefined
    ? `${row.total.amount} ${row.total.currency}`
    : undefined;
}
export interface Figure extends Measure {
  /** What comes to it is not in it yet, so it can only grow. */
  isAtLeast?: true;
}
/** The figure of a field. The price of the whole counts before the price as it stands in the list. */
export function figureOf(row: ResultRow, field: string): Figure | null {
  const { total } = row;
  if (total !== undefined && IS_PRICE.has(field.toLowerCase())) {
    const m = measureOf(`${total.amount} ${total.currency}`);
    return m === null ? null : { ...m, ...(total.taxes === 'in' ? {} : { isAtLeast: true as const }) };
  }
  const text = textOf(row, field);
  return text === undefined ? null : measureOf(text, field.toLowerCase());
}
