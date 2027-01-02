import type { WholeTable } from '../documents/query/whole.ts';
import type { Tx } from '../store/index.ts';
import { mapped, squashed } from '../trackers/fill.ts';
import { type Collection, type FieldDef, type Values, isEmpty } from '../trackers/types.ts';
import { fromCell, keyText } from '../trackers/values.ts';
import type { Entry } from './base.ts';

/** Why a sheet is not what it was: then nothing of it is written (rule 7). */
export interface Odd {
  shape: 'column_gone' | 'key_changed' | 'too_many_gone' | 'still_there';
  detail: string;
}
/** A line of the sheet as the values of a row. */
export interface Line {
  line: number;
  /** The key of the row as one text. */
  name: string;
  key: Values;
  /** The other fields. Null: the cell is empty. A cell that holds no value of its field is not here. */
  values: Values;
}
export interface Lines {
  lines: Line[];
  /** Lines without a key. */
  leftOut: number;
  columns: Record<string, string>;
}

/** More of the lines than this without a key: then it is no longer the column that it was. */
const MOST_UNNAMED = 0.1;
/** More of the lines than this may not go at once, one of them always. */
const MOST_GONE = 0.2;
const MOST_ROWS_GONE = 200;

export const nameOfKey = (c: Collection, data: Values): string =>
  JSON.stringify(c.schema.key.map((k) => keyText(data[k])));

/** The columns that go into fields, by their places in the table. */
function fieldsOf(
  c: Collection,
  table: WholeTable,
  columns: Readonly<Record<string, string>>,
  isFresh: boolean,
): (FieldDef | null)[] | Odd {
  const names = table.columns.map(squashed);
  const gone = Object.keys(columns).filter((x) => !names.includes(squashed(x)));
  if (isFresh) {
    const left = Object.fromEntries(Object.entries(columns).filter(([x]) => !gone.includes(x)));
    return mapped(c, table.columns, writable(c, left)).fields;
  }
  const [first] = gone;
  if (first !== undefined)
    return { shape: 'column_gone', detail: `the column "${first}" is not there any more` };
  const by = new Map(Object.entries(writable(c, columns)).map(([x, f]) => [names.indexOf(squashed(x)), f]));
  return table.columns.map((_, i) => c.schema.fields.find((f) => f.name === by.get(i)) ?? null);
}
/** Without the fields that the tracker has lost since, or that the owner alone sets now. */
export const writable = (c: Collection, columns: Readonly<Record<string, string>>): Record<string, string> =>
  Object.fromEntries(
    Object.entries(columns).filter(
      ([, f]) => c.schema.fields.some((x) => x.name === f) && !c.schema.owner_only.includes(f),
    ),
  );

/** The lines of a sheet that is still what it was, or what became of it. What a followed sheet holds is of no conversation. */
export function linesOf(
  t: Pick<Tx, 'clean'>,
  c: Collection,
  table: WholeTable,
  o: { columns: Readonly<Record<string, string>>; base: ReadonlyMap<string, Entry>; isFresh: boolean },
): Lines | Odd {
  const fields = fieldsOf(c, table, o.columns, o.isFresh);
  if (!Array.isArray(fields)) return fields;
  const keys = c.schema.key;
  if (!fields.some((f) => f !== null && keys.includes(f.name)))
    return { shape: 'key_changed', detail: `no column holds ${keys.join(' or ')} any more` };
  const lines: Line[] = [];
  const seen = new Set<string>();
  let [unnamed, leftOut] = [0, 0];
  for (const { line, cells } of table.rows) {
    const [key, values]: [Values, Values] = [{}, {}];
    let isNamed = true;
    fields.forEach((f, i) => {
      const cell = cells[i];
      if (f === null || cell === undefined) return;
      const isSure = cell.status === 'ok' || cell.status === 'cached';
      const v = isSure ? fromCell(f, cell) : undefined;
      if (keys.includes(f.name)) {
        if (v === undefined) isNamed = false;
        else if (v !== null) key[f.name] = typeof v === 'string' ? t.clean(v, null) : v;
      } else if (v !== undefined) values[f.name] = typeof v === 'string' ? t.clean(v, null) : v;
    });
    const name = nameOfKey(c, key);
    if (!isNamed || keys.every((k) => isEmpty(key[k]))) unnamed++;
    else if (seen.has(name)) {
      if (!o.isFresh)
        return { shape: 'key_changed', detail: `line ${line} has the same name as one above it` };
      leftOut++;
    } else {
      seen.add(name);
      lines.push({ line, name, key, values });
    }
  }
  const columns = Object.fromEntries(
    table.columns.flatMap((x, i) => (fields[i] == null ? [] : [[x, fields[i].name]])),
  );
  if (o.isFresh) return { lines, leftOut: leftOut + unnamed, columns };
  if (unnamed > table.rows.length * MOST_UNNAMED)
    return { shape: 'key_changed', detail: `${unnamed} of ${table.rows.length} lines have no name` };
  const less = emptied(c, lines, o.base);
  if (less !== null) return less;
  const gone = [...o.base.keys()].filter((name) => !seen.has(name)).length;
  const isAll = lines.length === 0 && o.base.size > 0;
  if (isAll || gone > MOST_ROWS_GONE || (gone > 1 && gone > o.base.size * MOST_GONE))
    return { shape: 'too_many_gone', detail: `${gone} of ${o.base.size} lines are not there any more` };
  return { lines, leftOut: unnamed, columns };
}

/** A column of the key that was filled and is empty now. The rows would all be other ones. */
function emptied(c: Collection, lines: readonly Line[], base: ReadonlyMap<string, Entry>): Odd | null {
  if (base.size === 0) return null;
  for (const k of c.schema.key) {
    const at = c.schema.key.indexOf(k);
    const share = (names: readonly string[]): number =>
      names.filter((n) => (JSON.parse(n) as string[])[at] === '').length / Math.max(1, names.length);
    if (share(lines.map((l) => l.name)) > MOST_UNNAMED && share([...base.keys()]) <= MOST_UNNAMED)
      return { shape: 'key_changed', detail: `most of ${k} is empty now` };
  }
  return null;
}
