import { currenciesOf } from '../capture/numbers.ts';
import { FORWARDED, sentencesOf } from '../memory/pass/own-words.ts';
import EN from './words/en.json' with { type: 'json' };
import { daysIn, oneDay } from './days.ts';
import type { Amount } from './types.ts';

// What code reads in a mail: whole words of reviewed lists, amounts, days and numbers. Where that does not settle it there is
// no find: no rule here is made for one sentence.

const escaped = (s: string): string =>
  s
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replaceAll("'", "['’]")
    .replaceAll(' ', '\\s+');
const listed = (all: readonly string[]): RegExp =>
  new RegExp(
    `(?<![\\p{L}\\p{N}])(?:${[...all]
      .sort((a, b) => b.length - a.length)
      .map(escaped)
      .join('|')})(?![\\p{L}\\p{N}])`,
    'iu',
  );
const LISTS = Object.fromEntries(
  Object.entries(EN)
    .filter(([name]) => name !== 'common')
    .map(([name, all]) => [name, listed(all)]),
) as Readonly<Record<Exclude<keyof typeof EN, 'common'>, RegExp>>;
export const says = (list: keyof typeof LISTS, text: string): boolean => LISTS[list].test(text);

const escapedAll = (list: keyof typeof LISTS): RegExp => new RegExp(LISTS[list].source, 'giu');
/** So close behind a day a second one is a choice between them. */
const A_CHOICE = 6;
/**
 * The day that a sentence names for one of these words: the first one behind it, or the only one that stands there. Null
 * where it gives a choice of two.
 */
export function dayBeside(
  line: string,
  lists: readonly (keyof typeof LISTS)[],
  today: string,
): string | null {
  const all = daysIn(line, today);
  const ends = lists.flatMap((l) => [...line.matchAll(escapedAll(l))].map((m) => m.index + m[0].length));
  const [nearest] = ends
    .flatMap((end) => {
      const n = all.findIndex((d) => d.from >= end);
      return n === -1 ? [] : [{ n, far: (all[n]?.from ?? 0) - end }];
    })
    .sort((a, b) => a.far - b.far);
  if (nearest === undefined) return oneDay(line, today);
  const [day, next] = all.slice(nearest.n);
  if (day === undefined) return null;
  return next !== undefined && next.day !== day.day && next.from - day.to <= A_CHOICE ? null : day.day;
}

const COMMON: ReadonlySet<string> = new Set(EN.common);
const LEAST_WORDS = 8;
/**
 * Whether the word lists may be asked about a text (rule 71): with eight words or more, a fifth of them have to be among
 * the most common of English. Names, numbers and addresses do not count. Of fewer words nobody can tell, except where most
 * of their letters are of another script.
 */
