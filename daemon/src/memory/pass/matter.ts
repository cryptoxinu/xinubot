import { type Predicate, amountsIn, predicateOf, secondOf, shownKey, spoken } from '../predicates.ts';
import { holds, plain } from '../tombstones.ts';
import type { Fact } from '../types.ts';
import { bareIn, isOneSum, sumsIn, type Sum } from './sums.ts';
import { isAtTimes, isIn, namesIn, namesOf, wordsIn } from './names.ts';
import {
  type Over,
  isCalledOffBy,
  isLeftOver,
  isOfSpeaker,
  isSo,
  oversIn,
  whoOwes,
  whoPaid,
} from './over.ts';
import { clausesOf, sentencesOf } from './own-words.ts';
import { type Phrase, type Place, isSaidOf, phrasesIn, saysShare } from './phrases.ts';
import { beside, besideAsides, besideMeasure, isOfShare } from './shares.ts';

/** One thing that the reading found, with the owner's words in which it stands. */
export interface Said {
  subject: string;
  /** As it is kept. */
  key: string;
  value: string;
  at: Place | null;
  words: string;
  phrases: readonly Phrase[];
  /** Nothing but an end is said: "no longer", "cancelled", "paid back". `denied` and `done` as the reading says it. */
  over: 'denied' | 'done' | 'said' | null;
  /** Whether it speaks of the same month or occasion as the words that a row was kept from. */
  isSameOccasion: (row: Fact) => boolean;
  /** The sentence of the owner that a row was kept from. */
  heard: (row: Fact) => string;
}

declare const door: unique symbol;
/** The end of a row. Only `judge` makes one, and nothing else of the pass can end a row of the owner. */
export interface End {
  row: Fact;
  /** `same`: the matter of the row has a new value. `other`: another thing is in its place. `over`: it is no longer so. */
  as: 'same' | 'other' | 'over';
  readonly [door]: true;
}
export interface Judged {
  end: End | null;
  /** A medicine, an allergy or an illness, or a sum of something else: the owner says whether these have changed or are over. */
  ask: Fact[];
}

const CARED = new Set(['medication', 'allergic_to', 'condition', 'blood_type']);
/** Of these no reading ends or changes a row by itself. */
export const isCared = (key: string): boolean => CARED.has(predicateOf(key)?.slug ?? '');
export const isMoney = (key: string): boolean => predicateOf(key)?.sensitive === 'money';
export const isDebt = (key: string): boolean => predicateOf(key)?.slug === 'debt';
export const isOneSubject = (a: string, b: string): boolean => plain(a) === plain(b);
const headOf = (key: string): string => key.split('/')[0]?.toLowerCase() ?? '';
const isOneKind = (a: string, b: string): boolean => headOf(a) === headOf(b);

/**
 * The one door by which a reading ends a row: the row that it names, and only when the owner's own words bear that out.
 * Where they do not, both stay: to lose a fact is worse than to have it twice. `known`: what is in force of a kind,
 * whoever knows it: to ask the owner, or to leave a thing in doubt, and never to tell it.
 */
export function judge(s: Said, row: Fact | undefined, known: (key: string) => Fact[]): Judged {
  if (isCared(s.key) || (row !== undefined && isCared(row.predicate)))
    return { end: null, ask: changed(s, row, isCared(s.key) ? known(s.key) : []) };
  if (row !== undefined && isRest(s, row)) return { end: { row, as: 'same' } as End, ask: [] };
  if (row !== undefined && isOtherSum(s, row, known)) return { end: null, ask: [row] };
  const as =
    row === undefined ? null : ((s.over === null ? replaces(s, row) : null) ?? endsPlainly(s, row, known));
  return { end: row === undefined || as === null ? null : ({ row, as } as End), ask: [] };
}

// -- A new value

