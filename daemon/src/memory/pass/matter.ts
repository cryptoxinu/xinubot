import {
  type Predicate,
  amountsIn,
  besideAmounts,
  areApart,
  dayTimeIn,
  isOneKey,
  oftenIn,
  predicateKey,
  predicateOf,
  secondOf,
  shownKey,
  whenIn,
  withoutWhen,
} from '../predicates.ts';
import { holds, plain } from '../tombstones.ts';
import type { Fact } from '../types.ts';
import { clausesOf, sentencesOf } from './own-words.ts';
import {
  type Sentence,
  bared,
  givenIn,
  isAdded,
  isFiller,
  isPointing,
  isReplaced,
  saysNews,
  saysOver,
} from './plainly.ts';
import { type Place, saysLittle } from './phrases.ts';

export const isCared = (key: string): boolean => predicateOf(key)?.sensitive === 'health';
/**
 * What no answer of a model settles: the health of somebody else, which the owner settles on a card, and what is protected
 * and of a kind that code does not know, as it may be health. Of their own health the owner's words are enough (`endsOf`).
 */
export const isTheirs = (f: Pick<Fact, 'predicate' | 'sensitive'>, now: { ends?: unknown }): boolean =>
  predicateOf(f.predicate) === undefined ? f.sensitive : isCared(f.predicate) && now.ends === undefined;
/** No reading settles anything about money. */
export const isMoney = (key: string): boolean => predicateOf(key)?.sensitive === 'money';
export const isDebt = (key: string): boolean => predicateOf(key)?.slug === 'debt';
export const isOneSubject = (a: string, b: string): boolean => plain(a) === plain(b);
const headOf = (key: string): string => key.split('/')[0]?.toLowerCase() ?? '';

type Valued = Pick<Fact, 'subject' | 'predicate' | 'value'>;
type Named = Pick<Fact, 'predicate' | 'value'>;

/** Small words that are no part of a name. */
const SMALL = new Set('a i x at in on am pm im my up go oh mr ms dr vs'.split(' '));
/** "Vitamin A" and "hepatitis A": this letter is a word of its own elsewhere. */
const LETTER_A = /(?<=\p{L}{3}[ -])A(?![\p{L}\p{N}])/u;

/** The words for a kind of thing. "Takes" and "take" are one of them. */
function kindOf(predicate: string): ReadonlySet<string> {
  const kinds = [headOf(predicate).replaceAll('_', ' '), ...(predicateOf(predicate)?.same ?? [])];
  return new Set(kinds.flatMap((w) => plain(w).split(' ')).flatMap((w) => [w, w.replace(/s$/, '')]));
}

/**
 * The words that tell a thing from others of its kind: its name in the key and in the value, without its amount. A short
 * part counts as any other: vitamin C is not vitamin D, and type 1 is not type 2.
 */
function namesOf({ predicate, value }: Named): string[] {
  const kind = kindOf(predicate);
  const said = [secondOf(predicate).replaceAll('_', ' '), besideAmounts(withoutWhen(value))].flatMap(
    (text) => {
      const words = bared(text).match(/[\p{L}\p{N}]+/gu) ?? [];
      return words.filter((w, n) => {
        if (/^\d+$/.test(w))
          return /\p{L}/u.test(words[n - 1] ?? '') && !/^(?:times|x)$/.test(words[n + 1] ?? '');
        return !kind.has(w) && !SMALL.has(w) && (w.length === 1 || !saysLittle(w));
      });
    },
  );
  return [...new Set([...said, ...(LETTER_A.test(value) ? ['a'] : [])])];
}
const isWithin = (a: readonly string[], b: readonly string[]): boolean => a.every((w) => b.includes(w));
/** Insulin is not the insulin glargine that somebody takes beside it, and codeine is not what it is a part of. */
const isOneName = (a: readonly string[], b: readonly string[]): boolean =>
  a.length > 0 && isWithin(a, b) && isWithin(b, a);
const isPartOf = (a: readonly string[], b: readonly string[]): boolean =>
  a.length > 0 && b.length > 0 && !isOneName(a, b) && (isWithin(a, b) || isWithin(b, a));
