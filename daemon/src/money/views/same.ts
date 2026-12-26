import type { ListRow } from '../../trackers/fill.ts';
import { type Values, isEmpty, textOf } from '../../trackers/types.ts';
import { folded, sameKey } from '../../trackers/values.ts';
import { only } from './which-row.ts';

/** What the line of a bank adds to the row of a payment that the owner had said. Code alone writes these. */
export const OF_BANK = ['bank_ref', 'bank_text', 'bank_date'];
/** The mark of a row that may count a payment for the second time, and the lines that the owner said are others. */
export const [MAYBE, OTHERS] = ['maybe_same_as', 'other_than'];
export const OF_CODE: readonly string[] = [...OF_BANK, MAYBE, OTHERS];

/** A bank books a payment on its day or some days later, and the owner may say it a day late. */
const [EARLIER, LATER] = [1, 5];
const DAY_MS = 86_400_000;
/** The marks that code gives to what the owner said, wrote by hand or showed on a photographed receipt. */
const BY_OWNER = /^(?:said|hand|photo)-[0-9a-f]{16}$/;
/** Words of a payment that do not say with whom it was. */
const NO_PLACE = new Set([
  ...['card', 'payment', 'purchase', 'visa', 'mastercard', 'debit', 'credit', 'paid', 'pay', 'pos', 'online'],
  ...['bought', 'for', 'the', 'and', 'with', 'from', 'transfer', 'direct', 'bill', 'order', 'ref'],
  ...[
    'karte',
    'kartenzahlung',
    'zahlung',
    'lastschrift',
    'überweisung',
    'einkauf',
    'kauf',
    'und',
    'für',
    'bei',
  ],
  ...['paiement', 'achat', 'carte', 'compra', 'pago', 'tarjeta'],
]);

const wordsOf = (text: string): string[] =>
  (folded(text).match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => w.length > 2 && !NO_PLACE.has(w));
const amountOf = (x: Values): string => {
  const { minor, currency } = (x['amount'] ?? {}) as { minor?: number; currency?: string };
  return minor === undefined || currency === undefined ? '' : `${minor} ${currency}`;
};
const dayNumber = (x: Values): number => Date.parse(`${textOf(x['date'])}T00:00:00Z`) / DAY_MS;

/** Whether the owner said this payment, and no line of a bank is known for it. */
export const isSaidAlone = (x: Values): boolean => BY_OWNER.test(textOf(x['ref'])) && isEmpty(x['bank_ref']);
export const isOfBank = (x: Values): boolean => !isEmpty(x['ref']) && !BY_OWNER.test(textOf(x['ref']));
/** What is left when the words of the owner were deleted: nothing but what code had written beside them. */
export const isShell = (x: Values): boolean =>
  Object.keys(x).every((f) => f === 'account' || OF_CODE.includes(f) || isEmpty(x[f]));
export const othersOf = (x: Values): string[] =>
  textOf(x[OTHERS])
    .split('\n')
    .filter((r) => r !== '');

function fits(said: Values, line: Values): boolean {
  const days = dayNumber(line) - dayNumber(said);
  return (
    days >= -EARLIER &&
    days <= LATER &&
    (isEmpty(said['account']) || sameKey(said['account'], line['account'])) &&
    !othersOf(said).some((r) => sameKey(r, line['ref']))
  );
}
/** Whether a word of what the owner said stands in the line of the bank: `Wren` in `WREN CAFE 0123`. */
function namesPlace(said: Values, line: Values): boolean {
  const there = wordsOf(textOf(line['text']));
  return wordsOf(textOf(said['text'])).some((w) =>
    there.some((x) => x === w || (w.length > 3 && x.startsWith(w))),
  );
}

/** Whether a receipt is of a payment that the owner has told of: the same sum on the same day at the same place. */
export const isToldAlready = (told: Values, receipt: Values): boolean =>
  BY_OWNER.test(textOf(told['ref'])) &&
  amountOf(told) === amountOf(receipt) &&
  sameKey(told['date'], receipt['date']) &&
  (namesPlace(told, receipt) || sameKey(told['text'], receipt['text']));

export interface Pair<T> {
  said: T;
  line: T;
}
/**
 * Which payment of the owner is which line of a bank: the same amount and currency, some days apart at most. `sure` when a
 * word of it stands there too and nothing else could be meant, else the lines among which only the owner can tell.
 */
export function samePayments<T extends { data: Values }>(
  said: readonly T[],
  lines: readonly T[],
): { sure: Pair<T>[]; open: { said: T; lines: T[] }[] } {
  const byAmount = Map.groupBy(lines, (x) => amountOf(x.data));
  const near = said.map((s) => {
    const of = amountOf(s.data) === '' ? [] : (byAmount.get(amountOf(s.data)) ?? []);
    const own = of.filter((l) => fits(s.data, l.data));
    const away = (l: T): number => Math.abs(dayNumber(l.data) - dayNumber(s.data));
    return { said: s, lines: own.toSorted((a, b) => away(a) - away(b)) };
  });
  const named = near.map((n) => ({ ...n, lines: n.lines.filter((l) => namesPlace(n.said.data, l.data)) }));
  const claims = new Map<T, number>();
  for (const l of named.flatMap((n) => n.lines)) claims.set(l, (claims.get(l) ?? 0) + 1);
  const sure = named.flatMap((n): Pair<T>[] => {
    const [line] = n.lines;
    return line !== undefined && n.lines.length === 1 && claims.get(line) === 1
      ? [{ said: n.said, line }]
      : [];
  });
  const [done, taken] = [new Set(sure.map((p) => p.said)), new Set(sure.map((p) => p.line))];
  const open = near.flatMap((n) => {
    const left = done.has(n.said) ? [] : n.lines.filter((l) => !taken.has(l));
    return left.length === 0 ? [] : [{ said: n.said, lines: left }];
  });
  return { sure, open };
}

/** What a line of the bank is for the row that it was found to be. */
export const bankOf = (line: Values): Values => ({
  ...{ bank_ref: line['ref'] ?? null, bank_text: line['text'] ?? null, bank_date: line['date'] ?? null },
});

/** A line that was joined with what the owner had said goes to that row again, and makes no second one. */
export function asJoined(x: ListRow, there: readonly Values[]): ListRow {
  const row = there.find(
    (y) =>
      !isEmpty(y['bank_ref']) &&
      sameKey(y['bank_ref'], x.key['ref']) &&
      sameKey(y['account'], x.key['account']),
  );
  if (row === undefined) return x;
  return { ...x, key: only(row, ['account', 'ref']), values: bankOf({ ...x.key, ...x.values }) };
}
