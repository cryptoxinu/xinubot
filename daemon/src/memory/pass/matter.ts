import {
  type Predicate,
  amountsIn,
  besideAmounts,
  dayTimeIn,
  isOneKey,
  oftenIn,
  predicateOf,
  secondOf,
  shownKey,
} from '../predicates.ts';
import { holds, plain } from '../tombstones.ts';
import type { Fact } from '../types.ts';
import { clausesOf, sentencesOf } from './own-words.ts';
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

/** Small words that are no part of a name. What is left of "I'm" is none either (`bared`). */
const SMALL = new Set('a i x at in on am pm im my up go oh mr ms dr vs'.split(' '));
/** A text without its amounts, in which "vitamin B 12" is the "vitamin b12" of others. */
const bared = (text: string): string =>
  plain(
    amountsIn(text)
      .reduce((left, amount) => left.replace(amount, ' '), text)
      .replace(/['’]\p{L}{1,2}(?!\p{L})/gu, ' '),
  ).replace(/(?<![\p{L}\p{N}])(\p{L}) (\d{1,2})(?![\p{L}\p{N}])/gu, '$1$2');
/** "Vitamin A" and "hepatitis A": this letter is a word of its own elsewhere. */
const LETTER_A = /(?<=\p{L}{3}[ -])A(?![\p{L}\p{N}])/u;

/** The words for a kind of thing. "Takes" and "take" are one of them. */
function kindOf(predicate: string): ReadonlySet<string> {
  const kinds = [headOf(predicate).replaceAll('_', ' '), ...(predicateOf(predicate)?.same ?? [])];
  return new Set(kinds.flatMap((w) => plain(w).split(' ')).flatMap((w) => [w, w.replace(/s$/, '')]));
}
/** "My ramipril is 10 mg now": words that say this alone, so that code needs no model to know what they mean. */
function saysJust(names: readonly string[], predicate: string, words: string): boolean {
  const kind = kindOf(predicate);
  const all = bared(besideAmounts(words)).match(/[\p{L}\p{N}]+/gu) ?? [];
  return all.every((w) => names.includes(w) || kind.has(w) || /^(?:i|my|is|it|its)$/.test(w));
}

/**
 * The words that tell a thing from others of its kind: its name in the key and in the value, without its amount. A short
 * part counts as any other: vitamin C is not vitamin D, and type 1 is not type 2.
 */
function namesOf({ predicate, value }: Named): string[] {
  const kind = kindOf(predicate);
  const said = [secondOf(predicate).replaceAll('_', ' '), besideAmounts(value)].flatMap((text) => {
    const words = bared(text).match(/[\p{L}\p{N}]+/gu) ?? [];
    return words.filter((w, n) => {
      if (/^\d+$/.test(w))
        return /\p{L}/u.test(words[n - 1] ?? '') && !/^(?:times|x)$/.test(words[n + 1] ?? '');
      return !kind.has(w) && !SMALL.has(w) && (w.length === 1 || !saysLittle(w));
    });
  });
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
  /** One of these is meant, and the words do not say which. */
  ask: Fact[];
  /** These may be over, and nobody could say so: told together with what is new. */
  beside: Fact[];
}
/** Where the names of things are looked for: the clause that says it, all the words, and what the bot said before. */
export interface Around {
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

/** "The dose of Quokkaril" is about a medicine that the owner takes. Null: it is about somebody else. */
export function saidOfOwner(said: Valued, rows: readonly Fact[]): Valued | null {
  if (isOneSubject(said.subject, 'owner')) return said;
  const isThing = rows.some((f) => isOneSubject(f.subject, 'owner') && isNamedAs(said, f));
  return isThing ? { ...said, subject: 'owner', value: `${said.value} ${said.subject}`.trim() } : null;
}

/**
 * What the words call the thing that something is said of. `isNamed`: the name that the reading gives stands there, or before
 * it; one that only the reading gives may be a guess, and then only the names in the clause itself count.
 */
function namedIn(
  said: Valued,
  alike: readonly Fact[],
  { words, previous, ...around }: Around,
): { names: string[]; isNamed: boolean } {
  const clause = around.clause === '' ? words : around.clause;
  const own = namesOf(said);
  const context = `${words}\n${previous}`;
  const isTold = (f: Fact): boolean => isToldIn(namesOf(f), context);
  const isNamed =
    isIn(own, clause) ||
    (isIn(own, context) && alike.filter(isTold).every((f) => isWithin(own, namesOf(f))));
  return { names: isNamed ? own : namesOf({ predicate: headOf(said.predicate), value: clause }), isNamed };
}
const alikeOf = (said: Valued, rows: readonly Fact[]): Fact[] =>
  rows.filter((f) => isOneSubject(f.subject, 'owner') && headOf(f.predicate) === headOf(said.predicate));
/** Whether the owner's words give a dose and name no medicine at all: "the dose is 10 mg now". */
export const isOfNothing = (said: Valued, rows: readonly Fact[], around: Around): boolean =>
  isOneSubject(said.subject, 'owner') &&
  amountsIn(said.value).length > 0 &&
  namedIn(said, alikeOf(said, rows), around).names.length === 0;

/**
 * What the owner's words about their own health do to the rows that are known. Something new is added and ends nothing. The
 * very same medicine with another dose takes the place of that dose, unless the words are found to say no such thing; when no
 * model could say, only where they say nothing else.
 * Anything else is over only where the words name it and say so, and where they do not say which one is meant, the owner is
 * asked.
 */
export function endsOf(
  said: Valued,
  isEnd: boolean,
  known: readonly Fact[],
  around: Around,
  answerOf: (f: Fact) => Answered,
): Ends {
  const is =
    (...answers: Answered[]) =>
    (f: Fact): boolean =>
      answers.includes(answerOf(f));
  const rows = known.filter((f) => isOneSubject(f.subject, 'owner'));
  if (predicateOf(said.predicate)?.many !== true) {
    const own = rows.filter((f) => isOneKey(said.predicate, f.predicate));
    return { over: own.filter(is('over')), ask: [], beside: own.filter((f) => !is('over')(f)) };
  }
  const alike = alikeOf(said, rows);
  const open = alike.filter((f) => !is('later', 'stays')(f));
  const later = alike.filter(is('later'));
  const clause = around.clause === '' ? around.words : around.clause;
  const isTold =
    (text: string) =>
    (f: Fact): boolean =>
      isToldIn(namesOf(f), text);
  // Those that the nearest words name, or all of them where nothing names one.
  const near = (of: Fact[]): Fact[] =>
    [clause, around.words, around.previous].map((x) => of.filter(isTold(x))).find((x) => x.length > 0) ?? of;
  const own = namesOf(said);
  const { names: named, isNamed } = namedIn(said, alike, around);

  if (isEnd) {
    const isMeant = (f: Fact): boolean => isWithin(own, namesOf(f)) || isTold(own.join(' '))(f);
    const meant = isNamed ? open.filter(isMeant) : near(open);
    if (!isNamed && meant.length > 1 && !meant.every(isTold(clause)))
      return { over: [], ask: meant, beside: later };
    return {
      over: meant.filter(is('over')),
      ask: [],
      beside: [...meant.filter(is('not_said', null)), ...later],
    };
  }

  const hasAmount = amountsIn(said.value).length > 0;
  const dosed = hasAmount ? open.filter((f) => amountsIn(f.value).length > 0) : [];
  // "10 mg", where that is known beside "5 mg" of the one medicine there is: the owner has said which of the two it is.
  const { again } = around;
  const isRepeated =
    named.length === 0 &&
    again !== undefined &&
    saysJust([], said.predicate, clause) &&
    dosed.every((f) => isOneName(namesOf(f), namesOf(again)));
  const same = isRepeated ? dosed : dosed.filter((f) => isOneName(named, namesOf(f)));
  const isSame = same.length > 0;
  const isBare = named.length === 0 && !isSame;
  // A name that is only a part of the other can be of another thing, and no answer of a model is enough there.
  const isPart = (f: Fact): boolean =>
    !isSame &&
    (isNamed
      ? isPartOf(own, namesOf(f))
      : namesOf(f).some((w) => named.includes(w)) && !isWithin(namesOf(f), named));
  const parts = (hasAmount ? dosed : open).filter(isPart);
  const dose = isSame ? same : isNamed ? parts : near(dosed);
  const at = dayTimeIn(said.value) || dayTimeIn(clause);
  const isAt = (f: Fact): boolean => at !== '' && dayTimeIn(f.value) === at;
  const fits = dose.filter((f) => at === '' || dayTimeIn(f.value) === '' || isAt(f) || is('over')(f));
  const news = (fits.some(isAt) ? fits.filter(isAt) : fits).filter((f) => !hasAmount || isNewDose(said, f));
  // Which of several is meant no model can tell where the words do not, so there its "not said" says nothing.
  const meant = isBare && news.length > 1 ? news : news.filter((f) => !is('not_said')(f));
  const isUnclear =
    meant.some((f) => is('over')(f) && isPart(f)) ||
    // Nobody could say it, and the words say more than the name and the dose: "my doctor wants to raise ramipril to 10 mg".
    (meant.some(is(null)) && (isBare || (isSame && !saysJust(named, said.predicate, clause)))) ||
    (meant.length > 1 && (isBare || isSame || (!isNamed && meant.some(is('over', null)))));
  if (isUnclear) return { over: [], ask: meant, beside: later };
  // "Metformin instead of ramipril": the words name the other one too.
  const isOther = (f: Fact): boolean =>
    !dose.includes(f) && !isWithin(namesOf(f), own) && isTold(around.words)(f);
  const all = [...meant, ...(isNamed ? open.filter(isOther) : [])];
  const isOver = (f: Fact): boolean => is('over')(f) || (isSame && meant.includes(f));
  return {
    over: all.filter(isOver),
    ask: [],
    beside: [...all.filter((f) => !isOver(f) && is(null)(f)), ...later],
  };
}
const isNewDose = (now: Named, row: Named): boolean => {
  const [is, was] = [now, row].map((f) => amountsIn(f.value).map(plain).join(' '));
  const often = oftenIn(now.value);
  return is !== was || (often !== '' && often !== oftenIn(row.value));
};
/** What such words could end or ask about, whatever a model says of it. */
export function mayEnd(endsBy: (answerOf: (f: Fact) => Answered) => Ends): Fact[] {
  const { over, ask } = endsBy(() => 'over');
  return [...over, ...ask];
}
const keyOf = ({ predicate }: Named): string[] => namesOf({ predicate, value: '' });
/** "I take 5 mg of ramipril", where that is known with how often. */
export const isKnownDose = (said: Valued, rows: readonly Fact[]): boolean =>
  amountsIn(said.value).length > 0 &&
  rows.some(
    (f) =>
      isOneSubject(f.subject, said.subject) &&
      (isOneName(namesOf(said), namesOf(f)) || isOneName(keyOf(said), keyOf(f))) &&
      !isNewDose(said, f),
  );
/** "I take the ramipril with breakfast" says nothing that is not known. */
export function isKnownOf(said: Valued, rows: readonly Fact[]): boolean {
  if (amountsIn(said.value).length > 0) return false;
  const isOne = (f: Fact): boolean => {
    const [all, whole] = [namesOf(said), namesOf(f)];
    if (predicateOf(f.predicate)?.each !== true) return all.length > 0 && isWithin(all, whole);
    // Of a medicine the whole name is known, or it is another one.
    const name = keyOf(f).length > 0 ? keyOf(f) : whole;
    return (
      [all, keyOf(said)].some((names) => isWithin(names, whole) && isWithin(name, names)) && name.length > 0
    );
  };
  return rows.some((f) => isOneSubject(f.subject, said.subject) && isOne(f));
}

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