/** "The dose of Quokkaril" is about a medicine that somebody takes. */
const isNamedAs = ({ subject, predicate }: Valued, f: Fact): boolean => {
  const names = namesOf({ predicate: headOf(predicate), value: subject });
  return names.length > 0 && isWithin(names, namesOf(f));
};
/** Whether a row names something that the other does not: "metformin instead of ramipril" is no new dose of ramipril. */
export const isOtherThing = (now: Named, row: Named): boolean => !isWithin(namesOf(now), namesOf(row));
/** Whether words say nothing beside an amount of a kind of thing: "the dose is 10 mg now". */
export const namesNothing = (of: Named): boolean => namesOf(of).length === 0;
/** Whether something said has the name of what a row is about, whatever else it says. */
export const isNameIn = (row: Named, said: Named): boolean =>
  namesOf(row).length > 0 && isWithin(namesOf(row), namesOf(said));

/**
 * Whether two sayings may be about one matter, so that they are told together. Whom somebody owes is part of a debt, and
 * where somebody lives says nothing of where they work.
 */
export function isOneMatter(now: Valued, row: Valued): boolean {
  if (!isOneSubject(now.subject, row.subject)) return false;
  if (isDebt(now.predicate) || isDebt(row.predicate))
    return shownKey(now.predicate).toLowerCase() === shownKey(row.predicate).toLowerCase();
  const [a, b] = [predicateOf(now.predicate), predicateOf(row.predicate)];
  const isAlone = (k: Predicate | undefined): boolean => k !== undefined && !k.many && k.slug !== 'status';
  return a === b || !(isAlone(a) && isAlone(b));
}
/** The rows that something said to be over speaks of, when the reading names none: of its kind, and of its thing. */
export function endedBy(said: Valued, rows: readonly Fact[]): Fact[] {
  const kind = predicateOf(said.predicate);
  const own = rows.filter(
    (f) => isOneSubject(f.subject, said.subject) && headOf(f.predicate) === headOf(said.predicate),
  );
  if (kind?.many !== true) return own.filter((f) => shownKey(f.predicate) === shownKey(said.predicate));
  if (isDebt(said.predicate)) return own.filter((f) => isOneMatter(said, f));
  const names = namesOf(said);
  return own.filter((f) => names.length > 0 && (isWithin(names, namesOf(f)) || isWithin(namesOf(f), names)));
}
/**
 * The medicines, allergies or illnesses that the owner is asked about when something new is said: a new amount of one, and
 * what the reading names. An illness beside another that the owner's `words` do not mention is only told with it.
 */
export function changedBy(
  said: Valued,
  named: Fact | undefined,
  rows: readonly Fact[],
  words: string,
): Fact[] {
  const isAmount = amountsIn(said.value).length > 0;
  const isBare = isAmount && namesOf(said).length === 0;
  const isMentioned = (f: Fact): boolean => namesOf(f).some((w) => holds(plain(words), w));
  const isOne = (f: Fact): boolean => {
    if (headOf(f.predicate) !== headOf(said.predicate)) return false;
    if (!isOneSubject(f.subject, said.subject)) return isAmount && isNamedAs(said, f);
    const isMeant = isAmount || predicateOf(f.predicate)?.many !== true || isMentioned(f);
    if ((f.id === named?.id && isMeant) || (isBare && amountsIn(f.value).length > 0)) return true;
    return (isAmount || predicateOf(f.predicate)?.many !== true) && endedBy(said, [f]).length > 0;
  };
  const all = [...(named === undefined ? [] : [named]), ...rows].map((f): [string, Fact] => [f.id, f]);
  return [...new Map(all).values()].filter(isOne);
}

// -- What the owner says of their own health

/**
 * What a model says of a row, as far as code believes it: it is over now, it is from a day to come, it stays, or the words
 * say nothing of it. Null: there is no answer that counts.
 */
