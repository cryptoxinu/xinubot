import type { Reader } from '../engine/rows.ts';
import { dayOf, ownerZone } from '../engine/zone.ts';
import { liveRows } from '../trackers/rows.ts';
import type { Collection, FieldDef, RowOf, Values } from '../trackers/types.ts';
import { shown } from '../trackers/values.ts';
import { measureOf } from './tables.ts';

/** Days are counted from one fixed day on, so that a distance between two is a number. */
const FIRST = Temporal.PlainDate.from('1970-01-01');
export const dayNumber = (day: string): number =>
  FIRST.until(Temporal.PlainDate.from(day), { largestUnit: 'day' }).days;
export const dayFrom = (n: number): Temporal.PlainDate => FIRST.add({ days: n });

/** One row of a tracker as a point in time. */
export interface Entry {
  /** The day that it is about. */
  day: number;
  /** When it was written down. */
  at: number;
  data: Values;
}
/** The entries of a tracker in the order in which they were written. `rows`: only these of them. */
export function entriesOf(r: Reader, c: Collection, rows: readonly RowOf[] = liveRows(r, c)): Entry[] {
  const zone = ownerZone(r);
  const written = new Map(
    r
      .prepare('SELECT id, created_at FROM records WHERE space = ? AND collection = ?')
      .all([c.space, c.slug])
      .map((x) => [String(x['id']), Number(x['created_at'])] as const),
  );
  const field = c.schema.fields.find((f) => f.type === 'date' || f.type === 'datetime')?.name;
  return rows.map(({ id, data, updatedAt }) => {
    const at = written.get(id) ?? updatedAt;
    const v = field === undefined ? null : data[field];
    const said = typeof v === 'string' ? v : (v as { local?: unknown } | null | undefined)?.local;
    return { day: dayNumber(typeof said === 'string' ? said.slice(0, 10) : dayOf(at, zone).name), at, data };
  });
}

/** What the entries of a tracker are measured by. */
export interface Measured {
  field: FieldDef;
  unit?: string;
  /** Two of them together are more of the same: of kilometres that is so, of a weight it is not. */
  adds: boolean;
}
const ADDS = new Set(
  `length mile foot time volume energy power time_of_days night step repeat set glass cup page`.split(' '),
);
/** Of a word that no list knows, only the plural says that it can be counted: "laps", and not "mmHg". */
function canAdd(unit: string): boolean {
  const { kind } = measureOf(unit);
  return ADDS.has(kind) || (kind.startsWith(':') && kind !== `:${unit.toLowerCase()}`);
}
export function measuredBy({ schema }: Collection, name?: string): Measured | null {
  const slots = (schema.capture ?? []).flatMap((p) => p.slots);
  const isFigure = (f: FieldDef): boolean => f.type === 'number' || f.type === 'money';
  const fields = schema.fields.filter(isFigure);
  const field =
    name === undefined
      ? (fields.find((f) => slots.some((s) => s.field === f.name)) ?? fields[0])
      : fields.find((f) => f.name === name);
  if (field === undefined) return null;
  if (field.type === 'money') return { field, adds: true };
  const unit = slots.find((s) => s.field === field.name)?.unit;
  return unit === undefined ? { field, adds: false } : { field, unit, adds: canAdd(unit) };
}

/** What an entry says there: a number, with its currency when it is money. */
export interface Figure {
  n: number;
  currency?: string;
}
export function figureOf({ data }: Pick<Entry, 'data'>, { field }: Measured): Figure | null {
  const v = data[field.name];
  if (typeof v === 'number') return { n: v };
  const { minor, currency } = (v ?? {}) as { minor?: unknown; currency?: unknown };
  return typeof minor === 'number' && typeof currency === 'string' ? { n: minor, currency } : null;
}
/** `21.5 km`, `12.60 EUR`. */
export function figureWords({ n, currency }: Figure, { unit }: Pick<Measured, 'unit'>): string {
  if (currency !== undefined) return shown({ minor: Math.round(n), currency });
  const rounded = String(Math.round(n * 100) / 100);
  return unit === undefined ? rounded : `${rounded} ${unit}`;
}
