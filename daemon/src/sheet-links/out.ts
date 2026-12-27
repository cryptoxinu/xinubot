import type { Json } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import type { OneCell } from '../documents/edits.ts';
import { unitIn } from '../documents/columns.ts';
import type { WholeCell, WholeTable } from '../documents/query/whole.ts';
import { parsePlace, parseRange, refOf } from '../documents/refs.ts';
import type { CellValue } from '../documents/types.ts';
import { behindOf } from '../engine/behind.ts';
import type { Reader } from '../engine/rows.ts';
import type { Tx } from '../store/index.ts';
import { isFromOutside } from '../tools/labels.ts';
import { squashed } from '../trackers/fill.ts';
import { deciders, liveRows, revisionsOf } from '../trackers/rows.ts';
import { type Collection, type FieldDef, isEmpty } from '../trackers/types.ts';
import { same, toCell } from '../trackers/values.ts';
import { baseOf } from './base.ts';
import type { Link } from './link.ts';
import { type Mark, marksOf } from './marks.ts';
import type { Put } from './sent.ts';
import { type Line, linesOf, writable } from './shape.ts';

/** A value of the tracker that is not in its cell. */
export interface Out extends Put {
  recordId: string;
  /** The revision that has given the row this value, and the runs whose work that was. */
  rev: number;
  runs: string[];
  /** The owner wants it in the cell, although that holds words: these, as a digest. */
  over?: string;
}
/** Why a value stays in the tracker. `before`: both sides were different already when they began to go into each other. */
export type StayWhy = 'before' | 'words' | 'formula' | 'unlike' | 'refused';
export interface Stay extends Out {
  why: StayWhy;
  /** The cell, and what stands in it. Without them it could not be found. */
  ref?: string;
  shown?: string;
  /** Why the file does not take the value. */
  says?: string;
}
type Of = Pick<Link, 'space' | 'collection' | 'columns'>;

/** `outs`: what goes into the sheet. `old`: what does not, as nobody has changed it since the two go into each other. */
export interface Differences {
  outs: Out[];
  old: Out[];
}
/**
 * What the tracker holds and the sheet does not, for the lines that both of them have (rule 12). A row that is new here, or
 * gone, is none of it. What somebody outside has written stays in the tracker: the sheet is the owner's own. A field with an
 * open question waits for the answer.
 */
export function differencesOf(r: Reader, c: Collection, link: Of): Differences {
  const base = baseOf(r, link);
  const marks = marksOf(r, link);
  const asked = askedIn(r, c);
  const rows = new Map(liveRows(r, c).map((row) => [row.id, row]));
  const fields = [...new Set(Object.values(writable(c, link.columns)))].filter(
    (f) => !c.schema.key.includes(f),
  );
  const [outs, old]: [Out[], Out[]] = [[], []];
  for (const [name, line] of base) {
    const row = line.recordId === null ? undefined : rows.get(line.recordId);
    if (row === undefined) continue;
    const changed = fields.filter((f) => !isSame(row.data[f], line.data[f]) && !asked.has(`${row.id}/${f}`));
    if (changed.length === 0) continue;
    const by = deciders(revisionsOf(r, row.id));
    const { since = 0, over = {} } = marks.get(name) ?? {};
    for (const field of changed) {
      const x = by.get(field);
      if (x === undefined || isFromOutside(x.labels)) continue;
      const wanted = over[field]?.rev === x.rev ? over[field].cell : undefined;
      const out: Out = {
        ...{ name, field, recordId: row.id, rev: x.rev },
        value: isEmpty(row.data[field]) ? null : (row.data[field] ?? null),
        runs: x.runId === null ? behindOf(r, x.changeId) : [x.runId],
        ...(wanted === undefined ? {} : { over: wanted }),
      };
      (x.rev > since || wanted !== undefined ? outs : old).push(out);
    }
  }
  return { outs, old };
}
export const outsOf = (r: Reader, c: Collection, link: Of): Out[] => differencesOf(r, c, link).outs;
const isSame = (a: Json | undefined, b: Json | undefined): boolean =>
  (isEmpty(a) && isEmpty(b)) || same(a, b);

/** The fields of this tracker that a card asks the owner about. */
function askedIn(r: Reader, c: Collection): Set<string> {
  const rows = r
    .prepare(
      `SELECT a.value ->> 'recordId' AS record, a.value ->> 'field' AS field
       FROM proposals p, json_each(p.change, '$.asks') a
       WHERE p.kind = 'tracker_field' AND p.state = 'open' AND p.target = ?`,
    )
    .all([`${c.space}/${c.slug}`]);
  return new Set(rows.map((x) => `${String(x['record'])}/${String(x['field'])}`));
}

