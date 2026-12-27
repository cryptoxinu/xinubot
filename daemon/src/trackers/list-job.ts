import type { JsonObject, Labels, TableCard } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { dayOf, ownerZone } from '../engine/zone.ts';
import { XinuError } from '../errors.ts';
import type { JSONSchema } from '../models/types.ts';
import type { JobParts, JobRunner, Span } from '../scheduler/registries.ts';
import { findAutomation } from '../scheduler/rows.ts';
import type { Store } from '../store/index.ts';
import { argsFault } from '../tools/schema.ts';
import { type Found, query } from './query.ts';
import { findCollection } from './rows.ts';
import { conditionsOf, refuse, sortOf } from './schema.ts';
import { requireSight } from './store.ts';
import { type Collection, type Condition, type FieldDef, OPS, isEmpty, textOf } from './types.ts';
import { shown } from './values.ts';

// The rows of a tracker that fit, at the times that the owner has asked for: "Every Monday at 8, tell me which invoices are
// overdue". It is a query and a table. No model is asked, and when no row fits nobody is told anything.

export const LIST_JOB = 'tracker.list';
/** In a condition on a day: the day on which it runs, on the clock of the owner. */
const TODAY = 'today';
/** So many rows stand on the card, and how many there are is said above them. */
const MOST = 50;

interface Asked {
  collection: string;
  where?: { field: string; op: Condition['op']; value?: JsonObject[string] }[];
  sort?: { field: string; dir?: 'asc' | 'desc' }[];
  columns?: string[];
  title?: string;
}
const text = (maxLength: number): JSONSchema => ({ type: 'string', minLength: 1, maxLength });
const list = (items: JSONSchema, maxItems: number): JSONSchema => ({ type: 'array', items, maxItems });
const FORM: JSONSchema = {
  ...{ type: 'object', additionalProperties: false, required: ['collection'] },
  properties: {
    ...{ collection: text(64), title: text(80), columns: list(text(64), 10) },
    where: list(
      {
        ...{ type: 'object', additionalProperties: false, required: ['field', 'op'] },
        properties: { field: text(64), op: { type: 'string', enum: [...OPS] }, value: {} },
      },
      20,
    ),
    sort: list(
      {
        ...{ type: 'object', additionalProperties: false, required: ['field'] },
        properties: { field: text(64), dir: { type: 'string', enum: ['asc', 'desc'] } },
      },
      5,
    ),
  },
};
function askedIn(params: JsonObject): Asked {
  const fault = argsFault(FORM, params);
  if (fault !== null)
    throw new XinuError('invalid_argument', `job.params: ${fault}`, { field: 'job.params' });
  return params as unknown as Asked;
}

/** Whoever is asked and shown: the bot of the automation, in its space. */
interface Place {
  space: string;
  bot: string;
  now: number;
}
interface Listing {
  c: Collection;
  found: Found;
  columns: FieldDef[];
}
/** The same for its check and its run, so that whatever cannot be answered is refused before the owner signs it. */
function listOf(r: Reader, a: Asked, { space, bot, now }: Place): Listing {
  const c = requireSight(r, findCollection(r, space, a.collection), a.collection, bot);
  const { fields } = c.schema;
  const today = dayOf(now, ownerZone(r)).name;
  const isDay = (name: string): boolean => fields.some((f) => f.name === name && f.type === 'date');
  const where = conditionsOf(
    (a.where ?? []).map((w) => (w.value === TODAY && isDay(w.field) ? { ...w, value: today } : w)),
    fields,
  );
  const sort = sortOf(a.sort, fields);
  const named = a.columns ?? [...c.schema.key, ...where.map((w) => w.field), ...sort.map((s) => s.field)];
  const columns = [...new Set(named)].map(
    (name) =>
      fields.find((f) => f.name === name) ??
      refuse('columns', `are some of ${fields.map((f) => f.name).join(', ')}`),
  );
  return { c, columns, found: query(r, c, { where, sort, limit: MOST }) };
}
function cardOf({ collection, title }: Asked, { found, columns }: Listing): TableCard {
  const { rows, total } = found;
  const more = total > rows.length ? ` (${rows.length} of ${total})` : '';
  return {
    title: `${title ?? collection}${more}`,
    columns: columns.map((f) => f.name),
    rows: rows.map(({ data }) => columns.map((f) => (isEmpty(data[f.name]) ? '' : shown(data[f.name])))),
    ...{ tracker: collection, records: rows.map((x) => x.id) },
  };
}

/** Null: no row fits, so nobody is told anything. */
export function tableOf(
  r: Reader,
  params: JsonObject,
  at: Place,
): { card: TableCard; labels: Labels } | null {
  const asked = askedIn(params);
  const listing = listOf(r, asked, at);
  const { total, labels } = listing.found;
  return total === 0 ? null : { card: cardOf(asked, listing), labels };
}

export const listJob =
  (store: () => Store): JobRunner =>
  (i, params) =>
    Promise.try(() =>
      store().readTx((r) => {
        const s = findAutomation(r, { bot: i.bot, slug: i.automation });
        const table = s === null ? null : tableOf(r, params, { space: s.space, bot: s.bot, now: i.now });
        return table === null
          ? { result: 'nothing' }
          : { result: 'report', card: { kind: 'table', body: table.card }, labels: table.labels };
      }),
    );

const IN_WORDS: Readonly<Record<Condition['op'], string>> = {
  ...{ eq: 'is', ne: 'is not', lt: 'is before or below', lte: 'is at most', gt: 'is after or above' },
  ...{ gte: 'is at least', contains: 'contains', in: 'is one of', empty: 'is empty', not_empty: 'is filled' },
};
const valueIn = (v: JsonObject[string] | undefined): string =>
  v === undefined ? '' : ` ${Array.isArray(v) ? v.map(shown).join(', ') : shown(v)}`;
export const listParts = (now: () => number): JobParts => ({
  check(params, at) {
    const asked = askedIn(params);
    if (at !== undefined) listOf(at.r, asked, { space: at.space, bot: at.bot, now: now() });
  },
  describe(params): Span[] {
    const { collection, where = [] } = askedIn(params);
    const conditions = where.flatMap(({ field, op, value }, i): Span[] => [
      { text: i === 0 ? ' in which ' : ' and ' },
      { name: field },
      { text: ` ${IN_WORDS[op]}` },
      { name: valueIn(value) },
    ]);
    return [
      { text: 'Lists the rows of your tracker ' },
      { name: textOf(collection) },
      ...conditions,
      { text: '. It asks no model, and says nothing when there are none.' },
    ];
  },
});
