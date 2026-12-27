import { type Predicate, amountsIn, predicateOf, spoken } from '../predicates.ts';
import { plain } from '../tombstones.ts';
import { placeIn } from './evidence.ts';
import { isIn, namesIn } from './names.ts';
import { clausesOf } from './own-words.ts';
import type { Place } from './phrases.ts';

/** "50%", "50 percent", "fifty percent". */
const PERCENT = '[\\p{L}\\p{N}][\\p{L}\\p{N}.,-]*\\s?(?:%|per\\s?cent|prozent)';
const FRACTION =
  '(?:an?|one|two|three|four|five)[\\s-](?:third|quarter|fifth|sixth|seventh|eighth|ninth|tenth)s?';
/** A share of something that is named after it: "half of my salary", "a third of the members", "ein Drittel der". */
const SHARE_OF = new RegExp(
  `(?<![\\p{L}\\p{N}])(?:${[
    'half\\s+(?:of|my|our|his|her|their|the)',
    '(?:most|part|some|majority|portion|bulk)\\s+of',
    `(?:${FRACTION}|${PERCENT})\\s+of`,
    `(?:hälfte|teil|(?:ein|zwei|drei|vier)\\s+(?:drittel|viertel|fünftel|zehntel)|${PERCENT})\\s+(?:von|vom|der|des|mein\\p{L}*|unser\\p{L}*)`,
    '(?:mitad|parte|tercio|moitié|partie|tiers|quart|metà|terzo|[\\p{L}\\p{N}.,]+\\s(?:por\\sciento|pour\\s?cent|per\\s?cento))\\s+(?:del?|du|des|di|dell[ao]?|dei)',
    'helft\\s+van',
  ].join('|')})(?!\\p{L})`,
  'giu',
);
const HOW_NEAR = '(?:now|only|just|about|exactly|roughly|nearly|almost|still|worth|down|up)';
/** What stands before a share that is said of the thing: "it is now a third of the rent", "it fell to half of that". */
const IS_SAID =
  /(?<!\p{L})(?:(?:is|are|was|were|be|becomes?|became|earns?|pays?|costs?|gets?|ist|sind|war|waren|beträgt|verdiene|bekomme|zahl\p{L}*|kostet|es|son|est|sont|è|sono)(?:\s+(?:now|only|just|about|exactly|roughly|nearly|almost|still|worth|jetzt|nur|noch|etwa|ahora|maintenant|adesso))*|to|by|auf|um)\s+(?:(?:the|die|la|le|un|une|de)\s+)?$/iu;
/** Before a share with which a clause begins: "I think about half of", "die Hälfte von". */
const OPENS =
  /^[^\p{L}\p{N}]*(?:(?:and|but|so|then|now|only|just|about|roughly|nearly|almost|at least|today|i (?:think|guess|believe)(?: that)?|the|an?|large|larger|small|big|bigger|good|great|greater|und|aber|jetzt|die|der|das|eine?|größ\p{L}*|groß\p{L}*|la|el|una?|le|les|une|mayor|y|pero|ahora|et|mais|maintenant|e|ma|adesso)\s+)*$/iu;

/** What is so for a part of the time is not all of it: "in Lisbon two thirds of the year". */
const TIME =
  /^(?:(?:whole|entire|working|ganzen)\s)?(?:years?|months?|weeks?|weekends?|time|summers?|winters?|spring|autumn|season|days?|nights?|holidays?|vacations?|jahr(?:es|s)?|monat(?:e?s)?|wochen?|zeit|sommers?|winters|tag(?:es)?|ferien|urlaubs?|año|mes|semana|tiempo|verano|invierno|année|mois|semaine|temps|été|hiver|anno|mese|settimana|tempo|estate|inverno)(?!\p{L})/iu;
const FOR =
  /(?<!\p{L})(?:for|during|für|während|por|durante|pendant)\s+(?:(?:about|only|the|an?|die|la)\s+)*$/iu;
/** Why, and in whose company: a share that comes after such a word says nothing of what stands before it. */
const CAUSE =
  /(?<!\p{L})(?:because|weil|nachdem|porque|parce que|perché|(?:since|as|after|while|when|da|als)\s+(?:(?:i|we|they|he|she|it|you|my|our|his|her|their|ich|wir|sie|er|es|the(?!\s+(?:spring|summer|autumn|winter|start|beginning|end|move)))(?!\p{L})|$))/iu;
const WITH = /(?<!\p{L})(?:with|without|mit|ohne|con|sin|avec|sans)(?!\p{L})/iu;

