import { XinuError } from '../errors.ts';
import { parseCron } from '../scheduler/cron.ts';
import type { TimeTrigger } from '../scheduler/automation.ts';
import { dayAloneTime, hour24, minutesOf, partFromNow, readAsOf, readBare, timeOf } from './dayparts.ts';
import { type BareHour, type DayPart, type DayParts, PARTS, type ReadAs } from './form.ts';
import { HALVES, NAMES, type Token, holds, tokensOf } from './words.ts';

/** What a model states of a sentence that code did not read: the time as it was said, and the words it took it from. */
export interface SaidTime {
  hour?: number;
  minute?: number;
  /** Nothing said which half of the day. */
  bare: boolean;
  part?: DayPart;
  /** The date that is meant, `2027-01-22`. */
  day?: string;
  words: string;
}
/** Whether the words of a text stand in a message as they are. */
export const standsIn = (text: string, message: string): boolean => {
  const words = tokensOf(text);
  return words.length > 0 && stands(words, tokensOf(message));
};
export type Unsure = 'number' | 'weekday' | 'month' | 'past' | 'words' | 'time';
export type Checked = { at: string; bare?: BareHour; readAs?: ReadAs } | { unsure: Unsure; at?: string };

const DAY = 24 * 60;

/**
 * The time of a model's form, worked out by code and compared with the words it came from (rule 68). `message`: the
 * owner's own, in which those words have to stand. What does not hold is asked, and nothing is made in silence.
 */
export function checkSaid(
  said: SaidTime,
  o: { message: string; now: number; zone: string; parts: DayParts; space: string },
): Checked {
  const words = tokensOf(said.words);
  if (words.length === 0 || !stands(words, tokensOf(o.message))) return { unsure: 'words' };
  const now = Temporal.Instant.fromEpochMilliseconds(o.now).toZonedDateTimeISO(o.zone);
  const day = said.day === undefined ? null : plainDate(said.day);
  if (said.day !== undefined && day === null) return { unsure: 'time' };
  const found = timeOfDay(said, words, now, day, o);
  if (found === null) return { unsure: 'past' };
  const date = (day ?? now.toPlainDate()).add({ days: Math.floor(found.minutes / DAY) });
  const at = `${date.toString()}T${timeOf(found.minutes)}`;
  const unsure = compare(words, date, found.minutes % DAY, said);
  if (unsure !== null) return { unsure, at };
  const due = Temporal.PlainDateTime.from(at).toZonedDateTime(o.zone).epochMilliseconds;
  if (due <= o.now) return { unsure: 'past', at: ahead(at, words, o) };
  const { bare } = found;
  const readAs = readAsOf({ hasHour: said.hour !== undefined, part: said.part, bare });
  return { at, ...(bare === undefined ? {} : { bare }), ...(readAs === undefined ? {} : { readAs }) };
}
/** The next such time after one that is over: of a weekday, of a date in the year, or of the day (rule 15). */
function ahead(at: string, words: readonly Token[], { now, zone }: { now: number; zone: string }): string {
  const names = (of: 'weekdays' | 'months'): boolean =>
    words.some(({ word }) => Object.values(NAMES).some((n) => lookUp(n[of], word) !== undefined));
  const step = names('months') ? { years: 1 } : names('weekdays') ? { weeks: 1 } : { days: 1 };
  let next = Temporal.PlainDateTime.from(at);
  // One that lies years back is no slip of a day, and what comes of it is asked like all of these.
  for (let n = 0; n < 400 && next.toZonedDateTime(zone).epochMilliseconds <= now; n++) next = next.add(step);
  return next.toString({ smallestUnit: 'minute' });
}

/**
 * A distance or a rule of a model's form against the owner's words: they have to stand in the message, and each number in
 * them is one of the form. An hour of a rule with no half of the day is the one of the table (rule 62).
 */
