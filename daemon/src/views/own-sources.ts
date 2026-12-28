import type { Json, JsonObject, Labels } from '@xinu/proto';
import { currencyOf } from '../documents/formats.ts';
import type { WholeCell, WholeTable } from '../documents/query/whole.ts';
import type { TableRef } from '../documents/types.ts';
import { audienceOfThreads, mayHear } from '../engine/automation-visibility.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { switchedOff } from '../routes.ts';
import { audienceOf } from '../scheduler/rows.ts';
import { unionLabels } from '../store/tx.ts';
import { NONE } from '../tools/labels.ts';
import { findCollection } from '../trackers/rows.ts';
import { type FieldDef, type RowOf, type Schema, isEmpty, textOf } from '../trackers/types.ts';
import { digitsOf } from '../trackers/values.ts';
import { type As, MOST_READ, amountText } from './source-query.ts';
import {
  type Cell,
  type Held,
  type Read,
  type Refused,
  type SourceContext,
  registerViewSource,
} from './source-registry.ts';

/**
 * The sources of what is built already: the rows of a tracker, reminders, and the table of a file. Each reads the way
 * that its own lane reads, with the rights of the bot, and adds nothing to what that lane keeps (rule 25 of L90b).
 */
export function registerOwnSources(): void {
  registerViewSource('tracker', {
    fields: { tracker: text(64), view: text(64) },
    required: ['tracker'],
    right: { tool: 'tracker', operation: 'query' },
    read: readTracker,
    changedOn: ['record.changed'],
    touches: ({ tracker }, { space, collection }, view) => space === view.space && collection === tracker,
  });
  registerViewSource('reminders', {
    fields: { days: { type: 'integer', minimum: 1, maximum: 400 } },
    right: { tool: 'schedule', operation: 'list' },
    read: readReminders,
    changedOn: ['automation.changed'],
    touches: (_, { bot }, view) => bot === view.bot,
  });
  registerViewSource('file', {
    fields: {
      file: text(1_024),
      table: {
        anyOf: [
          text(300),
          {
            type: 'object',
            properties: { sheet: text(200), range: text(40), headerRows: { type: 'integer', minimum: 0 } },
            required: ['sheet', 'range', 'headerRows'],
            additionalProperties: false,
          },
        ],
      },
    },
    required: ['file'],
    right: { tool: 'sheet', operation: 'query' },
    read: readFile,
    // Nothing tells of a file that somebody saved. It is read anew when somebody opens the view.
    changedOn: [],
  });
}

const text = (maxLength: number): JsonObject => ({ type: 'string', minLength: 1, maxLength });

async function readTracker(q: JsonObject, { host, space, bot }: SourceContext): Promise<Read | null> {
  const trackers = host.optional('trackers');
  if (trackers === null) return null;
  if ((await host.need('trackers')) === 'off') throw switchedOff('trackers');
  const collection = textOf(q['tracker']);
  return host.store.readTx((r) => {
    const view = typeof q['view'] === 'string' ? { view: q['view'] } : {};
    // It says for whom, and gives only what that bot may see in this space.
    // A view adds up what stands in its rows, so a payment that may be there twice says so and has no amount.
    const got = trackers.rows(r, { space, collection, bot, ...view, limit: MOST_READ, forSums: true });
    if (got.total > MOST_READ)
      throw new XinuError(
        'invalid_argument',
        `the tracker has over ${MOST_READ} rows; name a \`view\` of it`,
      );
    const schema = findCollection(r, space, collection)?.schema;
    if (schema === undefined) throw new XinuError('not_found', 'there is no such tracker in this space');
    const names = peopleIn(r, space, schema, got.rows);
    const money = schema.fields.filter((f) => f.type === 'money').map((f) => f.name);
    return {
      rows: got.rows.map(({ id, data }): Held => ({
        id,
        values: Object.fromEntries([
          ...money.map((f) => [currencyField(f), currencyIn(data[f])] as const),
          ...schema.fields.map((f) => [f.name, cellOf(f, data[f.name], names)] as const),
        ]),
      })),
      fields: schema.fields.map((f) => f.name),
      also: money.map(currencyField),
      as: placesOf(schema),
      labels: got.labels,
    };
  });
}

/** Amounts of two currencies are never added up, so a query can choose the rows of one. */
export const currencyField = (field: string): string => `${field}_currency`;
const currencyIn = (v: Json | undefined): Cell => (isEmpty(v) ? null : (v as { currency: string }).currency);

const WORDS = ['text', 'select', 'person', 'url'];
/** What a row is called, when it was and what it comes to, as the types of its fields say. */
function placesOf({ fields, key }: Schema): As {
  const first = (types: readonly string[], of: readonly FieldDef[] = fields): string | undefined =>
    of.find((f) => types.includes(f.type))?.name;
  const keys = fields.filter((f) => key.includes(f.name));
  const title = first(WORDS, keys) ?? first(WORDS);
  const at = first(['date', 'datetime'], keys) ?? first(['date', 'datetime']);
  const end = first(['money']) ?? first(['number']);
  return {
    ...(title === undefined ? {} : { title }),
    ...(at === undefined ? {} : { at }),
    ...(end === undefined ? {} : { end }),
  };
}