const DETERMINER =
  /^(?:the|my|our|his|her|their|your|its|all|each|every|an?|der|die|das|den|dem|des|mein\p{L}*|unser\p{L}*|el|la|los|las|mis?|su|nuestr\p{L}*|les?|mon|ma|mes|il|lo|gli|mio|mia|miei)$/iu;
/** A word with which what is named after a share is at its end. */
const AFTER_NOUN =
  /^(?:is|are|was|were|be|has|have|had|go|goes|went|gets?|got|pays?|paid|costs?|moved?|moves|left|lives?|came|comes?|will|can|at|in|on|to|from|for|with|by|of|and|or|but|so|since|because|as|when|while|who|which|that|now|into|ist|sind|war|wird|geht|gehen|zahlt|zahlen|auf|von|mit|für|und|oder|jetzt|es|son|está|va|del?|con|para|por|y|ahora|est|sont|à|pour|et|ou|maintenant|è|sono|per)$/iu;
/** What a share is of: "half of my salary is …" is of "salary". */
function nounOf(after: string): string {
  const words = after
    .replace(/(?<!\p{L})[dl]?['’](?=\p{L})/giu, ' ')
    .trim()
    .split(/\s+/);
  const first = words.findIndex((w) => !DETERMINER.test(w));
  const own = first < 0 ? [] : words.slice(first, first + 5);
  // "Half of my hours my salary is": a new thing begins with its own "my".
  const isEnd = (next: string): boolean => AFTER_NOUN.test(next) || DETERMINER.test(next);
  const last = own.findIndex((w, n) => /[,;:.!?)–—]$/u.test(w) || isEnd(own[n + 1] ?? ''));
  return own.slice(0, last < 0 ? own.length : last + 1).join(' ');
}
/** What was so before is another thing than what is so now: "half of my old salary". */
const OLD =
  /(?<!\p{L})(?:old|older|former|previous|last|earlier|before|first|original|alte[nrs]?|früher\p{L}*|vorige\p{L}*|letzte\p{L}*|antiguo|anterior|ancien\p{L}*|précédent\p{L}*|vecchio|precedente)(?!\p{L})/iu;

/** What people call a kind of money in other languages, where a share of it may be named. */
const ABROAD: Readonly<Record<string, readonly string[]>> = {
  salary: ['gehalt', 'lohn', 'einkommen', 'salario', 'sueldo', 'salaire', 'stipendio'],
  savings: ['ersparnisse', 'ersparnissen', 'ahorros', 'épargne', 'risparmi'],
};
/** Whether words name what a value is of: its subject, or its kind. */
function namer(key: string, subject: string): (words: string) => boolean {
  const kind = predicateOf(key);
  const names = [
    ...(isOwner(subject) ? [] : namesIn(subject)),
    ...[kind?.slug ?? '', ...(kind?.same ?? []), spoken(key)].flatMap((w) => plain(w).split(/[ _]/)),
    ...(ABROAD[kind?.slug ?? ''] ?? []),
  ].filter((w) => w.length > 2);
  return (words) =>
    !OLD.test(words) &&
    (plain(words).match(/[\p{L}\p{N}]+/gu) ?? []).some((w) => w.length > 2 && isIn(names, w));
}
const isOwner = (subject: string): boolean => plain(subject) === 'owner';

/** A text without a value, whatever its case there: "Half price is what members pay" holds the value "half price". */
export function beside(text: string, value: string): string {
  const place = placeIn(text, value);
  return place === null ? text : `${text.slice(0, place.start)} ${text.slice(place.end)}`;
}

interface Share extends Place {
  clause: Place;
  /** What its clause says before it, and what it is a share of. */
  before: string;
  noun: string;
  /** It comes after the value and says why, or with whom: "since they cut half of my hours", "with most of my family". */
  isAside: boolean;
}
function sharesIn(text: string, value: Place | null): Share[] {
  const clauses = clausesOf(text);
  return [...text.matchAll(SHARE_OF)].map((m) => {
    const [start, end] = [m.index, m.index + m[0].length];
    const clause = clauses.find((c) => c.start <= start && start < c.end) ?? { start: 0, end: text.length };
    const noun = nounOf(text.slice(end));
    const between = value === null || value.end > start ? '' : text.slice(value.end, start);
    const isAside = CAUSE.test(between) || (WITH.test(between) && !TIME.test(noun));
    return { start, end, clause, before: text.slice(clause.start, start), noun, isAside };
  });
}
/** A text without a value, and without the shares that are only said beside it. */
export function besideAsides(text: string, value: string): string {
  const asides = sharesIn(text, placeIn(text, value)).filter((s) => s.isAside);
  const left = asides.reduceRight((all, s) => `${all.slice(0, s.start)} ${all.slice(s.end)}`, text);
  return beside(left, value);
}

/**
 * Whether a value is said of a share of the thing only: "half of my salary is €1500", "a third of the members pay half
 * price". A share that is said of the thing itself is no such word: "my salary is now half of my old one, at €1500". Nor
 * is one of something else: "my salary is now €1500 since they cut half of my hours".
 */
export function isOfShare(text: string, value: string, key: string, subject: string): boolean {
  const place = placeIn(text, value);
  const isOfThing = namer(key, subject);
  if (isPartOfIt(text, value, place, isOfThing)) return true;
  const isMoney = predicateOf(key)?.sensitive === 'money';
  const isSum = amountsIn(value).length > 0;
  return sharesIn(text, place).some(({ start, end, clause, before, noun, isAside }) => {
    // "Half of my €3500 salary": the sum is all of it.
    if (isAside || (isSum && place !== null && WHOLE.test(text.slice(end, place.start)))) return false;
    const isSaid = IS_SAID.test(before);
    if (isOfThing(noun)) {
      // "My rent is now half of my salary" is said of the rent.
      const said = before.replace(IS_SAID, ' ');
      return !isSaid || !(isOfThing(said) || (!isMoney && namesIn(said).length === 0));
    }
    const isValue =
      place !== null &&
      place.start <= start &&
      start < place.end &&
      OPENS.test(text.slice(place.start, start));
    if (isValue) return false;
    if (TIME.test(noun) || (!isMoney && FOR.test(before))) return true;
    if (!isOwner(subject) && !isSaid && THEM.test(noun)) return true;
    // Whatever it is a share of, the value is said of that.
    const isInClause = place === null || (clause.start <= place.start && place.start < clause.end);
    return isInClause && OPENS.test(before);
  });
}
const WHOLE =
  /^(?:\s+(?:the|my|our|his|her|their|new|current|total|whole|monthly|mein\p{L}*|unser\p{L}*|neuen?|mi|mon))*\s+$/iu;
const THEM = /^(?:them|these|those|ihnen|denen|ellos|ellas|eux|elles|loro)(?!\p{L})/iu;

/** Whether a sum is itself the share: "€1500 of my salary is taxed", "of which €1500 is taxed". */
function isPartOfIt(
  text: string,
  value: string,
  place: Place | null,
  isOfThing: (words: string) => boolean,
): boolean {
  const sum = amountsIn(value).find((x) => !/(?:%|percent)$/iu.test(x));
  const at = sum === undefined || place === null ? null : placeIn(text, sum, place.start);
  if (at === null) return false;
  if (OF_WHICH.test(text.slice(0, at.start))) return true;
  const after = text.slice(at.end);
  const of = OF_IT.exec(after);
  return of !== null && isOfThing(nounOf(after.slice(of[0].length)));
}
const OF_WHICH = /(?<!\p{L})(?:of which|wovon|dont)\s+(?:(?:now|only|just|about)\s+)*$/iu;
const OF_IT =
  /^\s*(?:(?:of|from|out of|von|aus|de|di)\s+(?=(?:my|our|his|her|their|the|this|that|mein\p{L}*|unser\p{L}*|dem|der|mi|mon|ma|la|mio|mia)(?!\p{L}))|(?=(?:mein|unser)e[rs](?!\p{L}))|(?:vom|del|dell[ao]|du|des)\s+)/iu;

const IS_NOW = new RegExp(`(?<!\\p{L})(?:is|are|earns?)(?:\\s+${HOW_NEAR})*\\s+$`, 'iu');
const OF_THE = new RegExp(`^(half|${FRACTION}|${PERCENT})\\s+of\\s+the(?!\\p{L})`, 'iu');
/**
 * A clause about money without the "of the" of a share that is the value itself: "my salary is now half of the old one".
 * Only where the clause names its kind before it: "the rent is now half of the salary" says nothing new of the salary.
 */
export function besideMeasure(clause: string, value: string, kind: Predicate | undefined): string {
  const start = placeIn(clause, value)?.start ?? 0;
  const [before, after] = [clause.slice(0, start), clause.slice(start)];
  const names = [kind?.slug ?? '', ...(kind?.same ?? [])]
    .flatMap((w) => w.split(/[ _]/))
    .filter((w) => w.length > 2);
  const isNamed = (plain(before).match(/\p{L}+/gu) ?? []).some((w) => w.length > 2 && isIn(names, w));
  return isNamed && IS_NOW.test(before) ? `${before}${after.replace(OF_THE, '$1')}` : clause;
}