export type Answered = 'over' | 'later' | 'stays' | 'not_said' | null;
export interface Ends {
  /** These are over now, without a question. */
  over: Fact[];
  /** One of these is meant, or may be, and the owner says it. */
  ask: Fact[];
  /** These may be over, and nobody could say so: told together with what is new. */
  beside: Fact[];
  /** It stands against nothing: another dose at another time of day, or one more. */
  isApart?: true;
  /** What was said is no value of its own, and is kept in the owner's sentence. */
  isSentence?: true;
}
/** Where the names of things are looked for. */
export interface Around {
  sentence: Sentence;
  /** The clause that says it, all the words, and what the bot said before. */
  clause: string;
  words: string;
  previous: string;
  /** The known row that says the very same. */
  again?: Fact;
}
const isIn = (names: readonly string[], text: string): boolean =>
  names.length > 0 && names.every((w) => holds(bared(text), w));
/** The same of a thing that is known: a single letter counts only beside the word before it, as one stands by chance. */
const isToldIn = (names: readonly string[], text: string): boolean =>
  isIn(
    names.map((w, n) => (w.length === 1 && n > 0 ? `${names[n - 1] ?? ''} ${w}` : w)),
    text,
  );
/** The rows that a text names, and of insulin glargine and insulin the longer one. */
function toldIn(rows: readonly Fact[], text: string): Fact[] {
  const told = rows.filter((f) => isToldIn(namesOf(f), text));
  return told.filter((f) => !told.some((x) => isLonger(namesOf(x), namesOf(f))));
}
const isLonger = (a: readonly string[], b: readonly string[]): boolean => isWithin(b, a) && !isWithin(a, b);

/** "The dose of Quokkaril" is about a medicine that the owner takes. Null: it is about somebody else. */
export function saidOfOwner(said: Valued, rows: readonly Fact[]): Valued | null {
  if (isOneSubject(said.subject, 'owner')) return said;
  const isThing = rows.some((f) => isOneSubject(f.subject, 'owner') && isNamedAs(said, f));
  return isThing ? { ...said, subject: 'owner', value: `${said.value} ${said.subject}`.trim() } : null;
}
const alikeOf = (said: Valued, rows: readonly Fact[]): Fact[] =>
  rows.filter((f) => isOneSubject(f.subject, 'owner') && headOf(f.predicate) === headOf(said.predicate));

/** What the words themselves name, whatever a reading calls it. */
interface Naming {
  names: readonly string[];
  /** The known rows that can be meant, before any answer of a model. */
  rows: Fact[];
  /** Nothing is named here: the words only point, and code sees which one row that can be. */
  isBare: boolean;
  /** Code knows the name, or that there is just one that can be meant. */
  isSure: boolean;
}
function namingOf(said: Valued, isEnd: boolean, alike: readonly Fact[], around: Around): Naming {
  const { sentence, words, previous } = around;
  const here = isEnd || around.clause === '' ? sentence.text || words : around.clause;
  const own = namesOf(said);
  const told = toldIn(alike, here);
  if (isIn(own, here)) {
    // The words say "insulin glargine", and the reading only "insulin".
    const longer = told.filter((f) => isLonger(namesOf(f), own));
    const names = longer.length === 1 ? namesOf(longer[0]!) : own;
    return { names, rows: alike.filter((f) => isOneName(names, namesOf(f))), isBare: false, isSure: true };
  }
  // The reading names something else than the words do.
  const [first, ...others] = told;
  if (first !== undefined)
    return { names: namesOf(first), rows: told, isBare: false, isSure: others.length === 0 };
  // "It is 10 mg now", after the bot has asked about one of them.
  const dosed = isEnd ? [...alike] : alike.filter((f) => amountsIn(f.value).length > 0);
  for (const text of [words, previous]) {
    const near = toldIn(alike, text);
    if (isIn(own, text) && near.every((f) => isOneName(own, namesOf(f))))
      return { names: own, rows: near, isBare: false, isSure: true };
    if (near.length > 0)
      return {
        names: [],
        rows: near.filter((f) => dosed.includes(f)),
        isBare: true,
        isSure: !isIn(own, text),
      };
  }
  const rest = words.replace(sentence.text, ' ');
  return { names: [], rows: dosed, isBare: true, isSure: isFiller(rest) && previous.trim() === '' };
}
/**
 * The key under which something is kept: a name that the words do not hold is a guess of the reading, and is never kept,
 * whether or not anything is known that it could be.
 */
