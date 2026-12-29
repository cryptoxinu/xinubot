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

const UNIT = `(?:mg|mcg|µg|g|ml|iu|units?|tablets?|pills?|drops?|k|m|thousand|million|percent|usd|eur|gbp|chf|jpy|dollars?|euros?|pounds?|francs?|yen)(?![\\p{L}\\p{N}])|[%$€£¥]`;
const NUMBER = `\\d+(?:[.,]\\d+)*`;
const AMOUNT = new RegExp(
  `(?<![\\p{L}\\p{N}])(?:(?:[$€£¥]|usd|eur|gbp|chf|jpy)\\s?${NUMBER}(?:\\s?(?:${UNIT}))?|${NUMBER}\\s?(?:${UNIT}))`,
  'giu',
);
const HOW_OFTEN =
  /(?<!\p{L})(?:once|twice|daily|weekly|(?:a|per|each|every|in the|at) (?:day|week|month|morning|evening|night)|now|instead|only)(?!\p{L})/giu;
/** Whether a value says how often or at what time of day: two of these in one breath are no change of each other. */
export const isTimed = (value: string): boolean => value.replace(ONLY_NOW, ' ').search(HOW_OFTEN) >= 0;
const COUNTED = `(?:once|twice|thrice|(?:\\d+|one|two|three|four|five|six)\\s?(?:x|times?))`;
const WEEKDAYS = `(?:mon|tues|wednes|thurs|fri|satur|sun)day`;
const EACH = `(?:a|per|each|every)\\s+(?:(?:other|second|third|\\d+|two|three|four|six|eight|twelve)\\s+)?(?:hour|day|night|week|month|morning|afternoon|evening|${WEEKDAYS})s?`;
const WHEN = new RegExp(
  `(?<!\\p{L})(?:(?:${COUNTED}\\s+)?(?:daily|nightly|weekly|monthly|hourly|${EACH})|${COUNTED}` +
    `|(?:in the|at|around)\\s+(?:morning|noon|midday|lunchtime|afternoon|evening|night|bedtime)s?|mornings|evenings|nights` +
    `|(?:before|after|with|at)\\s+(?:my\\s+|every\\s+|each\\s+)?(?:breakfast|lunch|dinner|supper|meals?|food|bed)|as needed)(?!\\p{L})`,
  'giu',
);
/** How often and at what time of day something is taken, word for word: "three times a day", "with breakfast". */
export const whenIn = (value: string): string[] => value.match(WHEN) ?? [];
export const withoutWhen = (value: string): string => value.replace(WHEN, ' ');
/** The same said in one way: "daily", "once a day" and "every day". */
export const oftenIn = (value: string): string =>
  whenIn(value)
    .map((w) =>
      w
        .toLowerCase()
        .replace(/\s+/g, ' ')
        .replace('daily', 'every day')
        .replace('nightly', 'every night')
        .replace('weekly', 'every week')
        .replace('monthly', 'every month')
        .replace(/(?<!\p{L})(?:a|per|each) /gu, 'every ')
        .replace(/^once (?=every )/, '')
        .replace(/^(?:2|two) ?(?:x|times)(?!\p{L})/u, 'twice'),
    )
    .join(' ');
const TIMES_OF_DAY = {
  morning: /(?<!\p{L})(?:mornings?|breakfast)(?!\p{L})/iu,
  noon: /(?<!\p{L})(?:noon|midday|lunch|lunchtime)(?!\p{L})/iu,
  afternoon: /(?<!\p{L})afternoons?(?!\p{L})/iu,
  evening: /(?<!\p{L})(?:evenings?|dinner|supper)(?!\p{L})/iu,
  night: /(?<!\p{L})(?:nights?|nightly|bedtime|bed)(?!\p{L})/iu,
};
/** The times of day in a value: what is taken in the evening is no change of what is taken in the morning. */
export const dayTimeIn = (value: string): string =>
  Object.entries(TIMES_OF_DAY)
    .flatMap(([time, words]) => (words.test(value) ? [time] : []))
    .join(' ');
/** Whether two doses are for two times of day, so that both hold. */
export const areApart = (a: string, b: string): boolean =>
  dayTimeIn(a) !== '' && dayTimeIn(b) !== '' && dayTimeIn(a) !== dayTimeIn(b);
const ONLY_NOW = /(?<!\p{L})(?:now|instead|only)(?!\p{L})/giu;
/** The amounts of money and medicine in a value: "5 mg", "€300", "EUR 300". */
export const amountsIn = (value: string): string[] => value.match(AMOUNT) ?? [];
/** The same with the places at which they stand. */
export const amountsAt = (value: string): { text: string; start: number; end: number }[] =>
  [...value.matchAll(AMOUNT)].map((m) => ({ text: m[0], start: m.index, end: m.index + m[0].length }));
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
  if (/\p{L}{3}/u.test(besideAmounts(withoutWhen(now)))) return null;
  const often = now.replace(ONLY_NOW, ' ').replace(/\s+/g, ' ').trim();
  if (whenIn(often).length === 0 && often.search(HOW_OFTEN) < 0) return old.replace(was, () => is);
  return withoutWhen(old)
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
