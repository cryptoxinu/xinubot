import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

/** The kinds of sensitive things of R-025, as `sharing.yaml` names them. */
export const SENSITIVE_KINDS = ['health', 'money', 'identity', 'address', 'other_people'] as const;
export type SensitiveKind = (typeof SENSITIVE_KINDS)[number];

export interface Predicate {
  slug: string;
  /** Every word by which it is asked for. */
  words: string[];
  /** Words under which it is written down and that mean the very same. */
  same: string[];
  /** Words that name one thing of this kind each. */
  one: string[];
  /** Whole words of a question that ask for something of this kind without naming it. */
  meant: ReadonlySet<string>;
  many: boolean;
  /** Of kinds with many: what the second part names has one value at a time. */
  each: boolean;
  sensitive: SensitiveKind | null;
  everywhere: boolean;
}

interface Written extends Partial<Pick<Predicate, 'one' | 'many' | 'each' | 'sensitive' | 'everywhere'>> {
  slug: string;
  synonyms: string[];
  written?: string[];
  related?: string[];
  meant?: string;
}
export const PREDICATES: readonly Predicate[] = (
  parse(readFileSync(join(import.meta.dirname, 'predicates.yaml'), 'utf8')) as Written[]
).map(
  ({
    slug,
    synonyms,
    written = [],
    related = [],
    one = [],
    meant = '',
    many = false,
    each = false,
    sensitive = null,
    everywhere = false,
  }) => ({
    ...{ slug, same: [...synonyms, ...written], one, words: [...synonyms, ...one, ...related] },
    ...{ meant: new Set(meant.split(/\s+/).filter((w) => w !== '')), many, each, sensitive, everywhere },
  }),
);
const BY_SLUG = new Map(PREDICATES.map((p) => [p.slug, p]));

/** The predicate of a key: `allergic_to/peanuts` is `allergic_to` with a qualifier. */
export const predicateOf = (key: string): Predicate | undefined => BY_SLUG.get(key.split('/')[0] ?? '');
/**
 * Before a second part that only tells one value from another. It is a digest: a value has no place in a key, where it
 * would outlive the row. It says nothing, and stays when the value changes.
 */
const VALUE = '~';
const digest = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 16);
export const valueKey = (text: string): string => `${VALUE}${digest(slug(text))}`;
/** A key without a part that is only a digest. */
export const shownKey = (key: string): string => key.replace(new RegExp(`[/_]${VALUE}.*`), '');
/** What the second part of a key says. */
export const secondOf = (key: string): string => shownKey(key).split('/')[1] ?? '';
/**
 * Whether two keys name the very same thing: `doctor/dentist` is not `doctor/therapist`, and of a kind with many values two
 * that say nothing more are one only when they are the same to the letter.
 */
export const isOneKey = (a: string, b: string): boolean =>
  a.toLowerCase() === b.toLowerCase() ||
  (shownKey(a).toLowerCase() === shownKey(b).toLowerCase() &&
    (secondOf(a) !== '' || predicateOf(a)?.many !== true));
/** Whether the same value under both can be one thing said twice: one name can be that of the dentist and of the therapist. */
export const mayBeOne = (a: string, b: string): boolean =>
  isOneKey(a, b) || predicateOf(a)?.many === true || [a, b].some((x) => secondOf(x) === '');
/** A key for a thing that stands beside one of the same key. */
export const besideKey = (key: string, value: string): string =>
  `${shownKey(key)}${secondOf(key) === '' ? '/' : '_'}${valueKey(`${key} ${value}`)}`;
/** The words of a predicate as people write them. */
export const spoken = (key: string): string => shownKey(key).replaceAll('_', ' ').replaceAll('/', ' ');
/** A pending statement of a dose, distinct from a statement that the medicine is over. */
export const SAID_DOSE = '/medication/dose';
/** The key of a risk that the owner knows begins so (`risks.ts`). */
export const RISK_KEY = 'way/risk:';
/** The same where the owner reads it. What such a key says besides stands in the value, in whole words. */
export const spokenToOwner = (key: string): string => (key.startsWith(RISK_KEY) ? 'known risk' : spoken(key));

/**
 * A predicate as it is kept: lower case, words joined, one qualifier at most. Two things that can both be so must never
 * get the same key, as the second would then replace the first: of a kind with many values each has its own.
 */
