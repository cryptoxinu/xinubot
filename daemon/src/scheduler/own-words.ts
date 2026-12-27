import type { MessageBlock } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import type { TimeTrigger } from './automation.ts';
import { type CronMore, parseCron, wallAt } from './cron.ts';
import { zoneOf } from './missed.ts';
import type { When } from './when.ts';
import { placeOf } from './words.ts';

/** What the owner wrote in this turn, and when. */
export interface OwnMessage {
  text: string;
  at: number;
  /** Where they wrote it. */
  deviceId: string;
}
/**
 * The messages of the owner that this run answers. Only what they typed counts: no file, no page, nothing that a program
 * wrote as a `cli` device, and nothing from a device that they have not called theirs.
 */
export function ownMessages(r: Reader, runId: string): OwnMessage[] {
  return r
    .prepare(
      `SELECT m.blocks, m.created_at, m.device_id FROM messages m JOIN devices d ON d.id = m.device_id
       WHERE m.run_id = ? AND m.role = 'owner' AND m.origin = 'owner' AND d.kind <> 'cli'
         AND d.is_owners = 1 ORDER BY m.n`,
    )
    .all([runId])
    .map((m) => ({
      text: (JSON.parse(String(m['blocks'])) as MessageBlock[])
        .flatMap((b) => (b.type === 'text' ? [b.text] : []))
        .join('\n'),
      at: Number(m['created_at']),
      deviceId: String(m['device_id']),
    }));
}