/** "I now owe Otto €50 for lunch", where €300 are known: the new sum can be a second debt, and lunch says so. */
function isOtherSum(s: Said, row: Fact, known: (key: string) => Fact[]): boolean {
  const kind = predicateOf(s.key);
  if (s.over !== null || !isMoney(s.key) || replaces(s, row) === null) return false;
  const own = [
    ...namesOfRow(row),
    ...namesIn(`${row.reason ?? ''} ${row.due ?? ''} ${s.subject} ${s.heard(row)}`),
  ];
  const isNew = (w: string): boolean => !isIn(own, w) && !PAYING.test(w);
  const clause = clauseAt(s.words, s.at, kind);
  if (kind?.many === true)
    return [clause, ...(isDebt(s.key) ? besides(s, row) : [])].some((c) => namesIn(c).some(isNew));
  // Of a salary there is one, unless a place is named that nobody has heard of.
  const places = ['works_at', 'lives_in']
    .flatMap(known)
    .flatMap((f) => (isOneSubject(f.subject, s.subject) ? namesIn(f.value) : []));
  return [...clause.matchAll(AT_PLACE)].some(([, after = '']) => {
    const [name] = namesIn(after);
    return name !== undefined && isNew(name) && !isIn(places, name);
  });
}
const PAYING = /^(?:pay|paid|zahl|bezahl|gezahlt|zurück|refund|instal)/iu;
const AT_PLACE =
  /(?<!\p{L})(?:at|from|as an?|bei|beim|von|vom|als|chez)(?!\p{L})(?! (?:the )?(?:moment|start|beginning|end|first|least|most|next|result|anfang)(?!\p{L}))((?:\s+\p{L}+){1,3})/giu;
/** What is said beside a debt of its person, or of something bought: "Otto paid for lunch. I owe him €50 now." */
function besides(s: Said, row: Fact): string[] {
  const all = sentencesOf(s.words);
  const n = all.findIndex((x) => s.at !== null && x.start < s.at.end && s.at.start < x.end);
  if (n < 0) return [];
  const who = namesIn(
    `${isOneSubject(row.subject, 'owner') ? '' : row.subject} ${spoken(secondOf(row.predicate))}`,
  );
  return all
    .slice(Math.max(0, n - 1), n + 2)
    .flatMap((x) => clausesOf(x.text).map((c) => ({ start: x.start + c.start, end: x.start + c.end })))
    .filter((c) => s.at === null || c.end <= s.at.start || s.at.end <= c.start)
    .map((c) => s.words.slice(c.start, c.end))
    .filter((c) => !PAID_BACK.test(c) && (BOUGHT.test(c) || namesIn(c).some((w) => isIn(who, w))));
}
const BOUGHT =
  /(?<!\p{L})(?:paid|bought|got|had|covered|lent|ordered|booked|bezahlt|gekauft|geliehen|ausgelegt|geholt|hatten)(?!\p{L})/iu;
const PAID_BACK = /(?<!\p{L})(?:back|zurück\p{L}*)(?!\p{L})/iu;

/** "I paid Otto back €200, so €300 of the €500 is left": the new sum of the debt, when the sums say that it is this one. */
function isRest(s: Said, row: Fact): boolean {
  if (!isDebt(row.predicate) || !isOneOf(s.key, row.predicate) || !isOneSubject(row.subject, s.subject))
    return false;
  const [[rest, ...more], [debt, ...others]] = [sumsIn(s.value), sumsIn(row.value)];
  if (rest === undefined || debt === undefined || more.length + others.length > 0) return false;
  const near = sentencesOf(s.words).flatMap((x) =>
    clausesOf(x.text).map((c) => x.text.slice(c.start, c.end)),
  );
  const sums = near.filter((c) => sumsIn(c).length > 0);
  if (!sums.every(isSo) || !sums.some((c) => isLeftOver(c) && sumsIn(c)[0]?.n === rest.n)) return false;
  const all = sums.flatMap(sumsIn);
  // Sums of two currencies say nothing of each other.
  if (new Set([rest, debt, ...all].flatMap((x) => x.currency ?? [])).size > 1) return false;
  const said = all.map((x) => x.n).filter((n) => n !== rest.n);
  return said.includes(debt.n) || said.reduce((a, b) => a + b, rest.n) === debt.n;
}

function replaces(s: Said, row: Fact): 'same' | 'other' | null {
  const kind = predicateOf(s.key);
  if (!isOneSubject(row.subject, s.subject) || !isOneKind(row.predicate, s.key) || isAdded(s)) return null;
  const clause = clauseAt(s.words, s.at, kind);
  if (isMoney(s.key)) return isSame(s, row, kind) && isNewSum(s) && !isShare(s, clause, kind) ? 'same' : null;
  if (row.unsure && !isSame(s, row, kind))
    return CHOICES.has(kind?.slug ?? '') && s.isSameOccasion(row) ? 'other' : null;
  if (isPart(s, kind)) return null;
  if (isSame(s, row, kind)) return 'same';
  return isInPlaceOf(s, row, kind) ? 'other' : null;
}
/** Whether a sum is a part of the one that is known, or moves, and is no new one. */
const isShare = (s: Said, clause: string, kind: Predicate | undefined): boolean =>
  isOfShare(withLast(s, clause, kind), s.value, s.key, s.subject) ||
  saysShare(isDebt(s.key) ? clause : besideMeasure(clause, s.value, kind));