export function predicateKey(given: string, value: string): string {
  const [head = '', ...rest] = given.split('/').map(slug);
  const among = (words: readonly string[]): boolean => words.some((w) => slug(w) === head);
  const one = PREDICATES.find((p) => among(p.one));
  const known = one ?? BY_SLUG.get(head) ?? PREDICATES.find((p) => among(p.same));
  const said = [...(one === undefined ? [] : [head]), ...rest].join('_');
  const key = known?.slug ?? short(head);
  // An amount changes, and what it is the amount of tells one from another.
  const thing = known?.many === true ? nameOf(value) : value;
  const inValue = said !== '' && one === undefined && `_${slug(value)}_`.includes(`_${said}_`);
  const qualifier =
    said === '' ? (known?.many === true ? valueKey(thing) : '') : inValue ? valueKey(said) : said;
  return qualifier === '' ? key : `${key}/${short(qualifier)}`;
}

const MEASURE = 'mg|mcg|µg|g|ml|iu|units?|tablets?|pills?|drops?';
const UNIT = `(?:${MEASURE}|k|m|thousand|million|percent|usd|eur|gbp|chf|jpy|dollars?|euros?|pounds?|francs?|yen)(?![\\p{L}\\p{N}])|[%$€£¥]`;
const COUNT_WORD = 'one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|half|quarter';
// Read fractions before integers. Otherwise the denominator of "1/2 tablet" can stand alone as a dose.
const FRACTION = String.raw`(?:\d+\s*[/⁄]\s*\d+|[¼½¾⅐-⅞])`;
const NUMBER = String.raw`(?:(?:\d+\s*)?${FRACTION}|\d+(?:[.,]\d+)*|[.,]\d+|(?:half|quarter)(?: of)? an?|(?:${COUNT_WORD}))`;
const AMOUNT = new RegExp(
  `(?<![\\p{L}\\p{N}])(?:(?:[$€£¥]|usd|eur|gbp|chf|jpy)\\s?${NUMBER}(?:\\s?(?:${UNIT}))?|${NUMBER}\\s?(?:${UNIT}))`,
  'giu',
);
const HOW_OFTEN =
  /(?<!\p{L})(?:once|twice|daily|weekly|(?:a|per|each|every|in the|at) (?:day|week|month|morning|evening|night)|now|instead|only)(?!\p{L})/giu;
/** Whether a value says how often or at what time of day: two of these in one breath are no change of each other. */
export const isTimed = (value: string): boolean => value.replace(ONLY_NOW, ' ').search(HOW_OFTEN) >= 0;
const ONLY_NOW = /(?<!\p{L})(?:now|instead|only)(?!\p{L})/giu;
/** The amounts of money and medicine in a value: "5 mg", "€300", "EUR 300". */
export const amountsIn = (value: string): string[] => value.match(AMOUNT) ?? [];
const MEASURED = new RegExp(`^${NUMBER}\\s?(?:${MEASURE})$`, 'iu');
/** One measured quantity and the name of what it measures, without a price or second amount. */
export function hasMeasuredName(value: string): boolean {
  const [amount, other] = amountsIn(value);
  return amount !== undefined && other === undefined && MEASURED.test(amount) && nameOf(value) !== value;
}
export const besideAmounts = (value: string): string =>
  value
    .replace(AMOUNT, ' ')
    .replace(HOW_OFTEN, ' ')
    .replace(/(?<!\p{L})(?:of|the|a|an)(?!\p{L})/giu, ' ')
    .replace(/[\s,;.]+/g, ' ')
    .trim();
/** What a value is the amount of: "5 mg Quokkaril daily" is about Quokkaril. All of it when that says nothing. */
export function nameOf(value: string): string {
  const left = amountsIn(value).length === 0 ? '' : besideAmounts(value);
  return /\p{L}{3}/u.test(left) ? left : value;
}
/**
 * A new amount alone, in the place of the one that a value has: the rest of it stays, but not how often, where the new one
 * says that itself. Null when the two do not fit.
 */
export function withAmount(old: string, now: string): string | null {
  const [was, ...others] = amountsIn(old);
  const [is, ...more] = amountsIn(now);
  if (was === undefined || is === undefined || others.length + more.length > 0) return null;
  if (/\p{L}{3}/u.test(besideAmounts(now))) return null;
  const often = now.replace(ONLY_NOW, ' ').replace(/\s+/g, ' ').trim();
  if (often.search(HOW_OFTEN) < 0) return old.replace(was, () => is);
  return old
    .replace(HOW_OFTEN, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(was, () => often);
}
export const slug = (text: string): string =>
  text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '_')
    .replace(/^_+|_+$/g, '');
const LONGEST = 60;
/** Two long texts with the same beginning stay two. */
export const short = (key: string): string =>
  key.length <= LONGEST ? key : `${key.slice(0, LONGEST - 17)}_${digest(key)}`;
