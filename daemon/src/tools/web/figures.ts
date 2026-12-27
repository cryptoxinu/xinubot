import { languageOf } from '../../voices/language.ts';

/**
 * Where the part of a page that was read is cut off. No page can write it: `evened` takes it out of every text. What
 * touches it may go on beyond it.
 */
export const CUT = '\uE000';

/** Scripts that put no space between words: there a quote or a number may begin and end anywhere. */
export const UNSPACED =
  '[\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Thai}\\p{Script=Lao}\\p{Script=Khmer}\\p{Script=Myanmar}]';

/** A number as a text writes it. */
interface Written {
  /** With its sign, its currency and its unit. */
  start: number;
  end: number;
  isNegative: boolean;
  /** With the signs between them. */
  digits: string;
  money: string;
  /** What it counts, each unit by one name: `million`, `mg`, `€/month` without the sign of money. */
  unit: string;
  /** Of a span, a time, a fraction, a name or a limit: alone it says something else. */
  isPart: boolean;
  /** At the edge of what was read, where more digits or its unit may follow. */
  isCut: boolean;
}
export interface Figure extends Written {
  /** The number that it is, or both when `1,250` can be two and nothing tells which. */
  readings: readonly string[];
}

const CODES = 'USD|EUR|GBP|CHF|JPY|CAD|AUD';
const COINS: Readonly<Record<string, string>> = {
  ...{ EUR: '€', EURO: '€', EUROS: '€', USD: 'US$', DOLLAR: '$', DOLLARS: '$', GBP: '£', YEN: 'JPY' },
  ...{ FRANC: 'FRANC', FRANCS: 'FRANC', FRANKEN: 'FRANC', CENT: 'CENT', CENTS: 'CENT', PENCE: 'PENCE' },
};
const COIN_WORDS = Object.keys(COINS).join('|');

/** Words that make another number of the digits before them. */
const SCALES =
  '%|‰|per ?cent\\b|percentage points?\\b|prozent\\b|hundred\\b|thousand\\b|tausend\\b|millions?\\b|millionen\\b|' +
  'billions?\\b|billionen\\b|trillions?\\b|milliarden?\\b|mio\\b|mrd\\b|mln\\b|mn\\b|bn\\b|tn\\b|[百千万萬亿億兆]';
const ONE_SCALE: Readonly<Record<string, string>> = {
  ...{ percent: '%', 'per cent': '%', prozent: '%', tausend: 'thousand' },
  ...{ 'percentage points': 'percentage point' },
  ...{ millions: 'million', millionen: 'million', mio: 'million', mln: 'million', mn: 'million' },
  ...{ billions: 'billion', bn: 'billion', trillions: 'trillion', tn: 'trillion' },
  // Not the same as the English words that look like them.
  ...{ milliarde: 'milliarden', mrd: 'milliarden' },
};
const SHORT: Readonly<Record<string, string>> = { m: 'million', b: 'billion', k: 'thousand' };

/** Each unit with its other names. The size of the letters counts in a short one: 5 mb and 5 MB are two things. */
const UNITS = [
  ...['g gram grams gramme grammes gramm', 'mg milligram milligrams milligramm', 'ng'],
  ...['µg μg ug mcg microgram micrograms mikrogramm', 'kg kilo kilos kilogram kilograms kilogramm'],
  ...['t tonne tonnes tonnen', 'ton tons', 'lb lbs', 'pound pounds pfund', 'oz ounce ounces', 'stone'],
  ...['nm', 'µm μm', 'mm millimetre millimetres millimeter millimeters', 'cm centimetre centimetres'],
  ...['cm centimeter centimeters zentimeter', 'm metre metres meter meters', 'mi mile miles'],
  ...['km kilometre kilometres kilometer kilometers', 'ft foot feet', 'inch inches zoll', 'yd yard yards'],
  ...[
    'ha hectare hectares hektar',
    'acre acres',
    'l litre litres liter liters',
    'gallon gallons',
    'pint pints',
  ],
  ...['ml millilitre millilitres milliliter milliliters', 'cl', 'dl', 'kB KB', 'MB megabyte megabytes'],
  ...['GB gigabyte gigabytes', 'TB terabyte terabytes', 'byte bytes', 'Mbit', 'Gbit', 'Mbps', 'Gbps'],
  ...[
    'W watt watts',
    'kW kilowatt kilowatts',
    'MW megawatt megawatts',
    'GW',
    'Wh',
    'kWh',
    'MWh',
    'GWh',
    'TWh',
  ],
  ...['V volt volts', 'mV', 'mA', 'mAh', 'Ah', 'Hz hertz', 'kHz', 'MHz', 'GHz', 'dB', 'lm', 'rpm'],
  ...['ms', 's sec secs second seconds sekunde sekunden', 'min mins minute minutes minuten'],
  ...['h hr hrs hour hours stunde stunden', 'day days tag tage tagen', 'week weeks woche wochen'],
  ...['month months monat monate monaten', 'year years jahr jahre jahren'],
  ...['kcal', 'cal', 'calorie calories', 'J', 'kJ', 'MJ', 'bar', 'psi', 'Pa', 'hPa', 'kPa', 'mmHg'],
  ...['ppm', 'ppb', 'bps', 'IU', 'mol', 'mmol', 'km/h kph', 'mph', 'px'],
  ...['° degree degrees grad', '°C', '°F'],
].map((names) => names.split(' '));
const ONE_UNIT = new Map(UNITS.flatMap(([one = '', ...more]) => [one, ...more].map((name) => [name, one])));
const UNIT_WORDS = [...ONE_UNIT.keys()].join('|');
const MEASURE = `(?:(?:square|cubic|sq\\.?) )?(?:${UNIT_WORDS})[²³23]?(?![\\p{L}\\p{N}])`;