/** A clause with the one before it, when it only goes on about that: "half of my salary, which is €1500, goes to rent". */
function withLast(s: Said, clause: string, kind: Predicate | undefined): string {
  const start = GOES_ON_ABOUT.test(clause) ? clausePlace(s.words, s.at, kind)?.start : undefined;
  return start === undefined
    ? clause
    : `${clauseAt(s.words, { start: start - 1, end: start }, undefined)}${clause}`;
}
const GOES_ON_ABOUT =
  /^[^\p{L}\p{N}]*(?:(?:of )?which|(?:that|this)(?:['’]s| is| makes)|(?:das|die|was) (?:ist|sind|macht|wären)|welche\p{L}*|lo que|que|ce qui|qui|che)(?!\p{L})/iu;
/** Where one choice rules out the next. */
const CHOICES = new Set(['trip', 'appointment', 'decision']);
/** Other words under which a reading keeps what somebody is going to do. */
const PLANS = new Set(
  'promise plan plans planned coming arrives arrival meets joins event booking reservation'.split(' '),
);

const isAdded = ({ phrases, at }: Said): boolean =>
  phrases.some(
    (p) => p.class === 'adds' && (at === null || (p.sentence.start < at.end && at.start < p.sentence.end)),
  );
const isChange = ({ phrases, at }: Said): boolean =>
  (['correction', 'newer', 'instead'] as const).some((c) => isSaidOf(phrases, c, at, false));
/** "It is 5000", "I have 5000": how much there is, and no money that comes or goes. */
const isNewSum = (s: Said): boolean =>
  isChange(s) ||
  (!isDebt(s.key) &&
    s.at !== null &&
    /(?<!there )(?<!\p{L})(?:is|are|have|earn|ist|sind|habe|verdiene) (?:at |about |only )?$/iu.test(
      s.words.slice(0, s.at.start),
    ));

/** Whether two keys name one matter: `size/shoe` twice, and not `medication/ramipril` and `medication/metformin`. */
const isOneOf = (a: string, b: string): boolean => shownKey(a) === shownKey(b) && secondOf(a) !== '';
function isSame(s: Said, row: Fact, kind: Predicate | undefined): boolean {
  if (kind?.many !== true) return shownKey(s.key) === shownKey(row.predicate);
  if (kind.each && isOneOf(s.key, row.predicate)) return true;
  return isAmountOf(s, row, kind) && (kind.each || isChange(s));
}
/** Whether a new amount is one of the thing that a row names: by its own name, or by all that its clause names. */
function isAmountOf(s: Said, row: Fact, kind: Predicate | undefined): boolean {
  if (amountsIn(s.value).length === 0) return false;
  const there = namesOf(row.predicate, row.value, kind);
  const own = namesOf(s.key, s.value, kind);
  const about = plain(s.subject).split(' ');
  const said =
    own.length > 0 ? own : wordsIn(clauseAt(s.words, s.at, kind), kind).filter((w) => !about.includes(w));
  return (
    said.length > 0 && there.length > 0 && (isWithin(said, there) || (own.length > 0 && isWithin(there, own)))
  );
}
const isWithin = (a: readonly string[], b: readonly string[]): boolean => a.every((w) => b.includes(w));

/** "Metformin instead of ramipril", "not Porto but Lisbon": the old thing stands where the words put what is replaced. */
function isInPlaceOf(s: Said, row: Fact, kind: Predicate | undefined): boolean {
  const old = namesOf(row.predicate, row.value, kind);
  const says = (text: string): boolean => old.some((w) => holds(plain(text), w));
  const clause = clauseAt(s.words, s.at, kind);
  const p = s.phrases.find((x) => x.class === 'instead' && holds(plain(clause), plain(x.said)));
  if (p !== undefined) {
    const after = clause.slice(clause.toLowerCase().indexOf(p.said) + p.said.length).trim();
    if (BEFORE_OLD.test(p.said)) return says(after.split(NEXT_THING)[0] ?? '');
    // "Changed from the one to the other": nothing else may be named.
    const named = wordsIn(clause.replace(p.said, ` ${p.star} `).replace(s.value, ' '), kind);
    return named.length > 0 && isWithin(named, old);
  }
  const [, not, but] = NOT_BUT.exec(sentenceAt(s.words, s.at)) ?? [];
  return not !== undefined && but !== undefined && says(not) && holds(plain(but), plain(s.value));
}
const BEFORE_OLD = /(?:of|than|statt|anstelle|de|di|van|vez|вместо|代替|zamiast)$/iu;
const NEXT_THING = /\s(?:with|and|after|before|for|mit|und|nach|vor|für|y|con|et|avec|e)\s/iu;
const NOT_BUT =
  /(?<!\p{L})(?:not|nicht|kein\p{L}*|no|pas|non)(?!\p{L})((?:\s+\S+){1,4}?),?\s+(?:but|sondern|sino|mais|ma)(?!\p{L})(.+)/iu;

/** Whether it holds for a part only: a dose of the evening, a place of the weekend, "more", "half". */
function isPart(s: Said, kind: Predicate | undefined): boolean {
  const clause = clauseAt(s.words, s.at, kind);
  // "Half price" is a price of its own, unless only some pay it.
  const around = saysPart(s.value) ? sentenceAt(s.words, s.at) : withLast(s, clause, kind);
  if (saysPart(besideAsides(around, s.value)) || isOfShare(around, s.value, s.key, s.subject)) return true;
  // The day can be the value itself, or that of a change that is over.
  const rest = kind?.many === true ? clause : beside(clause, s.value);
  return isAtTimes(rest) && !(isChange(s) || MOVED.test(rest));
}
const saysPart = (text: string): boolean =>
  phrasesIn(text, { answersBot: false }).some((p) => p.class === 'part');
const MOVED =
  /(?<!\p{L})(?:moved|changed|started|starts|switched|became|left|since|seit|umgezogen|gewechselt|angefangen)(?!\p{L})/iu;

// -- An end

/** Whether the owner's words say that the row is over, and speak of nothing and nobody else in the same clause. */
function endsPlainly(s: Said, row: Fact, known: (key: string) => Fact[]): 'over' | null {
  // "€300 of it is left" is said of a sum that was paid in part.
  if (isMoney(s.key) && isLeftOver(sentenceAt(s.words, s.at))) return null;
  const own = namesOfRow(row);
  const isAll = (text: string): boolean => namesIn(text).every((w) => isIn(own, w));
  const overs = oversIn(s.words, s.over === null ? null : s.at);
  if (isMoney(row.predicate)) {
    const settles = (f: Fact): boolean => overs.some((o) => o.class === 'paid' && isPaid(o, f, s.words));
    // With two that are open, the words say which. What was paid is kept as a row too, and is no debt.
    const isOther = (f: Fact): boolean => f.id !== row.id && !saysPaid(f.value, null) && settles(f);
    return isDebt(row.predicate) && settles(row) && !known(row.predicate).some(isOther) ? 'over' : null;
  }
  const kind = predicateOf(row.predicate);
  // A visit or a promise of somebody is over when they call it off. Their birthday is not, nor what no kind is known of.
  const isPlan = row.kind === 'promise' || CHOICES.has(kind?.slug ?? '') || PLANS.has(headOf(row.predicate));
  /** "It was cancelled, Lena drives to Halden alone": what that was is not said, and Halden is no plan. */
  const isUnnamed = (o: Over): boolean =>
    o.class === 'off' && s.over === null && namesIn(o.rest).length === 0;
  const fits = (o: Over): boolean => {
    if (!isPlan && (isUnnamed(o) || isCalledOffBy(o, row.subject))) return false;
    // "Paid" and "packed" are said of a trip that takes place.
    if ((o.class === 'paid' && row.kind !== 'promise') || !speaksOf(s, row, o.sentence)) return false;
    if (s.over !== null && namesIn(o.rest).length === 0) return true;
    if (s.over === 'denied' && o.class === 'stopped') return namesIt(o.rest, row);
    if (!isAll(o.rest)) return false;
    return s.over !== null || isOfSubject(o, row);
  };
  // A promise is kept in any words: "I sent the deck".
  const isKept = s.over === 'done' && row.kind === 'promise';
  const clause = clauseAt(s.words, s.at, undefined);
  return overs.some(fits) ||
    (isKept &&
      speaksOf(s, row, sentenceAt(s.words, s.at)) &&
      isSo(clause) &&
      namesIn(clause).length > 0 &&
      isAll(clause))
    ? 'over'
    : null;
}
/**
 * Whether the words speak of the row that the reading named. When what it read is of another kind, they have to name the
 * row, and words about money all of it: "I paid Otto back" is no word about "call Otto".
 */
function speaksOf(s: Said, row: Fact, text: string): boolean {
  if (isOneKind(s.key, row.predicate)) return true;
  if (!isMoney(s.key)) return namesIt(text, row);
  const [own, said] = [namesIn(row.value), namesIn(text)];
  return own.length > 0 && own.every((w) => isIn(said, w));
}
/** What a row is called: its subject, its kind and its value. */
const namesOfRow = (f: Fact): string[] => [
  ...namesIn(`${f.subject === 'owner' ? '' : f.subject} ${f.value}`),
  ...namesIn(spoken(f.predicate)),
];
/** "No longer allergic to nuts" names nuts: that it is an allergy does not name the one to eggs. */
function namesIt(text: string, row: Fact): boolean {
  const kind = predicateOf(row.predicate);
  const said = namesIn(text);
  const things = said.filter((w) => wordsIn(w, kind).length > 0);
  if (kind?.many !== true || things.length === 0) return said.some((w) => isIn(namesOfRow(row), w));
  const own = [...namesOf(row.predicate, row.value, kind), ...namesIn(row.subject)];
  return things.some((w) => isIn(own, w));
}

/**
 * When what is new is of somebody or something else: "Lena stopped coaching the under-tens, Omar does it now". The
 * sentence names the person of the row and what the row says of them, or the thing of the row is the one that is gone.
 */
function isOfSubject(o: Over, row: Fact): boolean {
  const subject = row.subject === 'owner' ? [] : namesIn(row.subject);
  // The very thing, but for "the party's cancelled": the gardening is not the garden.
  const [said, thing] = [o.rest, row.subject].map((x) => namesIn(x.replace(/['’]s(?!\p{L})/giu, '')));
  const isIt = said !== undefined && said.length > 0 && said.every((w) => thing?.includes(w) === true);
  if ((o.class === 'gone' || o.class === 'off') && row.subject !== 'owner' && isIt)
    return !NOT_OURS.test(o.rest);
  const all = namesIn(o.sentence);
  const value = namesOf(row.predicate, row.value, predicateOf(row.predicate)).filter(
    (w) => !subject.includes(w),
  );
  return (
    all.some((w) => isIn(value, w)) &&
    (row.subject === 'owner' ? isOfSpeaker(o.clause) : all.some((w) => subject.includes(w)))
  );
}
/** Of somebody else, or one of several: "his boat", "a boat". */
const NOT_OURS = /(?<!\p{L})(?:his|her|their|an?|another|seine?n?|ihre?n?|eine?n?|un|una|sa|leur)(?!\p{L})/iu;

/** Whether words about paying settle a debt: by its person, its whole sum and its reason, when they name them. */
function isPaid(o: Over, row: Fact, words: string): boolean {
  const own = namesOfRow(row);
  const near = [o.rest, o.sentence].find((x) => namesIn(x).length > 0);
  if (near === undefined ? !namesIt(words, row) : !namesIn(near).every((w) => isIn(own, w))) return false;
  if (saysPart(o.rest) || saysShare(o.rest)) return false;
  const [paid, owed] = [paidIn(o), sumsIn(row.value).length > 0 ? sumsIn(row.value) : bareIn(row.value)];
  if (owed.length > 0 && !paid.every((sum) => owed.some((x) => isOneSum(sum, x)))) return false;
  const payer = whoPaid(o.clause);
  if (payer === null) return isOfSpeaker(o.sentence);
  return payer === (isOneSubject(row.subject, 'owner') ? (whoOwes(row.value) ?? 'me') : 'them');
}
/** All that the words about a payment count: the clause, and what follows it when that begins with a sum. */
function paidIn({ clause, sentence }: Over): Sum[] {
  const after = sentence.slice(Math.max(0, sentence.indexOf(clause)) + clause.length);
  const said = GOES_ON.test(after) ? `${clause} ${after}` : clause;
  return [...sumsIn(said), ...bareIn(said)];
}
const GOES_ON = /^\W*(?:(?:only|just|about|nur|erst)\s+)?(?:[$€£¥]\s?)?\d/iu;
/** Whether the words say of a debt that it is settled, whichever it is. */
export const saysPaid = (words: string, at: Place | null): boolean =>
  oversIn(words, at).some((o) => o.class === 'paid');
/** Whether a value says nothing but an end: "cancelled", "all paid back". */
export const isOnlyOver = (value: string): boolean =>
  value === '' ||
  (value.split(/\s+/).length <= 4 && namesIn(value).length === 0 && oversIn(value, null).length > 0);

// -- What only the owner can say

/** The rows of a medicine, an allergy or an illness that may have changed, when the words speak of a change or an end. */
function changed(s: Said, named: Fact | undefined, rows: readonly Fact[]): Fact[] {
  const kind = predicateOf(s.key);
  const own = rows.filter((f) => isOneSubject(f.subject, s.subject));
  const overs = oversIn(s.words, s.over === null ? null : s.at);
  const isOver = (f: Fact): boolean =>
    overs.some((o) => (o.class === 'stopped' || o.class === 'off') && namesIt(o.rest, f));
  if (s.over !== null) {
    if (named !== undefined && (isOver(named) || overs.some((o) => namesIn(o.rest).length === 0)))
      return [named];
    return own.filter(isOver);
  }
  if (named !== undefined && !isCared(s.key)) return isOver(named) ? [named] : [];
  if (isAdded(s) || (!isChange(s) && isKnownOf(s, own))) return [];
  const isMoved = (f: Fact): boolean =>
    isChange(s) ||
    isOver(f) ||
    (amountsIn(s.value).length > 0 && isSame(s, f, kind)) ||
    isInPlaceOf(s, f, kind);
  if (named !== undefined && isOneSubject(named.subject, s.subject) && isMoved(named)) return [named];
  // "The dose of Quokkaril" is about a medicine that somebody takes.
  const isThing = (f: Fact): boolean =>
    kind?.slug === 'medication' && namesOf(f.predicate, f.value, kind).includes(plain(s.subject));
  const isSum = amountsIn(s.value).length > 0;
  const clause = wordsIn(clauseAt(s.words, s.at, kind), kind);
  const isBare = isSum && clause.length === 0 && namesOf(s.key, s.value, kind).length === 0;
  return rows.filter(
    (f) =>
      (isThing(f) && isSum) ||
      (isOneSubject(f.subject, s.subject) &&
        (f.predicate === s.key ||
          isOneOf(s.key, f.predicate) ||
          (isBare && amountsIn(f.value).length > 0) ||
          isAmountOf(s, f, kind))),
  );
}
/** "I take the ramipril with breakfast" says nothing that is not known. */
export function isKnownOf(s: Said, rows: readonly Fact[]): boolean {
  const kind = predicateOf(s.key);
  const names = namesOf(s.key, s.value, kind);
  return (
    amountsIn(s.value).length === 0 &&
    names.length > 0 &&
    rows.some(
      (f) => isOneSubject(f.subject, s.subject) && isWithin(names, namesOf(f.predicate, f.value, kind)),
    )
  );
}
type Named = Pick<Fact, 'predicate' | 'value'>;
/** Whether a row names something that the other does not: "metformin instead of ramipril" is no new dose of ramipril. */
export function isOtherThing(now: Named, row: Named): boolean {
  const names = (f: Named): string[] => namesOf(f.predicate, f.value, predicateOf(f.predicate));
  return !isWithin(names(now), names(row));
}

// -- The words around a thing

const sentenceAt = (words: string, at: Place | null): string =>
  at === null ? '' : (sentencesOf(words).find((s) => s.start < at.end && at.start < s.end)?.text ?? '');
/** The place of the clause in which something stands, with the one before it when it names nothing itself. */
export function clausePlace(words: string, at: Place | null, kind: Predicate | undefined): Place | null {
  const sentence =
    at === null ? undefined : sentencesOf(words).find((s) => s.start < at.end && at.start < s.end);
  if (at === null || sentence === undefined) return null;
  const clauses = clausesOf(sentence.text);
  const first = clauses.findIndex((c) => sentence.start + c.end > at.start);
  const last = clauses.findLastIndex((c) => sentence.start + c.start < at.end);
  const from = (n: number): Place => ({
    start: sentence.start + (clauses[n]?.start ?? 0),
    end: sentence.start + (clauses[last]?.end ?? sentence.text.length),
  });
  const own = from(first);
  return first > 0 && wordsIn(words.slice(own.start, own.end), kind).length === 0 ? from(first - 1) : own;
}
export function clauseAt(words: string, at: Place | null, kind: Predicate | undefined): string {
  const place = clausePlace(words, at, kind);
  return place === null ? '' : words.slice(place.start, place.end);
}
