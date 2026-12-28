/* Times of a day as people say them, read without a model. */

const SMALL: Readonly<Record<string, number>> = Object.fromEntries(
  'one two three four five six seven eight nine ten eleven twelve'.split(' ').map((w, i) => [w, i + 1]),
);
const MINUTES: Readonly<Record<string, number>> = {
  ...{
    fifteen: 15,
    thirty: 30,
    'forty-five': 45,
    'forty five': 45,
    twenty: 20,
    ten: 10,
    forty: 40,
    fifty: 50,
  },
};
const HOUR = `(?:1[0-2]|0?[1-9]|${Object.keys(SMALL).join('|')})`;
const MINUTE = `(?::[0-5]\\d| (?:${Object.keys(MINUTES).join('|')}))`;
const HALF = '(?: ?(?:a\\.?m\\.?|p\\.?m\\.?)(?![a-z])| in the (?:morning|afternoon|evening)| at night)';
const NAMED = '(?:noon|midday|midnight)';
const ONE = `(?:(?:half past|quarter past|quarter to|a quarter past|a quarter to) ${HOUR}${HALF}?|${HOUR}${MINUTE}${HALF}?|${HOUR} o'?clock${HALF}?|${HOUR}${HALF}|${NAMED})`;
/** A bare number is a time only where a word says so: "at seven", and not "for seven". */
const AFTER_WORD = `(?<=\\b(?:at|by|around|about|until|till|from|between|before|after|say|to|and|or|would|make it) )${HOUR}(?! ?(?:people|persons?|guests?|of us|adults?|kids|children|minutes?|hours?|days?|weeks?|dollars?|percent|\\d|[-–]\\d|:\\d))`;
/**
 * "We only have nine.", "Nine works.": an hour with no word that says so. Whoever hears one too many asks back, and whoever
 * misses one agrees to it. "We have one" is a table.
 */
const LONE = `(?:(?<=\\b(?:have|got|only|just|do|offer|is|be|it's|have only|make|or) )|(?<=^|[.!?,;] ))(?!one\\b|1\\b)${HOUR}(?=\\s*(?:$|[.!?,;])| (?:works?|is|would|will|could|might|sounds?|only|open|free|available|instead|then|okay|ok|fine|good|perfect|great|tonight|today|tomorrow|for|or|it is)\\b)`;
const TIME = new RegExp(`(?<![\\d:$.,-])(?:${ONE}|${AFTER_WORD}|${LONE})(?![\\d:]|-\\d)`, 'giu');

export interface Clock12 {
  /** Minutes after midnight, or after noon: in twelve hours. */
  at: number;
  /** Null: nobody has said which half of the day. */
  half: 'am' | 'pm' | null;
  text: string;
  /** Where it stands. */
  index: number;
}

const hourOf = (word: string): number => SMALL[word] ?? Number(word);
function clockOf(text: string, index: number): Clock12 | null {
  const t = text.toLowerCase();
  if (t === 'noon' || t === 'midday') return { at: 0, half: 'pm', text, index };
  if (t === 'midnight') return { at: 0, half: 'am', text, index };
  const half = /a\.?m|morning/.test(t) ? 'am' : /p\.?m|afternoon|evening|night/.test(t) ? 'pm' : null;
  const word = new RegExp(`(?:^|past |to )(${HOUR})(?![a-z\\d])`, 'u').exec(t)?.[1];
  if (word === undefined) return null;
  const hour = hourOf(word) % 12;
  const said = new RegExp(`${HOUR}(:[0-5]\\d| (?:${Object.keys(MINUTES).join('|')}))`, 'u').exec(t)?.[1];
  let minutes =
    said === undefined ? 0 : said.startsWith(':') ? Number(said.slice(1)) : (MINUTES[said.trim()] ?? 0);
  if (t.includes('half past')) minutes = 30;
  if (t.includes('quarter past')) minutes = 15;
  const at = hour * 60 + minutes - (t.includes('quarter to') ? 15 : 0);
  return { at: (at + 720) % 720, half, text, index };
}
export const timesIn = (text: string): Clock12[] =>
  [...text.matchAll(TIME)].flatMap((m) => clockOf(m[0], m.index) ?? []);

interface Span {
  from: Clock12;
  to: Clock12;
}
/** "from six to eight", "between 6 and 8", and a time alone as a span of nothing. */
export function spansIn(text: string): Span[] {
  const times = timesIn(text);
  const spans: Span[] = [];
  for (let i = 0; i < times.length; i += 1) {
    const [a, b] = [times[i], times[i + 1]];
    if (a === undefined) break;
    const between = b === undefined ? '' : text.slice(a.index + a.text.length, b.index);
    const before = text.slice(0, a.index);
    const isRange =
      /^\s*(?:to|and|until|till|-|–)\s*$/iu.test(between) &&
      (!/and/iu.test(between) || /\bbetween\s*$/iu.test(before));
    if (b !== undefined && isRange) {
      spans.push({ from: { ...a, half: a.half ?? b.half }, to: b });
      i += 1;
    } else spans.push({ from: a, to: a });
  }
  return spans;
}
const isSameHalf = (a: Clock12, b: Clock12): boolean =>
  a.half === null || b.half === null || a.half === b.half;
/** Whether this time stands in what was signed, alone or inside a span. */
export const isWithin = (t: Clock12, spans: readonly Span[]): boolean =>
  spans.some(({ from, to }) => {
    if (from.half !== null && to.half !== null && from.half !== to.half) {
      const at = (c: Clock12, half: 'am' | 'pm'): number => c.at + ((c.half ?? half) === 'pm' ? 720 : 0);
      const [a, b] = [at(from, 'am'), at(to, 'pm')];
      const mine = t.half === null ? [t.at, t.at + 720] : [at(t, 'am')];
      return a <= b ? mine.some((m) => m >= a && m <= b) : mine.some((m) => m >= a || m <= b);
    }
    return isSameHalf(t, from) && isSameHalf(t, to) && t.at >= from.at && t.at <= to.at;
  });
