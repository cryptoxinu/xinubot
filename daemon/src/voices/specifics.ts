/** What a message states that somebody can hold the owner to: a number, a date, a time, an amount, an address. */
export interface Specific {
  kind: 'link' | 'mail' | 'phone' | 'date' | 'month' | 'weekday' | 'time' | 'amount' | 'number';
  text: string;
  at: number;
  /** What it says, in the forms in which another text may say the same. */
  keys: string[];
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH =
  '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const DAY = '(\\d{1,2})(?:st|nd|rd|th)?';
const WEEKDAY = /\b(mon|tue|wed|thu|fri|sat|sun)(?:s?day|nesday|rsday|urday)?s?\b/giu;
const FULL_DAY = /^(?:mon|tues|wednes|thurs|fri|satur|sun)days?$|^(?:mon|tue|wed|thu|fri)$/iu;
const ONES = [
  ...[
    'zero',
    'one',
    'two',
    'three',
    'four',
    'five',
    'six',
    'seven',
    'eight',
    'nine',
    'ten',
    'eleven',
    'twelve',
  ],
  ...['thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'],
];
const TENS = ['twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const LARGE: Readonly<Record<string, number>> = {
  ...{ k: 1e3, thousand: 1e3, m: 1e6, mn: 1e6, mio: 1e6, million: 1e6, millions: 1e6 },
  ...{ bn: 1e9, b: 1e9, billion: 1e9, hundred: 100 },
};
const NUMBER = String.raw`\d{1,3}(?:[,'’\u00a0]\d{3})+(?:\.\d+)?|\d+(?:[.,]\d+)?`;
const SCALE = '(?:\\s?(k|m|mn|mio|bn|b|thousand|millions?|billion|hundred))';
const MONEY = '[$€£¥₹]|\\b(?:usd|eur|gbp|chf|jpy)\\s?';
const UNIT = '(?:dollars?|euros?|pounds?|francs?|bucks|quid|usd|eur|gbp|chf)';

const valueOf = (digits: string): number =>
  Number(
    /[,'’\u00a0]\d{3}(?!\d)/.test(digits) ? digits.replace(/[,'’\u00a0]/g, '') : digits.replace(',', '.'),
  );
const month = (name: string): number => MONTHS.indexOf(name.slice(0, 3).toLowerCase()) + 1;
const dateKeys = (m: number, d: number, year?: string): string[] => [
  year === undefined ? `d:${m}-${d}` : `d:${m}-${d}-${year}`,
];
const timeKeys = (h: number, min: number): string[] => [
  `t:${h % 12}:${min}`,
  ...(min === 0 ? [`n:${h}`, `n:${h % 12 === 0 ? 12 : h % 12}`] : []),
];

