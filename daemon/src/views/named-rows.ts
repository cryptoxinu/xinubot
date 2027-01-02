import type { Json, JsonObject } from '@xinu/proto';
import { plainName } from './aliases.ts';
import { isObject, nodeOf } from './form.ts';
import { type FieldNames, fieldsOf, isScalar } from './meant.ts';
import type { ActionNames } from './named-actions.ts';
import { ROW_FIELDS } from './one-row.ts';
import type { Report } from './report.ts';
import { omit, textOf } from './rows.ts';

/** The rows of lists and tables, and what else stands in a list, with the names that the format has. */
export class RowNames {
  /** Of each block, the fields of its rows that are called otherwise now. */
  readonly moved = new Map<string, Map<string, string>>();
  readonly #report: Report;
  readonly #names: FieldNames;
  readonly #actions: ActionNames;
  /** The fields that a rule, a filter or a chart of this view names. */
  readonly #named: Set<string>;

  constructor(report: Report, names: FieldNames, actions: ActionNames, view: JsonObject) {
    this.#report = report;
    this.#names = names;
    this.#actions = actions;
    this.#named = namedFields(view);
  }

  rows(b: JsonObject, key: string, name: string, path: string): JsonObject {
    const rows = b[key];
    if (!Array.isArray(rows)) return b;
    const node = nodeOf(name);
    const now = rows.map((r, i) => {
      if (!isObject(r)) return r;
      const out = this.#names.of(r, node, `${path}.${key}[${i}]`);
      if ('action' in out || 'ask' in out) this.#actions.ownAction(out, `${path}.${key}[${i}]`);
      return out;
    });
    this.#remember(b, rows, now);
    return { ...b, [key]: now };
  }

  list(b: JsonObject, path: string): JsonObject {
    const { rows } = withGroups(b, path, this.#report);
    if (!Array.isArray(rows)) return b;
    const now = this.rows({ ...omit(b, 'groups', 'sections'), rows }, 'rows', 'ListRow', path);
    const known = fieldsOf(nodeOf('ListRow'));
    const all = now['rows'] as Json[];
    // What a rule counts is no fault for having no field of its own.
    const strange = [...new Set(all.flatMap((r) => (isObject(r) ? Object.keys(r) : [])))].filter(
      (k) => !(k in known) && this.#named.has(k),
    );
    if (strange.length === 0) return now;
    const units = strange.filter((k) => UNITS.has(k.toLowerCase()));
    const [unit] = units;
    const free = !('unit' in now) && all.every((r) => isObject(r) && !('end' in r));
    const asEnd = units.length === 1 && free ? unit : undefined;
    const fixed = all.map((r) => {
      if (!isObject(r)) return r;
      const cells = strange.filter((k) => isScalar(r[k])).map((k): [string, Json] => [k, r[k] ?? null]);
      if (cells.length === 0) return r;
      const own = isObject(r['cells']) ? r['cells'] : {};
      const end = asEnd === undefined || r[asEnd] === undefined ? {} : { end: r[asEnd] };
      return {
        ...omit(r, ...cells.map(([k]) => k)),
        ...end,
        cells: { ...own, ...Object.fromEntries(cells) },
      };
    });
    return this.#report.mended(`${path}.rows`, 'named', {
      ...now,
      ...(asEnd === undefined ? {} : { unit: asEnd }),
      rows: fixed,
    });
  }

  table(b: JsonObject, path: string): JsonObject {
    const { rows } = b;
    let columns = b['columns'];
    if (Array.isArray(columns)) {
      const node = nodeOf('Column');
      columns = columns.map((c, i) => {
        if (!isObject(c)) return c;
        const own = this.#names.of(c, node, `${path}.columns[${i}]`);
        const name = own['key'] ?? own['title'];
        return typeof name === 'string' && name !== '' ? { key: name, title: name, ...own } : own;
      });
    } else if (columns === undefined && Array.isArray(rows)) columns = this.#columnsOf(rows, path);
    if (!Array.isArray(columns)) return b;
    const keys = columns.map((c) => textOf(isObject(c) ? c['key'] : c));
    const titles = new Map(
      columns.map((c, i) => [plainName(textOf(isObject(c) ? c['title'] : c)), keys[i] ?? ''] as const),
    );
    if (!Array.isArray(rows)) return { ...b, columns };
    const node = nodeOf('TableRow');
    const inColumns = (k: string): boolean => keys.includes(k) || titles.has(plainName(k));
    const now = rows.map((r, i) => {
      if (!isObject(r)) return r;
      const at = `${path}.rows[${i}]`;
      const out = this.#names.of(r, node, at, inColumns);
      if ('action' in out && !keys.includes('action')) this.#actions.ownAction(out, at);
      const { cells } = out;
      if (
        Array.isArray(cells) &&
        cells.length <= keys.length &&
        cells.every((c) => c === null || isScalar(c))
      )
        out['cells'] = this.#report.mended(`${at}.cells`, 'read_as', byKeys(keys, cells));
      if (isObject(cells)) out['cells'] = this.#byTitle(cells, keys, titles, at);
      if (cells !== undefined) return out;
      const own = Object.entries(out).filter(([k]) => inColumns(k) && !ROW_FIELDS.includes(k));
      const missing = own.filter(([k]) => !keys.includes(k));
      if (missing.length === 0) return out;
      return {
        ...omit(out, ...own.map(([k]) => k)),
        cells: this.#byTitle(Object.fromEntries(own), keys, titles, at),
      };
    });
    return { ...b, columns, rows: now };
  }

  #byTitle(cells: JsonObject, keys: string[], titles: ReadonlyMap<string, string>, path: string): JsonObject {
    return Object.fromEntries(
      Object.entries(cells).map(([k, v]) => {
        const key = keys.includes(k) ? k : titles.get(plainName(k));
        if (key === undefined || key === k || key in cells) return [k, v];
        return [this.#report.mended(`${path}.cells.${k}`, 'named', key), v];
      }),
    );
  }

  /** The columns of a table that names none: the names of its cells, in their order. */
  #columnsOf(rows: Json[], path: string): Json | undefined {
    const cells: JsonObject[] = rows.flatMap((r) =>
      isObject(r) ? [isObject(r['cells']) ? r['cells'] : omit(r, ...ROW_FIELDS)] : [],
    );
    const keys = [...new Set(cells.flatMap((c) => Object.keys(c)))];
    if (cells.length === 0 || keys.length === 0 || keys.length > 12) return undefined;
    const title = (k: string): string => k.replace(/[_-]+/g, ' ').replace(/^\p{Ll}/u, (c) => c.toUpperCase());
    return this.#report.mended(
      `${path}.columns`,
      'filled',
      keys.map((key) => {
        const numbers = cells.every((c) => typeof c[key] === 'number' || c[key] === undefined);
        return { key, title: title(key), ...(numbers ? { kind: 'number' } : {}) };
      }),
    );
  }

  /** Keeps which fields of the rows of a block have another name now, for the rules that count them. */
  #remember(b: JsonObject, before: Json[], after: Json[]): void {
    const id = textOf(b['id']);
    if (id === '') return;
    const moved = new Map<string, string>();
    for (const [i, r] of before.entries()) {
      const now = after[i];
      if (!isObject(r) || !isObject(now)) continue;
      for (const [k, v] of Object.entries(r)) {
        if (k in now || !this.#named.has(k)) continue;
        const to = Object.keys(now).find((x) => !(x in r) && (now[x] === v || plainName(x) === plainName(k)));
        if (to !== undefined) moved.set(k, to);
      }
    }
    if (moved.size > 0) this.moved.set(id, moved);
  }
}

