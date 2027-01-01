import { type DaySaid, datesIn, isOn } from '../talk/days.ts';
import { timesIn } from '../talk/times.ts';

/* What a caller has said of their own appointment. The model fills in a name and a time, and can have made up both. So code
   looks for them in the caller's own words, and whatever stands in no sentence of theirs was not said. */

const plain = (text: string): string => text.normalize('NFKD').replace(/[’ʼ]/gu, "'").toLowerCase();
const INTRODUCES =
  "\\b(?:this is|my (?:full )?name is|(?:my )?name's|the name is|i am|i'm|it is|it's|under(?: the name)?(?: of)?) (?:(?:mr|mrs|ms|dr)\\.? )?";
const BEGINS = '(?:^|[.,;:!?])\\s*(?:(?:hi|hello|hey|yes|yeah|oh|so|and|well|sure|okay),? )*';
const AFTER = '(?= (?:here|speaking|calling)\\b|\\s*(?:[.;:!]|$|,(?!\\s*please\\b)))';

/** Whether they have called themselves by this whole name: "This is Ash Bell.", or "Ash Bell." alone. */
export function namesThemself(said: readonly string[], name: string): boolean {
  const words = plain(name).match(/[\p{L}\p{M}]+/gu) ?? [];
  if (words.length < 2) return false;
  const whole = words.join("[\\s'.-]+");
  // "Ash Bell's wife" is somebody else.
  const is = new RegExp(`${INTRODUCES}${whole}(?!'?[\\p{L}\\p{M}])|${BEGINS}${whole}${AFTER}`, 'u');
  return said.some((line) => is.test(plain(line)));
}

/** Where it is to go, or what it is not: "to Friday at three", "not on Monday". */
const ELSEWHERE =
  /\b(?:to|not|make (?:it|that)|rather than|than|before|after|until|till|instead of)\s+(?:on |at |be )?$/iu;
const isElsewhere = (text: string, index: number): boolean => ELSEWHERE.test(text.slice(0, index));

const NOON = 12 * 60;
type Fits = (minute: number) => boolean;
/** The parts of a day as people speak of them, in minutes after midnight. "Two at night" is none of the afternoon. */
const PARTS: readonly (readonly [RegExp, Fits])[] = [
  [/\bmidnight\b/u, (m) => m === 0],
  [/\b(?:noon|midday)\b/u, (m) => m === NOON],
  [/(?<![a-z])a\.?m\b/u, (m) => m < NOON],
  [/(?<![a-z])p\.?m\b/u, (m) => m >= NOON],
  [/\bmorning\b/u, (m) => m < NOON],
  [/\bafternoon\b/u, (m) => m >= NOON && m < 19 * 60],
  [/\bevening\b|\btonight\b/u, (m) => m >= 16 * 60],
  [/\bnight\b/u, (m) => m >= 18 * 60 || m < 5 * 60],
];
const partsIn = (text: string): Fits[] =>
  PARTS.flatMap(([says, fits]) => (says.test(text.toLowerCase()) ? [fits] : []));

interface TimeSaid {
  /** Minutes in twelve hours. */
  at: number;
  index: number;
  end: number;
  /** What was said of the half of the day. */
  parts: readonly Fits[];
}
/** "15:30" and "0:30" are on the clock of 24 hours. "10:30" can be on either, so it says nothing of the half of the day. */
const CLOCK_24 = /(?<![\d:.$])(1[3-9]|2[0-3]|00?):([0-5]\d)(?![\d:])/gu;
const clocksIn = (text: string): TimeSaid[] => [
  ...timesIn(text).map(({ at, text: its, index }) => ({
    ...{ at, index, end: index + its.length, parts: partsIn(its) },
  })),
  ...[...text.matchAll(CLOCK_24)].map((m) => {
    const minute = Number(m[1]) * 60 + Number(m[2]);
    const [index, end] = [m.index, m.index + m[0].length];
    return { at: minute % NOON, index, end, parts: [(x: number) => x === minute] };
  }),
];

/** Here another statement begins, and what stands in it is not said of this one. */
const BREAKS = /[.!?;]|\b(?:and|but|or|so|then|because|while|when|if)\b/iu;
/** The nearest day that is said of this time, in the same statement. One of another sentence belongs to something else. */
function dayOf(text: string, days: readonly DaySaid[], time: TimeSaid): DaySaid | null {
  const between = (d: DaySaid): string =>
    d.index >= time.end ? text.slice(time.end, d.index) : text.slice(d.end, time.index);
  const [nearest] = days
    .filter((d) => !BREAKS.test(between(d)))
    .sort((a, b) => between(a).length - between(b).length);
  return nearest ?? null;
}

/**
 * Whether they have said, in one statement, that something of theirs stands at this very day and time. They have to have said
 * which half of the day it is: ten in the morning and ten at night are two times, and a guess moves what somebody else has.
 */
export function namesTime(said: readonly string[], o: { at: number; zone: string; now: number }): boolean {
  const on = (at: number): Temporal.ZonedDateTime =>
    Temporal.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO(o.zone);
  const [then, today] = [on(o.at), on(o.now).toPlainDate()];
  const minute = then.hour * 60 + then.minute;
  return said.some((text) => {
    const days = datesIn(text);
    return clocksIn(text).some((time) => {
      if (time.at !== minute % NOON || isElsewhere(text, time.index)) return false;
      const day = dayOf(text, days, time);
      if (day === null || isElsewhere(text, day.index) || !isOn(day, then.toPlainDate(), today)) return false;
      // "Tuesday morning at ten", "tonight at eight".
      const after = /^ (?:morning|afternoon|evening|night)\b/iu.exec(text.slice(day.end))?.[0] ?? '';
      const parts = [...time.parts, ...partsIn(text.slice(day.index, day.end) + after)];
      return parts.length > 0 && parts.every((fits) => fits(minute));
    });
  });
}