const FIGURE = new RegExp(
  [
    `(?<!(?!${UNSPACED})[\\p{L}\\p{N}])(?<!\\d[.,'])`,
    '(?<sign>(?<!\\d )[-+])?',
    `(?<money>(?:\\p{L}{0,3}\\p{Sc}|${CODES}) ?)?`,
    '(?<inner>(?<=\\p{Sc} ?)-)?',
    "(?<digits>\\d{1,3}(?: \\d{3})+(?:[.,]\\d+)?(?!\\d)|\\d+(?:[.,']\\d+)*|\\.\\d+)",
    `(?<scale> ?(?:${SCALES}))?`,
    `(?:(?<after> ?(?:\\p{Sc}|(?:${CODES}|${COIN_WORDS})(?![\\p{L}\\p{N}]))(?! ?\\d))|`,
    `(?<unit>[ -]?${MEASURE})|(?<own>(?<=\\d)(?:(?!${UNSPACED})[\\p{L}\\p{No}]){1,12}))?`,
    // "5 mg per day" is no "5 mg", and "$5 a month" no "$5".
    `(?: ?(?:/|per |an? |pro ) ?(?<per>${MEASURE}))?`,
  ].join(''),
  'giu',
);

/** One name for a unit, however it is written. */
function unitNamed(said: string): string {
  const [, prefix = '', name = '', power = ''] =
    /^(?:(square|cubic|sq\.?) )?(.*?)([²³23]?)$/iu.exec(said.trim().replace(/^-/, '')) ?? [];
  const one = ONE_UNIT.get(name) ?? (name.length > 3 ? ONE_UNIT.get(name.toLowerCase()) : undefined) ?? name;
  const by = prefix === '' ? power.replace('²', '2').replace('³', '3') : /^c/i.test(prefix) ? '3' : '2';
  return `${one}${by}`;
}
const coinNamed = (said: string): string => COINS[said.trim().toUpperCase()] ?? said.trim().toUpperCase();
function scaleNamed(said: string): string {
  const small = said.trim().toLowerCase();
  return ONE_SCALE[small] ?? small;
}

/** The digits before or after belong to the same number, or say how it is meant. */
const LED = /(?:[\p{L}\p{N}%]-|\d ?[-*^×]{1,2} ?|\d[:/]|[<>≤≥±~≈] ?)$/u;
const FOLLOWED = /^(?: ?[-*^×]{1,2} ?\p{Sc}?\d|[:/]\d)/u;
export const isLed = (p: string, at: number): boolean => LED.test(p.slice(Math.max(0, at - 5), at));
export const isFollowed = (p: string, at: number): boolean => FOLLOWED.test(p.slice(at, at + 6));

function writtenIn(p: string): Written[] {
  return [...p.matchAll(FIGURE)].map((m) => {
    const { sign, money = '', inner, digits = '', scale = '', after = '', per = '' } = m.groups ?? {};
    const { unit = '', own = '' } = m.groups ?? {};
    const [start, end] = [m.index, m.index + m[0].length];
    const its = coinNamed(money === '' ? after : money);
    const counted = unit === '' ? own : unit;
    // "$5 m" and "$5m" are millions, and "5 m" is a length.
    const isScale = (its !== '' && /^ ?[mb]$/i.test(counted)) || /^k$/i.test(own);
    const short = isScale ? SHORT[counted.trim().toLowerCase()] : undefined;
    const names = [scaleNamed(short ?? scale), short === undefined ? unitNamed(counted) : ''];
    const isAtEdge = p
      .slice(Math.max(0, start - 2), start)
      .trimEnd()
      .endsWith(CUT);
    return {
      ...{ start, end, digits, money: its },
      isNegative: sign === '-' || inner === '-',
      unit: `${names.filter((x) => x !== '').join(' ')}${per === '' ? '' : `/${unitNamed(per)}`}`,
      isPart: isLed(p, start) || isFollowed(p, end),
      isCut:
        isAtEdge ||
        p
          .slice(end, end + 2)
          .trimStart()
          .startsWith(CUT),
    };
  });
}

/** Which sign a text puts before the parts of one: `1,250.50` is `point`, and `1.250,50` is `comma`. */
export type Usage = 'point' | 'comma';

