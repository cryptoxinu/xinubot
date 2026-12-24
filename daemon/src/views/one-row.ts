import type { Block, Json, JsonObject, View } from '@xinu/proto';
import { isObject, nearest } from './form.ts';
import type { Report } from './report.ts';
import { fold, omit, same } from './rows.ts';

/** One row of a block by its id: a list to tick off is not sent whole for each tick (rule 20). */

/** Where the rows of a kind stand. A board has them in lanes and is set whole. */
export const ROWS_IN: Partial<Record<Block['type'], string>> = {
  ...{ list: 'rows', table: 'rows', timeline: 'events', calendar: 'events', map: 'stops' },
  ...{ tree: 'nodes', drawing: 'shapes', choice: 'options', picker: 'options' },
};
/** The fields that a row of a table has beside its cells. */
export const ROW_FIELDS = [...['id', 'cells', 'readAt', 'group', 'tag', 'state', 'pick', 'keep', 'action']];

export const rowsIn = (b: Block): JsonObject[] => {
  const key = ROWS_IN[b.type];
  const rows = key === undefined ? undefined : (b as unknown as JsonObject)[key];
  return Array.isArray(rows) ? rows.filter(isObject) : [];
};

const firstColumn = (b: Block): string | undefined => (b.type === 'table' ? b.columns[0]?.key : undefined);
/** What a row is called where it has no id. */
export function nameOf(b: Block, r: JsonObject): Json | undefined {
  const key = firstColumn(b);
  if (key === undefined) return r['title'];
  return isObject(r['cells']) ? r['cells'][key] : r[key];
}

/** What has only found the row, whose own spelling stays. */
function withoutName(b: Block, row: JsonObject): JsonObject {
  const key = firstColumn(b);
  if (key === undefined) return omit(row, 'title');
  return isObject(row['cells']) ? { ...row, cells: omit(row['cells'], key) } : row;
}

function placeOf(b: Block, row: JsonObject): number {
  const rows = rowsIn(b);
  const { id } = row;
  if (id !== undefined) {
    const at = rows.findIndex((r) => r['id'] === id);
    return at >= 0 ? at : rows.findIndex((r) => r['id'] === undefined && same(nameOf(b, r), id));
  }
  const name = nameOf(b, row);
  return name === undefined ? -1 : rows.findIndex((r) => same(nameOf(b, r), name));
}

/** The fields of a table that are named beside the row stand in its cells. */
function inCells(b: Block, row: JsonObject): JsonObject {
  if (b.type !== 'table') return row;
  const keys = b.columns.map((c) => c.key).filter((k) => !ROW_FIELDS.includes(k) && k in row);
  if (keys.length === 0) return row;
  const cells = Object.fromEntries(keys.map((k) => [k, row[k] ?? null]));
  return { ...omit(row, ...keys), cells: { ...cells, ...(isObject(row['cells']) ? row['cells'] : {}) } };
}

/** The old row with what the new one names. The figure at its end and the cell that says the same stay one figure. */
function merged(old: JsonObject, row: JsonObject): JsonObject {
  const cellsOf = ({ cells }: JsonObject): JsonObject => (isObject(cells) ? cells : {});
  const [had, sent] = [cellsOf(old), cellsOf(row)];
  const twin = Object.keys(had).filter((k) => old['end'] !== undefined && had[k] === old['end']);
  const [key] = twin.length === 1 ? twin : [];
  const { end } = row;
  const cells = { ...had, ...sent };
  if (key !== undefined && end !== undefined && !(key in sent)) cells[key] = end;
  return {
    ...old,
    ...row,
    ...(key !== undefined && end === undefined && key in sent ? { end: sent[key] ?? null } : {}),
    ...(Object.keys(cells).length === 0 ? {} : { cells }),
  };
}

const withRows = (view: View, b: Block, rows: JsonObject[]): View => {
  const now = { ...b, [ROWS_IN[b.type] ?? 'rows']: rows };
  return { ...view, blocks: view.blocks.map((x) => (x === b ? now : x)) };
};

function noRow(b: Block, name: string, path: string, report: Report): undefined {
  const rows = rowsIn(b);
  const said = rows
    .slice(0, 12)
    .map((r) => {
      const [id, title] = [r['id'], nameOf(b, r)].map((v) => (typeof v === 'object' ? '' : String(v ?? '')));
      return id === '' || id === title ? title : `${id} (${title})`;
    })
    .join(', ');
  const near = nearest(
    name,
    rows.flatMap((r) => (typeof r['id'] === 'string' ? [r['id']] : [])),
  );
  const hint = near === undefined ? `it has ${said}` : `did you mean ${near}? It has ${said}`;
  const more = rows.length > 12 ? ` and ${rows.length - 12} more` : '';
  return report.fault(
    path,
    'no_such_rows',
    `the block ${b.id} has no row ${JSON.stringify(name)}; ${hint}${more}. A new row comes with its title or cells`,
  );
}

/** The one block that has a row of this id, for an operation that names none. */
export function holderOf(view: View, id: Json | undefined): Block | undefined {
  if (typeof id !== 'string') return undefined;
  const all = view.blocks.filter((b) => rowsIn(b).some((r) => r['id'] === id));
  return all.length === 1 ? all[0] : undefined;
}

/** Changes the fields that `row` names, or puts a new row at the end. */
export function withRow(
  view: View,
  b: Block,
  sent: JsonObject,
  path: string,
  report: Report,
): View | undefined {
  if (ROWS_IN[b.type] === undefined) return noRows(b, path, report);
  const row = inCells(b, sent);
  const rows = rowsIn(b);
  const at = placeOf(b, row);
  const old = rows[at];
  if (old !== undefined) {
    const own = old['id'] === undefined ? omit(row, 'id') : 'id' in row ? row : withoutName(b, row);
    return withRows(view, b, rows.with(at, merged(old, own)));
  }
  const name = row['id'] ?? nameOf(b, row);
  const full = b.type === 'table' ? isObject(row['cells']) : 'title' in row || b.type === 'tree';
  if (!full) return noRow(b, typeof name === 'string' ? fold(name) : '', path, report);
  return withRows(view, b, [...rows, row]);
}

export function withoutRow(view: View, b: Block, id: string, path: string, report: Report): View | undefined {
  if (ROWS_IN[b.type] === undefined) return noRows(b, path, report);
  const rows = rowsIn(b);
  const at = placeOf(b, { id });
  if (at < 0) return noRow(b, id, path, report);
  if (rows.length === 1)
    return report.fault(path, 'missing', `it is the only row; remove the block ${b.id} instead`);
  return withRows(view, b, rows.toSpliced(at, 1));
}

const noRows = (b: Block, path: string, report: Report): undefined =>
  report.fault(path, 'no_such_rows', `the block ${b.id} is a ${b.type} and has no rows; use set`);
