import { type Handle, parseHandle } from '../connectors/shared/handles.ts';
import { plain, wordsOf } from '../voices/normalise.ts';
import { type Entry, isSame } from './people-handles.ts';

/** What an address book says of somebody. The notes of a card are never read (rule 24). */
export interface ContactCard {
  id: string;
  name: string;
  organisation?: string;
  emails: string[];
  phones: string[];
}
/** Somebody who has an address of a card. */
export interface Holder {
  id: string;
  name: string;
  entries: readonly Entry[];
  /** Their name is only what a stranger called themself. */
  isStranger: boolean;
  /** The owner has said who they are, so no address is added unasked. */
  isConfirmed: boolean;
  /** The owner gave them this name themself. */
  isGiven: boolean;
}

/** An address or a number stands where nobody has given a name yet. */
const isAddress = (n: string): boolean => n.includes('@') || /^\+?[\d\s()./-]*\d[\d\s()./-]*$/.test(n);
const wordsIn = (n: string): string[] => wordsOf(plain(n));

/** The name that a card gives. Null for an address, a number, and for signs without a letter. */
export function nameOn(card: ContactCard): string | null {
  const isName = (n: string): boolean => n !== '' && !isAddress(n) && wordsIn(n).length > 0;
  return [card.name.trim(), (card.organisation ?? '').trim()].find(isName) ?? null;
}
export const addressesOn = (card: ContactCard): Handle[] =>
  [
    ...card.emails.flatMap((x) => parseHandle('email', x) ?? []),
    ...card.phones.flatMap((x) => parseHandle('phone', x) ?? []),
  ].filter((h, i, all) => all.findIndex((x) => isSame(x, h)) === i);

/** Two names of which one says all of the other: "Nora", "Nora Lind", "Lind, Nora". */
export function canBeOne(a: string, b: string): boolean {
  const [x, y] = [wordsIn(a), wordsIn(b)];
  if (x.length === 0 || y.length === 0) return false;
  return x.every((w) => y.includes(w)) || y.every((w) => x.includes(w));
}
/** The same words, in whichever order: "Nora Lind" and "Lind, Nora". */
export const isSameName = (a: string, b: string): boolean =>
  canBeOne(a, b) && new Set(wordsIn(a)).size === new Set(wordsIn(b)).size;
/** Whether the name by which somebody is known stands against nothing: nobody has given it whom the owner knows. */
const isUnnamed = (h: Holder): boolean => h.isStranger || isAddress(h.name.trim());

export interface Meant {
  /** Whom the card can be about. */
  theirs: Holder[];
  /** They can all be one, as far as their names and the owner say. */
  isOne: boolean;
}
/**
 * Whom a card is about, of those who have an address that is on it. Only a real name on the card says so, and "Anna" on it
 * makes nobody of Anna Lee and Anna Berg.
 */
export function meantBy(
  name: string | null,
  holders: readonly Holder[],
  areApart: (id: string, other: string) => boolean,
): Meant {
  if (name === null) return { theirs: [], isOne: true };
  const theirs = holders.filter((h) => isUnnamed(h) || canBeOne(h.name, name));
  // A "No" of the owner was given to a person, or to an address that has a person of its own by now.
  const saidNo = (a: Holder, b: Holder): boolean =>
    [b.id, ...b.entries.map((h) => h.value)].some((x) => areApart(a.id, x));
  const fit = (a: Holder, b: Holder): boolean =>
    (isUnnamed(a) || isUnnamed(b) || canBeOne(a.name, b.name)) && !saidNo(a, b) && !saidNo(b, a);
  return { theirs, isOne: theirs.every((a, i) => theirs.slice(i + 1).every((b) => fit(a, b))) };
}
