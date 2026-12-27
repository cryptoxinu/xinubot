import { type Predicate, amountsIn, predicateOf, secondOf, spoken } from '../predicates.ts';
import { plain } from '../tombstones.ts';
import { placeIn } from './evidence.ts';
import { isIn, namesIn } from './names.ts';
import { plainQuotes, saysLittle } from './phrases.ts';

/** A text without a value, whatever its case there: "Half price is what members pay" holds the value "half price". */
export const beside = (text: string, value: string): string => around(text, value).join(' ');
function around(text: string, value: string): [before: string, after: string] {
  const place = placeIn(text, value);
  return place === null ? [text, ''] : [text.slice(0, place.start), text.slice(place.end)];
}

const PART = `(?:half|halb\\p{L}*|hälfte|\\p{L}*(?:drittel|viertel)|(?:third|quarter|fifth|sixth|eighth|tenth)s?|percent|prozent|\\d\\s?%|most|some|part|partly|teil\\p{L}*|meiste\\p{L}*|mitad|parte|tercio|moitié|partie|tiers|metà|terzo)`;
const UNIT = `(?:(?:day|week|weekend|month|year|term|semester|season|summer|winter|spring|autumn|holiday|vacation)s?|time|tage?[sn]?|zeit|ferien|\\p{L}*(?:woche|monat|jahr|semester|sommer|winter)\\p{L}*)`;
/** "Until June", "for two months", "for half of each school year", "die meiste Zeit". */
const FOR_A_TIME = new RegExp(
  `(?<!\\p{L})(?:until|till|bis|temporarily|vorübergehend)(?!\\p{L})|(?<!\\p{L})(?:${PART}|for|für|during|während)(?:\\s+(?!last|this|letzt|dies)[^\\s,;:]+){0,4}?\\s+${UNIT}(?!\\p{L})`,
  'iu',
);
export const isForATime = (text: string): boolean => FOR_A_TIME.test(text);
const SHARES = new RegExp(`(?<!\\p{L})${PART}(?!\\p{L})`, 'giu');
/** Whether words speak of a share of something. */
export const saysFraction = (text: string): boolean => text.search(SHARES) >= 0;
export const withoutFractions = (text: string): string => text.replace(SHARES, ' ');

// -- What a clause says a value of

const VALUE = '¤';
const ARTICLE =
  /^(?:the|an?|my|our|your|his|her|their|its|this|that|der|die|das|den|dem|des|(?:ein|mein|unser|dein|sein|ihr)\p{L}{0,3}|el|la|los|las|mis?|su|les?|mon|ma|mes|il|lo|mio|mia)$/iu;
const OURS = /^(?:my|our|mein\p{L}*|unser\p{L}*|mis?|mon|ma|mes|mio|mia)$/iu;
const THEIRS = /^(?:his|her|their|your|sein\p{L}*|ihr\p{L}*|dein\p{L}*|su)$/iu;
const GENITIVE = /^(?:des|(?:mein|unser|sein|ihr)e[sr])$/iu;
const BEFORE_WHOLE =
  /^(?:of|off|from|to|into|in|on|at|for|with|without|by|than|out|over|under|minus|plus|von|vom|aus|im|ins|am|auf|für|mit|ohne|zum?|zur|beim?|über|unter|um|als|pro|per|del?|du|di|della|con|sin|por|para|en|avec|pour|sur)$/iu;