/** "Call my mom" comes back as "Call your mom", and is the same sentence. */
const TURNED: Readonly<Record<string, string>> = {
  ...{ i: 'you', me: 'you', my: 'your', mine: 'yours', myself: 'yourself', am: 'are' },
  ...{ "i'm": "you're", "i've": "you've", "i'll": "you'll", "i'd": "you'd" },
};
const wordsOf = (text: string): string[] =>
  (
    text
      .normalize('NFKC')
      .toLowerCase()
      .replaceAll('’', "'")
      .match(/[\p{L}\p{N}]+(?:'\p{L}+)?/gu) ?? []
  ).map((w) => TURNED[w] ?? w);

const stands = (part: readonly string[], whole: readonly string[]): boolean =>
  part.length > 0 && whole.some((_, i) => part.every((w, n) => whole[i + n] === w));

/** Whether the text and the time are the owner's own (rule 50). What this does not understand is not theirs. */
export function isOwnWish(messages: readonly OwnMessage[], text: string, when: When, owner: string): boolean {
  return messages.some((m) => isOwnText(m, text) && saysWhen(m, when, owner));
}
export const isOwnText = (m: OwnMessage, text: string): boolean => stands(wordsOf(text), wordsOf(m.text));

/** Words that may stand between a no and the alarm that it is about. With any other the no is about something else. */
const BETWEEN = `(?:${[
  ...['an?', 'the', 'any', 'another', 'one', 'my', 'your', 'this', 'that', 'its?', 'real', 'loud', 'such'],
  ...[
    'of',
    'for',
    'to',
    'with',
    'as',
    'be',
    'by',
    'on',
    'up',
    'me',
    'us',
    'please',
    'also',
    'even',
    'longer',
  ],
  ...[
    'set',
    'use',
    'make',
    'want',
    'need',
    'needed',
    'have',
    'put',
    'give',
    'get',
    'turn',
    'switch',
    'rather',
  ],
  ...['reason', 'necessary', 'more', '\\d{1,2}(?:[:.]\\d{2})?(?: ?[ap]m)?', "o'clock", '\\w+ (?:or|nor|and)'],
].join('|')})`;
const REFUSES = new RegExp(
  `\\b(?:no|not|never|without|don't|dont|needn't|can't|cannot|won't|instead of|rather than)(?: ${BETWEEN})* alarms?\\b` +
    `|\\balarms? (?:(?:is|are|be|should|must|will|would) )?(?:not|never|isn't|aren't|won't|shouldn't|unnecessary)\\b(?! (?:only|just|yet|set|ring|ringing|working|loud|there|on)\\b)`,
);
const ENDS = new RegExp(
  `\\b(?:stop|cancel|delete|remove|end|drop|skip|forget|mute|disable|turn off|switch off)(?: ${BETWEEN})* alarms?\\b` +
    `|\\b(?:turn|switch)(?: ${BETWEEN})* alarms? off\\b`,
);
/** "Don't forget the alarm" is a wish for one. */
const KEEPS = /\b(?:not|never|don't|dont)\b(?: \S+){0,3} (?:forget|skip|drop|cancel|stop|delete|remove)\b/;

/**
 * Whether the owner asked for a real alarm in this message (R-641). Only a no that belongs to the alarm says no: "I must not miss
 * my flight, set an alarm" asks for one. What is said in one breath with `about`, the text of the reminder or the kind, counts
 * more than what is said elsewhere. Where one alarm is wanted and another is not, and nothing tells which, there is none.
 */
export function asksAlarm({ text }: OwnMessage, about: string): boolean {
  const said = text
    .normalize('NFKC')
    .toLowerCase()
    .replaceAll('’', "'")
    .replaceAll(/\b([ap])\.m\b\.?/g, '$1m')
    .replaceAll(/[^\S\n]+/g, ' ');
  const isAbout = (part: string): boolean => stands(wordsOf(about), wordsOf(part));
  const sentences = said.split(/[.!?](?=\s|$)|[;\n]/).map((sentence) => {
    const parts = sentence.split(/[,:](?=\s|$)|[()–—]| - |\b(?:but|so|then|because)\b|\band\b(?! alarms?\b)/);
    return { isAbout: isAbout(sentence), parts: parts.filter((x) => /\balarms?\b/.test(x)) };
  });
  const all = sentences.flatMap((s) => s.parts);
  const near = [all.filter(isAbout), sentences.flatMap((s) => (s.isAbout ? s.parts : []))];
  const parts = near.find((x) => x.length > 0) ?? all;
  if (parts.some((x) => REFUSES.test(x) && !KEEPS.test(x))) return false;
  // One that stands is ended, which says nothing of the one that is asked for beside it.
  return parts.some((x) => !ENDS.test(x) || KEEPS.test(x));
}
/** Whether they want it kept here, where another place keeps their reminders. */
export const saysHere = ({ text }: OwnMessage): boolean => /\b(?:here|xinu)\b/i.test(text);

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const MONTHS = [
  ...['january', 'february', 'march', 'april', 'may', 'june', 'july'],
  ...['august', 'september', 'october', 'november', 'december'],
];
const NUMBERS: Readonly<Record<string, number>> = {
  ...{
    a: 1,
    an: 1,
    one: 1,
    two: 2,
    three: 3,
    four: 4,
    five: 5,
    six: 6,
    seven: 7,
    eight: 8,
    nine: 9,
    ten: 10,
  },
};
const OFTEN =
  /\b(?:every|each|daily|weekly|monthly|yearly|weekdays|(?:sun|mon|tues|wednes|thurs|fri|satur)days)\b/;

const local = (at: number, zone: string): Temporal.ZonedDateTime =>
  Temporal.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO(zone);

function saysWhen(m: OwnMessage, { trigger: t, expiresAt, zone: named }: When, owner: string): boolean {
  const said = m.text.normalize('NFKC').toLowerCase();
  const zone = named ?? zoneOf(t, owner);
  if (zone !== owner && !said.includes(placeOf(zone).toLowerCase())) return false;
  if (expiresAt !== undefined && !saysDay(said, local(expiresAt - 1, zone), local(m.at, zone))) return false;
  return t.kind === 'cron' ? saysOften(said, t) : saysOnce(said, t, m.at, zone);
}

function saysOnce(said: string, t: TimeTrigger & { kind: 'once' }, sentAt: number, zone: string): boolean {
  if (OFTEN.test(said)) return false;
  const at = t.wall === undefined ? t.at : wallAt(t.wall, zone);
  if (distances(said).some((d) => Math.abs(sentAt + d - at) <= 2 * 60_000)) return true;
  const [due, sent] = [local(at, zone), local(sentAt, zone)];
  if (!saysClock(said, due.hour, due.minute)) return false;
  return namesDay(said)
    ? saysDay(said, due, sent)
    : at > sentAt && due.until(sent).abs().total('hours') <= 24;
}

/** "In 20 minutes", "in two hours", "in half an hour", in milliseconds. */
function distances(said: string): number[] {
  const all = [...said.matchAll(/\bin (\d{1,3}|[a-z]+) (minute|min|hour|hr)s?\b/g)].map(
    ([, n = '', unit]) => {
      const count = NUMBERS[n] ?? Number(n);
      return count * (unit?.startsWith('m') === true ? 60_000 : 3_600_000);
    },
  );
  if (/\bin half an hour\b/.test(said)) all.push(30 * 60_000);
  return all.filter((n) => n > 0);
}

const isMorning = /\bmorning\b/;
const isLate = /\b(?:afternoon|evening|tonight|night)\b/;
/** Whether a clock in the text shows this time. "At 9" alone may be either of the two. */
function saysClock(said: string, hour: number, minute: number): boolean {
  if (hour === 12 && minute === 0 && /\b(?:noon|midday)\b/.test(said)) return true;
  if (hour === 0 && minute === 0 && /\bmidnight\b/.test(said)) return true;
  const times = said.matchAll(
    /(?<![\d:.,$€£])(at |by )?(\d{1,2})(?:[:.](\d{2}))?(?: ?([ap])\.?m\b\.?| ?(o'?clock))?(?![\d%]|:\d)/g,
  );
  return [...times].some(([, at, h = '', m, half, oclock]) => {
    if (at === undefined && m === undefined && half === undefined && oclock === undefined) return false;
    if (Number(m ?? 0) !== minute) return false;
    const n = Number(h);
    if (half !== undefined) return (n % 12) + (half === 'p' ? 12 : 0) === hour;
    if (n > 12 || n === 0 || h.startsWith('0')) return n === hour;
    if (n % 12 !== hour % 12) return false;
    if (isMorning.test(said) && hour >= 12) return false;
    return !(isLate.test(said) && hour < 12);
  });
}

const DAY_WORDS = new RegExp(
  `\\b(?:today|tonight|tomorrow|${DAYS.join('|')}|(?:${MONTHS.map((x) => `${x}|${x.slice(0, 3)}`).join('|')})\\b\\.? \\d|\\d{4}-\\d\\d-\\d\\d|\\d{1,2}(?:st|nd|rd|th))\\b|\\bin (?:\\d+|[a-z]+) (?:day|week|month)s?\\b`,
);
const namesDay = (said: string): boolean => DAY_WORDS.test(said) || monthDays(said).length > 0;

/** "19 January", "Jan 19th", "2027-01-19": month and day. */
function monthDays(said: string): [number, number][] {
  const month = MONTHS.map((x) => `${x}|${x.slice(0, 3)}`).join('|');
  const numberOf = (name = ''): number => MONTHS.findIndex((x) => x.startsWith(name.slice(0, 3))) + 1;
  const found: [number, number][] = [];
  for (const [, m, d] of said.matchAll(new RegExp(`\\b(${month})\\b\\.? (\\d{1,2})(?!\\d|:)`, 'g')))
    found.push([numberOf(m), Number(d)]);
  for (const [, d, m] of said.matchAll(
    new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?(?: of)? (${month})\\b`, 'g'),
  ))
    found.push([numberOf(m), Number(d)]);
  for (const [, m, d] of said.matchAll(/\b\d{4}-(\d\d)-(\d\d)\b/g)) found.push([Number(m), Number(d)]);
  return found;
}

function saysDay(said: string, due: Temporal.ZonedDateTime, sent: Temporal.ZonedDateTime): boolean {
  const days = sent.toPlainDate().until(due.toPlainDate()).days;
  if (/\btomorrow\b/.test(said) && days === (/\bday after tomorrow\b/.test(said) ? 2 : 1)) return true;
  if (/\b(?:today|tonight)\b/.test(said) && days === 0) return true;
  const day = DAYS[due.dayOfWeek % 7] ?? '';
  if (new RegExp(`\\b${day}\\b`).test(said) && days >= 0 && days <= 14) return true;
  if (monthDays(said).some(([m, d]) => m === due.month && d === due.day)) return true;
  const ahead = [...said.matchAll(/\bin (\d{1,3}|[a-z]+) (day|week)s?\b/g)];
  if (ahead.some(([, n = '', unit]) => (NUMBERS[n] ?? Number(n)) * (unit === 'week' ? 7 : 1) === days))
    return true;
  return new RegExp(`\\bthe ${due.day}(?:st|nd|rd|th)\\b`).test(said) && days >= 0 && days <= 31;
}

const COUNTED = ['', 'first', 'second', 'third', 'fourth', 'fifth'];
const countWords = (n: number): string => `(?:${COUNTED[n] ?? n}|${n}(?:st|nd|rd|th))`;
/** "Every other", "every 3 weeks", "the last Friday", "but not on the 22nd": what stands beside the days and the hours. */
function saysMore(said: string, { nth, step, except }: CronMore): boolean {
  if (except !== undefined && !/\b(?:except|but|not|without|unless|skip)\b/.test(said)) return false;
  const has = (words: string): boolean => new RegExp(`\\b${words}\\b`).test(said);
  if (nth?.every((n) => has(n === -1 ? 'last' : countWords(n))) === false) return false;
  // "The first Monday" is not every Monday.
  if (
    step === undefined &&
    nth === undefined &&
    has(`(?:${[...COUNTED.slice(1), 'last'].join('|')}) (?:${DAYS.join('|')}|weekday)`)
  )
    return false;
  if (step === undefined) return !/\b(?:every|each) (?:other|second|third|\d+ )/.test(said);
  const word = Object.keys(NUMBERS).find((k) => k.length > 2 && NUMBERS[k] === step.n) ?? step.n;
  return has(`(?:every|each) (?:${step.n}|${word}|${countWords(step.n)}${step.n === 2 ? '|other' : ''})`);
}

function saysOften(said: string, t: TimeTrigger & { kind: 'cron' }): boolean {
  const [, , day = '*', month = '*', weekday = '*'] = t.expr.trim().split(/\s+/);
  const c = parseCron(t.expr);
  if (c.kind !== 'fixed' || !OFTEN.test(said) || !saysMore(said, t)) return false;
  if (!c.hours.every((h) => c.minutes.every((m) => saysClock(said, h, m)))) return false;
  if (month !== '*') {
    if (day === '*' || weekday !== '*' || c.days.size + c.atLatest.size !== 1) return false;
    const [on = 0] = [...c.days, ...c.atLatest];
    return [...c.months].every((m) => monthDays(said).some(([inMonth, d]) => m === inMonth && d === on));
  }
  if (day !== '*')
    return (
      weekday === '*' &&
      /\b(?:every|each)\b.* months?\b|\bmonthly\b/.test(said) &&
      [...c.days, ...c.atLatest].every((d) => new RegExp(`\\b${d}(?:st|nd|rd|th)?\\b`).test(said))
    );
  const named = DAYS.flatMap((d, i) => (new RegExp(`\\b${d}s?\\b`).test(said) ? [i] : []));
  const wanted = [...c.weekdays].sort();
  if (wanted.length === 7)
    return (
      named.length === 0 &&
      (t.step === undefined
        ? /\bdaily\b|\b(?:every|each) (?:single )?(?:day|morning|evening|night|afternoon)\b/.test(said)
        : /\b(?:day|morning|evening|night|afternoon)s?\b/.test(said))
    );
  if (wanted.join() === '1,2,3,4,5' && /\b(?:every|each) weekday\b|\bweekdays\b/.test(said)) return true;
  return wanted.join() === named.join();
}
