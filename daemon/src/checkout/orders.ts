import { isOneSite } from '../browser/page/tab.ts';
import { dayOf } from '../engine/zone.ts';
import type { PageLine } from '../tasks/lookup/page.ts';
import { moneyOf, signsOf, sumsIn } from './money.ts';
import type { Purchase } from './purchases.ts';

/**
 * What the shop's own page of orders says of a purchase whose answer was lost. `order`: it is there. `absent`: the page
 * was read whole and has no such sum. `unclear`: something there could be it, and only the owner can say.
 */
export type OnOrders = { state: 'order'; ref: string } | { state: 'absent' } | { state: 'unclear' };

const WHOSE = '(?:(?:view|see|go to|all|my|your|recent|past|previous) )*(?:the )?';
/** The whole name of a link, so that none that does something with an order is followed. */
const ORDERS = new RegExp(
  `^${WHOSE}(?:orders|order history|orders history|purchases|purchase history|orders (?:&|and) returns|returns (?:&|and) orders|orders (?:&|and) purchases)$`,
  'i',
);
const ACCOUNT = new RegExp(`^${WHOSE}account(?: overview| home| & lists| & orders)?$`, 'i');

const firstLink = (lines: readonly PageLine[], name: RegExp, at: string): string | null => {
  const host = URL.parse(at)?.hostname ?? '';
  for (const { role, said, url } of lines) {
    if (role !== 'link' || url === undefined || !name.test(said.replace(/[\s\d()>›→]+$/u, ''))) continue;
    const to = URL.parse(url, at);
    if (to?.protocol === 'https:' && isOneSite(to.hostname, host)) return to.href;
  }
  return null;
};
/** The page of orders, by the link that every shop has for it. */
export const ordersLink = (lines: readonly PageLine[], at: string): string | null =>
  firstLink(lines, ORDERS, at);
/** The page of the account, where a shop without that link has it. */
export const accountLink = (lines: readonly PageLine[], at: string): string | null =>
  firstLink(lines, ACCOUNT, at);

