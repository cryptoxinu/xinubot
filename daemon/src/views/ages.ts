import type { Block, View } from '@xinu/proto';
import type { CheckContext } from './check.ts';
import { momentOf } from './numbers.ts';
import type { Report } from './report.ts';

/**
 * How old a view is. The app works the age out from one stamp, which is as old as the oldest thing in the view (rule
 * 14). What a bot says of the age of one fact is content and stays as it is written.
 */

type Clock = Pick<CheckContext, 'now' | 'zone'>;

const UNITS: Record<string, number> = { s: 1000, min: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 };
const UNIT = String.raw`(?<unit>s(?:ec(?:ond)?s?)?|m(?:in(?:ute)?s?)?|h(?:(?:ou)?rs?)?|d(?:ays?)?|w(?:eeks?)?)`;
const LONG = String.raw`(?<n>\d{1,3}|an?|one|two|three|four|five|a few)\s*${UNIT}`;
const NUMBERS: Record<string, number> = {
  ...{ a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, 'a few': 3 },
};
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DATE = String.raw`(?<date>\d{4}-\d\d-\d\d(?:[T ]\d{1,2}:\d\d)?)|(?<day>\d{1,2})\.?\s(?<month>${MONTHS.join('|')})[a-z]*\.?(?:\s(?<year>\d{4}))?`;
const TIME = String.raw`(?:at\s+)?(?<hour>\d{1,2})[:.](?<minute>\d\d)(?:\s?(?<half>am|pm))?`;

const THINGS = String.raw`(?:(?:this|the|these|all|my)\s+)?(?:view|page|card|data|prices?|numbers?|figures?|values?|it)`;
const READ = String.raw`(?:last\s+)?(?:updated|refreshed|read|checked|loaded|synced|fetched)`;
/** What speaks of the whole view, and of nothing in it. */
const OF_THE_VIEW = new RegExp(
  String.raw`^(?:${THINGS}\s+(?:is|are|was|were)\s+)?(?:about\s+|now\s+)?(?:${READ}\s+(?:on\s+)?|(?:as\s+of|status|stand)\s+)?(?:(?<now>just\s+now|right\s+now|now)|(?<yesterday>yesterday)|(?<today>today)|(?:about\s+)?${LONG}\s+(?:ago|old)|${DATE}|${TIME})[.!]?$`,
  'i',
);
/** A bare date, "now" or "today" in the head may name what the view is of. */
const SAYS_READ = new RegExp(
  String.raw`\b(?:${READ}|as\s+of|status|stand|ago|old|just\s+now)\b|^${TIME}$`,
  'i',
);

const startOf = (at: number, zone: string): Temporal.ZonedDateTime =>
  Temporal.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO(zone).startOfDay();

/** "2027-03-11", "15:30" or both, as a time where the owner is. */
export function timeOf(text: string, { now, zone }: Clock): number | null {
  const m = momentOf(text);
  if (m === null) return null;
  const days =
    m.day === null
      ? startOf(now, zone).toPlainDate()
      : new Temporal.PlainDate(1970, 1, 1).add({ days: m.day });
  const minutes = m.minute ?? 0;
  if (m.offset !== null) return Date.UTC(days.year, days.month - 1, days.day, 0, minutes - m.offset);
  // What a clock on the wall shows: on the day the clocks change, 9:00 is not nine hours after midnight.
  return days.toPlainDateTime().add({ minutes }).toZonedDateTime(zone).epochMilliseconds;
}

/** The time that a text in the head says the view was read at, or null where it says something else. */
export function ageIn(text: string, clock: Clock): number | null {
  const said = OF_THE_VIEW.exec(text.trim())?.groups;
  if (said === undefined || !SAYS_READ.test(text.trim())) return null;
  const { now, zone } = clock;
  const midnight = startOf(now, zone);
  if (said['yesterday'] !== undefined) return midnight.subtract({ days: 1 }).epochMilliseconds;
  if (said['today'] !== undefined) return midnight.epochMilliseconds;
  const { n, unit = '', date, day, month = '', year, hour, minute, half } = said;
  if (n !== undefined) {
    const size = /^m/i.test(unit) ? 'min' : unit.slice(0, 1).toLowerCase();
    return now - (NUMBERS[n.toLowerCase()] ?? Number(n)) * (UNITS[size] ?? 0);
  }
  if (date !== undefined) return timeOf(date, clock);
  if (day !== undefined) {
    const at = `${year ?? midnight.year}-${two(MONTHS.indexOf(month.toLowerCase()) + 1)}-${two(day)}`;
    return timeOf(at, clock);
  }
  if (hour === undefined) return now;
  const hours = half === undefined ? Number(hour) : (Number(hour) % 12) + (/pm/i.test(half) ? 12 : 0);
  const at = timeOf(`${hours}:${minute ?? '00'}`, clock);
  // A clock that is ahead of now is that of the evening before.
  if (at === null || at <= now) return at;
  return Temporal.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO(zone).subtract({ days: 1 })
    .epochMilliseconds;
}
const two = (n: number | string): string => String(n).padStart(2, '0');

/** Takes the age out of the head and sets the stamp: the oldest of what the head and the rows say, and never after now. */
export function withAge(view: View, ctx: CheckContext, report: Report): View {
  const { aside, ...rest } = view;
  const head = typeof aside === 'string' ? ageIn(aside, ctx) : null;
  const read = view.blocks.flatMap((b) => readTimes(b, ctx, report));
  const asOf = Math.min(ctx.now, ...(head === null ? [] : [head]), ...read);
  return head === null ? { ...view, asOf } : report.mended('aside', 'age', { ...rest, asOf });
}

function readTimes(b: Block, ctx: CheckContext, report: Report): number[] {
  if (b.type !== 'list' && b.type !== 'table') return [];
  return b.rows.flatMap((r, i) => {
    if (r.readAt === undefined) return [];
    const at = timeOf(r.readAt, ctx);
    if (at !== null) return [at];
    const says = 'it must be a date, 2027-03-11, or a date with a time, 2027-03-11T09:30';
    return report.fault(`blocks.${b.id}.rows[${i}].readAt`, 'bad_form', says) ?? [];
  });
}
