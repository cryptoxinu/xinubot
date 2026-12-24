import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

/** The kinds of sensitive things of R-025, as `sharing.yaml` names them. */
export const SENSITIVE_KINDS = ['health', 'money', 'identity', 'address', 'other_people'] as const;
export type SensitiveKind = (typeof SENSITIVE_KINDS)[number];

export interface Predicate {
  slug: string;
  synonyms: string[];
  many: boolean;
  sensitive: SensitiveKind | null;
  everywhere: boolean;
}

type Written = Partial<Omit<Predicate, 'slug' | 'synonyms'>> & Pick<Predicate, 'slug' | 'synonyms'>;
export const PREDICATES: readonly Predicate[] = (
  parse(readFileSync(join(import.meta.dirname, 'predicates.yaml'), 'utf8')) as Written[]
).map((p) => ({ many: false, sensitive: null, everywhere: false, ...p }));
const BY_SLUG = new Map(PREDICATES.map((p) => [p.slug, p]));

/** The predicate of a key: `allergic_to/peanuts` is `allergic_to` with a qualifier. */
export const predicateOf = (key: string): Predicate | undefined => BY_SLUG.get(key.split('/')[0] ?? '');
/** The words of a predicate as people write them. */
export const spoken = (key: string): string => key.replaceAll('_', ' ').replaceAll('/', ' ');

/** A predicate as it is kept: lower case, words joined, one qualifier at most. A synonym becomes its predicate. */
export function predicateKey(given: string): string {
  const [head = '', ...rest] = given.split('/').map(slug);
  const known = BY_SLUG.get(head) ??
    PREDICATES.find((p) => p.synonyms.some((s) => slug(s) === head)) ?? { slug: head };
  const qualifier = rest.join('_').slice(0, 60);
  return qualifier === '' ? known.slug : `${known.slug}/${qualifier}`;
}
export const slug = (text: string): string =>
  text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60);
