import { currencyOf } from '../documents/formats.ts';
import { digitsOf, isCurrency } from '../trackers/values.ts';
import type { Payment } from './types.ts';

const SPOKEN: Readonly<Record<string, string>> = {
  ...{ dollar: 'USD', dollars: 'USD', buck: 'USD', bucks: 'USD', $: 'USD' },
  ...{ pound: 'GBP', pounds: 'GBP', quid: 'GBP', yen: 'JPY', '¥': 'JPY' },
  ...{ franc: 'CHF', francs: 'CHF' },
};
/** One number with one currency before or behind it: "€1,200.50", "50 euros". */
const SUM = /^\s*(?<before>[^\d\s]*)\s*(?<number>\d[\d.,]*)\s*(?<after>[^\d\s]*)\s*$/u;

/** The sum in the smallest unit of its currency. Null for whatever is not plainly one sum. */
function sumIn(words: string): { minor: number; currency: string } | null {
  const { before = '', number = '', after = '' } = SUM.exec(words.replace(/[\s.,;!?]+$/u, ''))?.groups ?? {};
  const sign = before === '' ? after : after === '' ? before : '';
  const currency = SPOKEN[sign.toLowerCase()] ?? currencyOf(sign);
  if (currency === null || !isCurrency(currency)) return null;
  const digits = digitsOf(currency);
  // A last part of three digits is thousands, in "1,200" as in "1.200".
  const parts = /^(?<whole>\d+|\d{1,3}(?:[.,]\d{3})+)(?:[.,](?<part>\d{1,2}))?$/.exec(number)?.groups;
  if (parts?.['whole'] === undefined || (parts['part'] ?? '').length > digits) return null;
  const minor = Number(parts['whole'].replaceAll(/[.,]/g, '') + (parts['part'] ?? '').padEnd(digits, '0'));
  return Number.isSafeInteger(minor) ? { minor, currency } : null;
}

/** Whether this payment is of the sum that the owner said, or not over it where they said the most. */
export function isWithin(pays: Payment, sum: string, isMost: boolean): boolean {
  const said = sumIn(sum);
  if (said === null || said.currency !== pays.currency || !Number.isSafeInteger(pays.minor)) return false;
  return pays.minor > 0 && (isMost ? pays.minor <= said.minor : pays.minor === said.minor);
}