export function keyIn(said: Valued, rows: readonly Fact[], around: Around): string {
  if (keyOf(said).length === 0) return said.predicate;
  const { names, rows: found } = namingOf(said, false, alikeOf(said, rows), around);
  if (isOneName(namesOf(said), names)) return said.predicate;
  const [one] = found.filter((f) => isOneName(names, namesOf(f)));
  return one?.predicate ?? predicateKey(headOf(said.predicate), said.value);
}

const NOTHING: Ends = { over: [], ask: [], beside: [] };
const isNo = (a: Answered): boolean => a === 'stays' || a === 'not_said';
const bareAmount = (amount: string): string => plain(amount).replace(/\s+/g, '');

/**
 * What the owner's words about their own health do to the rows that are known. A row is changed or over without a question
 * only where code can show all of it: the words name that very thing with its whole name, or only one can be meant, they
 * are a plain statement (`plainly.ts`), and they do not say that it comes beside. A model can only take that away. Where one
 * of these is missing, what is new is added beside, or there is one question.
 */
export function endsOf(
  said: Valued,
  isEnd: boolean,
  known: readonly Fact[],
  around: Around,
  answerOf: (f: Fact) => Answered,
): Ends {
  const rows = known.filter((f) => isOneSubject(f.subject, 'owner'));
  if (predicateOf(said.predicate)?.many !== true) {
    const own = rows.filter((f) => isOneKey(said.predicate, f.predicate));
    const isOver = (f: Fact): boolean => answerOf(f) === 'over';
    return { over: own.filter(isOver), ask: [], beside: own.filter((f) => !isOver(f)) };
  }
  const alike = alikeOf(said, rows);
  return isEnd ? overBy(said, alike, around, answerOf) : newsOf(said, alike, around, answerOf);
}

function overBy(said: Valued, alike: readonly Fact[], around: Around, answerOf: (f: Fact) => Answered): Ends {
  const naming = namingOf(said, true, alike, around);
  const { names, isBare } = naming;
  const known = toldIn(alike, around.sentence.text).map(namesOf);
  const { isPlain, amounts, says } = saysOver(around.sentence, { names, known, isDose: isDoseOf(said) });
  const isDosed = (f: Fact): boolean => amountsIn(f.value).some((a) => amounts.includes(bareAmount(a)));
  const parts = alike.filter((f) => isPartOf(names, namesOf(f)));
  const isWhole = naming.rows.length > 0;
  const meant = isWhole ? naming.rows : parts;
  const found = amounts.length > 0 && meant.some(isDosed) ? meant.filter(isDosed) : meant;
  if (isBare && !isPlain && !isPointing(around.sentence.text)) return NOTHING;
  const isShown =
    isPlain &&
    isWhole &&
    naming.isSure &&
    (isBare || isToldIn(names, says)) &&
    (amounts.length === 0 || found.every(isDosed));
  return decided(found, isShown, answerOf, (f, a) =>
    a === 'later' || a === 'not_said' ? { ...NOTHING, beside: [f] } : NOTHING,
  );
}
/** One row that code can show is changed, unless a model says no. More than one, or one that it cannot show, is asked about. */
function decided(
  rows: readonly Fact[],
  isShown: boolean,
  answerOf: (f: Fact) => Answered,
  otherwise: (f: Fact, a: Answered) => Ends,
): Ends {
  const [one, ...more] = rows;
  if (one === undefined) return NOTHING;
  const answer = answerOf(one);
  if (more.length > 0)
    return isShown || !rows.every((f) => isNo(answerOf(f)))
      ? { ...NOTHING, ask: [...rows] }
      : otherwise(one, 'stays');
  if (answer === 'later' || isNo(answer)) return otherwise(one, answer);
  return isShown ? { ...NOTHING, over: [one] } : { ...NOTHING, ask: [one] };
}

