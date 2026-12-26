import { format as display, getFormatInfo } from 'numfmt';

export type FormatKind = 'number' | 'percent' | 'date' | 'datetime' | 'time';
export interface Format {
  code: string;
  kind: FormatKind;
  /** What the number counts: a currency or the word beside it. */
  unit?: string;
}

/** The formats that a file names only by their number. Those that follow the settings of a computer say so. */
const BUILT_IN: Record<number, string> = {
  ...{ 0: 'General', 1: '0', 2: '0.00', 3: '#,##0', 4: '#,##0.00', 9: '0%', 10: '0.00%', 11: '0.00E+00' },
  ...{ 12: '# ?/?', 13: '# ??/??', 14: 'yyyy-mm-dd', 15: 'd-mmm-yy', 16: 'd-mmm', 17: 'mmm-yy' },
  ...{ 18: 'h:mm AM/PM', 19: 'h:mm:ss AM/PM', 20: 'h:mm', 21: 'h:mm:ss', 22: 'yyyy-mm-dd h:mm' },
  ...{ 37: '#,##0;(#,##0)', 38: '#,##0;(#,##0)', 39: '#,##0.00;(#,##0.00)', 40: '#,##0.00;(#,##0.00)' },
  ...{ 41: '#,##0', 43: '#,##0.00', 45: 'mm:ss', 46: '[h]:mm:ss', 47: 'mm:ss.0', 48: '##0.0E+0', 49: '@' },
};
/** Money in the currency of whoever opens the file: 5 to 8, 42 and 44. */
const LOCAL_MONEY = new Set([5, 6, 7, 8, 42, 44]);
/** Dates of the East Asian editions. */
const EASTERN = (id: number): boolean => (id >= 27 && id <= 36) || (id >= 50 && id <= 58);
export const LOCAL_UNIT = 'local currency';

/** Signs and names of one currency. A plain `$` is that of many countries and stays a sign. */
const CURRENCIES: Record<string, string> = {
  ...{ '€': 'EUR', '£': 'GBP', US$: 'USD', CA$: 'CAD', C$: 'CAD', A$: 'AUD', zł: 'PLN', Kč: 'CZK' },
  ...{ 'Fr.': 'CHF', SFr: 'CHF', 'SFr.': 'CHF', '₹': 'INR', '₽': 'RUB', '₺': 'TRY', '₴': 'UAH', '₩': 'KRW' },
  ...{ '₪': 'ILS', '₫': 'VND', '₦': 'NGN', '₱': 'PHP', '฿': 'THB', '₸': 'KZT', '₾': 'GEL', '₼': 'AZN' },
  ...{ '₲': 'PYG', '₡': 'CRC', '₵': 'GHS', '₮': 'MNT', '֏': 'AMD', '₭': 'LAK', '৳': 'BDT' },
  ...{ Euro: 'EUR', euro: 'EUR', EURO: 'EUR', Euros: 'EUR', euros: 'EUR' },
};
const SIGNS = '$¥';
const CODES = new Set(
  (
    'AED AMD ARS AUD AZN BDT BGN BHD BRL BTC BYN CAD CHF CLP CNY COP CRC CZK DKK DZD EGP ETB ETH EUR GBP GEL GHS HKD ' +
    'HUF IDR ILS INR IQD IRR ISK JOD JPY KES KRW KWD KZT LAK LBP LKR MDL MKD MNT MXN MYR NGN NOK NPR NZD OMR PHP PKR ' +
    'PLN PYG QAR RON RSD RUB SAR SEK SGD THB TND TRY TWD TZS UAH UGX USD UYU VND XAF XOF ZAR ZMW'
  ).split(' '),
);
const DOLLARS: Record<string, string> = { '1009': 'CAD', c0c: 'CAD', c09: 'AUD', '1409': 'NZD' };

/** The one name of a currency, or null for another text. */
export function currencyOf(text: string): string | null {
  const t = text.trim();
  return (
    CURRENCIES[t] ??
    (CODES.has(t.toUpperCase()) ? t.toUpperCase() : t.length === 1 && SIGNS.includes(t) ? t : null)
  );
}

/** The words of the first part of a format, which is that for a number over zero. */
function wordsIn(code: string): string[] {
  const words: string[] = [];
  let last = -2;
  const say = (word: string, at: number, end: number): void => {
    if (at === last && words.length > 0) words[words.length - 1] += word;
    else words.push(word);
    last = end;
  };
  for (const m of code.matchAll(
    /"([^"]*)"|\\(.)|\[\$([^\]-]*)(?:-([^\]]*))?\]|\[[^\]]*\]|[_*].|(;)|([$€£¥])/gu,
  )) {
    if (m[5] !== undefined) break;
    const sign = m[3] === '$' ? (DOLLARS[(m[4] ?? '').toLowerCase()] ?? '$') : m[3];
    const word = m[1] ?? m[2] ?? sign ?? m[6];
    if (word !== undefined) say(word, m.index, m.index + m[0].length);
  }
  return words.map((w) => w.trim()).filter((w) => /[\p{L}\p{Sc}°]/u.test(w));
}

const MAX_UNIT = 24;
function unitOf(code: string, scale: number): string | undefined {
  const words = wordsIn(code);
  const money = words.map(currencyOf).find((c) => c !== null);
  // A format that shows thousands or picks its words by the size says how a number looks, not what it counts.
  if (scale !== 1 || /\[[<>=]/.test(code)) return money;
  const unit = words.map((w) => currencyOf(w) ?? w).join(' ');
  return unit === '' ? undefined : unit.slice(0, MAX_UNIT);
}

const KINDS: Record<string, FormatKind | undefined> = {
  ...{ date: 'date', datetime: 'datetime', time: 'time', percent: 'percent' },
};

/** By its code alone, as a service online writes it. */
export function formatBy(code: string): Format {
  let info: { type: string; scale: number };
  try {
    info = getFormatInfo(code);
  } catch {
    return { code: 'General', kind: 'number' };
  }
  if (info.type === 'error') return { code: 'General', kind: 'number' };
  const kind = KINDS[info.type] ?? 'number';
  const unit = kind === 'number' ? unitOf(code, info.scale) : undefined;
  return { code, kind, ...(unit === undefined ? {} : { unit }) };
}

/** The format of a cell by its number, with those that the file defines itself. */
export function formatOf(id: number, own: ReadonlyMap<number, string>): Format {
  const code = own.get(id);
  if (code !== undefined) return formatBy(code);
  if (LOCAL_MONEY.has(id)) return { code: '#,##0.00', kind: 'number', unit: LOCAL_UNIT };
  if (EASTERN(id)) return { code: 'yyyy-mm-dd', kind: 'date' };
  return formatBy(BUILT_IN[id] ?? 'General');
}

/** How a spreadsheet shows this number. Only to be read: no figure is ever made of it. */
export function shown(f: Format, digits: string): string {
  if (f.code === 'General') return digits;
  const n = Number(digits);
  // The mark of a country beside a currency would change the points and commas here, and in a spreadsheet it does not.
  const code =
    f.kind === 'number' || f.kind === 'percent'
      ? f.code.replaceAll(/\[\$([^\]-]*)-[^\]]*\]/g, '[$$$1]')
      : f.code;
  try {
    return display(code, n, { throws: false }).trim();
  } catch {
    return digits;
  }
}
