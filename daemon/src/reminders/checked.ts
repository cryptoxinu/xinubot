import { dayAloneTime, hour24, minutesOf, partFromNow, readBare, timeOf } from './dayparts.ts';
import { type BareHour, type DayPart, type DayParts, PARTS } from './form.ts';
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
export type Unsure = 'number' | 'weekday' | 'month' | 'past' | 'words' | 'time';
export type Checked = { at: string; bare?: BareHour } | { unsure: Unsure; at?: string };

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
  if (due <= o.now) return { unsure: 'past', at };
  return { at, ...(found.bare === undefined ? {} : { bare: found.bare }) };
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
