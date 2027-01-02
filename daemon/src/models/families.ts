import { type Family, STRENGTHS, type Strength, type Vendor } from './vendor-list.ts';

/** A model whose million tokens of output cost more than this is of the class `top`, in micro-dollars. */
export const TOP_FROM_MICRO = 30_000_000;
/** A model of a vendor with families that is of none of them and costs this much is counted as strong. */
const STRONG_FROM_MICRO = 15_000_000;

/** An id without its case, its marks and its digits that stand for letters, so that no spelling hides a word. */
const LOOKS_LIKE: Readonly<Record<string, string>> = {
  ...{ '0': 'o', '1': 'l', i: 'l', '3': 'e', '4': 'a', '5': 's' },
};
export const bare = (id: string): string =>
  id
    .normalize('NFKC')
    .toLowerCase()
    .replaceAll(/[^a-z0-9]/g, '');
const asLetters = (text: string): string => text.replaceAll(/[01345i]/g, (d) => LOOKS_LIKE[d] ?? d);

const rank = (s: Strength): number => STRENGTHS.indexOf(s);

/**
 * The family of a model, by the words of its id. A word of the class `top` counts wherever it stands and however it is
 * spelled; any other has to be a part of its own. Of several the dearest counts.
 */
export function familyOf(v: Vendor | undefined, id: string): Family | null {
  const whole = bare(id);
  const parts = new Set(id.toLowerCase().split(/[^a-z0-9]+/));
  const found = (v?.families ?? []).filter(({ word, strength }) =>
    strength === 'top'
      ? [whole, asLetters(whole)].some((x) => x.includes(asLetters(word)) || x.includes(word))
      : parts.has(word),
  );
  return found.toSorted((a, b) => rank(b.strength) - rank(a.strength))[0] ?? null;
}

/** One model as its sign-in offers it. `output`: micro-dollars for a million tokens; null when nobody knows. */
export interface Priced {
  id: string;
  output: number | null;
}
/** The strength of each model of a sign-in; null for one of which nothing says how dear or how able it is. */
export function strengthsOf(v: Vendor | undefined, models: readonly Priced[]): Map<string, Strength | null> {
  const hasFamilies = (v?.families ?? []).length > 0;
  const ranked = models
    .filter((m) => m.output !== null && m.output <= TOP_FROM_MICRO)
    .toSorted((a, b) => (a.output ?? 0) - (b.output ?? 0) || (a.id < b.id ? -1 : 1));
  return new Map(
    models.map((m) => {
      const family = familyOf(v, m.id);
      if (m.output !== null && m.output > TOP_FROM_MICRO) return [m.id, 'top'];
      if (family !== null) return [m.id, family.strength];
      if (m.output === null) return [m.id, null];
      if (hasFamilies) return [m.id, m.output >= STRONG_FROM_MICRO ? 'strong' : 'middle'];
      return [m.id, byPlace(ranked.indexOf(m), ranked.length)];
    }),
  );
}
/** The cheapest third is small and the dearest third strong. Of two the dearer is the middle, of which a strong one is made when there is none. */
function byPlace(at: number, of: number): Strength {
  if (of < 3) return of === 2 && at === 0 ? 'small' : 'middle';
  const third = Math.floor(of / 3);
  if (at < third) return 'small';
  return at >= of - third ? 'strong' : 'middle';
}

/** The numbers of a version, without the day that some ids end with. */
const versionOf = (id: string): number[] => (id.match(/\d+/g) ?? []).filter((n) => n.length < 5).map(Number);
const isEarly = (id: string): boolean => /preview|beta|exp(?:erimental)?\b/i.test(id);
/** The newest first; one that is still tried out stands behind. */
export function byVersion(a: string, b: string): number {
  if (isEarly(a) !== isEarly(b)) return isEarly(a) ? 1 : -1;
  const [x, y] = [versionOf(a), versionOf(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (y[i] ?? 0) - (x[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}