const UNITS = new Set(
  'km m mi miles h hours min minutes days weeks eur usd gbp chf kg g lb l ml kcal pages steps reps sets points'.split(
    ' ',
  ),
);

const byKeys = (keys: readonly string[], cells: Json[]): JsonObject =>
  Object.fromEntries(cells.map((v, i) => [keys[i] ?? '', v]));

/** `groups: [{title, items}]` is one list whose rows name their group. */
function withGroups(b: JsonObject, path: string, report: Report): { rows: Json | undefined } {
  const groups = b['groups'] ?? b['sections'];
  if (b['rows'] !== undefined || !Array.isArray(groups) || !groups.every(isObject))
    return { rows: b['rows'] };
  const rows = groups.flatMap((g) => {
    const title = g['title'] ?? g['name'] ?? g['label'];
    const list = g['rows'] ?? g['items'];
    if (!Array.isArray(list)) return [];
    return list.map((r): Json => {
      const row = isObject(r) ? r : { title: r };
      return title === undefined ? row : { ...row, group: title };
    });
  });
  return { rows: rows.length === 0 ? undefined : report.mended(`${path}.groups`, 'lifted', rows) };
}

/** The fields that something in the view points at. */
function namedFields(v: Json, out = new Set<string>()): Set<string> {
  if (Array.isArray(v)) for (const x of v) namedFields(x, out);
  if (!isObject(v)) return out;
  for (const [k, x] of Object.entries(v)) {
    if (typeof x === 'string' && ['field', 'show', 'by', 'sort', 'column'].includes(k)) out.add(x);
    if (typeof x === 'string' && k === 'of' && x.includes('.')) out.add(x.slice(x.indexOf('.') + 1));
    if (k === 'where' && isObject(x) && !('field' in x)) for (const f of Object.keys(x)) out.add(f);
    if (k !== 'cells') namedFields(x, out);
  }
  return out;
}
