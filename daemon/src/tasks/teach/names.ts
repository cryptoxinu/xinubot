import { LIMITS } from '../schema/check.ts';

/** A short name in small letters that is not taken: "Trip search" is `trip-search`. */
export function idFor(words: string, taken: ReadonlySet<string>): string {
  const plain = words
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, LIMITS.name - 4)
    .replace(/-+$/, '');
  const base = plain === '' ? 'task' : plain;
  for (let n = 1; ; n++) {
    const name = n === 1 ? base : `${base}-${n}`;
    if (!taken.has(name)) return name;
  }
}
