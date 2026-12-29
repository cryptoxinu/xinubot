import type { Json } from '@xinu/proto';
import { type Values, isEmpty, textOf } from './types.ts';
import { folded } from './values.ts';

const DAY_MS = 86_400_000;
/** An order and its invoice lie no further apart. What comes each week is bought each week. */
const NEAR_DAYS = 5;
/** So long after it a reminder may still name the number of an invoice. A shop that counts anew each year begins again. */
const NUMBER_DAYS = 180;
/** So many equal amounts in one shop within days are a habit, like a coffee, and no invoice that came again. */
const HABIT = 4;

/** What says of a company that it is one, and nothing of which. */
const FORMS = new Set(
  'inc incorporated ltd limited llc llp plc corp corporation co company gmbh ag se sa sarl srl spa bv nv oy ab as'.split(
    ' ',
  ),
);
/** What stands before a number to say that it is one. */
const NUMBER_WORDS = /(?<!\p{L})(?:no|nr|number|invoice|order|receipt|reference|ref)(?!\p{L})/gu;
const PAPER = '(?:invoice|receipt|bill|confirmation|statement|total|amount)';
/** What a shop writes of an invoice that takes the place of an earlier one. */
const CORRECTS = [
  `\\b(?:corrected|revised|amended|replacement) (?:order )?${PAPER}\\b`,
  `\\b(?:replaces|supersedes|corrects)\\b[^.!?\\n]{0,60}\\b(?:${PAPER}|earlier|previous)\\b`,
  `\\b${PAPER}\\b[^.!?\\n]{0,40}\\b(?:was|is|has been) (?:corrected|revised|amended|replaced|superseded)\\b`,
]
  // `If an invoice was replaced` says nothing of this one.
  .map((form) => new RegExp(`(?<!\\bif\\b[^.!?\\n]{0,60})${form}`, 'i'));
/** Whether a mail or a page says that it corrects or replaces what the shop sent before. */
export const correctsEarlier = (text: string): boolean => CORRECTS.some((form) => form.test(text));

/** `same`: the shop itself says so by its number and its total. `perhaps`: only one of the two is alike. */
export type Likeness = 'same' | 'perhaps' | null;

interface Purchase {
  shop: string;
  number: string;
  day: number | null;
  total: { minor: number; currency: string } | null;
}
const shopOf = (v: Json | undefined): string => {
  const words = folded(textOf(v))
    .replace(/^(?:https?:\/\/)?www\./, '')
    .replace(/\.(?:com|net|org|shop|store|io|eu|de|uk|ie|us|ca|au)(?![\p{L}\p{N}])/gu, ' ')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  const own = words.filter((w) => !FORMS.has(w));
  return (own.length === 0 ? words : own).join(' ');
};
const numberOf = (v: Json | undefined): string =>
  folded(textOf(v))
    .replaceAll(NUMBER_WORDS, ' ')
    .replaceAll(/[^\p{L}\p{N}]+/gu, '');
function purchaseOf(data: Values): Purchase {
  const day = Date.parse(`${textOf(data['date'])}T00:00:00Z`);
  const total = data['total'];
  return {
    ...{ shop: shopOf(data['shop']), number: numberOf(data['number']) },
    day: Number.isNaN(day) ? null : day / DAY_MS,
    total: isEmpty(total) ? null : (total as Purchase['total']),
  };
}

/** The name under which a purchase with this number is found, or null when it has none. */
export function numberKey(data: Values): string | null {
  const { shop, number } = purchaseOf(data);
  return shop === '' || number === '' ? null : `${shop}\n${number}`;
}

const isSameTotal = (a: Purchase, b: Purchase): boolean =>
  a.total !== null &&
  b.total !== null &&
  a.total.minor === b.total.minor &&
  a.total.currency === b.total.currency;

