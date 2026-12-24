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
  many: boolean;
  sensitive: SensitiveKind | null;
  everywhere: boolean;
}

interface Written extends Partial<Pick<Predicate, 'one' | 'many' | 'sensitive' | 'everywhere'>> {
  slug: string;
  synonyms: string[];
  written?: string[];
  related?: string[];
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
    many = false,
    sensitive = null,
    everywhere = false,
  }) => ({
    ...{ slug, same: [...synonyms, ...written], one, words: [...synonyms, ...one, ...related] },
    ...{ many, sensitive, everywhere },
  }),
);
const BY_SLUG = new Map(PREDICATES.map((p) => [p.slug, p]));

/** The predicate of a key: `allergic_to/peanuts` is `allergic_to` with a qualifier. */
export const predicateOf = (key: string): Predicate | undefined => BY_SLUG.get(key.split('/')[0] ?? '');
/** Before a second part that only tells one value from another: it says nothing, and stays when the value changes. */
const VALUE = '~';
/** The words of a predicate as people write them. */
export const spoken = (key: string): string =>
  key
    .replace(new RegExp(`/${VALUE}.*`), '')
    .replaceAll('_', ' ')
    .replaceAll('/', ' ');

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
  const qualifier = said === '' && known?.many === true ? `${VALUE}${slug(value)}` : said;
  const key = known?.slug ?? head;
  return qualifier === '' ? key : `${key}/${qualifier.slice(0, 60)}`;
}
export const slug = (text: string): string =>
  text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60);
