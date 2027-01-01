import { type DaySaid, datesIn, isOn } from '../talk/days.ts';
import { type Clock12, timesIn } from '../talk/times.ts';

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

interface Line {
  text: string;
  days: DaySaid[];
}
/** The day that belongs to this time: the nearest one in the sentence, or else the last one that they named before, or after. */
function dayFor(all: readonly Line[], n: number, time: Clock12): { text: string; day: DaySaid } | null {
  const here = all[n];
  if (here === undefined) return null;
  const gap = (d: DaySaid): number =>
    d.index >= time.index ? d.index - time.index - time.text.length : time.index - d.end;
  const [nearest] = [...here.days].sort((a, b) => gap(a) - gap(b));
  if (nearest !== undefined) return { text: here.text, day: nearest };
  const before = all.slice(0, n).findLast((l) => l.days.length > 0);
  const after = all.slice(n + 1).find((l) => l.days.length > 0);
  const [line, day] = before === undefined ? [after, after?.days[0]] : [before, before.days.at(-1)];
  return line === undefined || day === undefined ? null : { text: line.text, day };
}

/** Whether they have said that something of theirs stands at this very day and time. */
export function namesTime(said: readonly string[], o: { at: number; zone: string; now: number }): boolean {
  const on = (at: number): Temporal.ZonedDateTime =>
    Temporal.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO(o.zone);
  const [then, today] = [on(o.at), on(o.now).toPlainDate()];
  const [minutes, half] = [(then.hour % 12) * 60 + then.minute, then.hour < 12 ? 'am' : 'pm'];
  const all = said.map((text): Line => ({ text, days: datesIn(text) }));
  return all.some(({ text }, n) =>
    timesIn(text).some((time) => {
      if (time.at !== minutes || (time.half !== null && time.half !== half)) return false;
      if (isElsewhere(text, time.index)) return false;
      const its = dayFor(all, n, time);
      return (
        its !== null && !isElsewhere(its.text, its.day.index) && isOn(its.day, then.toPlainDate(), today)
      );
    }),
  );
}