/** The same values for the same version of the sheet are the same work. */
export const digestOfOuts = (tag: string, outs: readonly Out[]): string =>
  sha256Hex(JSON.stringify([tag, ...outs.map((o) => [o.name, o.field, o.value, o.over ?? ''])]));

/** What a cell shows, for a mark: its words stay out of that. */
export const digestOfCell = (shown: string): string => sha256Hex(shown);

/** Whether the owner knows already that this value stays in the tracker. */
export function isTold(marks: ReadonlyMap<string, { told?: Record<string, Mark> }>, o: Out): boolean {
  return o.over === undefined && marks.get(o.name)?.told?.[o.field]?.rev === o.rev;
}

/**
 * The cells for them, in the version of the sheet that the last step has taken. Nothing is written over but an empty cell and
 * one that was read as a value of this very field and still holds it. `puts`: the value of each cell. `stays`: what is left in
 * the tracker, and why. `left`: how many of `outs` that are.
 */
export function cellsFor(
  t: Pick<Tx, 'clean' | 'prepare'>,
  c: Collection,
  link: Of,
  w: { table: WholeTable; outs: readonly Out[]; old?: readonly Out[] },
): { cells: OneCell[]; puts: Out[]; stays: Stay[]; left: number } {
  const { table, outs, old = [] } = w;
  const place = parsePlace(table.id);
  const left = parseRange(place?.range ?? '')?.left;
  const base = baseOf(t, link);
  const read = linesOf(t, c, table, { columns: link.columns, base, isFresh: false });
  if (place === null || left === undefined || 'shape' in read)
    return { cells: [], puts: [], stays: [], left: outs.length };
  const names = table.columns.map(squashed);
  const at = new Map(Object.entries(link.columns).map(([x, f]) => [f, names.indexOf(squashed(x))]));
  const lines = new Map(read.lines.map((l) => [l.name, l]));
  const byLine = new Map(table.rows.map((r) => [r.line, r.cells]));
  const find = ({ name, field }: Out): Found | null => {
    const [line, column] = [lines.get(name), at.get(field) ?? -1];
    const f = c.schema.fields.find((x) => x.name === field);
    const cell = line === undefined ? undefined : byLine.get(line.line)?.[column];
    if (line === undefined || f === undefined || cell === undefined) return null;
    const unit = cell.unit ?? unitIn(table.columns[column] ?? '') ?? undefined;
    return { f, line, cell, ref: refOf(line.line, left + column), ...(unit === undefined ? {} : { unit }) };
  };
  const [cells, puts, stays]: [OneCell[], Out[], Stay[]] = [[], [], []];
  for (const o of outs) {
    const found = find(o);
    if (found === null) continue;
    const { cell, ref } = found;
    const why = whyNot(found, {
      base: base.get(o.name)?.data[o.field],
      isWanted: o.over === digestOfCell(cell.shown),
    });
    const next = cellOf(found, o.value);
    // The step that has yet to come looks at such a cell.
    if (why === 'moved') continue;
    if (why !== null || next === undefined) {
      stays.push({ ...o, why: why ?? 'unlike', ref, shown: cell.shown });
      continue;
    }
    cells.push({ sheet: place.sheet, ref, value: next });
    puts.push(o);
  }
  for (const o of old) {
    const found = find(o);
    if (found === null) {
      stays.push({ ...o, why: 'before' });
      continue;
    }
    const why =
      found.cell.status !== 'ok' ? 'formula' : cellOf(found, o.value) === undefined ? 'unlike' : 'before';
    stays.push({ ...o, why, ref: found.ref, shown: found.cell.shown });
  }
  return { cells, puts, stays, left: outs.length - cells.length };
}
interface Found {
  f: FieldDef;
  line: Line;
  cell: WholeCell;
  ref: string;
  unit?: string;
}
const cellOf = ({ cell, f, unit }: Found, value: Json | null): CellValue | undefined =>
  toCell(f, value, { isText: typeof cell.value === 'string', ...(unit === undefined ? {} : { unit }) });
/** What keeps a value out of its cell. `moved`: it holds another value of the field than at the last step. */
function whyNot(
  { cell, line, f }: Found,
  { base, isWanted }: { base: Json | undefined; isWanted: boolean },
): 'words' | 'formula' | 'moved' | null {
  if (cell.status !== 'ok') return 'formula';
  const holds = line.values[f.name];
  if (holds !== undefined) return isSame(holds, base) ? null : 'moved';
  return isWanted ? null : 'words';
}
