import { addressIn } from '../policy/named-sites.ts';

/** Without accents and signs, so that both sides of a comparison are written alike. */
const plain = (text: string): string =>
  text
    .normalize('NFD')
    .replaceAll(/\p{M}/gu, '')
    .toLowerCase()
    .replaceAll('ß', 'ss')
    .replaceAll(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
const holds = (text: string, part: string): boolean => part !== '' && ` ${text} `.includes(` ${part} `);
const isAddress = (word: string): boolean => addressIn(word) !== null;

/**
 * The accounts whose name stands in these words. The address of the site is the name of none: every one is called by it at
 * first. A name that is part of a longer one that stands there too does not count by itself: "Work 2" is not "Work".
 */
export function labelsIn<T extends { label: string }>(text: string, among: readonly T[]): T[] {
  const words = text.split(/\s+/u);
  const [all, withoutSites] = [plain(text), plain(words.filter((w) => !isAddress(w)).join(' '))];
  const found = among.filter(({ label }) => {
    const parts = label.trim().split(/\s+/u);
    if (parts.every(isAddress)) return false;
    return holds(parts.some(isAddress) ? all : withoutSites, plain(label));
  });
  const isPartOf = (a: T, b: T): boolean =>
    plain(a.label) !== plain(b.label) && holds(plain(b.label), plain(a.label));
  return found.filter((a) => !found.some((b) => isPartOf(a, b)));
}
