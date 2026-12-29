/**
 * The figures, days, addresses and hosts of a text, each in one form, so that a line can be held against its source
 * (rule 11). `null` among them: something that reads two ways, which nothing proves.
 */
export type Value = string;

const MONTHS = [
  ...['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september'],
  ...['october', 'november', 'december'],
];
const DAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
const MONTH =
  '(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sept?(?:ember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)';
const monthOf = (name: string): number =>
  MONTHS.findIndex((m) => m.startsWith(name.slice(0, 3).toLowerCase())) + 1;

const SMALL: Readonly<Record<string, number>> = Object.fromEntries(
  [
    ...['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven'],
    ...['twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'],
  ].map((word, n): [string, number] => [word, n]),
);
const TENS: Readonly<Record<string, number>> = Object.fromEntries(
  ['twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'].map(
    (word, n): [string, number] => [word, (n + 2) * 10],
  ),
);
const LARGE: Readonly<Record<string, number>> = {
  ...{ dozen: 12, hundred: 100, thousand: 1000, million: 1e6, billion: 1e9 },
};
const NUMBER_WORD = [...Object.keys(SMALL), ...Object.keys(TENS), ...Object.keys(LARGE)].join('|');
const SCALE: Readonly<Record<string, number>> = {
  ...{
    k: 1000,
    thousand: 1000,
    m: 1e6,
    mn: 1e6,
    million: 1e6,
    bn: 1e9,
    billion: 1e9,
    dozen: 12,
    hundred: 100,
  },
};
/** Whatever says of what there are so many. Any other word beside a number is no part of its value. */
const UNITS: readonly (readonly [string, RegExp])[] = [
  ['eur', /^(?:€|eur|euros?)$/i],
  ['usd', /^(?:\$|usd|us\$|dollars?)$/i],
  ['gbp', /^(?:£|gbp|pounds?)$/i],
  ['chf', /^(?:chf|francs?)$/i],
  ['yen', /^(?:¥|jpy|yen)$/i],
  ['%', /^(?:%|percent|per cent)$/i],
  ['minute', /^min(?:ute)?s?$/i],
  ['hour', /^h(?:ou)?rs?$|^h$/i],
  ['day', /^days?$/i],
  ['week', /^weeks?$/i],
  ['month', /^months?$/i],
  ['year', /^years?$/i],
  ['km', /^(?:km|kilomet(?:er|re)s?)$/i],
  ['kg', /^(?:kg|kilos?|kilograms?)$/i],
];
const UNIT_AFTER =
  '€|\\$|£|¥|%|per cent|percent|(?:eur|euros?|usd|dollars?|gbp|pounds?|chf|francs?|jpy|yen|min(?:ute)?s?|h(?:ou)?rs?|h|days?|weeks?|months?|years?|km|kilomet(?:er|re)s?|kg|kilos?|kilograms?)(?![\\p{L}\\p{N}])';
const unitOf = (text: string | undefined): string =>
  text === undefined ? '' : (UNITS.find(([, is]) => is.test(text.trim()))?.[0] ?? '');