export function isEnglish(text: string): boolean {
  const bare = text.replace(/\S*[@/]\S*/g, ' ');
  const letters = bare.match(/\p{L}/gu)?.length ?? 0;
  if ((bare.match(/\p{Script=Latin}/gu)?.length ?? 0) * 2 < letters) return false;
  const words = (bare.match(/[\p{L}'’]+/gu) ?? []).filter((w) => !/^\p{Lu}/u.test(w));
  if (words.length < LEAST_WORDS) return true;
  const known = words.filter((w) => COMMON.has(w.toLowerCase().replaceAll('’', "'"))).length;
  return known * 5 >= words.length;
}

/** What somebody wrote in a mail themselves: nothing that was quoted or passed on, and no signature below two dashes. */
export function ownPart(text: string): string {
  const at = [text.search(FORWARDED), text.search(/^-- ?$/m)].filter((n) => n >= 0);
  return at.length === 0 ? text : text.slice(0, Math.min(...at));
}
export const MOST_QUOTE = 200;
/** The sentences of a text, each on one line. One that is longer than a card shows is none that code reads. */
export const linesOf = (text: string): string[] =>
  text
    .split(/\r?\n/)
    .flatMap((line) => sentencesOf(line).map((s) => s.text.replace(/\s+/g, ' ').trim()))
    .filter((s) => s !== '');

const SIGN = '[€£$¥]|zł';
const FIGURE = "\\d{1,3}(?:[.,'’ ]\\d{3})+(?:[.,]\\d{2})?|\\d+(?:[.,]\\d{2})?";
const MONEY = new RegExp(
  `(?<![\\p{L}\\d.,])(?:(?<s1>${SIGN}|[A-Z]{3}) ?(?<n1>${FIGURE})|(?<n2>${FIGURE}) ?(?<s2>${SIGN}|[A-Z]{3}|euros?|dollars?|pounds?))(?![\\p{L}\\d]|[.,]\\d)`,
  'gu',
);
function minorOf(figure: string): number | null {
  const cents = /[.,](\d{2})$/.exec(figure);
  const whole = (cents === null ? figure : figure.slice(0, -3)).replace(/\D/g, '');
  const minor = Number(whole) * 100 + Number(cents?.[1] ?? 0);
  return Number.isSafeInteger(minor) && minor > 0 ? minor : null;
}
/** Every amount with its currency beside it. A dollar is called by its sign: whose it is stands nowhere. */
export function amountsIn(text: string): Amount[] {
  return [...text.matchAll(MONEY)].flatMap((m) => {
    const g = m.groups ?? {};
    const sign = (g['s1'] ?? g['s2'] ?? '').trim();
    const [currency] = currenciesOf(sign.toLowerCase());
    const minor = minorOf(g['n1'] ?? g['n2'] ?? '');
    return currency === undefined || minor === null
      ? []
      : [{ minor, currency, text: m[0].replace(/\s+/g, ' ') }];
  });
}
/** The one amount that is said there, however often. */
export function oneAmount(text: string): Amount | null {
  const all = amountsIn(text);
  const [one] = all;
  return one !== undefined && all.every((x) => x.minor === one.minor && x.currency === one.currency)
    ? one
    : null;
}

const REFERENCE = new RegExp(
  `(?<!\\p{L})(?:invoice|bill|reference|ref|order)(?:\\s?(?:no|nr|number|num|id|n[º°]))?[.:#\\s]{1,4}(?<ref>(?=[A-Z0-9/-]*\\d)[A-Z0-9][A-Z0-9/-]{3,29})(?![\\p{L}\\d])`,
  'iu',
);
/**
 * The number by which a sender names this very thing: with a digit in it, and no day. That of an account or of a customer
 * names the owner, and stands on every bill of theirs.
 */
export function referenceIn(text: string, today: string): string | null {
  const ref = REFERENCE.exec(text)?.groups?.['ref'];
  return ref === undefined || daysIn(ref, today).length > 0 ? null : ref.toUpperCase();
}
export const holdsReference = (text: string, reference: string): boolean =>
  new RegExp(`(?<![A-Z0-9])${escaped(reference)}(?![A-Z0-9])`, 'i').test(text);

const TRACKING =
  /(?<!\p{L})(?:tracking|shipment|consignment|parcel)(?:\s?(?:no|nr|number|id|code))?[.:#\s]{1,4}(?<ref>(?=[A-Z0-9-]*\d)[A-Z0-9][A-Z0-9-]{6,34})(?![\p{L}\d])/iu;
/** What a sender calls the number of a parcel, whatever its form. */
export const trackingIn = (text: string): string | undefined =>
  TRACKING.exec(text)?.groups?.['ref']?.toUpperCase();

/** Numbers of parcels in the two forms that nothing else has, whose check digit holds. */
export function parcelsIn(text: string): string[] {
  const ups = [...text.matchAll(/(?<![A-Z0-9])1Z[A-Z0-9]{16}(?![A-Z0-9])/g)].map((m) => m[0]);
  const post = [...text.matchAll(/(?<![A-Z0-9])[A-Z]{2} ?\d{3} ?\d{3} ?\d{3} ?[A-Z]{2}(?![A-Z0-9])/g)].map(
    (m) => m[0].replaceAll(' ', ''),
  );
  return [...new Set([...ups.filter(isUps), ...post.filter(isPost)])];
}
function isUps(n: string): boolean {
  const digits = [...n.slice(2, 17)].map((c) => (/\d/.test(c) ? Number(c) : (c.charCodeAt(0) - 63) % 10));
  const sum = digits.reduce((a, d, i) => a + (i % 2 === 0 ? d : d * 2), 0);
  return String((10 - (sum % 10)) % 10) === n.at(-1);
}
function isPost(n: string): boolean {
  const weights = [8, 6, 4, 2, 3, 5, 9, 7];
  const sum = weights.reduce((a, w, i) => a + w * Number(n[i + 2]), 0);
  const rest = 11 - (sum % 11);
  return String(rest === 10 ? 0 : rest === 11 ? 5 : rest) === n[10];
}

/** A sentence that asks, by its sign and with a word in it. An address with a question mark in it is none. */
export const isQuestion = (sentence: string): boolean => {
  const bare = sentence.replace(/https?:\S+/g, '');
  return /\p{L}/u.test(bare) && /\?\s*["”')\]]*$/u.test(bare);
};
export const LINKS = /(?:https?:\/\/|www\.)\S+/gi;
export const wordsIn = (text: string): number => text.match(/[\p{L}'’]+/gu)?.length ?? 0;

/** Words that have another meaning than they seem to: "due to the weather", "payable on receipt". */
const OTHER_MEANING =
  /(?<!\p{L})(?:due (?:to(?! (?:us|pay|be)(?!\p{L}))|diligence)|(?:up)?on receipt|bill of rights|billing address|no bill)(?!\p{L})/giu;
/** What a text says to everybody who gets it, without what it says to those for whom it is over: "if you have paid already". */
export const withoutAsides = (text: string): string =>
  text
    .split(/\r?\n/)
    .map((line) =>
      sentencesOf(line)
        .filter((s) => !says('aside', s.text))
        .map((s) => s.text)
        .join(' '),
    )
    .join('\n')
    .replace(OTHER_MEANING, ' ');
