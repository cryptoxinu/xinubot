import type { ListRow } from '../../trackers/fill.ts';
import { type FieldType, type Values, isEmpty, textOf } from '../../trackers/types.ts';
import { folded, keyText, sameKey } from '../../trackers/values.ts';
import { only } from './which-row.ts';

/** What the lines of a bank add to the row of a payment that the owner had said. Code alone writes these. */
export const OF_BANK = ['bank_ref', 'bank_text', 'bank_date', 'bank_amount'];
/** The mark of a row that may count a payment for the second time, and the lines that the owner said are others. */
export const [MAYBE, OTHERS] = ['maybe_same_as', 'other_than'];
export const OF_CODE: readonly string[] = [...OF_BANK, MAYBE, OTHERS];
/** What a bank booked in another currency than the owner had said. Without this field nobody is asked about such lines. */
export const BANK_AMOUNT = 'bank_amount';
export const typeOfCode = (field: string): FieldType =>
  field === BANK_AMOUNT ? 'money' : field === 'bank_date' ? 'date' : 'text';

/** A bank books a payment on its day or some days later, and the owner may say it a day late. */
const [EARLIER, LATER] = [1, 5];
const DAY_MS = 86_400_000;
/** A bank books one payment as three lines at most, as far as anybody is asked. */
const MOST_SPLITS = 5;
/** Of an account, the lines around a day that are tried together. */
const MOST_PARTS = 60;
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
const moneyOf = (x: Values): { minor: number; currency: string } | null => {
  const { minor, currency } = (x['amount'] ?? {}) as { minor?: number; currency?: string };
  return minor === undefined || currency === undefined ? null : { minor, currency };
};
const amountOf = (x: Values): string => {
  const m = moneyOf(x);
  return m === null ? '' : `${m.minor} ${m.currency}`;
};
const dayNumber = (x: Values): number => Date.parse(`${textOf(x['date'])}T00:00:00Z`) / DAY_MS;

/** Whether the owner said this payment, and no line of a bank is known for it. */
export const isSaidAlone = (x: Values): boolean => BY_OWNER.test(textOf(x['ref'])) && isEmpty(x['bank_ref']);
export const isOfBank = (x: Values): boolean => !isEmpty(x['ref']) && !BY_OWNER.test(textOf(x['ref']));
/** What is left when the words of the owner were deleted: nothing but what code had written beside them. */
export const isShell = (x: Values): boolean =>
  Object.keys(x).every((f) => f === 'account' || OF_CODE.includes(f) || isEmpty(x[f]));
const linesIn = (text: string): string[] => text.split('\n').filter((r) => r !== '');
export const othersOf = (x: Values): string[] => linesIn(textOf(x[OTHERS]));
/** The lines of the bank that a row was found to be: one, or those into which the bank has split it. */
export const bankRefs = (x: Values): string[] => linesIn(textOf(x['bank_ref']));
/** Lines that are one payment only together have one name, in the marks as on the card. */
export const togetherAs = (refs: readonly string[]): string => refs.toSorted().join(' + ');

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
  /** One, or those that make its amount together. */
  lines: readonly T[];
}
interface Row {
  data: Values;
}
/** With whom it was, as banks write it: the first word that is no word of every payment. */
const placeOf = (line: Row): string | undefined =>
  wordsOf(textOf(line.data['text'])).find((w) => !/^\p{N}+$/u.test(w));
const isSameWay = (a: number, b: number): boolean => Math.sign(a) === Math.sign(b);

/**
 * Two or three lines of one account that make the amount to the cent. Among the lines of a week some do that by chance, so
 * one of them has to name the place, or all of them the same one. `bare`: two that name nothing, on the same day. Nobody is
 * asked about such a pair once the owner has said of other lines that they are not this payment.
 */
