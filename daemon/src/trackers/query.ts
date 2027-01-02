import type { Json, Labels } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Row } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import { NONE } from '../tools/labels.ts';
import { FIGURES } from '../voices/claims.ts';
import { isApproved, keepsDrafts } from './drafts.ts';
import { staleFigures, usableFigure } from './metrics.ts';
import { isFromOutside, rowOf } from './rows.ts';
import { isOf, relativePeriod } from './times.ts';
import {
  type Collection,
  type Condition,
  type FieldDef,
  NOW,
  type RowOf,
  type SortBy,
  type Values,
  type ViewDef,
  isEmpty,
  textOf,
} from './types.ts';
import { folded, orderOf, same } from './values.ts';

export interface Question {
  where: readonly Condition[];
  sort: readonly SortBy[];
  limit: number;
  /** The last row of the page before. */
  after?: string;
  /** Also what the owner has not approved yet, in a tracker that keeps the two apart. */
  includeDraft?: boolean;
  figures?: { today: string; stale: ReadonlySet<string> };
  /** These rows and no others. */
  ids?: readonly string[];
}
export interface Found {
  rows: RowOf[];
  total: number;
  draftsLeftOut: number;
  /** Set when there are more: the last row of this page. */
  next?: string;
  labels: Labels;
  /** Every row that was found, for whoever needs more than this page. */
  every: () => RowOf[];
}

type Test = (data: Values) => boolean;
function testOf(f: FieldDef, { op, value = null, orEmpty }: Condition): Test {
  const is = (v: Json): Test => {
    const want = f.type === 'text' ? folded(textOf(v)) : v;
    return (d) => {
      const has = d[f.name];
      if (isEmpty(has)) return false;
      return f.type === 'text' ? folded(textOf(has)) === want : same(has, v);
    };
  };
  const ordered =
    (fits: (order: number) => boolean): Test =>
    (d) => {
      const has = d[f.name];
      if (isEmpty(has)) return orEmpty === true;
      const order = orderOf(f, has, value);
      return order !== null && fits(order);
    };
  switch (op) {
    case 'eq':
      return is(value);
    case 'ne': {
      const test = is(value);
      return (d) => !test(d);
    }
    case 'in': {
      const tests = (Array.isArray(value) ? value : []).map(is);
      return (d) => tests.some((test) => test(d));
    }
    case 'contains': {
      const part = folded(textOf(value));
      return (d) => !isEmpty(d[f.name]) && folded(textOf(d[f.name])).includes(part);
    }
    case 'empty':
      return (d) => isEmpty(d[f.name]);
    case 'not_empty':
      return (d) => !isEmpty(d[f.name]);
    case 'lt':
      return ordered((o) => o < 0);
    case 'lte':
      return ordered((o) => o <= 0);
    case 'gt':
      return ordered((o) => o > 0);
    case 'gte':
      return ordered((o) => o >= 0);
  }
}
/** What was wanted first decides first, an empty field stands last in both directions, and the older row before the newer. */
function comparer(c: Collection, sort: readonly SortBy[]): (a: Light, b: Light) => number {
  const by = sort.flatMap(({ field, dir }) => {
    const f = c.schema.fields.find((x) => x.name === field);
    return f === undefined ? [] : [{ f, sign: dir === 'asc' ? 1 : -1 }];
  });
  const currencyOf = (amount: Json | undefined): string => (amount as { currency: string }).currency;
  return (a, b) => {
    for (const { f, sign } of by) {
      const [x, y] = [a.data[f.name], b.data[f.name]];
      if (isEmpty(x) && isEmpty(y)) continue;
      if (isEmpty(x)) return 1;
      if (isEmpty(y)) return -1;
      const order =
        orderOf(f, x, y) ??
        // Amounts of two currencies have no order, so the rows of each currency stand together.
        currencyOf(x).localeCompare(currencyOf(y), 'en');
      if (order !== 0) return order * sign;
    }
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  };
}