function newsOf(said: Valued, alike: readonly Fact[], around: Around, answerOf: (f: Fact) => Answered): Ends {
  const { sentence, again } = around;
  const clause = around.clause === '' ? sentence.text : around.clause;
  const naming = namingOf(said, false, alike, around);
  const { names } = naming;
  const told = toldIn(alike, sentence.text).filter((f) => !isOneName(names, namesOf(f)));
  const isDose = isDoseOf(said);
  const [amount, ...more] = amountsIn(said.value).map(bareAmount);
  const isPlain =
    saysNews(sentence, { names, known: told.map(namesOf), isDose }) &&
    more.length === 0 &&
    givenIn(clause).every((a) => a === amount);
  const comesBeside = isAdded(clause);

  // "Candesartan instead of ramipril": the words say of the other one that this takes its place.
  const named = names.length === 0 || naming.isBare ? [] : told;
  const left = named.filter((f) => isPlain && !comesBeside && isReplaced(sentence.text, namesOf(f)));
  const gone = left.filter((f) => answerOf(f) !== 'later' && !isNo(answerOf(f)));
  const doubted = named.filter((f) => !left.includes(f) && answerOf(f) === 'over');
  const rest: Ends =
    gone.length > 0 ? { ...NOTHING, over: gone } : { ...NOTHING, ask: comesBeside ? [] : doubted };
  if (amount === undefined) return rest;

  const dosed = naming.rows.filter((f) => amountsIn(f.value).length > 0);
  if (naming.isBare && !isPlain && !isPointing(clause)) return NOTHING;
  if (comesBeside) return besideThem(said, dosed, naming.isBare || !isPlain);
  const mine = dosed.filter((f) => !areApart(said.value, f.value));
  // At another time of day it is another dose.
  if (mine.length === 0 && dosed.length > 0)
    return isPlain ? { ...NOTHING, isApart: true } : { ...NOTHING, isSentence: true };
  const isAt = (f: Fact): boolean => dayTimeIn(said.value) !== '' && !isEarly(said, f);
  const meant = (mine.some(isAt) ? mine.filter(isAt) : mine).filter((f) => isNewDose(said, f));
  if (meant.length === 0)
    return naming.isBare || dosed.length > 0 ? rest : partly(said, names, alike, answerOf, rest);
  // "10 mg", where that is known beside "5 mg" of the same medicine: the owner has said which of the two it is.
  const isOther =
    again !== undefined && naming.isBare && !meant.every((f) => isOneName(namesOf(f), namesOf(again)));
  const own = decided(meant, isPlain && naming.isSure && !isOther, answerOf, (f, a) =>
    a === 'later' || isPlain ? { ...NOTHING, beside: [f] } : { ...NOTHING, isSentence: true },
  );
  return own.over.length > 0 ? { ...own, over: [...own.over, ...rest.over] } : own;
}
const isDoseOf = (said: Valued): boolean => predicateOf(said.predicate)?.each === true;
const isEarly = (said: Valued, f: Fact): boolean => dayTimeIn(f.value) !== dayTimeIn(said.value);
/** "I also take 10 mg in the evening". One more of the same, with nothing that tells it apart, is kept in their words. */
function besideThem(said: Valued, dosed: readonly Fact[], isUnclear: boolean): Ends {
  if (dosed.length === 0 && !isUnclear) return NOTHING;
  const isTold = dosed.every((f) => areApart(said.value, f.value) || isNewDose(said, f));
  return isUnclear || !isTold ? { ...NOTHING, isSentence: true } : { ...NOTHING, isApart: true };
}
/** Insulin and insulin glargine can be two, and "my glargine" can be the one: no row ends by it. */
function partly(
  said: Valued,
  names: readonly string[],
  alike: readonly Fact[],
  answerOf: (f: Fact) => Answered,
  rest: Ends,
): Ends {
  const parts = alike.filter((f) => amountsIn(f.value).length > 0 && isPartOf(names, namesOf(f)));
  const ask = parts.filter((f) => answerOf(f) === 'over' && isNewDose(said, f));
  if (rest.over.length > 0 || ask.length === 0)
    return { ...rest, beside: parts.filter((f) => answerOf(f) === null) };
  return { ...NOTHING, ask };
}
const isNewDose = (now: Named, row: Named): boolean => {
  const [is, was] = [now, row].map((f) => amountsIn(f.value).map(bareAmount).join(' '));
  const often = oftenIn(now.value);
  return is !== was || (often !== '' && often !== oftenIn(row.value));
};
/** What such words could end or ask about, whatever a model says of it. */
export function mayEnd(endsBy: (answerOf: (f: Fact) => Answered) => Ends): Fact[] {
  const all = [endsBy(() => 'over'), endsBy(() => null)].flatMap((e) => [...e.over, ...e.ask, ...e.beside]);
  return [...new Map(all.map((f) => [f.id, f])).values()];
}
const keyOf = ({ predicate }: Named): string[] => namesOf({ predicate, value: '' });
/** A dose with how often and at what time of day it is taken, as its clause says it. */
export function withWhen(value: string, clause: string): string {
  if (amountsIn(value).length !== 1 || givenIn(clause).length !== 1) return value;
  const more = whenIn(clause).filter((w) => !holds(plain(value), plain(w)));
  return [value, ...more].join(' ');
}
/** The dose of a value alone, with how often it is taken. */
export const doseIn = (value: string): string =>
  [...amountsIn(value).slice(0, 1), ...whenIn(value)].join(' ');