function splitsOf<T extends Row>(said: T, lines: readonly T[]): { named: T[][]; bare: T[][] } {
  const whole = moneyOf(said.data);
  if (whole === null || whole.minor === 0) return { named: [], bare: [] };
  const away = (l: T): number => Math.abs(dayNumber(l.data) - dayNumber(said.data));
  const size = (l: T): number => moneyOf(l.data)?.minor ?? 0;
  const parts = lines.filter((l) => {
    const m = moneyOf(l.data);
    return (
      m !== null &&
      m.currency === whole.currency &&
      isSameWay(m.minor, whole.minor) &&
      Math.abs(m.minor) < Math.abs(whole.minor) &&
      fits(said.data, l.data)
    );
  });
  const found: T[][] = [];
  for (const own of Map.groupBy(parts, (l) => keyText(l.data['account'])).values()) {
    const near = own.toSorted((a, b) => away(a) - away(b)).slice(0, MOST_PARTS);
    near.forEach((a, i) => {
      near.slice(i + 1).forEach((b, j) => {
        const rest = whole.minor - size(a) - size(b);
        if (rest === 0) found.push([a, b]);
        else if (isSameWay(rest, whole.minor))
          for (const c of near.slice(i + j + 2)) if (size(c) === rest) found.push([a, b, c]);
      });
    });
  }
  const others = othersOf(said.data);
  const left = found.filter((g) => {
    const name = togetherAs(g.map((l) => textOf(l.data['ref'])));
    return !others.some((o) => sameKey(o, name));
  });
  const names = (g: readonly T[]): number => g.filter((l) => namesPlace(said.data, l.data)).length;
  const isOnePlace = (g: readonly T[]): boolean => {
    const [first, ...more] = g.map(placeOf);
    return first !== undefined && more.every((p) => p === first);
  };
  const isOneDay = (g: readonly T[]): boolean => new Set(g.map((l) => textOf(l.data['date']))).size === 1;
  const named = left.filter((g) => names(g) > 0 || isOnePlace(g));
  const bare = left.filter((g) => !named.includes(g) && g.length === 2 && isOneDay(g));
  return {
    named: named
      .toSorted((a, b) => names(b) / b.length - names(a) / a.length || a.length - b.length)
      .slice(0, MOST_SPLITS),
    bare: bare.length === 1 && others.length === 0 ? bare : [],
  };
}

/**
 * Which payment of the owner is which line of a bank: the same amount and currency, some days apart at most. `sure` when a
 * word of it stands there too and nothing else could be meant. Else `meant` has what only the owner can tell apart: such a
 * line, lines that make the amount together, and a line in another currency that names the place. No rate is known here, so
 * nothing says whether its amount fits.
 */
export function samePayments<T extends Row>(
  said: readonly T[],
  lines: readonly T[],
): { sure: Pair<T>[]; open: { said: T; meant: T[][] }[] } {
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
      ? [{ said: n.said, lines: [line] }]
      : [];
  });
  const [done, taken] = [new Set(sure.map((p) => p.said)), new Set(sure.flatMap((p) => p.lines))];
  const free = lines.filter((l) => !taken.has(l));
  const open = near.flatMap((n) => {
    if (done.has(n.said)) return [];
    const alone = n.lines.filter((l) => !taken.has(l));
    const { named: splits, bare } = splitsOf(n.said, free);
    const abroad = free.filter((l) => isAbroad(n.said.data, l.data));
    const meant = [...alone.map((l) => [l]), ...splits, ...abroad.map((l) => [l])];
    const all = meant.length === 0 ? bare : meant;
    return all.length === 0 ? [] : [{ said: n.said, meant: all }];
  });
  return { sure, open };
}
/** A line in another currency, on the days and at the place that the owner had said. */
function isAbroad(said: Values, line: Values): boolean {
  const [own, booked] = [moneyOf(said), moneyOf(line)];
  return (
    own !== null &&
    booked !== null &&
    own.currency !== booked.currency &&
    isSameWay(own.minor, booked.minor) &&
    fits(said, line) &&
    namesPlace(said, line)
  );
}

/** What the lines of the bank are for the row that they were found to be. Its amount stays what the owner had said. */
export function bankOf(lines: readonly Values[], said: Values): Values {
  const all = lines.toSorted((a, b) => (textOf(a['ref']) < textOf(b['ref']) ? -1 : 1));
  const texts = (field: string): string[] => all.map((l) => textOf(l[field])).filter((x) => x !== '');
  const [first] = all;
  const [own, booked] = [moneyOf(said), moneyOf(first ?? {})];
  const isAbroadOne = own !== null && booked !== null && own.currency !== booked.currency;
  return {
    bank_ref: texts('ref').join('\n') || null,
    bank_text: texts('text').join('\n') || null,
    bank_date: texts('date').toSorted().at(-1) ?? null,
    ...(isAbroadOne ? { [BANK_AMOUNT]: { ...booked } } : {}),
  };
}

/** Lines that were joined with what the owner had said go to that row again, and make no second one. */
export function asJoined(rows: readonly ListRow[], there: readonly Values[]): ListRow[] {
  const joined = there.filter((y) => !isEmpty(y['bank_ref']));
  const told = new Set<Values>();
  return rows.flatMap((x) => {
    const row = joined.find(
      (y) => bankRefs(y).some((r) => sameKey(r, x.key['ref'])) && sameKey(y['account'], x.key['account']),
    );
    if (row === undefined) return [x];
    const isWhole = bankRefs(row).length === 1;
    // Of the lines of a split payment none is the whole of it, so together they say once what stands there already.
    if (!isWhole && told.has(row)) return [];
    told.add(row);
    const values = isWhole ? bankOf([{ ...x.key, ...x.values }], row) : only(row, OF_BANK);
    return [{ ...x, key: only(row, ['account', 'ref']), values }];
  });
}
