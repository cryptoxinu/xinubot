import type { Json, JsonObject, RowCondition } from '@xinu/proto';
import type { JSONSchema } from '../models/types.ts';
import type { Reader } from '../engine/rows.ts';
import { argsFault } from '../tools/schema.ts';
import { timeWords } from './words.ts';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** R-447: said again and again until the owner says that it is done. */
export interface Nag {
  everyMinutes: number;
  mostADay: number;
  until?: number;
}
export const NAG = { everyMinutes: 30, mostADay: 12, days: 14, least: 5, most: 1440 } as const;
/** What the reminder waits for, or what makes it needless: a value in a row of a tracker. The others come with L91b. */
export type Condition = RowCondition;

/** What a reminder holds beside its text and its time. It lies in the parameters of its job, so Undo and a purge have it. */
export interface Extras {
  nag?: Nag;
  /** It is done by itself once this holds. */
  doneWhen?: Condition;
  /** It does not come while this holds. */
  unless?: Condition;
  /** The owner said "except on holidays", and nothing here knows one yet (rule 16). */
  holidays?: true;
  /** R-641: it sounds as a real alarm on one phone. False: not even when its kind does. */
  alarm?: boolean;
  /** What code took its time from, for rule 64: `part:morning`, `hour:2:pm` or `day`. */
  readAs?: string;
}

const int = (minimum: number, maximum: number): JSONSchema => ({ type: 'integer', minimum, maximum });
const text = (maxLength: number): JSONSchema => ({ type: 'string', minLength: 1, maxLength });
const only = (properties: JsonObject, ...required: string[]): JSONSchema => ({
  ...{ type: 'object', additionalProperties: false, properties, required },
});
export const CONDITION: JSONSchema = only(
  {
    row: only(
      {
        ...{ space: text(64), tracker: text(64), key: text(200), field: text(64) },
        ...{ op: { enum: ['is', 'above', 'below'] }, value: { type: ['string', 'number'], maxLength: 200 } },
      },
      ...['space', 'tracker', 'key', 'field', 'op', 'value'],
    ),
  },
  'row',
);
const EXTRAS = only({
  nag: only(
    {
      everyMinutes: int(NAG.least, NAG.most),
      mostADay: int(2, NAG.mostADay),
      until: { type: 'integer', minimum: 0 },
    },
    ...['everyMinutes', 'mostADay'],
  ),
  ...{ doneWhen: CONDITION, unless: CONDITION, holidays: { const: true }, readAs: text(40) },
  alarm: { type: 'boolean' },
});
export const extrasFault = (v: JsonObject): string | null => argsFault(EXTRAS, v);

// -- The keys of the firings that the clock does not make

/** One more of the firing with the key `root`. The number is the same on a device that works it out by itself. */
export const nagKey = (root: string, n: number): string => `g:${root}:${n}`;
export function nagIn(key: string): { root: string; n: number } | null {
  const [, root, n] = /^g:(.+):(\d+)$/.exec(key) ?? [];
  return root === undefined ? null : { root, n: Number(n) };
}
/** Put off, brought back by Undo, wanted anyway, or said again: it comes also after the last time that the clock brings it. */
export const isExtra = (key: string): boolean => /^[zuga]:/.test(key);
/** The owner wants this one although its condition holds. */
export const anywayKey = (key: string): string => `a:${key}`;
export const isAnyway = (root: string): boolean => /^(?:u:)*a:/.test(root);

/** The firings of one reminder that belong together: the first, and those that said it again. */
export interface Chain {
  first: number;
  /** All that have come, the first among them. */
  came: readonly number[];
  /** Nothing is said again from here on: its last time, or the next one that the clock brings. */
  end: number;
}
/**
 * When it is said the next time, counted from `after`: outside the quiet hours unless the first lay inside them, and not more
 * often in one day of the owner than was asked. After such a day it goes on at the hour of the first.
 */
export function nextNag(
  nag: Nag,
  { first, came, end }: Chain,
  after: number,
  { zone, quiet }: { zone: string; quiet: (at: number) => number | null },
): number | null {
  const local = (at: number) => Temporal.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO(zone);
  const dayOf = (at: number): string => local(at).toPlainDate().toString();
  const isAtNight = quiet(first) !== null;
  const last = Math.min(nag.until ?? Infinity, first + NAG.days * DAY, end);
  let at = after + nag.everyMinutes * MINUTE;
  while (at < last) {
    const morning = isAtNight ? null : quiet(at);
    if (morning !== null) at = morning;
    const day = dayOf(at);
    if (came.filter((x) => dayOf(x) === day).length < nag.mostADay) return at < last ? at : null;
    at = local(at)
      .toPlainDate()
      .add({ days: 1 })
      .toZonedDateTime({ timeZone: zone, plainTime: local(first).toPlainTime() }).epochMilliseconds;
  }
  return null;
}

// -- In words

const often = (minutes: number): string =>
  minutes === 60
    ? 'every hour'
    : minutes === NAG.most
      ? 'every day'
      : minutes % 60 === 0
        ? `every ${minutes / 60} hours`
        : `every ${minutes} minutes`;
export const valueWords = (value: Json): string =>
  typeof value === 'string' ? value : JSON.stringify(value);
const OPS = { is: 'is', above: 'is above', below: 'is below' } as const;
/** `status of “Rent” is paid`. */
export const conditionWords = ({ row }: Condition): string =>
  `“${row.field}” of “${row.key}” ${OPS[row.op]} “${valueWords(row.value)}”`;

/** Every condition of a reminder in words, for the line that says it back (rules 14 and 16). */
export function extrasWords(x: Extras, ends: number | undefined, zone: string): string[] {
  const { nag, doneWhen, unless, holidays } = x;
  return [
    ...(nag === undefined
      ? []
      : [
          `It comes again ${often(nag.everyMinutes)} until you say that it is done, at most ${nag.mostADay} times a day.`,
        ]),
    ...(doneWhen === undefined ? [] : [`It is done by itself once ${conditionWords(doneWhen)}.`]),
    ...(unless === undefined ? [] : [`It does not come when ${conditionWords(unless)}.`]),
    ...(holidays === undefined ? [] : ['No holidays are known here yet, so it comes on those too.']),
    ...(ends === undefined ? [] : [`It does not come after ${timeWords(ends - MINUTE, zone)}.`]),
  ];
}
/** What a device says beside the text when it has to ring without the Mac (rule 22). */
export const uncheckedWords = (c: Condition): string =>
  `Could not check whether ${conditionWords(c)}; your Mac was not reachable.`;

/** Reads the rows that a condition names (L24). */
export interface ReminderRows {
  /** Throws `invalid_argument` with the field when there is no such row to look at. */
  check(r: Reader, bot: string, space: string, c: Condition, field: string): void;
  /**
   * Null: nobody can say. So it is with a row whose values came from outside: what somebody else wrote keeps no reminder from
   * the owner, and ends none.
   */
  holds(r: Reader, bot: string, c: Condition): boolean | null;
}
declare module '../host.ts' {
  interface PortMap {
    reminderRows: ReminderRows;
  }
}