/** Whether a statement and these rows are of the very same thing, by its whole name. */
export const areOfOne = (said: Valued, rows: readonly Fact[]): boolean =>
  rows.every((f) => namesNothing(said) || isOneName(namesOf(said), namesOf(f)));

/** Whether a row says already what is said: "I take 5 mg of ramipril", where that is known with how often. */
export const isKnownDose = (said: Valued, rows: readonly Fact[]): boolean =>
  amountsIn(said.value).length > 0 &&
  rows.some(
    (f) =>
      isOneSubject(f.subject, said.subject) &&
      isOneName(namesOf(said), namesOf(f)) &&
      !isNewDose(said, f) &&
      !areApart(said.value, f.value),
  );
/** The same of "I take the ramipril with breakfast". Milk is not almond milk: only the whole name is the same thing. */
export const isKnownOf = (said: Valued, rows: readonly Fact[]): boolean =>
  amountsIn(said.value).length === 0 &&
  rows.some((f) => isOneSubject(f.subject, said.subject) && isOneName(namesOf(said), namesOf(f)));

// -- The words around a thing

const OWED_TO_ME =
  /(?<!\p{L})(?:owes? (?:me|us)|schulde[nt]? (?:mir|uns)|me debe|me doit|mi deve)(?!\p{L})/iu;
const OWED_BY_ME =
  /(?<!\p{L})(?:i|we)(?: \p{L}+)? owe(?!\p{L})|(?<!\p{L})(?:ich schulde|schulde ich)(?!\p{L})/iu;
/** Who owes, in words about a debt: the owner, somebody else, or it is not said. */
export const whoOwes = (text: string): 'me' | 'them' | null =>
  OWED_TO_ME.test(text) ? 'them' : OWED_BY_ME.test(text) ? 'me' : null;

/** The place of the clause in which something stands, with the one before it when it names nothing itself. */
export function clausePlace(words: string, at: Place | null): Place | null {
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
  return first > 0 && saysLittle(besideAmounts(words.slice(own.start, own.end))) ? from(first - 1) : own;
}
export function clauseAt(words: string, at: Place | null): string {
  const place = clausePlace(words, at);
  return place === null ? '' : words.slice(place.start, place.end).replace(/^[\s,;]+|[\s,;.!]+$/gu, '');
}

const UNIT_OF_TIME = `(?:hour|day|week|fortnight|month|quarter|year|night|session|stunde|tag|woche|monat|quartal|jahr|nacht)`;
const PERIOD = new RegExp(
  `^\\s*(?:/\\s?${UNIT_OF_TIME}|(?:per|an?|each|every|pro|im|je|am)\\s+${UNIT_OF_TIME}|p\\.?\\s?[am]\\.?|(?:hour|dai|week|month|quarter|year)ly|(?:stünd|täg|wöchent|monat|jähr)lich|annually|brutto|netto|gross|net)(?!\\p{L})`,
  'iu',
);
/** An amount with what follows it in the owner's words: for how long it is, before tax or after it. */
export function withPeriod(words: string, at: Place | null, value: string): string {
  if (at === null || amountsIn(value).length === 0) return value;
  let end = at.end;
  for (let m = PERIOD.exec(words.slice(end)); m !== null; m = PERIOD.exec(words.slice(end)))
    end += m[0].length;
  return end === at.end ? value : `${value}${words.slice(at.end, end)}`;
}
