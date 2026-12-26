import { short } from '../answer.ts';
import { EMPTY, type Value, plain } from '../grid.ts';
import { wrong } from '../limits.ts';
import { orderOf } from '../periods.ts';
import { plural } from '../telling.ts';
import type { CellValue, SheetQuery } from '../types.ts';
import type { Use } from './blanks.ts';
import { type Op, checkOpen, folded, hintOf } from './conditions.ts';
import type { Field, Fields, Row } from './fields.ts';
import { Figure, checkMeasure, faultOf, isKnown, sorted, valueOf } from './figures.ts';
import { type Skipped, keyOf } from './skipped.ts';

/** Whether a figure puts the cells of this column together. */
export const isPutTogether = (q: SheetQuery, name: string): boolean =>
  (q.measures ?? []).some((m) => m.column === name && m.fn !== 'count_distinct');
const BY_SIZE: readonly Op[] = ['lt', 'lte', 'gt', 'gte'];
/** What a condition with this comparison, or a group, takes the column for. */
export const useOf = (q: SheetQuery, name: string, op?: Op): Use =>
  (op !== undefined && BY_SIZE.includes(op)) || isPutTogether(q, name) ? 'size' : 'name';

export const SHARE = 'a share: 0.25 is 25 %';

/** The answer before it is cut, and what was met on the way. */
export interface Output {
  columns: string[];
  rows: CellValue[][];
  units: Record<string, string>;
  /** The rows behind each figure. */
  groups: Row[][];
  /** What speaks against the order or the groups. */
  doubts: string[];
  notes: string[];
}

const readableUnit = (unit: string): string => (unit === '%' ? SHARE : unit);

/** The rows in the order that is asked for. Rows that are alike in it stay as they stand. */
export function ordered(
  sort: NonNullable<SheetQuery['sort']>,
  fields: Fields,
  rows: readonly Row[],
  { skipped, doubts }: { skipped: Skipped; doubts: string[] },
): Row[] {
  const order = sort.map((s) => {
    const field = fields.asName(s.field, 'size');
    checkOpen(field.label, field.info, 'sorted');
    const values = new Map(rows.map((r) => [r, usable(field, r, skipped)]));
    const placed = inOrder(field, [...values.values()], doubts);
    return { dir: s.dir, value: (r: Row) => placed(values.get(r) ?? EMPTY) };
  });
  return order.length === 0 ? [...rows] : sorted(rows, order);
}

/** The rows as they stand, each value by its column. */
export function listing(q: SheetQuery, fields: Fields, rows: readonly Row[], skipped: Skipped): Output {
  const [doubts, notes]: [string[], string[]] = [[], []];
  const names = q.columns ?? [...fields.table.names, ...fields.taken];
  const shown = names.map((n) => fields.get(n));
  const keyed = ordered(q.sort ?? [], fields, rows, { skipped, doubts });
  const units: Record<string, string> = {};
  for (const f of shown) {
    const [unit, more] = f.part === null ? f.column.units : [];
    if (more !== undefined)
      notes.push(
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
    ...{ units, groups: [], doubts, notes },
  };
}
/**
 * How the values of a field are put in order: months, quarters and `Week 10` by what they mean, other texts by their
 * letters. Says where that order is not the one that a reader expects.
 */
function inOrder(f: Field, values: readonly Value[], doubts: string[]): (v: Value) => Value {
  const { type } = f.info;
  if (f.part === null && type === 'mixed')
    doubts.push(
      `${plural(f.column.others, 'cell')} of "${f.label}" ${f.column.others === 1 ? 'is' : 'are'} of another kind than the most and sorted apart from them.`,
    );
  // A mark such as 0815 has the order of its signs.
  if (type !== 'text' || hintOf(f.info) !== undefined) return (v) => v;
  const texts = new Set(values.flatMap((v) => (v.kind === 'text' ? [v.text] : [])));
  const { rank, unordered } = orderOf(texts);
  if (unordered.length > 0 && unordered.length * 2 >= texts.size)
    doubts.push(
      `${plural(unordered.length, 'text')} of "${f.label}" ${unordered.length === 1 ? 'names a time or begins' : 'name a time or begin'} with a number, as ${JSON.stringify(short(unordered[0] ?? '', 40))}, and the column was sorted by its letters.`,
    );
  if (rank === null) return (v) => v;
  return (v) => {
    const n = v.kind === 'text' ? rank(v.text) : null;
    return n === null ? v : { ...v, kind: 'number', text: String(n) };
  };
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

interface Group {
  keys: CellValue[];
  figures: Figure[];
  rows: Row[];
}

export function grouped(q: SheetQuery, fields: Fields, rows: readonly Row[], skipped: Skipped): Output {
  const [doubts, notes]: [string[], string[]] = [[], []];
  const by = (q.groupBy ?? []).map((n) => fields.asName(n, useOf(q, n)));
  const measures = (q.measures ?? []).map((m) => ({
    m,
    field: m.column === undefined ? null : fields.asAmount(m.column),
  }));
  for (const { m, field } of measures) checkMeasure(m, field);
  const labels = [...by.map((f) => f.label), ...measures.map(({ m }) => m.as)];
  if (new Set(labels).size !== labels.length)
    throw wrong('two columns of the answer have one name. Give each measure its own "as"');
  if (q.columns !== undefined)
    throw wrong('columns is for rows as they stand. With groupBy or measures the answer has those columns');
  const groups = new Map<string, Group>();
  const make = (keys: CellValue[]): Group => ({
    ...{ keys, rows: [] },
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
    group.rows.push(row);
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
      notes.push(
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
    const key = by[i];
    const placed =
      key === undefined
        ? (v: Value) => v
        : inOrder(
            key,
            table.map((r) => valueOf(r[i] ?? null)),
            doubts,
          );
    return { dir: s.dir, value: (r: CellValue[]) => placed(valueOf(r[i] ?? null)) };
  });
  return {
    ...{ columns: labels, rows: order.length === 0 ? table : sorted(table, order), units },
    ...{ groups: all.map((g) => g.rows), doubts, notes },
  };
}

/** `Lamp` and `lamp ` are two groups. Nobody joins them, but nobody hides it either. */
function sayVariants(by: readonly Field[], groups: readonly { keys: CellValue[] }[], notes: string[]): void {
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
      notes.push(
        `"${f.label}" has ${twice.length} words in more than one spelling, as ${[...first].map((w) => JSON.stringify(short(w, 40))).join(' and ')}. They are separate groups.`,
      );
  });
}