/** A row with no more than what is compared, as thousands of them are read for one answer. */
interface Light {
  id: string;
  data: Values;
  row: Row;
}
export function query(r: Reader, c: Collection, q: Question): Found {
  const tests = q.where.map((w) => {
    if (q.figures !== undefined && w.field === 'period' && w.op === 'eq' && typeof w.value === 'string') {
      const time = relativePeriod(w.value, q.figures.today);
      if (time !== null)
        return (data: Values) => isOf(time, { period: textOf(data['period']), asOf: textOf(data['as_of']) });
    }
    const f = c.schema.fields.find((x) => x.name === w.field);
    return f === undefined ? () => false : testOf(f, w);
  });
  const live = r
    .prepare('SELECT * FROM records WHERE space = ? AND collection = ? AND deleted_at IS NULL ORDER BY id')
    .all([c.space, c.slug])
    .map((row): Light => ({ id: String(row['id']), data: dataOf(row), row }));
  const ids = q.ids === undefined ? null : new Set(q.ids);
  // One that is not there would be missing in a sum without a word.
  if (ids !== null && live.filter((x) => ids.has(x.id)).length < ids.size)
    throw new XinuError('invalid_argument', 'ids names a row that is not there', { field: 'ids' });
  const all = live.filter(({ id, data }) => (ids?.has(id) ?? true) && tests.every((test) => test(data)));
  const stale =
    c.slug === FIGURES && q.includeDraft !== true ? (q.figures?.stale ?? staleFigures(r, c.space)) : null;
  const shows =
    q.includeDraft === true
      ? all
      : all.filter((x) =>
          stale !== null
            ? usableFigure(c, x.data) && !stale.has(x.id)
            : !keepsDrafts(c) || isApproved(x.data),
        );
  if (q.sort.length > 0) shows.sort(comparer(c, q.sort));
  const from = q.after === undefined ? 0 : shows.findIndex((x) => x.id === q.after) + 1;
  if (q.after !== undefined && from === 0)
    throw new XinuError('invalid_argument', 'that row is not in this list any more', { field: 'after' });
  const rows = shows.slice(from, from + q.limit).map((x) => rowOf(x.row));
  const next = rows.at(-1)?.id;
  return {
    ...{ rows, total: shows.length, draftsLeftOut: all.length - shows.length },
    ...(next !== undefined && from + rows.length < shows.length ? { next } : {}),
    labels: labelsOfRows(r, c, rows),
    every: () => shows.map((x) => rowOf(x.row)),
  };
}
function dataOf(row: Row): Values {
  const data = JSON.parse(String(row['data'])) as Json;
  return typeof data === 'object' && data !== null && !Array.isArray(data) && data['purged'] === undefined
    ? data
    : {};
}

/** Whoever reads a tracker has read something private of its space, and whatever its rows bring with them (rule 9). */
export const labelsOfRows = (r: Reader, c: Collection, rows: readonly RowOf[]): Labels =>
  rows
    .map((x) => x.labels)
    .reduce(unionLabels, {
      ...NONE,
      ...{ private: true, privateSources: [sourceOf(c)], spaces: [c.space] },
      untrusted: isFromOutside(r, c),
    });
export const sourceOf = ({ space, slug }: Pick<Collection, 'space' | 'slug'>): string =>
  `tracker:${space}/${slug}`;

/** The view as it is at this moment. */
export const viewIn = (c: Collection, name: string | undefined, now: number): ViewDef | null => {
  if (name === undefined) return null;
  const view = c.schema.views.find((v) => v.name === name);
  if (view === undefined) throw new XinuError('not_found', 'the tracker has no such view', { field: 'view' });
  const moment = { local: new Date(now).toISOString().slice(0, 16), timeZone: 'UTC' };
  const isTime = (field: string): boolean =>
    c.schema.fields.some((f) => f.name === field && f.type === 'datetime');
  return {
    ...view,
    where: view.where.map((w) => {
      if (w.value !== NOW || !isTime(w.field)) return w;
      return { ...w, value: moment, ...(w.op === 'gt' || w.op === 'gte' ? { orEmpty: true as const } : {}) };
    }),
  };
};
