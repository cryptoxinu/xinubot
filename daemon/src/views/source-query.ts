import type { Filter, Json, JsonObject } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { JSONSchema } from '../models/types.ts';
import { failed, workOut } from './derive.ts';
import { isMoney, momentOf, sayAmount } from './numbers.ts';
import { speaksAsApp } from './labels.ts';
import { sorted } from './local.ts';
import { type Row, fold, isEmpty, matches, textOf } from './rows.ts';
import type { Cell, Held, Read } from './source-registry.ts';
import { shortened } from './words.ts';

/** What every query can say of the rows of its source, and how a view gets them (R-599). It only reads. */

/** The places of a row in a list that a field can stand in. */
const PLACES = ['title', 'detail', 'at', 'until', 'readAt', 'end', 'endNote', 'group', 'tag'] as const;
/** The places of a day or a time. */
const TIMES: readonly Place[] = ['at', 'until', 'readAt'];
type Place = (typeof PLACES)[number];
export type As = Partial<Record<Place, string>>;
const LONGEST: Record<Place, number> = {
  ...{ title: 200, detail: 600, at: 40, until: 40, readAt: 40, end: 200, endNote: 200, group: 80, tag: 24 },
};

export interface SourceRow extends Partial<Record<Exclude<Place, 'title'>, string | number>> {
  id: string;
  title: string;
  cells: Record<string, Cell>;
}
export interface SourceRows {
  rows: SourceRow[];
  /** The places that the source decides on. The others are the bot's to fill. */
  holds: readonly Place[];
  /** The names of the cells, all of them the source's. */
  fields: readonly string[];
  /** Whether a tap in a view may change such a row. */
  writes: boolean;
}

/** A source is read whole up to here, and a query gives at most so many rows. */
export const MOST_READ = 5_000;
const MOST_ROWS = 1_000;
const MOST_FIELDS = 24;
const MOST_BYTES = 160 * 1024;
const MOST_PERIODS = 400;
const LONGEST_CELL = 300;

const NAME = { type: 'string', minLength: 1, maxLength: 60 };
const SCALAR = { type: ['string', 'number', 'boolean'], maxLength: 200 };
const list = (items: Json, maxItems: number): JsonObject => ({ type: 'array', items, minItems: 1, maxItems });
const closed = (properties: JsonObject, required: string[] = []): JsonObject => ({
  ...{ type: 'object', properties, required, additionalProperties: false },
});
const WHERE = closed(
  {
    ...{ field: NAME, is: SCALAR, not: SCALAR, oneOf: list(SCALAR, 50) },
    ...{ atLeast: SCALAR, atMost: SCALAR, set: { type: 'boolean' } },
  },
  ['field'],
);
const COMMON: JsonObject = {
  where: { anyOf: [WHERE, list(WHERE, 5)] },
  since: { anyOf: [{ type: 'integer', minimum: 1, maximum: 3_660 }, { enum: ['week', 'month', 'year'] }] },
  on: NAME,
  by: { enum: ['day', 'week', 'month'] },
  sum: list(NAME, 6),
  sort: NAME,
  limit: { type: 'integer', minimum: 1, maximum: MOST_ROWS },
  fields: list(NAME, MOST_FIELDS),
  as: closed(Object.fromEntries(PLACES.map((p) => [p, NAME]))),
};
export const querySchema = (own: JsonObject, required: string[] = []): JSONSchema =>
  closed({ ...COMMON, ...own }, required);

type Period = 'day' | 'week' | 'month';
interface Query {
  where?: Filter | Filter[];
  since?: number | 'week' | 'month' | 'year';
  on?: string;
  by?: Period;
  sum?: string[];
  sort?: string;
  limit?: number;
  fields?: string[];
  as?: As;
}

const refuse = (says: string): never => {
  throw new XinuError('invalid_argument', says);
};

/** Chooses, adds up, orders and names what a source gave. It throws `invalid_argument` with words for the bot. */
export function answered(read: Read, query: JsonObject, today: string): SourceRows {
  const q = query as Query;
  const known = nameIn([...read.fields, ...(read.also ?? [])]);
  const where = [q.where ?? []]
    .flat()
    .map((f) => ({ ...f, field: f.field === 'id' ? 'id' : known(f.field) }));
  const chosen = read.rows.filter((r) => where.every((f) => matches(rowOf(r), f, {})));
  const dated = (): string => {
    const field = q.on === undefined ? firstDate(read) : known(q.on);
    return field ?? refuse(`no field holds days; name one in \`on\`. The fields: ${named(read.fields)}`);
  };
  const from = q.since === undefined ? null : firstDay(q.since, today);
  const recent =
    from === null ? chosen : chosen.filter((r) => (dayIn(r.values[dated()]) ?? -Infinity) >= from);
  const now =
    q.by === undefined
      ? { ...read, rows: recent }
      : added(recent, { by: q.by, on: dated(), sum: (q.sum ?? []).map(known), from, today });
  if (q.by === undefined && q.sum !== undefined) refuse('`sum` needs `by`: "day", "week" or "month"');
  return shaped(now, q);
}

