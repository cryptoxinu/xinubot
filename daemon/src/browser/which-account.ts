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

const [FROM, TO] = ['(?<![\\p{L}\\p{N}])', '(?![\\p{L}\\p{N}])'];
/** The name of the site may stand between, and nothing that makes the account a place: "another order in my account". */
const PLACE = `(?:${[
  ...[
    'of',
    'in',
    'on',
    'from',
    'at',
    'with',
    'to',
    'for',
    'my',
    'the',
    'your',
    'im',
    'von',
    'vom',
    'mit',
    'auf',
  ],
  ...['aus', 'bei', 'dans', 'sur', 'de', 'du', 'mon', 'le', 'la', 'en', 'del', 'mi', 'con'],
].join('|')})`;
const ACCOUNT = `(?: (?!${PLACE} )[\\p{L}\\p{N}]+){0,4}? (?:accounts?|logins?|profiles?|konto|zugang|profil|comptes?|cuentas?|perfil)`;
/** Said of one beside those that there are. */
const MORE = new RegExp(
  `${FROM}(?:(?:${[
    ...[
      'another',
      'an additional',
      'one more',
      'an extra',
      'a new',
      'a different',
      'a separate',
      'a further',
    ],
    ...['noch ein(?:en)?', 'ein(?:e[nm])? (?:weitere|andere|neue|zusatzliche)[sn]'],
    ...['un autre', 'un nouveau', 'encore un', 'otra', 'una nueva', 'otro', 'un nuevo'],
  ].join('|')})${ACCOUNT}|un compte de plus|una cuenta mas)${TO}`,
  'gu',
);
/** The same while there is only one. Later it names one of those that there are. */
const SECOND = new RegExp(`${FROM}(?:second|2nd|zweite[sn]?|deuxieme|segunda|segundo)${ACCOUNT}${TO}`, 'gu');
/** Before it such a word says that there is to be none. */
const NOT = new RegExp(
  `${FROM}(?:not|no|never|don t|dont|without|nicht|kein\\p{L}*|nie|ohne|ne|n|pas|jamais|sans|nunca|sin)(?: [\\p{L}\\p{N}]+){0,4} ?$`,
  'u',
);

/** Whether the owner asks in plain words for an account beside the `there` ones. On a doubt they do not. */
export function wantsAnother(text: string, there: number): boolean {
  // The dot of an address ends no sentence.
  return text.split(/[!?;\n]+|\.(?=\s|$)/u).some((sentence) => {
    const said = plain(sentence);
    const all = [...said.matchAll(MORE), ...(there < 2 ? said.matchAll(SECOND) : [])];
    return all.some((m) => !NOT.test(said.slice(0, m.index)));
  });
}
