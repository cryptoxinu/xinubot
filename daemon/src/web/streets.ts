import { plainWords } from '../browser/write-words.ts';

/** What a street is called beside its name, in the spelling of `plainWords`. */
const KINDS = new Set(
  ('street st road rd avenue ave lane ln drive dr way square sq place pl court ct close terrace boulevard blvd alley row ' +
    'park highway hwy strasse str weg platz allee gasse rue via calle avenida rua praca piazza the of de la le du').split(
    ' ',
  ),
);
/** A name this long says enough alone. "High" and "Park" are also words of any other question. */
const LONG_NAME = 5;

const hasDigit = (word: string): boolean => /\d/.test(word);

/** The street in an address of the map, which ends with its town where one is known; null when it has none. */
export function streetIn(address: string): string | null {
  const at = address.lastIndexOf(', ');
  if (at > 0) return address.slice(0, at);
  // Alone it is a street or a town, and only a street has a number or a word for one.
  return (plainWords(address) ?? []).some((w) => KINDS.has(w) || hasDigit(w)) ? address : null;
}

/**
 * Whether these words name this street: all that it has beside "street" and its numbers stands in them. A short name
 * counts only beside a number or a word for a street. What nobody can read as words counts as named.
 */
export function namesStreet(text: string, street: string): boolean {
  const [said, of] = [plainWords(text), plainWords(street)];
  if (said === null || of === null) return true;
  const own = of.filter((w) => !KINDS.has(w) && !hasDigit(w));
  const name = own.length === 0 ? of.filter((w) => !hasDigit(w)) : own;
  if (name.length === 0 || !name.every((w) => said.includes(w))) return false;
  return (
    name.length > 1 ||
    (name[0] ?? '').length >= LONG_NAME ||
    said.some((w) => !name.includes(w) && (KINDS.has(w) || hasDigit(w)))
  );
}