function peopleIn(r: Reader, space: string, { fields }: Schema, rows: readonly RowOf[]): Map<string, string> {
  const people = fields.filter((f) => f.type === 'person').map((f) => f.name);
  const ids = new Set(rows.flatMap((row) => people.map((f) => textOf(row.data[f]))));
  const find = r.prepare('SELECT name FROM entities WHERE id = ? AND space = ?');
  return new Map(
    [...ids].flatMap((id): [string, string][] => {
      const row = id === '' ? undefined : find.get([id, space]);
      return row === undefined ? [] : [[id, String(row['name'])]];
    }),
  );
}

/** A value of a tracker in one text or number. An amount has its currency, and a time says how far from UTC it is. */
function cellOf(f: FieldDef, v: Json | undefined, names: ReadonlyMap<string, string>): Cell {
  if (isEmpty(v)) return null;
  switch (f.type) {
    case 'money': {
      const { minor, currency } = v as { minor: number; currency: string };
      return amountText(minor / 10 ** digitsOf(currency), currency);
    }
    case 'datetime': {
      const { local, timeZone } = v as { local: string; timeZone: string };
      return `${local}${Temporal.PlainDateTime.from(local).toZonedDateTime(timeZone).offset}`;
    }
    case 'person':
      return names.get(textOf(v)) ?? null;
    case 'text':
    case 'number':
    case 'select':
    case 'date':
    case 'url':
      return typeof v === 'object' ? null : v;
  }
}

async function readReminders(
  { days }: JsonObject,
  { host, bot, space, zone, today, call }: SourceContext,
): Promise<Read | null> {
  const reminders = host.optional('reminders');
  if (reminders === null) return null;
  if ((await host.need('scheduler')) === 'off') throw switchedOff('scheduler');
  const wall = (at: number): string => {
    const there = Temporal.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO(zone);
    return there.toPlainDateTime().toString({ smallestUnit: 'minute' });
  };
  const until =
    typeof days === 'number'
      ? Temporal.PlainDate.from(today)
          .add({ days: days - 1 })
          .toString()
      : null;
  const rows = host.store
    .readTx((r) => {
      // The view is read by whoever reads its talk.
      const there = audienceOfThreads(r, [call.threadId]);
      return reminders.list(r, bot, [space], (s) => mayHear(there, audienceOf(r, s)));
    })
    .toSorted((a, b) => (a.nextAt ?? 0) - (b.nextAt ?? 0))
    .flatMap(({ slug, text: words, nextAt, every, held }): Held[] => {
      const at = nextAt === null ? null : wall(nextAt);
      const day = at?.slice(0, 10) ?? today;
      if (until !== null && day > until) return [];
      const due = day <= today;
      return [{ id: slug, values: { text: words, at, due, every: every ?? null, held: held ?? null } }];
    });
  return {
    ...{ rows, fields: ['text', 'at', 'due', 'every', 'held'] },
    as: { title: 'text', at: 'at', detail: 'every' },
    labels: { ...NONE, private: true, spaces: [space], privateSources: ['tool:schedule'] },
  };
}

async function readFile(q: JsonObject, { host, call, space }: SourceContext): Promise<Read | Refused | null> {
  const books = host.optional('workbooks');
  if (books === null) return null;
  if ((await host.need('documents')) === 'off') throw switchedOff('documents');
  const table = q['table'] as TableRef | undefined;
  // The way of the tool `sheet`: only the files of this conversation and the folders that are open to this space.
  const got = await books.rows(
    textOf(q['file']),
    { most: MOST_READ, ...(table === undefined ? {} : { table }) },
    call,
  );
  const { origin, labels: own } = got.known;
  const labels: Labels = unionLabels(own, { ...NONE, spaces: [space], untrusted: false });
  const marked = { ...labels, untrusted: labels.untrusted || origin === 'untrusted' };
  if ('fault' in got) return { refused: got.fault.message, labels: marked };
  const fields = namesOf(got.table);
  return {
    fields,
    rows: got.table.rows.map(({ line, cells }) => ({
      id: `r${line}`,
      values: Object.fromEntries(fields.map((f, i) => [f, ofFile(cells[i])])),
    })),
    labels: marked,
  };
}

const LONGEST_NAME = 40;
/** The headers as names of fields: short enough for the key of a column, and each once. */
function namesOf({ columns }: WholeTable): string[] {
  const used = new Set<string>();
  return columns.map((c, i) => {
    const name = c.replaceAll(/\s+/g, ' ').trim().slice(0, LONGEST_NAME).trim() || `column ${i + 1}`;
    let own = name;
    for (let n = 2; used.has(own); n++) own = `${name.slice(0, LONGEST_NAME - 4)} ${n}`;
    used.add(own);
    return own;
  });
}

function ofFile(cell: WholeCell | undefined): Cell {
  if (cell === undefined || cell.status === 'error') return null;
  const { value, unit = '', shown } = cell;
  if (value === null || typeof value !== 'object') return value === '' ? null : value;
  if ('date' in value) return value.date;
  if ('datetime' in value) return value.datetime;
  const n = Number(value.n);
  // What the machine cannot hold, and a share whose number is kept as 0.25, stand as the file shows them.
  if (!Number.isFinite(n) || Math.abs(n) > Number.MAX_SAFE_INTEGER || unit === '%') return shown;
  return amountText(n, unit === '' ? '' : (currencyOf(unit) ?? unit));
}