const POINT = /^\d{1,3}(?:,\d{3})+\.\d+$|^\d{1,3}(?:,\d{3}){2,}$|^(?:\d+\.\d{1,2}|\d+\.\d{4,}|0\.\d+)$/;
const COMMA = /^\d{1,3}(?:\.\d{3})+,\d+$|^\d{1,3}(?:\.\d{3}){2,}$|^(?:\d+,\d{1,2}|\d+,\d{4,}|0,\d+)$/;
const POINT_LANGUAGES = new Set(['en', 'ja', 'ko', 'zh', 'th', 'he', 'hi']);
/** Spanish and Arabic are written in both ways, by the country. */
const COMMA_LANGUAGES = new Set(['fr', 'de', 'it', 'pt', 'nl', 'sv', 'da', 'pl', 'tr', 'ru', 'uk', 'el']);
/** So much of a text tells its language. */
const SAMPLE = 20_000;

/** What all of these agree on. */
function agreed(figures: readonly Written[]): Usage | null | 'both' {
  const [point, comma] = [POINT, COMMA].map((form) => figures.some((f) => form.test(f.digits)));
  if (point === true && comma === true) return 'both';
  return point === true ? 'point' : comma === true ? 'comma' : null;
}
/**
 * How this text writes numbers: by its own figures that can be read in one way only, and else by its language. A bare
 * `2.1` is often a section, a day or a version, so it counts last. Null: it does not say.
 */
function usageOf(figures: readonly Written[], text: string): Usage | null {
  const sure = agreed(figures.filter((f) => !f.isPart && !f.isCut && (f.money !== '' || f.unit !== '')));
  if (sure !== null) return sure === 'both' ? null : sure;
  const language = languageOf(text.slice(0, SAMPLE)) ?? '';
  if (POINT_LANGUAGES.has(language)) return 'point';
  if (COMMA_LANGUAGES.has(language)) return 'comma';
  const bare = agreed(figures.filter((f) => !f.isPart && !f.isCut));
  return bare === 'both' ? null : bare;
}

/** What only groups the digits goes, and a point stands before the parts. */
function readingsOf(digits: string, usage: Usage | null): string[] {
  const bare = digits.replace(/[.,' ]/g, '');
  const [, whole, , parts] = /^(\d{1,3}([ '])\d{3}(?:\2\d{3})*)(?:[.,](\d+))?$/.exec(digits) ?? [];
  if (whole !== undefined) return [`${whole.replace(/[ ']/g, '')}${parts === undefined ? '' : `.${parts}`}`];
  if (/^\d{1,3}(?:,\d{3})+\.\d+$|^\d{1,3}(?:\.\d{3})+,\d+$/.test(digits))
    return [`${bare.slice(0, -lastOf(digits).length)}.${lastOf(digits)}`];
  if (/^\d{1,3}([.,])\d{3}(?:\1\d{3})+$/.test(digits)) return [bare];
  if (/^[1-9]\d{0,2}[.,]\d{3}$/.test(digits)) {
    const asParts = digits.replace(',', '.');
    if (usage === null) return [bare, asParts];
    return [digits.includes(',') === (usage === 'point') ? bare : asParts];
  }
  // Where a point stands before the parts, `1,2` is a list.
  return [
    /^\d+,\d+$/.test(digits) && (usage !== 'point' || /^0/.test(digits)) ? digits.replace(',', '.') : digits,
  ];
}
const lastOf = (digits: string): string => /\d+$/.exec(digits)?.[0] ?? '';

/** `1.250 kg` weighs what `1.25 kg` does. Without a unit it can be a version or a chapter, and 2.10 is not 2.1. */
const shortest = (n: string): string => (n.includes('.') ? n.replace(/\.?0+$/, '') : n);
const readAs = (written: readonly Written[], usage: Usage | null): Figure[] =>
  written.map((f) => {
    const readings = readingsOf(f.digits, usage);
    return { ...f, readings: f.unit === '' && f.money === '' ? readings : readings.map(shortest) };
  });

/** The numbers of each of these texts, which belong together: one of them can tell how the others are read. */
export function figuresOf(
  passages: readonly string[],
  otherwise: Usage | null = null,
): { figures: Figure[][]; usage: Usage | null } {
  const written = passages.map(writtenIn);
  const usage = usageOf(written.flat(), passages.join('\n').slice(0, SAMPLE)) ?? otherwise;
  return { figures: written.map((all) => readAs(all, usage)), usage };
}
/** The numbers of a text that was copied from a place where they are written so. */
export const figuresAs = (text: string, usage: Usage | null): Figure[] => readAs(writtenIn(text), usage);

/** The same number with the same unit and currency, `maybe` where one of the two can be read in two ways. */
export function isSame(a: Figure, b: Figure): 'yes' | 'maybe' | 'no' {
  if (a.isNegative !== b.isNegative || a.money !== b.money || a.unit !== b.unit) return 'no';
  if (!a.readings.some((x) => b.readings.includes(x))) return 'no';
  return a.readings.length + b.readings.length === 2 ? 'yes' : 'maybe';
}
