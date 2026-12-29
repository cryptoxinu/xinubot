import { domainToUnicode } from 'node:url';

/** Letters of other alphabets, digits and pairs that are drawn like a plain letter. */
const DRAWN_AS: Readonly<Record<string, string>> = {
  ...{ а: 'a', в: 'b', с: 'c', ԁ: 'd', е: 'e', ё: 'e', һ: 'h', і: 'i', ї: 'i', ј: 'j', к: 'k', ӏ: 'l' },
  ...{ м: 'm', н: 'h', о: 'o', р: 'p', ԛ: 'q', г: 'r', ѕ: 's', т: 't', у: 'y', ѵ: 'v', ԝ: 'w', х: 'x' },
  ...{ α: 'a', β: 'b', ε: 'e', η: 'n', ι: 'i', κ: 'k', ν: 'v', ο: 'o', ρ: 'p', τ: 't', υ: 'u', χ: 'x' },
  ...{ ı: 'i', ł: 'l', ø: 'o', đ: 'd', ɡ: 'g', ɑ: 'a', ß: 'ss' },
  ...{ '0': 'o', '1': 'l', '3': 'e', '5': 's', '8': 'b' },
};
/** Long enough that one letter more or less is no other word. */
const LONG = 6;

/** What an eye takes it for: two words that look the same have the same one. */
export function lookOf(word: string): string {
  const plain = word
    .normalize('NFKD')
    .toLowerCase()
    .replace(/\p{M}|\p{Cf}/gu, '');
  return [...plain]
    .map((c) => DRAWN_AS[c] ?? c)
    .join('')
    .replaceAll('rn', 'm')
    .replaceAll('vv', 'w')
    .replaceAll('i', 'l');
}

/** Whether one letter was left out, put in, changed, or has changed places with the next one. */
function isOneOff(a: string, b: string): boolean {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (short.length < LONG || long.length - short.length > 1) return false;
  let from = 0;
  while (from < short.length && short[from] === long[from]) from += 1;
  if (long.length > short.length) return short.slice(from) === long.slice(from + 1);
  if (short.slice(from + 1) === long.slice(from + 1)) return true;
  return (
    short[from] === long[from + 1] &&
    short[from + 1] === long[from] &&
    short.slice(from + 2) === long.slice(from + 2)
  );
}

const lettersOf = (domain: string): string => domainToUnicode(domain.toLowerCase()) || domain.toLowerCase();
/** The part of a domain that somebody chose: `bank` of `mail.bank.example`, and of `bank.co.example`. */
function chosen(domain: string): string {
  const parts = domain.split('.');
  const last = parts.at(-2) ?? '';
  return last.length <= 3 && parts.length > 2 ? (parts.at(-3) ?? last) : last;
}
const isBelow = (domain: string, of: string): boolean => domain === of || domain.endsWith(`.${of}`);

/**
 * `drawn`: it is made to look like it. `named`: it has the same word in it, as two honest firms can, so it is odd only
 * together with something else.
 */
export type Likeness = 'drawn' | 'named';
/** Whether it is odd by itself, or with what the text asks for. */
export const isEnough = (like: Likeness | null, asks: boolean): boolean =>
  like === 'drawn' || (like === 'named' && asks);

/** A domain as an eye takes it, worked out once where one is held against many. */
export interface Place {
  letters: string;
  look: string;
  /** Of the part that somebody chose, and of each word in it. */
  chosen: string;
  words: ReadonlySet<string>;
}
export function placeOf(domain: string): Place {
  const letters = lettersOf(domain);
  return {
    ...{ letters, look: lookOf(letters), chosen: lookOf(chosen(letters)) },
    words: new Set(letters.split(/[.-]/).map(lookOf)),
  };
}
/** How a domain can be taken for another one that it is not, and not a part of. */
export function likenessOfPlaces(a: Place, b: Place): Likeness | null {
  if (isBelow(a.letters, b.letters) || isBelow(b.letters, a.letters)) return null;
  if (a.look === b.look) return 'drawn';
  const theirs = b.chosen;
  if (theirs.length < 4) return null;
  // The known name with another end, or as a word of a longer one: `bank-help.example`, `bank.example.evil`.
  if (a.chosen === theirs) return 'named';
  if (isOneOff(a.chosen, theirs)) return 'drawn';
  return theirs.length >= LONG && a.words.has(theirs) ? 'named' : null;
}
export const likenessOf = (domain: string, known: string): Likeness | null =>
  likenessOfPlaces(placeOf(domain), placeOf(known));

/** How a mail address can be taken for another one. Two people of one firm have one domain and are two people. */
export function likenessOfAddress(address: string, known: string): Likeness | null {
  const [at, there] = [address.lastIndexOf('@'), known.lastIndexOf('@')];
  if (at < 1 || there < 1 || address.toLowerCase() === known.toLowerCase()) return null;
  const [local, domain] = [address.slice(0, at), address.slice(at + 1).toLowerCase()];
  const [name, host] = [known.slice(0, there), known.slice(there + 1).toLowerCase()];
  const plain = (x: string): string => lookOf(x).replaceAll(/[._-]/g, '');
  const isSame = plain(local) === plain(name);
  // One letter off is a colleague: `j.smith` and `k.smith`.
  if (domain === host) return isSame ? 'drawn' : null;
  const like = likenessOf(domain, host);
  if (like === null || isSame) return like === null ? null : 'drawn';
  return isPublic(host) ? null : like;
}
export const isLikeAddress = (address: string, known: string): boolean =>
  likenessOfAddress(address, known) !== null;

/** Where everybody can have an address, so that the same place says nothing of two people. */
const PUBLIC = new Set([
  ...['gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'icloud.com', 'me.com'],
  ...['mac.com', 'yahoo.com', 'aol.com', 'proton.me', 'protonmail.com', 'gmx.com', 'fastmail.com'],
]);
const isPublic = (domain: string): boolean => PUBLIC.has(domain);

const wordsIn = (name: string | null): string[] =>
  (name ?? '')
    .split(/[\s,;"'()<>]+/)
    .map(lookOf)
    .filter((w) => w.length > 1);
/** What the owner calls somebody who has no other name with them, and what anybody can call themselves. No maker of things. */
const FAMILY = new Set(
  [
    ...['mom', 'mommy', 'momma', 'mum', 'mummy', 'mama', 'mother', 'dad', 'daddy', 'papa', 'father'],
    ...['grandma', 'grandmother', 'granny', 'nana', 'grandpa', 'grandfather', 'granddad', 'grandad'],
    ...['son', 'daughter', 'sister', 'sis', 'wife', 'husband', 'aunt', 'auntie', 'uncle'],
  ].map(lookOf),
);
const BESIDE = new Set(['my', 'your', 'new', 'number', 'phone', 'mobile'].map(lookOf));
/** The same for "Mom" or "Your son (new number)". Null for a name that says no more than that. */
export function familyKey(name: string | null): string | null {
  const [word, ...more] = wordsIn(name).filter((w) => !BESIDE.has(w));
  return word !== undefined && more.length === 0 && FAMILY.has(word) ? word : null;
}
/** The words of a name in one order, so that "Doe, Ann" is "Ann Doe". Null for one that many people have. */
export function nameKey(name: string | null): string | null {
  const words = wordsIn(name);
  return words.length < 2 ? null : words.toSorted().join(' ');
}