export function checkNumbers(
  said: SaidTime,
  o: { message: string; numbers: ReadonlySet<number>; trigger: TimeTrigger; parts: DayParts },
): void {
  const refuse = (what: string): never => {
    throw new XinuError('invalid_argument', what, { field: 'said' });
  };
  const words = tokensOf(said.words);
  if (words.length === 0 || !stands(words, tokensOf(o.message)))
    refuse('said.words are not in the owner’s message: copy them as they stand there');
  for (const { word } of words)
    for (const n of word.match(/\d+/g) ?? [])
      if (!o.numbers.has(Number(n))) refuse(`the owner said ${n}, and the time in this call has no ${n}`);
  if (o.trigger.kind !== 'cron' || said.hour === undefined || !said.bare) return;
  if (!Number.isInteger(said.hour) || said.hour < 1 || said.hour > 12) return;
  const [am, pm] = [holds(words, HALVES.morning), holds(words, HALVES.evening)];
  const found = readBare(
    { hour: said.hour, minute: said.minute ?? 0, word: am === pm ? null : am ? 'am' : 'pm', day: 'other' },
    ...[o.parts.otherHalf, 0],
  );
  const c = parseCron(o.trigger.expr);
  if (found === null || c.kind !== 'fixed') return;
  if (!c.hours.includes(Math.floor(found.minutes / 60)))
    refuse(`${said.hour} with no half of the day means ${timeOf(found.minutes)} for the owner`);
}
/** Every number by which a rule can be said. */
export function numbersOf(t: TimeTrigger): Set<number> {
  if (t.kind !== 'cron') return new Set();
  const c = parseCron(t.expr);
  const [, , days = '', months = ''] = t.expr.trim().split(/\s+/);
  const inFields = `${days} ${months}`.match(/\d+/g) ?? [];
  const steps = [...(t.step === undefined ? [] : [t.step.n]), ...(t.nth ?? [])];
  const clock = c.kind === 'fixed' ? [...c.hours, ...c.hours.map((h) => h % 12 || 12), ...c.minutes] : [];
  const own = c.kind === 'fixed' ? [] : (t.expr.match(/\d+/g) ?? []);
  return new Set([...inFields, ...own].map(Number).concat(steps, clock));
}

function plainDate(text: string): Temporal.PlainDate | null {
  try {
    return /^\d{4}-\d\d-\d\d$/.test(text) ? Temporal.PlainDate.from(text, { overflow: 'reject' }) : null;
  } catch {
    return null;
  }
}

function timeOfDay(
  said: SaidTime,
  words: readonly Token[],
  now: Temporal.ZonedDateTime,
  day: Temporal.PlainDate | null,
  { parts, space }: { parts: DayParts; space: string },
): { minutes: number; bare?: BareHour } | null {
  const at = now.hour * 60 + now.minute;
  const isToday = day?.equals(now.toPlainDate()) === true;
  const named = day === null ? 'none' : isToday ? 'today' : 'other';
  const { hour, part, minute = 0 } = said;
  if (hour === undefined) {
    if (part === undefined || !PARTS.includes(part))
      return named === 'other' ? { minutes: minutesOf(dayAloneTime(parts, space)) } : null;
    if (named === 'other') return { minutes: minutesOf(parts.times[part]) };
    return { minutes: partFromNow(part, parts, { minutes: at, seconds: now.second }) };
  }
  if (!Number.isInteger(hour) || hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  if (said.bare && hour >= 1 && hour <= 12) {
    const [am, pm] = [holds(words, HALVES.morning), holds(words, HALVES.evening)];
    const word = am === pm ? null : am ? 'am' : 'pm';
    return readBare({ hour, minute, word, day: named }, parts.otherHalf, at);
  }
  const minutes = hour * 60 + minute;
  if (named !== 'none' || minutes > at) return { minutes };
  return { minutes: minutes + DAY };
}

const stands = (part: readonly Token[], whole: readonly Token[]): boolean =>
  whole.some((_, i) => part.every((t, n) => whole[i + n]?.word === t.word));

/** Every number, weekday and month that the owner named is the one of the form. */
function compare(
  words: readonly Token[],
  date: Temporal.PlainDate,
  minutes: number,
  said: SaidTime,
): Unsure | null {
  const [hour, minute] = [Math.floor(minutes / 60), minutes % 60];
  const isHour = (n: number): boolean =>
    n === hour || (n <= 12 && hour24(n, hour < 12 ? 'am' : 'pm') === hour);
  const fits = (n: number): boolean =>
    isHour(n) ||
    n === minute ||
    n === date.day ||
    n === date.month ||
    n === date.year ||
    n === date.year % 100;
  const hasTime = said.hour !== undefined;
  for (const { word } of words) {
    const clock = /^(\d{1,2})[:.](\d\d)$/.exec(word);
    if (clock !== null) {
      const isDate = Number(clock[1]) === date.day && Number(clock[2]) === date.month;
      const isTime = hasTime && isHour(Number(clock[1])) && Number(clock[2]) === minute;
      if (!isTime && !isDate) return 'number';
      continue;
    }
    for (const n of word.match(/\d+/g) ?? []) if (!fits(Number(n))) return 'number';
    for (const { weekdays, months } of Object.values(NAMES)) {
      const [weekday, month] = [lookUp(weekdays, word), lookUp(months, word)];
      if (weekday !== undefined && weekday !== date.dayOfWeek) return 'weekday';
      if (month !== undefined && month !== date.month) return 'month';
    }
  }
  return null;
}
const lookUp = (names: Readonly<Record<string, number>>, word: string): number | undefined =>
  Object.hasOwn(names, word) ? names[word] : undefined;