const rowOf = ({ id, values }: Held): Row => ({ id, ...values });
const named = (fields: readonly string[]): string => fields.slice(0, 30).join(', ');
/** The name as the source writes it: `Price` finds `price`. */
const nameIn =
  (fields: readonly string[]) =>
  (name: string): string => {
    if (fields.includes(name)) return name;
    const same = fields.filter((f) => fold(f) === fold(name));
    return same.length === 1 && same[0] !== undefined
      ? same[0]
      : refuse(`there is no field ${JSON.stringify(name.slice(0, 60))}. The fields: ${named(fields)}`);
  };

const dayIn = (v: Cell | undefined): number | null => momentOf(v)?.day ?? null;
const firstDate = ({ rows, fields, as }: Read): string | undefined =>
  as?.at ?? fields.find((f) => rows.some((r) => dayIn(r.values[f]) !== null));

const DAY_MS = 86_400_000;
const plainDay = (day: number): Temporal.PlainDate =>
  Temporal.PlainDate.from('1970-01-01').add({ days: day });
const numberOf = (d: Temporal.PlainDate): number => Date.UTC(d.year, d.month - 1, d.day) / DAY_MS;

function firstDay(since: NonNullable<Query['since']>, today: string): number {
  const d = Temporal.PlainDate.from(today);
  // Today is one of the last 30 days.
  if (typeof since === 'number') return numberOf(d.subtract({ days: since - 1 }));
  return numberOf(since === 'year' ? d.with({ month: 1, day: 1 }) : startOf(d, since));
}
const startOf = (d: Temporal.PlainDate, by: Period): Temporal.PlainDate =>
  by === 'month' ? d.with({ day: 1 }) : by === 'week' ? d.subtract({ days: d.dayOfWeek - 1 }) : d;

const LONG_DAY = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' });
const LONG_MONTH = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const dayWords = (day: number): string => LONG_DAY.format(day * DAY_MS);
const periodWords = (day: number, by: Period): string =>
  by === 'month' ? LONG_MONTH.format(day * DAY_MS) : `${by === 'week' ? 'Week of ' : ''}${dayWords(day)}`;

const WHY: Record<string, string> = {
  mixed_units: 'its amounts are in several units; choose one of them with `where`',
  unclear_number: 'one of its values can be read as two numbers',
  no_numbers: 'it holds no numbers',
};

/** One row for each day, week or month, also for one in which nothing was. What has no day stands in a row of its own. */
function added(
  rows: readonly Held[],
  o: { by: Period; on: string; sum: string[]; from: number | null; today: string },
): Read {
  const { by, on, sum } = o;
  const start = (day: number): number => numberOf(startOf(plainDay(day), by));
  const days = rows.map((r) => dayIn(r.values[on]));
  const there = days.filter((d) => d !== null);
  const ends = o.from === null ? there : [...there, o.from, numberOf(Temporal.PlainDate.from(o.today))];
  const starts: number[] = [];
  if (ends.length > 0) {
    const last = ends.reduce((a, b) => Math.max(a, b));
    let at = plainDay(start(ends.reduce((a, b) => Math.min(a, b))));
    for (
      ;
      numberOf(at) <= last;
      at = at.add(by === 'month' ? { months: 1 } : { days: by === 'week' ? 7 : 1 })
    ) {
      if (starts.length === MOST_PERIODS)
        refuse(
          `that is more than ${MOST_PERIODS} rows; use a longer \`by\`, or say from when with \`since\``,
        );
      starts.push(numberOf(at));
    }
  }
  const whole = new Map(sum.map((f) => [f, sumOf(rows, f)]));
  const inside = Map.groupBy(rows, (_, i) => {
    const day = days[i];
    return typeof day === 'number' ? start(day) : null;
  });
  const lacks = sum.some((f) => rows.some((r) => isEmpty(r.values[f])));
  const row = (id: string, title: string, at: string | null, own: readonly Held[]): Held => ({
    id,
    values: {
      ...{ title, at, count: own.length },
      ...(lacks ? { unknown: own.filter((r) => sum.some((f) => isEmpty(r.values[f]))).length } : {}),
      ...Object.fromEntries(
        sum.map((f) => {
          const { result } = sumOf(own, f);
          return [f, result === undefined ? null : amountText(result, whole.get(f)?.unit ?? '')];
        }),
      ),
    },
  });
  const undated = inside.get(null) ?? [];
  return {
    rows: [
      ...starts.map((day) =>
        row(plainDay(day).toString(), periodWords(day, by), plainDay(day).toString(), inside.get(day) ?? []),
      ),
      ...(undated.length === 0 ? [] : [row('no_day', 'No day', null, undated)]),
    ],
    fields: [...new Set(['title', 'at', 'count', ...(lacks ? ['unknown'] : []), ...sum])],
    as: { title: 'title', at: 'at', end: sum[0] ?? 'count' },
    labels: { spaces: [], private: false, untrusted: false, privateSources: [] },
  };
}