const A_SHARE = new RegExp(
  `^(?:${PART}|\\d+|few|many|two|three|four|five|ten|zwei|drei|vier|fünf|zehn|einige|viele|manche)$`,
  'iu',
);
const ME = /^(?:(?:i|we)(?:'(?:m|ve|re|d))?|ich|wir|yo|je|j'\p{L}+|nous|io|noi|eu|nós|ik|wij)$/iu;
const EARN = /^(?:earn(?:s|ing)?|verdien\p{L}*)$/iu;
/** What can follow the name of a sum: "my salary is", "mein Gehalt bei Numbat", and not "my salary bonus is". */
const AFTER_NAME =
  /^(?:¤|is|are|has|have|now|just|at|from|since|went|goes|rose|fell|dropped|stands|changed|increased|got|ist|sind|hat|beträgt|liegt|steigt|stieg|sank|wurde|jetzt|nun|inzwischen|beim?|ab|seit|es|son|ahora|est|sont|maintenant|è|sono|adesso)$/iu;
/** What stands before the new sum of something: "is now", "raised to", "liegt jetzt bei". */
const LEADS_TO =
  /(?<!\p{L})(?:is|are|has|have|earns?|to|at|on|ist|sind|habe|hat|verdien\p{L}*|beträgt|auf|bei|es|son|est|sont|è|sono|pays?|costs?|charges?|zahl\p{L}*|kostet|kosten)(?:\s+(?:now|only|just|about|exactly|roughly|nearly|almost|still|already|currently|at|jetzt|nun|nur|noch|etwa|genau|inzwischen|mittlerweile|derzeit|ahora|maintenant|adesso))*\s+$/iu;
/** Other names of a kind of money, by which the owner can call it. */
const ABROAD: Readonly<Record<string, readonly string[]>> = {
  salary: ['gehalt', 'lohn', 'verdiene', 'verdient', 'salario', 'sueldo', 'salaire', 'stipendio'],
  savings: ['ersparnisse', 'ahorros', 'risparmi'],
  bank: ['account', 'konto'],
};
const HELD = new Set(['savings', 'bank']);

const wordsOf = (text: string): string[] => plainQuotes(text).match(/[\p{L}\p{N}][\p{L}\p{N}'-]*|¤/gu) ?? [];
const isOwned = (w: string | undefined): boolean =>
  w !== undefined && /(?:'s|s')$/u.test(w) && !/^(?:it|that|there|what|he|she)'s$/iu.test(w);
/** The place of the first word of "my sister's new salary", by that of its last one. */
function startOf(words: readonly string[], n: number): number {
  let start = n;
  for (let i = n - 1; i >= Math.max(0, n - 4); i--) {
    const w = words[i] ?? '';
    if (ARTICLE.test(w)) return i;
    if (BEFORE_WHOLE.test(w) || w === VALUE) break;
    if (isOwned(w)) start = i;
  }
  return start;
}

/**
 * Whether a clause says a value of the very thing of a row, and of all of it. It has to name whom the row is about, in
 * full, and of a sum also what it is the sum of: "my salary is now €3500", "Lenas Gehalt ist jetzt 3500 €". A name that
 * stands behind "of", "from" or a share is of a part: "of my salary, €1500", "half of the members".
 */
export function isSaidOfAll(clause: string, value: string, key: string, subject: string): boolean {
  const [before, after] = around(clause, value);
  const words = wordsOf(`${before} ${VALUE} ${after}`);
  const kind = predicateOf(key);
  const isMoney = kind?.sensitive === 'money';
  const names = namesOfKind(key, kind);
  const named = words.flatMap((w, n) => (isIn(names, plain(w)) ? [n] : []));
  const isHeld = HELD.has(kind?.slug ?? '') && LEADS_TO.test(before);
  const isBehind = (n: number): boolean => {
    const start = startOf(words, n);
    const last = words[start - 1] ?? '';
    if (isHeld && /^(?:in|on|auf)$/iu.test(last)) return false;
    return GENITIVE.test(words[start] ?? '') || BEFORE_WHOLE.test(last) || A_SHARE.test(last);
  };
  const isSum = isMoney || amountsIn(value).length > 0;
  const isNamedLast = isIn(names, plain(wordsOf(before).at(-1) ?? ''));
  if (isSum && (named.some(isBehind) || !(LEADS_TO.test(before) || isNamedLast))) return false;
  const isName = (n: number): boolean => !EARN.test(words[n] ?? '') && AFTER_NAME.test(words[n + 1] ?? VALUE);

  if (plain(subject) === 'owner') {
    const isOurs = (n: number): boolean => {
      const start = startOf(words, n);
      return OURS.test(words[start] ?? '') && !words.slice(start, n).some(isOwned);
    };
    const isMe = words.some((w) => ME.test(w));
    if (isMoney) return named.some((n) => (EARN.test(words[n] ?? '') ? isMe : isOurs(n) && isName(n)));
    const second = plain(secondOf(key).replaceAll('_', ' ')).split(' ');
    return (
      isMe ||
      MOVED_AT_ONCE.test(clause) ||
      named.some((n) => !isBehind(n) && (isOurs(n) || second.includes(plain(words[n] ?? ''))))
    );
  }

  const [first = '', ...more] = wordsOf(subject);
  const own = ARTICLE.test(first) && more.length > 0 ? more : [first, ...more];
  return words.some((_, from) => {
    const to = from + own.length - 1;
    const last = words[to] ?? '';
    const isWhole = own.every((w, i) => i === own.length - 1 || small(words[from + i]) === small(w));
    const [end, said] = [small(own.at(-1)), small(last)];
    /** "Lena's salary", "Lenas Gehalt": it is said of what follows. */
    const isOwner =
      said === `${end}'s` || said === `${end}'` || (said === `${end}s` && named.includes(to + 1));
    if (!isWhole || !(said === end || isOwner) || isOwned(words[from - 1])) return false;
    if (isLongerName(words, from)) return false;
    const article = ARTICLE.test(words[from - 1] ?? '') ? (words[from - 1] ?? '') : '';
    if (OURS.test(first) && THEIRS.test(article)) return false;
    const [thing, link] = article === '' ? [from - 2, from - 1] : [from - 3, from - 2];
    if (isOwner) {
      const what = named.find(
        (n) => n > to && words.slice(to + 1, n).every((w) => NEW.test(w) || isIn(names, w)),
      );
      return what !== undefined && (!isMoney || isName(what));
    }
    if (isMoney && EARN.test(words[to + 1] ?? '')) return true;
    const isOfThing = named.includes(thing) && BEFORE_WHOLE.test(words[link] ?? '');
    if (isOfThing) return !isMoney || AFTER_NAME.test(words[to + 1] ?? VALUE);
    // "Lena Brandt" may be somebody else.
    const next = words[to + 1] ?? '';
    if (CAPITAL.test(last) && CAPITAL.test(next) && namesIn(next).length > 0) return false;
    // "The party cake costs €500" is no price of the party.
    if (isSum && ARTICLE.test(first) && ![AFTER_NAME, COSTS].some((x) => x.test(words[to + 1] ?? VALUE)))
      return false;
    return !isMoney && !BEFORE_WHOLE.test(words[link] ?? '') && !A_SHARE.test(words[link] ?? '');
  });
}
/** Whether a name is only the end of the one that stands there: "the garden party", "Anna Lena", "die zweite Hochzeit". */
function isLongerName(words: readonly string[], from: number): boolean {
  const [before = '', name = ''] = [words[from - 1], words[from]];
  if (ARTICLE.test(before) || BEFORE_WHOLE.test(before) || namesIn(before).length === 0) return false;
  return CAPITAL.test(before) || !CAPITAL.test(name) || DER.test(words[from - 2] ?? '');
}
const CAPITAL = /^\p{Lu}/u;
const DER = /^(?:der|die|das|den|dem|des)$/iu;
const COSTS = /^(?:costs?|kostet|kosten|cuesta|coûte|costa)$/iu;
const NEW = /^(?:new|current|monthly|annual|net|gross|neue[nrs]?|aktuelle[nrs]?)$/iu;
const MOVED_AT_ONCE = /^\W*(?:moved|switched|umgezogen)(?!\p{L})/iu;
const small = (w: string | undefined): string => (w ?? '').toLowerCase();

/** The words by which a clause can name the kind of a row: "salary", "earns", "Gehalt", and for `size/shoe` also "shoe". */
const namesOfKind = (key: string, kind: Predicate | undefined): string[] =>
  [kind?.slug ?? '', ...(kind?.same ?? []), spoken(key), ...(ABROAD[kind?.slug ?? ''] ?? [])]
    .flatMap((w) => plain(w).split(/[ _]/))
    .filter((w) => w.length > 2 && !saysLittle(w));
