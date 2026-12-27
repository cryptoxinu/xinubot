import type { Json } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import type { OneCell } from '../documents/edits.ts';
import { unitIn } from '../documents/columns.ts';
import type { WholeTable } from '../documents/query/whole.ts';
import { parsePlace, parseRange, refOf } from '../documents/refs.ts';
import type { Reader } from '../engine/rows.ts';
import type { Tx } from '../store/index.ts';
import { isFromOutside } from '../tools/labels.ts';
import { squashed } from '../trackers/fill.ts';
import { deciders, liveRows, revisionsOf } from '../trackers/rows.ts';
import { type Collection, isEmpty } from '../trackers/types.ts';
import { same, toCell } from '../trackers/values.ts';
import { baseOf } from './base.ts';
import type { Link } from './link.ts';
import { linesOf, writable } from './shape.ts';

/** A value that was changed in the tracker while its cell stayed as it was. */
export interface Out {
  /** The key of its line. */
  name: string;
  field: string;
  value: Json | null;
}
type Of = Pick<Link, 'space' | 'collection' | 'columns'>;

/**
 * What the tracker holds and the sheet does not, for the lines that both of them have (rule 12). A row that is new here, or
 * gone, is none of it. What somebody outside has written stays in the tracker: the sheet is the owner's own.
 */
export function outsOf(r: Reader, c: Collection, link: Of): Out[] {
  const base = baseOf(r, link);
  const rows = new Map(liveRows(r, c).map((row) => [row.id, row]));
  const fields = [...new Set(Object.values(writable(c, link.columns)))].filter(
    (f) => !c.schema.key.includes(f),
  );
  return [...base].flatMap(([name, line]) => {
    const row = line.recordId === null ? undefined : rows.get(line.recordId);
    // The step has left it like this, so nobody has written in it since.
    if (row === undefined) return [];
    const changed = fields.filter((f) => !isSame(row.data[f], line.data[f]));
    if (changed.length === 0) return [];
    const by = deciders(revisionsOf(r, row.id));
    return changed.flatMap((field): Out[] => {
      const labels = by.get(field)?.labels;
      if (labels === undefined || isFromOutside(labels)) return [];
      return [{ name, field, value: isEmpty(row.data[field]) ? null : (row.data[field] ?? null) }];
    });
  });
}
const isSame = (a: Json | undefined, b: Json | undefined): boolean =>
  (isEmpty(a) && isEmpty(b)) || same(a, b);

/** The same values for the same version of the sheet are the same work. */
export const digestOfOuts = (tag: string, outs: readonly Out[]): string =>
  sha256Hex(JSON.stringify([tag, ...outs.map((o) => [o.name, o.field, o.value])]));

/**
 * The cells for them, in the version of the sheet that the last step has taken. `left`: values that stay in the tracker, as
 * their cell holds a formula or something that nobody can read, or as no cell can hold them.
 */
export function cellsFor(
  t: Pick<Tx, 'clean' | 'prepare'>,
  c: Collection,
  link: Of,
  w: { table: WholeTable; outs: readonly Out[] },
): { cells: OneCell[]; left: number } {
  const { table, outs } = w;
  const place = parsePlace(table.id);
  const left = parseRange(place?.range ?? '')?.left;
  const base = baseOf(t, link);
  const read = linesOf(t, c, table, { columns: link.columns, base, isFresh: false });
  if (place === null || left === undefined || 'shape' in read) return { cells: [], left: outs.length };
  const names = table.columns.map(squashed);
  const at = new Map(Object.entries(link.columns).map(([x, f]) => [f, names.indexOf(squashed(x))]));
  const lines = new Map(read.lines.map((l) => [l.name, l]));
  const byLine = new Map(table.rows.map((r) => [r.line, r.cells]));
  const cells = outs.flatMap(({ name, field, value }): OneCell[] => {
    const [line, column] = [lines.get(name), at.get(field) ?? -1];
    const f = c.schema.fields.find((x) => x.name === field);
    const cell = line === undefined ? undefined : byLine.get(line.line)?.[column];
    if (line === undefined || f === undefined || cell?.status !== 'ok') return [];
    // It has to hold what it held at the last step.
    if (!isSame(line.values[field], base.get(name)?.data[field])) return [];
    const unit = cell.unit ?? unitIn(table.columns[column] ?? '') ?? undefined;
    const isText = typeof cell.value === 'string';
    const next = toCell(f, value, { isText, ...(unit === undefined ? {} : { unit }) });
    return next === undefined
      ? []
      : [{ sheet: place.sheet, ref: refOf(line.line, left + column), value: next }];
  });
  return { cells, left: outs.length - cells.length };
}
