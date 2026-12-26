import { monthsIn, withIsoDays } from '../dates.ts';
import { amountsIn } from '../predicates.ts';
import { currencyOf } from './evidence.ts';

/** A sum of money. `currency`: null where the words do not say it. */
export interface Sum {
  n: number;
  currency: string | null;
}
const TIMES: Readonly<Record<string, number>> = { k: 1e3, thousand: 1e3, m: 1e6, million: 1e6 };

/** "1.500,00" and "1,500" are fifteen hundred, and "1.50" is one and a half. */
const numberOf = (text: string): number =>
  Number(
    text
      .replace(/[.,](?=\d{3}(?!\d))/g, '')
      .replace(',', '.')
      .replace(/\.$/, ''),
  );

/** The sums of a text that have their currency or a unit beside them. */
export const sumsIn = (text: string): Sum[] =>
  amountsIn(text).map((amount) => {
    const [, before = '', number = '', after = ''] =
      /^([^\d]*)([\d.,]+)\s*(.*)$/u.exec(amount.toLowerCase()) ?? [];
    const currency = currencyOf(before.trim()) ?? currencyOf(after.trim());
    return { n: numberOf(number) * (TIMES[after.trim()] ?? 1), currency };
  });

/** Numbers that are a day, an hour, a time that has passed or a place in a row. */
const NO_SUM = [
  /\d{4}-\d{2}-\d{2}/g,
  /(?<![\d.,])\d{1,2}[:.]\d{2}(?=\s?(?:am|pm|uhr|h)(?!\p{L}))|(?<!\d)\d{1,2}:\d{2}(?!\d)|(?<![\d.,])\d{1,2}\s?(?:am|pm|uhr)(?!\p{L})/giu,
  /(?<![\d.,])\d+(?:st|nd|rd|th|\.(?=\s+\p{L}))(?!\p{L})/giu,
  /(?<![\d.,])\d+\s(?:minutes?|hours?|days?|nights?|weeks?|months?|years?|minuten?|stunden?|tage?n?|wochen?|monate?n?|jahre?n?)(?!\p{L})/giu,
];
/** Sums in words that no code reads: they are never the same as another. */
const IN_WORDS = /(?<!\p{L})(?:\p{L}*hundred|thousand|grand|\p{L}*hundert|\p{L}*tausend)(?!\p{L})/iu;
/** The numbers of a text about money that stand alone. What cannot be read is a sum all the same, and like no other. */
export function bareIn(text: string): Sum[] {
  let left = withIsoDays(text, '2000-01-01');
  for (const amount of amountsIn(left)) left = left.replace(amount, ' ');
  for (const form of NO_SUM) left = left.replace(form, ' ');
  left = left.replace(/(\p{L}+)\s+(?:19|20)\d{2}(?![\d.,]*\d)/giu, (all, word: string) =>
    /^(?:in|since|from|im|seit)$/iu.test(word) || monthsIn(`in ${word}`).size > 0 ? ' ' : all,
  );
  const found = (left.match(/(?<![\p{L}\p{N}])\d+(?:[.,]\d+)*(?!\p{L})/gu) ?? []).map(numberOf);
  return [...found, ...(IN_WORDS.test(left) ? [NaN] : [])].map((n) => ({ n, currency: null }));
}

/** Whether two sums are one, as far as the words say. */
export const isOneSum = (a: Sum, b: Sum): boolean =>
  a.n === b.n && (a.currency === null || b.currency === null || a.currency === b.currency);
