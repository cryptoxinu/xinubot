import { denies, stated, startsAnew } from './claims.ts';

const DAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH =
  '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\b';
/** A colon, and the point of "a.m.", would end a part of a sentence. */
const inOnePiece = (text: string): string =>
  text
    .replaceAll(/\b(\d{4}-\d\d-\d\d)T(?=\d\d:)/g, '$1 at ')
    .replaceAll(/\b(\d{1,2}):(\d\d)\b(?::\d\d\b)?/g, '$1h$2')
    .replaceAll(/\b(at \d{1,2})\.(\d\d)\b/gi, '$1h$2')
    .replaceAll(/\b([ap])\.\s?m\b\.?/gi, '$1m')
    // From one time to another is one thing as well.
    .replaceAll(/(\d|[ap]m)(?:\s*[-–—]\s*| (?:un)?til )(?=\d{1,2}(?:h\d\d|\s*[ap]m)\b)/gi, '$1 to ');
/** What is offered, or only thought of. A promise is none of it: "you will get it each Friday" says when it comes. */
const OFFERS =
  /\b(if|unless|whether|should|would|could|can|may|might|instead|rather|such as|for example|tell me|let me know|(just|only) say|say (so|which|when))\b/i;

/** The parts of a text that state something, without those that deny it or offer it. Times are written `8h00` in them. */
export function statedParts(text: string): string[] {
  return (inOnePiece(text).match(/[^.!?\n]+[.!?\n]*/g) ?? []).flatMap((sentence) => {
    let isOpen = false;
    return stated(sentence).filter((part, i) => {
      if (i > 0 && startsAnew(part)) isOpen = false;
      if (denies(part) || OFFERS.test(part)) isOpen = true;
      return !isOpen;
    });
  });
}

/** The days of the week that a part names as days on which something is or comes: 1 is Monday. */
export const weekdaysIn = (part: string): number[] =>
  [
    ...part.matchAll(
      /(?:^\W*|\b(?:every|each|on|and|or|to|from|through|until)\s+)(mon|tues|wednes|thurs|fri|satur|sun)days?\b/gi,
    ),
  ].map(([, name = '']) => DAYS.indexOf(`${name.toLowerCase()}day`) + 1);

const TIME =
  /\b(\d{1,2})h(\d\d)\b(?:\s*([ap])m\b)?|\b(\d{1,2})\s*(?:([ap])m\b|o['’]clock\b)|\bat (\d{1,2})\b(?!h|[.,]\d|\s*(?:[ap]m\b|o['’]clock\b|%|€|euros?\b|eur\b))/gi;
/** The same moment on the clock of the world is no other time. */
const OF_THE_WORLD = /^\s*\(?(utc|gmt)\b/i;
const IN_THE_EVENING = /^\s*(o['’]clock\s+)?in the (afternoon|evening)\b/i;
/** The times of day in a part, as `08:00`. */
export const timesOfDay = (part: string): string[] =>
  [...part.matchAll(TIME)].flatMap((m) => {
    const [, h1, minutes = '00', half1, h2, half2, h3] = m;
    const rest = part.slice(m.index + m[0].length);
    if (OF_THE_WORLD.test(rest)) return [];
    const half = (half1 ?? half2 ?? (IN_THE_EVENING.test(rest) ? 'p' : '')).toLowerCase();
    const said = Number(h1 ?? h2 ?? h3);
    const hour = half === '' || said > 12 ? said : (said % 12) + (half === 'p' ? 12 : 0);
    return [`${String(hour).padStart(2, '0')}:${minutes}`];
  });

const DATE = new RegExp(
  `\\b\\d{4}-(\\d\\d)-(\\d\\d)\\b|\\b(\\d{1,2})(?:st|nd|rd|th)?\\.? (?:of )?${MONTH}|\\b${MONTH} (\\d{1,2})(?:st|nd|rd|th)?\\b`,
  'gi',
);
/** The days of the year in a part, as `04-24`. */
export const datesIn = (part: string): string[] =>
  [...part.matchAll(DATE)].map(([, month, day, day2, month2, month3, day3]) => {
    const n = month ?? String(MONTHS.indexOf((month2 ?? month3 ?? '').slice(0, 3).toLowerCase()) + 1);
    return `${n.padStart(2, '0')}-${(day ?? day2 ?? day3 ?? '').padStart(2, '0')}`;
  });
