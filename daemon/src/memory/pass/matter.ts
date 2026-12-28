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
import { UNSPACED, holds, plain } from '../tombstones.ts';
import type { Fact } from '../types.ts';
import { clausesOf, sentencesOf } from './own-words.ts';
import { type Place, saysLittle } from './phrases.ts';

export const isCared = (key: string): boolean => predicateOf(key)?.sensitive === 'health';
/**
 * What no answer of a model settles: the health of somebody else, which the owner settles on a card, and what is protected
 * and of a kind that code does not know, as it may be health. Of their own health the owner's words are enough (`endsOf`).
 */
export const isTheirs = (
  f: Pick<Fact, 'predicate' | 'sensitive'>,
  now: { ends?: unknown },
): boolean =>
  predicateOf(f.predicate) === undefined ? f.sensitive : isCared(f.predicate) && now.ends === undefined;
/** No reading settles anything about money. */
export const isMoney = (key: string): boolean => predicateOf(key)?.sensitive === 'money';
export const isDebt = (key: string): boolean => predicateOf(key)?.slug === 'debt';
export const isOneSubject = (a: string, b: string): boolean => plain(a) === plain(b);
const headOf = (key: string): string => key.split('/')[0]?.toLowerCase() ?? '';

type Valued = Pick<Fact, 'subject' | 'predicate' | 'value'>;
type Named = Pick<Fact, 'predicate' | 'value'>;

/** The words that tell a thing from others of its kind: its name in the key and in the value, without its amount. */
function namesOf({ predicate, value }: Named): string[] {
  const kinds = [headOf(predicate).replaceAll('_', ' '), ...(predicateOf(predicate)?.same ?? [])];
  // "Takes" and "take" are one word of the kind.
  const kind = new Set(kinds.flatMap((w) => plain(w).split(' ')).flatMap((w) => [w, w.replace(/s$/, '')]));
  const said = plain(`${secondOf(predicate).replaceAll('_', ' ')} ${besideAmounts(value)}`);
  const words = (said.match(/[\p{L}\p{N}]+/gu) ?? []).filter(
    (w) => (w.length > 2 || UNSPACED.test(w)) && !/^\d+$/.test(w) && !saysLittle(w) && !kind.has(w),
  );
  return [...new Set(words)];
}
const isWithin = (a: readonly string[], b: readonly string[]): boolean => a.every((w) => b.includes(w));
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
    // "The dose of Quokkaril" is about a medicine that somebody takes.
    if (!isOneSubject(f.subject, said.subject)) return isAmount && namesOf(f).includes(plain(said.subject));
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
}
const isIn = (names: readonly string[], text: string): boolean =>
  names.length > 0 && names.every((w) => holds(plain(text), w));

/** "The dose of Quokkaril" is about a medicine that the owner takes. Null: it is about somebody else. */
export function saidOfOwner(said: Valued, rows: readonly Fact[]): Valued | null {
  if (isOneSubject(said.subject, 'owner')) return said;
  const isThing = rows.some(
    (f) => isOneSubject(f.subject, 'owner') && namesOf(f).includes(plain(said.subject)),
  );
  return isThing ? { ...said, subject: 'owner', value: `${said.value} ${said.subject}`.trim() } : null;
}

/**
 * What the owner's words about their own health do to the rows that are known. Something new is added and ends nothing. The
 * same medicine with another dose takes the place of that dose. Anything else is over only where the words name it and say
 * so, and where they do not say which one is meant and several fit, the owner is asked.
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
  const alike = rows.filter((f) => headOf(f.predicate) === headOf(said.predicate));
  const open = alike.filter((f) => !is('later', 'stays')(f));
  const later = alike.filter(is('later'));
  const clause = around.clause === '' ? around.words : around.clause;
  const isTold =
    (text: string) =>
    (f: Fact): boolean =>
      isIn(namesOf(f), text);
  // Those that the nearest words name, or all of them where nothing names one.
  const near = (of: Fact[]): Fact[] =>
    [clause, around.words, around.previous].map((x) => of.filter(isTold(x))).find((x) => x.length > 0) ?? of;
  // A name that only the reading gives may be a guess.
  const own = namesOf(said);
  const context = `${around.words}\n${around.previous}`;
  const isNamed =
    isIn(own, clause) ||
    (isIn(own, context) && alike.filter(isTold(context)).every((f) => isWithin(own, namesOf(f))));

  if (isEnd) {
    const isMeant = (f: Fact): boolean => isWithin(own, namesOf(f)) || isTold(own.join(' '))(f);
    const meant = isNamed ? open.filter(isMeant) : near(open);
    if (!isNamed && meant.length > 1 && !meant.every(isTold(clause)))
      return { over: [], ask: meant, beside: later };
    return { over: meant.filter(is('over')), ask: [], beside: [...meant.filter(is('not_said', null)), ...later] };
  }

  const named = isNamed ? own : namesOf({ predicate: headOf(said.predicate), value: clause });
  const dosed = amountsIn(said.value).length === 0 ? [] : open.filter((f) => amountsIn(f.value).length > 0);
  const same = named.length === 0 ? [] : dosed.filter((f) => isWithin(named, namesOf(f)));
  const isClear = same.length > 0 || named.length === 0;
  const at = dayTimeIn(said.value) || dayTimeIn(clause);
  const isAt = (f: Fact): boolean => at !== '' && dayTimeIn(f.value) === at;
  const dose = same.length > 0 ? same : isNamed ? [] : near(dosed);
  const fits = dose.filter((f) => at === '' || dayTimeIn(f.value) === '' || isAt(f) || is('over')(f));
  const meant = (fits.some(isAt) ? fits.filter(isAt) : fits).filter((f) => isNewDose(said, f));
  if (meant.length > 1 && (isClear || meant.some(is('over', null)))) return { over: [], ask: meant, beside: later };
  // "Metformin instead of ramipril": the words name the other one too.
  const others = isNamed ? open.filter((f) => !same.includes(f) && isTold(around.words)(f)) : [];
  const isOver = (f: Fact): boolean => is('over')(f) || (isClear && meant.includes(f));
  const all = [...meant, ...others];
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
/** "I take 5 mg of ramipril", where that is known with how often. */
export const isKnownDose = (said: Valued, rows: readonly Fact[]): boolean =>
  amountsIn(said.value).length > 0 &&
  namesOf(said).length > 0 &&
  rows.some(
    (f) => isOneSubject(f.subject, said.subject) && !isOtherThing(said, f) && !isNewDose(said, f),
  );
/** "I take the ramipril with breakfast" says nothing that is not known. */
export function isKnownOf(said: Valued, rows: readonly Fact[]): boolean {
  const [all, own] = [said.value, ''].map((value) => namesOf({ predicate: said.predicate, value })) as [
    string[],
    string[],
  ];
  const isOne = (f: Fact): boolean =>
    [all, ...(predicateOf(f.predicate)?.each === true ? [own] : [])].some(
      (names) => names.length > 0 && isWithin(names, namesOf(f)),
    );
  return (
    amountsIn(said.value).length === 0 && rows.some((f) => isOneSubject(f.subject, said.subject) && isOne(f))
  );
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