/** Of a figure as people write it. Null: `1.250` is one and a quarter to some, and over a thousand to others. */
function numberIn(raw: string): number | null {
  const text = raw.replace(/[\s'’\u00a0\u202f]/g, '');
  const marks = [...text.matchAll(/[.,]/g)].map((m) => m[0]);
  const last = marks.at(-1);
  if (last === undefined) return Number(text);
  const other = last === '.' ? ',' : '.';
  const [behind] = text.split(last).slice(-1);
  const isMixed = marks.includes(other);
  // Several of the same mark, or one with three figures behind a comma, only group thousands.
  if (!isMixed && marks.length > 1) return Number(text.replaceAll(last, ''));
  if (!isMixed && behind?.length === 3) return last === ',' ? Number(text.replace(',', '')) : null;
  return Number(text.replaceAll(other, '').replace(last, '.'));
}
const shown = (n: number, unit: string): Value => `n:${Number(n.toPrecision(12))}|${unit}`;

/** The day in this form, or null when there is no such day. A year is `''` when none was said. */
function dateOf(year: string, month: number, day: number): Value | null {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const full = year.length === 2 ? `20${year}` : year;
  return `d:${full}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** Every value in the text. What stands inside of a longer one, as the 25 of 1.25, is none of its own. */
export function valuesIn(text: string): Set<Value | null> {
  const found = new Set<Value | null>();
  let left = text.normalize('NFKC');
  const take = (pattern: RegExp, read: (m: RegExpExecArray) => (Value | null)[]): void => {
    left = left.replace(pattern, (...given) => {
      const groups = given.slice(
        0,
        given.findIndex((x) => typeof x === 'number'),
      );
      for (const v of read(groups as unknown as RegExpExecArray)) found.add(v);
      return ' ¦ ';
    });
  };

  take(/[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu, ([m]) => [`a:${(m ?? '').toLowerCase()}`]);
  take(
    /(?:https?:\/\/)?(?<![\p{L}\p{N}])(?:[\p{L}\p{N}-]+\.)+\p{L}{2,}(?![\p{L}\p{N}])(?:\/\S*)?/giu,
    ([m]) => [
      `h:${(m ?? '')
        .toLowerCase()
        .replace(/^https?:\/\//, '')
        .replace(/\/.*$/s, '')
        .replace(/^www\./, '')}`,
    ],
  );
  take(/(?<![\p{L}\p{N}.-])(\d{4})-(\d{2})-(\d{2})(?!\d)/gu, ([, y = '', m, d]) => [
    dateOf(y, Number(m), Number(d)),
  ]);
  take(
    new RegExp(
      `(?<![\\p{L}\\p{N}])(\\d{1,2})(?:st|nd|rd|th)?(?: of)? ${MONTH}\\.?(?:,? (\\d{4}))?(?![\\p{L}\\p{N}])`,
      'gu',
    ),
    ([, d, m = '', y = '']) => [dateOf(y, monthOf(m), Number(d))],
  );
  take(
    new RegExp(
      `(?<![\\p{L}\\p{N}])${MONTH}\\.? (\\d{1,2})(?:st|nd|rd|th)?(?!\\d|[.,:]\\d)(?:,? (\\d{4})(?!\\d))?`,
      'gu',
    ),
    ([, m = '', d, y = '']) => [dateOf(y, monthOf(m), Number(d))],
  );
  take(/(?<![\p{L}\p{N}.,/])(\d{1,2})([./])(\d{1,2})\2(\d{4}|\d{2})(?![\d/])/gu, ([, a, , b, y = '']) => {
    const [one, two] = [Number(a), Number(b)];
    // Which of the two is the month, only a number above twelve says.
    if (one !== two && one <= 12 && two <= 12) return [null];
    return [one > 12 ? dateOf(y, two, one) : dateOf(y, one, two)];
  });
  take(new RegExp(`(?<![\\p{L}\\p{N}])${MONTH}(?![\\p{L}\\p{N}])`, 'gu'), ([, m = '']) => [
    `m:${String(monthOf(m)).padStart(2, '0')}`,
  ]);
  take(new RegExp(`(?<![\\p{L}\\p{N}])(${DAYS.join('|')})s?(?![\\p{L}\\p{N}])`, 'giu'), ([, d = '']) => [
    `w:${d.toLowerCase()}`,
  ]);
  take(/(?<![\p{L}\p{N}])(\d{1,2}):(\d{2})(?!\d)/gu, ([, h, m]) => [`t:${Number(h)}:${m ?? ''}`]);
  take(
    new RegExp(
      `(?<![\\p{L}\\p{N}.,])([-+−]\\s?)?(€|\\$|£|¥|(?:eur|usd|gbp|chf)\\s)?\\s?((?:\\d{1,3}(?:[ '’\\u00a0\\u202f]\\d{3})+|\\d+(?:[.,]\\d+)*))(?:st|nd|rd|th)?(?:\\s?(k|mn?|bn|thousand|million|billion)(?![\\p{L}\\p{N}]))?(?:[\\s-]?(${UNIT_AFTER}))?`,
      'giu',
    ),
    ([, sign, before, digits = '', scale, after]) => {
      const n = numberIn(digits);
      if (n === null) return [null];
      const size = n * (scale === undefined ? 1 : (SCALE[scale.toLowerCase()] ?? 1));
      const isMinus = sign !== undefined && /[-−]/.test(sign);
      return [shown(isMinus ? -size : size, unitOf(before) || unitOf(after))];
    },
  );
  take(
    new RegExp(
      `(?<![\\p{L}\\p{N}])((?:${NUMBER_WORD})(?:(?:[\\s-]|\\sand\\s)(?:${NUMBER_WORD}))*)(?![\\p{L}\\p{N}])(?:[\\s-]?(${UNIT_AFTER}))?`,
      'giu',
    ),
    ([, words = '', unit]) => [shown(spelled(words), unitOf(unit))],
  );
  return found;
}
function spelled(words: string): number {
  let [sum, part] = [0, 0];
  for (const w of words.toLowerCase().split(/[\s-]+/)) {
    if (w === 'and') continue;
    const large = LARGE[w];
    if (large === undefined) part += SMALL[w] ?? TENS[w] ?? 0;
    else if (large >= 1000) [sum, part] = [sum + Math.max(part, 1) * large, 0];
    else part = Math.max(part, 1) * large;
  }
  return sum + part;
}

/** Whether `v` is a part of a day that the source names: its month, its year, or the day without the year. */
function isPartOf(v: Value, day: Value): boolean {
  const [, year = '', month = '', rest = ''] = /^d:(\d*)-(\d{2})(-\d{2})$/.exec(day) ?? [];
  return rest !== '' && (v === `m:${month}` || v === `n:${year}|` || v === `d:-${month}${rest}`);
}
/** Whether each value of the line stands in the source as a whole (rule 11). */
export function areIn(line: string, source: ReadonlySet<Value | null>): boolean {
  return [...valuesIn(line)].every(
    (v) => v !== null && (source.has(v) || [...source].some((s) => s !== null && isPartOf(v, s))),
  );
}