function compared(a: Purchase, b: Purchase, near: number): Likeness {
  if (a.shop === '' || b.shop === '') return null;
  // Money that comes back names the invoice that it is for, and is no second copy of it.
  if (a.total !== null && b.total !== null && a.total.minor < 0 !== b.total.minor < 0) return null;
  const apart = a.day === null || b.day === null ? 0 : Math.abs(a.day - b.day);
  const isSame = isSameTotal(a, b);
  // Parts of one order are charged one by one, a deposit comes before its balance, and a till counts anew each morning.
  if (a.shop === b.shop && a.number !== '' && a.number === b.number && apart <= NUMBER_DAYS)
    return isSame || a.total === null || b.total === null ? 'same' : 'perhaps';
  const isAkin = a.shop === b.shop || a.shop.startsWith(`${b.shop} `) || b.shop.startsWith(`${a.shop} `);
  return isAkin && isSame && a.total?.minor !== 0 && apart <= near ? 'perhaps' : null;
}
export const likenessOf = (a: Values, b: Values): Likeness =>
  compared(purchaseOf(a), purchaseOf(b), NEAR_DAYS);

interface Row {
  id: string;
  data: Values;
}
/** By its id, each row that may be the same purchase as others, with the ids of those. All of them stay as they are. */
export function doublesIn(rows: readonly Row[]): Map<string, string[]> {
  const all = rows.map(({ id, data }) => ({ id, is: purchaseOf(data) }));
  const found = new Map<string, Set<string>>();
  const pair = (a: string, b: string): void => {
    found.set(a, (found.get(a) ?? new Set()).add(b));
    found.set(b, (found.get(b) ?? new Set()).add(a));
  };
  const among = (group: readonly (typeof all)[number][], near: number): [string, string][] =>
    group.flatMap((a, i) =>
      group
        .slice(i + 1)
        .flatMap((b): [string, string][] => (compared(a.is, b.is, near) === null ? [] : [[a.id, b.id]])),
    );
  const byTotal = Map.groupBy(all, ({ is }) =>
    is.total === null ? '' : `${is.total.currency} ${is.total.minor} ${is.shop.split(' ', 1)[0] ?? ''}`,
  );
  byTotal.delete('');
  for (const group of byTotal.values()) {
    const pairs = among(group, NEAR_DAYS);
    const isHabit = new Set(pairs.flat()).size >= HABIT;
    for (const [a, b] of isHabit ? among(group, 0) : pairs) pair(a, b);
  }
  const byNumber = Map.groupBy(all, ({ is }) => (is.number === '' ? '' : `${is.shop}\n${is.number}`));
  byNumber.delete('');
  for (const group of byNumber.values()) for (const [a, b] of among(group, NEAR_DAYS)) pair(a, b);
  return new Map([...found].map(([id, others]) => [id, [...others]]));
}

/** Of rows that may be there twice, those that would go if each of them is: all but the first of those that belong together. */
export function extrasIn<T extends Row>(rows: readonly T[]): T[] {
  const doubles = doublesIn(rows);
  const seen = new Set<string>();
  return rows.filter(({ id }) => {
    if (!doubles.has(id)) return false;
    if (seen.has(id)) return true;
    const waits = [id];
    for (let next = waits.pop(); next !== undefined; next = waits.pop()) {
      seen.add(next);
      waits.push(...(doubles.get(next) ?? []).filter((x) => !seen.has(x)));
    }
    return false;
  });
}

/** The newest that was known of a row before, and what comes now: which of the two is the later word of the shop. */
export interface Word {
  data: Values;
  /** When its mail was sent, if it is from one. */
  sentAt: number | null;
}
/**
 * What a second source of one purchase changes in its row. The later word of the shop counts, whichever is read first: a
 * mailbox gives the newest mail first. The day stays that of the first one, so that a reminder moves nothing into another
 * month, and the name of the shop and the number stay as they are written there.
 */
export function broughtUpToDate(was: Word, next: Word): Values {
  const day = (v: Word): string => textOf(v.data['date']);
  const isOlder =
    was.sentAt !== null && next.sentAt !== null
      ? next.sentAt < was.sentAt
      : day(next) !== '' && day(was) !== '' && day(next) < day(was);
  const out: Values = {};
  for (const [field, v] of Object.entries(next.data)) {
    const isName = field === 'shop' || field === 'number';
    if (isEmpty(v) || (isName && !isEmpty(was.data[field]))) continue;
    const isFirst = field === 'date' && day(next) !== '' && day(next) < day(was);
    if (isFirst || isEmpty(was.data[field]) || (!isOlder && field !== 'date')) out[field] = v;
  }
  return out;
}