function sumOf(rows: readonly Held[], field: string): { result?: number; unit: string } {
  if (rows.length === 0) return { result: 0, unit: '' };
  const got = workOut({ rule: 'sum', of: { source: 'rows', field } }, rows.map(rowOf));
  if (failed(got)) return refuse(`${JSON.stringify(field)}: ${WHY[got.fault] ?? 'it cannot be added up'}`);
  return { unit: got.unit ?? '', ...(typeof got.result === 'number' ? { result: got.result } : {}) };
}

/** A number with its unit, as a cell of a view holds it: each reader finds the same number in it again. */
export function amountText(n: number, unit: string): string | number {
  if (unit === '') return n;
  const text = String(n);
  if (isMoney(unit)) {
    // A price for one kWh has more than two decimals, and three of them could be read as thousands.
    const places = text.split('.')[1]?.length ?? 0;
    return sayAmount(n, unit, places <= 2 ? undefined : Math.min(Math.max(places, 4), 12));
  }
  if (text.includes('e')) return n;
  // "1.455 km" could be read as one thousand and some.
  return `${/^-?[1-9]\d{0,2}\.\d{3}$/.test(text) ? `${text}0` : text}${unit === '%' ? '' : ' '}${unit}`;
}

function shaped({ rows, fields, also = [], as: own }: Read, q: Query): SourceRows {
  const known = nameIn([...fields, ...also]);
  const as = Object.fromEntries(
    Object.entries({ ...own, ...q.as }).map(([place, field]) => [place, known(field)]),
  ) as As;
  const down = q.sort?.startsWith('-') === true;
  const sort = q.sort === undefined ? undefined : known(down ? q.sort.slice(1) : q.sort);
  const flat = rows.map(rowOf);
  const order = sort === undefined ? rows.map((_, i) => i) : sorted(flat, `${down ? '-' : ''}${sort}`);
  const most = q.limit ?? MOST_ROWS;
  if (q.limit === undefined && rows.length > most)
    refuse(
      `that is ${rows.length} rows, and ${most} can be read; choose with \`where\`, \`since\` or \`limit\``,
    );
  const shows = q.fields?.map(known) ?? fields;
  if (shows.length > MOST_FIELDS)
    refuse(
      `it has ${shows.length} fields; name up to ${MOST_FIELDS} of them in \`fields\`: ${named(fields)}`,
    );
  const holds = PLACES.filter((p) => as[p] !== undefined);
  const now = order.slice(0, most).flatMap((i): SourceRow[] => {
    const row = rows[i];
    return row === undefined ? [] : [inPlaces(row, { as, holds, shows, fields })];
  });
  const size = Buffer.byteLength(JSON.stringify(now));
  if (size > MOST_BYTES)
    refuse(
      `its rows hold ${Math.ceil(size / 1024)} KB, and a view takes ${MOST_BYTES / 1024}; name fewer \`fields\` or a smaller \`limit\``,
    );
  return { rows: now, holds, fields: shows, writes: false };
}

function inPlaces(
  { id, values }: Held,
  o: { as: As; holds: readonly Place[]; shows: readonly string[]; fields: readonly string[] },
): SourceRow {
  const said = (v: Cell | undefined, most: number): Cell =>
    typeof v !== 'string' ? (v ?? null) : speaksAsApp(v) ? null : shortened(v, most);
  const places = o.holds.flatMap((p): [Place, string | number][] => {
    const v = said(values[o.as[p] ?? ''], LONGEST[p]);
    if (v === null || v === '') return [];
    if (TIMES.includes(p)) return momentOf(v) === null ? [] : [[p, textOf(v)]];
    if (typeof v === 'boolean') return [[p, v ? 'Yes' : 'No']];
    return [[p, p === 'end' || p === 'endNote' ? v : textOf(v)]];
  });
  const { title, ...rest } = Object.fromEntries(places) as Partial<Record<Place, string>>;
  const first = o.fields.map((f) => said(values[f], LONGEST.title)).find((v) => !isEmpty(v));
  const name = textOf(title ?? first);
  // What has to serve as the name is not said a second time.
  if (title === undefined && rest.detail === name) delete rest.detail;
  const day = dayIn(name);
  return {
    ...{ id, ...rest },
    title: name === '' ? 'No name' : day === null ? name : `${dayWords(day)} ${plainDay(day).year}`,
    cells: Object.fromEntries(o.shows.map((f) => [f, said(values[f], LONGEST_CELL)])),
  };
}
