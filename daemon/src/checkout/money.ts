import { currencyOf } from '../documents/formats.ts';
import { digitsOf, isCurrency } from '../trackers/values.ts';

export interface Money {
  /** In the smallest unit of the currency. */
  minor: number;
  /** ISO 4217. */
  currency: string;
}

const CODES = Intl.supportedValuesOf('currency');
export const currencyCodes = (): string[] => CODES;

/** Signs with the name of their country before them. */
const NAMED: Readonly<Record<string, string>> = {
  ...{
    US$: 'USD',
    CA$: 'CAD',
    C$: 'CAD',
    AU$: 'AUD',
    A$: 'AUD',
    NZ$: 'NZD',
    HK$: 'HKD',
    SG$: 'SGD',
    S$: 'SGD',
  },
  ...{ MX$: 'MXN', R$: 'BRL' },
};
/** What a shop of a country means when it writes the bare sign. */
const DOLLARS: Readonly<Record<string, string>> = {
  ...{ ca: 'CAD', au: 'AUD', nz: 'NZD', hk: 'HKD', sg: 'SGD', mx: 'MXN' },
};
const OF_SIGN: Readonly<Record<string, readonly string[]>> = {
  $: ['USD', 'CAD', 'AUD', 'NZD', 'HKD', 'SGD', 'MXN'],
  '¥': ['JPY', 'CNY'],
};

/** What the page says of its signs, looked for once. */
export interface Signs {
  /** The currency that a bare `$` or `¥` stands for here. Null: two fit. */
  meant(sign: string): string | null;
  /** Nothing on the page says it, so the most common one is taken, and the owner reads that. */
  isGuess(sign: string): boolean;
}
export function signsOf(texts: readonly string[], origin: string): Signs {
  const named = new Set(texts.flatMap((t) => t.match(/\b[A-Z]{3}\b/g) ?? []).filter(isCurrency));
  const host = URL.parse(origin)?.hostname ?? '';
  const country = host.slice(host.lastIndexOf('.') + 1);
  const known = (sign: string): string[] => (OF_SIGN[sign] ?? []).filter((c) => named.has(c));
  const ofCountry = (sign: string): string | undefined =>
    sign === '$' ? DOLLARS[country] : { cn: 'CNY', jp: 'JPY' }[country];
  return {
    meant(sign) {
      const said = known(sign);
      if (said.length > 1) return null;
      return said[0] ?? ofCountry(sign) ?? OF_SIGN[sign]?.[0] ?? null;
    },
    isGuess: (sign) => known(sign).length === 0 && ofCountry(sign) === undefined,
  };
}

const NUMBER = /\d(?:[\d.,'’ \u00a0\u2009\u202f]*\d)?/u;
/** The signs and codes that stand at a sum, each once. */
const unitsIn = (text: string): string[] => [
  ...new Set(
    text
      .replace(NUMBER, ' ')
      .replace(/[-−–]/g, ' ')
      .split(/\s+/)
      .filter((x) => x !== ''),
  ),
];

/** The bare sign that a sum has, when no code stands beside it. */
export function bareSign(text: string): string | null {
  const units = unitsIn(text);
  const [sign] = units;
  return units.length === 1 && sign !== undefined && sign in OF_SIGN ? sign : null;
}

/** One sum of one currency, or null for whatever is not plainly one. */
export function moneyOf(text: string, signs: Signs): Money | null {
  const number = NUMBER.exec(text)?.[0];
  if (number === undefined) return null;
  const units = unitsIn(text);
  const named = units.flatMap(
    (u) => NAMED[u] ?? (u in OF_SIGN ? [] : [currencyOf(u) ?? (isCurrency(u) ? u : '')]),
  );
  const bare = units.filter((u) => u in OF_SIGN);
  const [first] = named;
  const [sign] = bare;
  // "$18.40 CAD": the code says which dollar it is.
  if (new Set(named).size > 1 || bare.length > 1) return null;
  if (first !== undefined && sign !== undefined && OF_SIGN[sign]?.includes(first) !== true) return null;
  const currency = first ?? (sign === undefined ? null : signs.meant(sign));
  if (currency === null || !isCurrency(currency)) return null;
  const minor = minorOf(number, digitsOf(currency));
  if (minor === null) return null;
  return { minor: /[-−–]/.test(text.slice(0, text.indexOf(number))) ? -minor : minor, currency };
}

/**
 * Null where nobody can say which of two numbers it is. A last part of three digits is thousands, in "1,200" as in
 * "1.200", so a currency with three digits behind its point needs both signs.
 */
function minorOf(number: string, digits: number): number | null {
  const grouped = number.replaceAll(/[\u00a0\u2009\u202f]/gu, ' ');
  if (/['’ ]/.test(grouped) && !/^\d{1,3}(['’ ])\d{3}(?:\1\d{3})*(?:[.,]\d+)?$/.test(grouped)) return null;
  const plain = grouped.replaceAll(/['’ ]/g, '');
  const last = Math.max(plain.lastIndexOf('.'), plain.lastIndexOf(','));
  const tail = last < 0 ? '' : plain.slice(last + 1);
  const mark = last < 0 ? '' : (plain[last] ?? '');
  const isOnce = plain.split(mark === '' ? '\0' : mark).length === 2;
  const hasOther = /[.,]/.test(plain.slice(0, Math.max(last, 0)).replaceAll(mark === '' ? '\0' : mark, ''));
  let [whole, part] = [plain, ''];
  if (last >= 0 && isOnce && tail.length !== 3) [whole, part] = [plain.slice(0, last), tail];
  else if (last >= 0 && isOnce && digits === 3) {
    if (!hasOther) return null;
    [whole, part] = [plain.slice(0, last), tail];
  }
  if (!/^\d+$|^\d{1,3}(?:([.,])\d{3})(?:\1\d{3})*$/.test(whole)) return null;
  if (part !== '' && whole.includes(mark)) return null;
  if (part.length > digits || (part !== '' && part.length !== digits)) return null;
  const minor = Number(whole.replaceAll(/[.,]/g, '') + part.padEnd(digits, '0'));
  return Number.isSafeInteger(minor) ? minor : null;
}

/** "18.40 EUR": the one form in which a card and a receipt say a sum. */
export function moneyText({ minor, currency }: Money): string {
  const digits = digitsOf(currency);
  const all = String(Math.abs(minor)).padStart(digits + 1, '0');
  const whole = all.slice(0, all.length - digits).replaceAll(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${minor < 0 ? '-' : ''}${whole}${digits === 0 ? '' : `.${all.slice(-digits)}`} ${currency}`;
}

const UNIT = `(?:(?:US|CA|AU|NZ|HK|SG|MX|S|C|A|R)?\\$|[€£¥₹₩₪₫₱฿₺₴₦]|\\b(?:${CODES.join('|')})\\b|zł|Kč)`;
const DIGITS = `\\d(?:[\\d.,'’ \\u00a0\\u2009\\u202f]*\\d)?`;
const SUM = new RegExp(
  `${UNIT}\\s?${DIGITS}(?:\\s?\\b(?:${CODES.join('|')})\\b)?|${DIGITS}\\s?${UNIT}`,
  'gu',
);
/** The sums in words of code or of a button. */
export const sumsIn = (text: string): string[] => text.match(SUM) ?? [];