type Form = [kind: Specific['kind'], form: RegExp, keys: (m: RegExpExecArray) => string[] | null];
/** In this order, and what one of them has taken the next ones do not see. */
const FORMS: readonly Form[] = [
  ['mail', /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/giu, (m) => [`l:${m[0].toLowerCase()}`]],
  [
    'link',
    /\b(?:https?:\/\/|www\.)[^\s<>"')\]]+|\b[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.(?:com|org|net|io|dev|example|co|uk|de|eu|app|ai)\b(?:\/[^\s<>"')\]]*)?/giu,
    (m) => [
      `l:${m[0]
        .toLowerCase()
        .replace(/^https?:\/\/(?:www\.)?|^www\./, '')
        .replace(/[.,;:!?/]+$/, '')}`,
    ],
  ],
  ['date', /\b(\d{4})-(\d{2})-(\d{2})\b/g, (m) => dateKeys(Number(m[2]), Number(m[3]), m[1])],
  [
    'date',
    new RegExp(`\\b${MONTH}\\.?\\s+(?:the\\s+)?${DAY}\\b(?![:.]\\d|\\d)`, 'giu'),
    (m) => dateKeys(month(m[1] ?? ''), Number(m[2])),
  ],
  [
    'date',
    new RegExp(`\\b${DAY}\\.?\\s+(?:of\\s+)?${MONTH}\\b`, 'giu'),
    (m) => dateKeys(month(m[2] ?? ''), Number(m[1])),
  ],
  [
    'date',
    /\b(\d{1,2})\/(\d{1,2})(?:\/\d{2,4})?\b/g,
    (m) => [...dateKeys(Number(m[1]), Number(m[2])), ...dateKeys(Number(m[2]), Number(m[1]))],
  ],
  [
    'time',
    /\b(\d{1,2})(?:[:.](\d{2}))?\s?(?:a\.?m\b\.?|p\.?m\b\.?|o'clock\b)|\b(\d{1,2}):(\d{2})\b/giu,
    (m) => timeKeys(Number(m[1] ?? m[3]), Number(m[2] ?? m[4] ?? 0)),
  ],
  ['time', /\b(?:noon|midday|midnight)\b/giu, () => ['t:0:0', 'n:12']],
  [
    'phone',
    /(?<![\p{L}\p{N}])\+?\d[\d ()/.-]{6,}\d(?!\d)/gu,
    (m) => [`f:${m[0].replace(/\D/g, '').slice(-7)}`],
  ],
  [
    'amount',
    new RegExp(
      `(?:${MONEY})\\s?(${NUMBER})${SCALE}?\\b|\\b(${NUMBER})${SCALE}?\\s?(?:${UNIT}\\b(?:${SCALE}\\b)?|[$€£%]|percent\\b|per cent\\b)`,
      'giu',
    ),
    // "3.9 EUR m" is how a table says 3.9 million euros.
    (m) => [`n:${scaled(m[1] ?? m[3] ?? '', m[2] ?? m[4] ?? m[5])}`],
  ],
  [
    'number',
    new RegExp(
      `(?<![\\p{L}\\p{N}.,])(${NUMBER})(?:${SCALE}\\b|(?:st|nd|rd|th|x|h)?(?![\\p{L}\\p{N}]))`,
      'giu',
    ),
    (m) => [`n:${scaled(m[1] ?? '', m[2])}`],
  ],
  [
    'number',
    new RegExp(
      `\\b(?:(${TENS.join('|')})(?:[- ](${ONES.slice(1, 10).join('|')}))?|(${ONES.slice(1).join('|')}))${SCALE}?\\b`,
      'giu',
    ),
    (m) => {
      const small = (w: string | undefined): number => (w === undefined ? 0 : ONES.indexOf(w.toLowerCase()));
      const tens = m[1] === undefined ? 0 : (TENS.indexOf(m[1].toLowerCase()) + 2) * 10;
      const n = scaled(String(tens + small(m[2]) + small(m[3])), m[4]);
      return [`n:${n}`];
    },
  ],
  ['month', new RegExp(`\\b${MONTH}\\b`, 'giu'), (m) => (isMonth(m) ? [`m:${month(m[0])}`] : null)],
  ['weekday', WEEKDAY, (m) => (isDay(m[0]) ? [`w:${(m[1] ?? '').toLowerCase()}`] : null)],
];
/** Rounded, as three times a tenth is not three tenths for a machine. */
const scaled = (digits: string, scale: string | undefined): number =>
  Math.round(valueOf(digits) * (scale === undefined ? 1 : (LARGE[scale.toLowerCase()] ?? 1)) * 1e6) / 1e6;
/** "may" and "march" are words too, and "sat" and "sun". "May we" asks for something. */
const isMonth = ({ 0: s, index, input }: RegExpExecArray): boolean =>
  /^\p{Lu}/u.test(s)
    ? !(s === 'May' && /^\s+(?:i|you|we|they|he|she|it)\b/i.test(input.slice(index + s.length)))
    : !/^(?:may|march|mar|dec|jan)$/i.test(s);
const isDay = (s: string): boolean => FULL_DAY.test(s) || /^(?:Sat|Sun)$/.test(s);

export function specificsOf(text: string): Specific[] {
  const found: Specific[] = [];
  let left = text;
  for (const [kind, form, keysOf] of FORMS) {
    for (const m of left.matchAll(form)) {
      const keys = keysOf(m);
      if (keys === null) continue;
      found.push({ kind, text: m[0].trim(), at: m.index, keys });
      left = left.slice(0, m.index) + '\u0000'.repeat(m[0].length) + left.slice(m.index + m[0].length);
    }
  }
  return found.sort((a, b) => a.at - b.at);
}

/** All that these texts state, for the question whether something is in one of them. */
export function statedIn(texts: readonly string[]): ReadonlySet<string> {
  const keys = texts.flatMap((t) => specificsOf(t)).flatMap((s) => [...s.keys, ...partsOfDate(s)]);
  return new Set(keys);
}
/** A date names its month and its day too: "the 3rd" is the "3 March" of the brief. */
const partsOfDate = ({ kind, keys }: Specific): string[] =>
  kind === 'date'
    ? keys.flatMap((k) => {
        const [m = '', d = '', year] = k.slice(2).split('-');
        // A full date supplies the shorter form, but a month and day cannot supply a year.
        return [`m:${m}`, `n:${d}`, ...(year === undefined ? [] : [`d:${m}-${d}`, `n:${year}`])];
      })
    : [];

/** "one" and "two" are said of anything, and nobody is held to them. */
export const isTelling = (s: Specific): boolean => !(s.kind === 'number' && /^(?:one|two)$/i.test(s.text));
