import { type DaySaid, alsoOn, datesIn, isOn } from '../talk/days.ts';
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

/** What may stand between the day and the time of one appointment: "Tuesday morning at ten", "ten in the morning on Tuesday". */
const BETWEEN =
  /^[\s,]*(?:(?:in the )?(?:morning|afternoon|evening|night)\b[\s,]*)?(?:(?:at|on|of)\b\s*)*(?:the\s+)?$/u;
/** "Tuesday morning at ten", "tonight at eight". */
const PART_AFTER = /^ (?:morning|afternoon|evening|night)\b/u;
/** The day that is said of this time, up to the part of it. One of another statement belongs to something else. */
function dayOf(text: string, days: readonly DaySaid[], time: TimeSaid): DaySaid | null {
  const day = days.find((d) =>
    BETWEEN.test(d.index >= time.end ? text.slice(time.end, d.index) : text.slice(d.end, time.index)),
  );
  if (day === undefined) return null;
  return { ...day, end: day.end + (PART_AFTER.exec(text.slice(day.end))?.[0].length ?? 0) };
}

const THING =
  '(?:appointment|visit|booking|reservation|cleaning|check-?up|consultation|session|lesson|haircut|treatment)';
/** Theirs, as it stands now. "My new visit" and "a visit" are still to come. */
const ITS = `(?:(?:my|our) (?:(?:current|existing|present|next|upcoming|scheduled|original) )?|(?:the|this) (?:(?:current|existing) )?)${THING}`;
const WITH = '(?: with \\p{L}+)?';
const STANDS = '(?: (?:currently|now|still|actually))?(?: (?:set|booked|scheduled|down))?(?: (?:for|on|at))?';
/** Where a statement begins. Behind "if", "I want" or "can we have" none does. */
const LEAD =
  '(?:^|[.!?;:,]|\\b(?:and|but|because)\\b)\\s*(?:(?:hi|hello|hey|yes|yeah|well|um|uh|so|oh|actually|and|but)\\b,?\\s+)*';
const before = (...all: string[]): RegExp => new RegExp(`(?:${all.join('|')})(?: the)?\\s*$`, 'u');
/** All that says of a day and a time, which come right after it, that something of theirs stands there now. */
const HAS = before(
  `${LEAD}${ITS}${WITH}(?: is|'s)${STANDS}`,
  `${LEAD}(?:i have|i've got|we have|we've got) (?:an?|my|our) (?:appointment|visit|booking|reservation|cleaning|check-?up|consultation)${WITH}(?: (?:set|booked|scheduled))?(?: (?:for|on|at))?`,
  // "I'm booked on Tuesday" is somebody who has no time then.
  `${LEAD}(?:i'm|i am|we're|we are)(?: (?:currently|already|still))? (?:booked|scheduled|down)(?: in)?(?: for (?:an?|my|our) ${THING}(?: (?:for|on|at))?| for)`,
);
/** "It's on Tuesday": only where they have spoken of their appointment before, and not where they take a time. */
const IT_HAS = before(`${LEAD}(?:it's|it is)${STANDS}`);
const IS_ITS = new RegExp(`\\b${ITS}\\b`, 'u');
const TAKES =
  /\b(?:yes|yeah|okay|ok|all right|alright|sure|great|perfect|fine|good|deal|works?)[,.!]?\s*(?:so\s+)?$/u;
const MOVES_FROM = before(
  `\\b(?:move|change|reschedule|switch|shift|push) (?:it|that|this|${ITS}) from(?: on)?`,
);
const MY = before('\\b(?:my|our)(?: (?:current|existing|scheduled|original))?');
const ITS_THING = new RegExp(`^,? ${THING}\\b`, 'u');
/** Nothing that comes after it makes another thing of it: a question, a wish, or an appointment with somebody else. */
const ENDS = new RegExp(
  [
    '^\\s*(?:(?:right )?now\\b|currently\\b|at the moment\\b)?\\s*(?:with \\p{L}+\\s*)?(?:$|[.!;:](?!\\s*(?:please|no|sorry|wait|i mean)\\b)',
    ',(?!\\s*(?:\\?|(?:please|then|no|or|if|sorry|wait|i mean|i hope|i wish|works?|(?:(?:that|it|which) )?(?:would|could)|(?:with|at) (?:my|an?|the))\\b))',
    '(?:and|but|so|because)\\b)',
  ].join('|'),
  'u',
);
/** What follows it in the same sentence is only thought of: "if we change it and my visit is on Tuesday". */
const SUPPOSES = /\b(?:if|whether|unless|suppose|imagine|make sure|until|once)\b[^.!?;]*$/u;
const GOES_ON = /^\s*(?:$|[.!?;:,]|to\b|and\b|but\b)/u;

/**
 * Whether what stands from `from` to `to` is said to be the time of an appointment that they have now. "Can we move it to
 * Tuesday at three?" names a time as well, and so does whoever only asks for one or takes one.
 */
function isOfTheirs(text: string, from: number, to: number): boolean {
  const said = text.slice(0, from);
  // The point of "10 a.m." may end the sentence, and may not.
  const after = (text[to - 1] === '.' ? ',' : '') + text.slice(to);
  if (MOVES_FROM.test(said)) return GOES_ON.test(after);
  if (MY.test(said) && ITS_THING.test(after)) return true;
  if (!ENDS.test(after) || SUPPOSES.test(said)) return false;
  if (HAS.test(said)) return true;
  if (!IT_HAS.test(said)) return false;
  const earlier = said.slice(0, said.lastIndexOf('it'));
  return IS_ITS.test(earlier) && !TAKES.test(earlier);
}

/**
 * Whether they have said, in one statement, that an appointment of theirs stands at this very day and time now. They have to
 * have said which half of the day it is: ten in the morning and ten at night are two times, and a guess moves what somebody
 * else has. Null: they have not. Else the other times that the same words can mean, as the same hour a week later: whoever
 * has something there as well has not said which one it is.
 */
export function namesTime(
  said: readonly string[],
  o: { at: number; zone: string; now: number },
): readonly number[] | null {
  const on = (at: number): Temporal.ZonedDateTime =>
    Temporal.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO(o.zone);
  const [then, today] = [on(o.at), on(o.now).toPlainDate()];
  const minute = then.hour * 60 + then.minute;
  const named = said.map(plain).flatMap((text) => {
    const days = datesIn(text);
    return clocksIn(text).flatMap((time) => {
      const day = time.at === minute % NOON ? dayOf(text, days, time) : null;
      if (day === null || !isOn(day, then.toPlainDate(), today)) return [];
      const [from, to] = [Math.min(day.index, time.index), Math.max(day.end, time.end)];
      if (!isOfTheirs(text, from, to)) return [];
      const parts = [...time.parts, ...partsIn(text.slice(day.index, day.end))];
      if (parts.length === 0 || !parts.every((fits) => fits(minute))) return [];
      return [
        alsoOn(day, then.toPlainDate(), today).map((d) =>
          d.toZonedDateTime({ timeZone: o.zone, plainTime: then.toPlainTime() }),
        ),
      ];
    });
  });
  // Whoever has said the date as well has said which one.
  const [surest] = named.sort((a, b) => a.length - b.length);
  return surest?.map((x) => x.epochMilliseconds) ?? null;
}