const NUMBER =
  /\border\s*(?:number|no|nr|id|code)?\s*[:#.]*\s*#?\s*((?=[A-Z-]*\d)[A-Z0-9][A-Z0-9-]{3,39})\b/giu;
const DAY_OR_YEAR = /^(?:(?:19|20)\d\d|\d{4}-\d\d?-\d\d?|\d\d?-\d\d?-\d{2,4})$/;
export const numbersIn = (text: string): Set<string> =>
  new Set(
    [...text.matchAll(NUMBER)].flatMap(([, code = '']) =>
      (code.match(/\d/g)?.length ?? 0) >= 3 && !DAY_OR_YEAR.test(code) ? [code] : [],
    ),
  );
const EMPTY =
  /\b(?:no orders|(?:have not|haven['’]t) (?:placed|made) (?:any|an) orders?|no (?:recent )?purchases)\b/i;
/** The order stands there, and nothing was paid for it, or not for long. */
const NOT_PAID =
  /\b(?:cancell?ed|cancellation|refused|declined|refunded|unpaid|not paid|(?:awaiting|pending) payment|payment (?:failed|pending|due|required|declined))\b/i;

// A matching line item or subtotal is not the price the shop charged.
export function matchesTotal(text: string, bought: Pick<Purchase, 'total' | 'currency' | 'shop'>): boolean {
  if (NOT_PAID.test(text)) return false;
  const totals = [
    ...text.matchAll(
      /^[ \t]*(?:\d{4}-\d{2}-\d{2}[ \t]+)?(?:(?:order|grand|final) total|total(?: paid)?|amount paid)\b[ \t]*:?[ \t]*(?:\r?\n[ \t]*)?([^\r\n]*)/gim,
    ),
  ];
  const total = totals[0]?.[1]?.trim();
  if (totals.length !== 1 || !total) return false;
  const amount = moneyOf(total, signsOf([text], bought.shop));
  return amount?.minor === bought.total && amount.currency === bought.currency;
}

const MONTHS = [
  ...['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october'],
  ...['november', 'december'],
];
/** One day in every usual spelling. */
function spelled(name: string): RegExp {
  const [y = 0, m = 1, d = 1] = name.split('-').map(Number);
  const month = MONTHS[m - 1] ?? '';
  const said = `(?:${month}|${month.slice(0, 3)}${m === 9 ? 't?' : ''}\\.?)`;
  const [day, mon] = [`0?${d}`, `0?${m}`];
  const year = `(?:${y}|${String(y).slice(2)})`;
  // Without a year it is this one, and with another year it is another day.
  const end = `(?!\\d)(?:,? ${y}\\b|(?!,? \\d{4}\\b))`;
  const all = [
    `\\b${said} ${day}(?:st|nd|rd|th)?${end}`,
    `\\b${day}(?:st|nd|rd|th)?\\.? ${said}${end}`,
    `\\b${name}`,
    ...['/', '\\.', '-'].flatMap((s) => [
      `\\b${mon}${s}${day}${s}${year}\\b`,
      `\\b${day}${s}${mon}${s}${year}\\b`,
    ]),
  ];
  return new RegExp(all.join('|'), 'i');
}

const textOf = (lines: readonly PageLine[]): string => lines.map((l) => l.said).join('\n');
const hasSum = (lines: readonly PageLine[]): boolean => sumsIn(textOf(lines)).length > 0;
/** The parts of a page that speak of one order each: what stands together below one line, as large as it can be. */
function partsOf(lines: readonly PageLine[]): PageLine[][] {
  const { size } = numbersIn(textOf(lines));
  if (size <= 1) return size === 0 ? [] : [[...lines]];
  const top = Math.min(...lines.map((l) => l.depth));
  const below: PageLine[][] = [];
  for (const line of lines) {
    if (line.depth === top || below.length === 0) below.push([line]);
    else below.at(-1)?.push(line);
  }
  const [only, ...more] = below;
  // One line that holds everything says nothing by itself.
  if (only !== undefined && more.length === 0) return only.length === 1 ? [] : partsOf(only.slice(1));
  const named = below.filter((part) => numbersIn(textOf(part)).size > 0);
  return named.every(hasSum) ? named.flatMap(partsOf) : inARow(below);
}
/**
 * Many a shop writes one order after the other with nothing around each. The number stands before the rest of its order or
 * behind it, whichever gives a sum to every one. Where both do, both are given, and then two orders can fit.
 */
function inARow(below: readonly PageLine[][]): PageLine[][] {
  const at = below.flatMap((part, i) => (numbersIn(textOf(part)).size > 0 ? [i] : []));
  if (at.some((i) => numbersIn(textOf(below[i] ?? [])).size > 1)) return [];
  const before = at.map((i, n) => below.slice((at[n - 1] ?? -1) + 1, i + 1).flat());
  const behind = at.map((i, n) => below.slice(i, at[n + 1]).flat());
  return [before, behind].filter((parts) => parts.every(hasSum)).flat();
}

/**
 * Looks for this purchase among the orders. It counts only with a number that no other purchase has, this very sum, and
 * the day of the purchase. `others`: numbers of other purchases. `hasTwin`: another one of the same sum was made there in
 * those days, so a sum and a day name none of them.
 */
export function orderAmong(
  lines: readonly PageLine[],
  bought: Pick<Purchase, 'total' | 'currency' | 'shop' | 'ref' | 'createdAt'>,
  o: { zone: string; others: ReadonlySet<string>; hasTwin: boolean; isCut: boolean },
): OnOrders {
  const whole = textOf(lines);
  const signs = signsOf([whole], bought.shop);
  const isItsSum = (text: string): boolean =>
    sumsIn(text).some((s) => {
      const m = moneyOf(s, signs);
      return m?.minor === bought.total && m.currency === bought.currency;
    });
  if (o.isCut) return { state: 'unclear' };
  const day = spelled(dayOf(bought.createdAt, o.zone).name);
  const parts = partsOf(lines).map((part) => {
    const text = textOf(part);
    const refs = numbersIn(text);
    return { text, ref: refs.size === 1 ? [...refs][0] : undefined, isSum: isItsSum(text) };
  });
  const its = parts.filter((p) => p.isSum && p.ref !== undefined && !o.others.has(p.ref));
  const fits = its.filter(
    ({ text, ref }) =>
      matchesTotal(text, bought) && (bought.ref === null ? !o.hasTwin && day.test(text) : ref === bought.ref),
  );
  const [one, ...more] = fits;
  if (one?.ref !== undefined && more.length === 0) return { state: 'order', ref: one.ref };
  // A sum that stands in no part, or in a new order of another day, could still be it.
  const rest = parts.reduce((text, p) => text.replace(p.text, ''), whole);
  const isList = parts.length > 0 || EMPTY.test(whole);
  return { state: !isList || its.length > 0 || isItsSum(rest) ? 'unclear' : 'absent' };
}
