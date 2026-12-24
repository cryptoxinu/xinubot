import {
  type Predicate,
  amountsIn,
  besideAmounts,
  predicateOf,
  secondOf,
  withAmount,
} from '../predicates.ts';
import { UNSPACED, holds, plain } from '../tombstones.ts';
import type { Fact } from '../types.ts';
import { clausesOf, sentencesOf } from './own-words.ts';
import { type Phrase, type Place, isSaidOf, saysLittle } from './phrases.ts';

/** What a new value does to the rows that are known. */
export interface Standing {
  /** The row whose place it takes. */
  takes: Fact | null;
  /** It is another thing than that row, or stands beside one: it never gets the key of another. */
  own: boolean;
  /** Rows that it may be a change of, for the owner to say. */
  ask: readonly Fact[];
  /** It is kept, whatever the answer is. */
  kept: boolean;
}
const NEW: Standing = { takes: null, own: false, ask: [], kept: true };
const BESIDE: Standing = { ...NEW, own: true };
/** A wrong dose or allergy, or a wrong sum, is worse than a question. */
const ASKED: readonly string[] = ['medication', 'allergic_to'];
const takes = (row: Fact): Standing => ({ ...NEW, takes: row });

export interface Said {
  subject: string;
  /** As the reading gave it, and as it is kept. */
  predicate: string;
  key: string;
  value: string;
  /** Where the value stands in the owner's words. */
  at: Place | null;
  /** The row that the reading names as the one that this replaces. */
  shown: Fact | undefined;
  /** That row is about somebody else. */
  isAnother: boolean;
}

/**
 * Whose place a new value takes. To lose a fact is worse than to have it twice: a thing that the owner names takes the
 * place of no other, an amount alone only that of the thing which its clause names or a correction points to, and "also"
 * rules both out. In doubt both stay, and for medicine, allergy and money
 * the owner is asked.
 */
export function standing(
  s: Said,
  t: { words: string; phrases: readonly Phrase[]; rows: readonly Fact[] },
): Standing {
  const kind = predicateOf(s.key);
  const strong = isSaidOf(t.phrases, 'correction', s.at, false) || isInstead(t.phrases, s.at);
  const newer = strong || isSaidOf(t.phrases, 'newer', s.at, false);
  const same = t.rows.filter((f) => plain(f.subject) === plain(s.subject));
  const again = same.find((f) => plain(f.value) === plain(s.value));
  if (again !== undefined && !s.isAnother) return takes(again);
  const shown = s.isAnother && !newer ? undefined : s.shown;
  if (kind?.many !== true && predicateOf(s.shown?.predicate ?? '')?.many !== true) {
    if (isSaidOf(t.phrases, 'adds', s.at, false) && !newer) return BESIDE;
    if (s.shown !== undefined) return isOther(s.key, s.shown.predicate) ? NEW : takes(s.shown);
    const there = same.find((f) => f.predicate === s.key);
    return kind?.sensitive != null && there !== undefined ? takes(there) : NEW;
  }

  const adds = t.phrases.some(
    (p) =>
      p.class === 'adds' && (s.at === null || (p.sentence.start < s.at.end && s.at.start < p.sentence.end)),
  );
  const kinds = [kind, predicateOf(s.shown?.predicate ?? '')];
  const isGrave = kinds.some((k) => k?.sensitive === 'health' || k?.sensitive === 'money');
  const isAsked = kinds.some((k) => k?.sensitive === 'money' || ASKED.includes(k?.slug ?? ''));
  const doubt = (rows: readonly Fact[]): Standing => ({ ...BESIDE, ask: isAsked ? rows : [] });
  /** One row is changed; of several the owner says which. */
  const oneOf = (rows: readonly Fact[]): Standing =>
    rows.length === 1 && rows[0] !== undefined ? takes(rows[0]) : { ...NEW, ask: rows, kept: false };

  /** Another thing in the place of a row: it has a key of its own, unless neither key says what it is of. */
  const instead = (row: Fact): Standing => {
    const isSame = row.predicate.split('/')[0] === s.key.split('/')[0];
    const keepsKey = !isSame || (!isGrave && secondOf(row.predicate) === '' && secondOf(s.key) === '');
    return { ...takes(row), own: !keepsKey };
  };

  const names = namesOf(s, kind, same);
  const text = clauseAt(t.words, s.at, kind);
  const called = (f: Fact): string[] => namesOf({ ...f, key: f.predicate }, kind, [], s.subject);
  // "Quokkaril: 10 mg" and "5 mg Quokkaril" of the owner are one thing.
  const rows = [
    ...same,
    ...t.rows.filter((f) => !same.includes(f) && names.length > 0 && isThing(f, s.subject, names)),
    ...(shown === undefined || t.rows.some((f) => f.id === shown.id) ? [] : [shown]),
  ];

  if (amountsIn(s.value).length > 0) {
    const [found, isNamed] =
      names.length > 0
        ? ([rows.filter((f) => areAlike(called(f), names)), true] as const)
        : byAmount(
            rows.filter((f) => withAmount(f.value, s.value) !== null),
            { called, text, value: s.value, newer, kind },
          );
    if (found.length > 0) {
      if (adds) return newer ? doubt(found) : BESIDE;
      if (!isNamed || (!newer && found.every((f) => isOtherTime(f.value, text)))) return doubt(found);
      return oneOf(found);
    }
  }
  const old = shown ?? (strong && same.length === 1 ? same[0] : undefined);
  if (adds) return strong && old !== undefined ? doubt([old]) : BESIDE;
  if (old === undefined) return NEW;
  if (amountsIn(s.value).length === 0 && areAlike(called(old), names)) return takes(old);
  const saysOld = called(old).some((w) => holds(plain(t.words), w));
  if (strong && (saysOld || !isGrave)) return instead(old);
  const shares = called(old).some((w) => names.includes(w));
  if (shown !== undefined && !isGrave && (newer || (shares && !isOther(s.key, old.predicate))))
    return instead(old);
  return doubt([old]);
}

/** Of rows that an amount alone can be of: those that it is of, and whether the words say so. */
function byAmount(
  rows: readonly Fact[],
  o: {
    called: (f: Fact) => string[];
    text: string;
    value: string;
    newer: boolean;
    kind: Predicate | undefined;
  },
): readonly [Fact[], boolean] {
  const named = rows.filter((f) => o.called(f).some((w) => holds(plain(o.text), w)));
  if (named.length > 0 && (o.newer || named.some((f) => isNextTo(o.text, o.called(f), o.value, o.kind))))
    return [named, true];
  const pointsBack = IT.test(o.text) || wordsIn(o.text, o.kind).length === 0;
  return [named.length > 0 ? named : [...rows], o.newer && pointsBack];
}

/** Whether two keys name two things of one kind: `doctor/dentist` is not `doctor/therapist`. */
export function isOther(a: string, b: string): boolean {
  const [one, two] = [secondOf(a), secondOf(b)];
  return a.split('/')[0] === b.split('/')[0] && one !== '' && two !== '' && one !== two;
}
const isInstead = (phrases: readonly Phrase[], at: Place | null): boolean =>
  isSaidOf(
    phrases.filter((p) => p.said.startsWith('instead')),
    'newer',
    at,
    false,
  );

/** Words that name nothing: how much, how often, and what one does with it. */
const TALK = new Set(
  `take takes taking took get gets got have has had owe owes owed pay pays paid earn put puts went goes going down only
  still dose doses amount daily day days week weeks month months year morning mornings evening evenings night nights noon
  midday breakfast lunch dinner bedtime every each per once twice today doctor there then than its her his their our
  total bank account accounts instead after before right just the for with and was are`.split(/\s+/),
);
const IT = /(?<!\p{L})(?:it|this|that)(?!\p{L})/iu;
function wordsIn(text: string, kind: Predicate | undefined): string[] {
  const known = new Set([kind?.slug ?? '', ...(kind?.words ?? [])].flatMap((w) => plain(w).split(/[ _-]/)));
  return (plain(besideAmounts(text)).match(/[\p{L}\p{N}]+/gu) ?? []).filter(
    (w) =>
      (w.length > 2 || UNSPACED.test(w)) &&
      !/^\d+$/.test(w) &&
      !saysLittle(w) &&
      !TALK.has(w) &&
      !known.has(w) &&
      !known.has(w.replace(/s$/, '')),
  );
}
/** The words that tell a thing from others of its kind. */
function namesOf(
  o: { subject: string; predicate: string; key: string; value: string },
  kind: Predicate | undefined,
  same: readonly Fact[],
  by = 'owner',
): string[] {
  const second = o.predicate === o.key ? secondOf(o.key) : (o.predicate.split('/')[1] ?? '');
  const isKnown = ['owner', by].some((x) => plain(x) === plain(o.subject)) || same.length > 0;
  const words = [o.value, second.replaceAll('_', ' '), isKnown ? '' : o.subject];
  return [...new Set(words.flatMap((w) => wordsIn(w, kind)))];
}
const areAlike = (a: readonly string[], b: readonly string[]): boolean =>
  a.length > 0 && b.length > 0 && (a.every((w) => b.includes(w)) || b.every((w) => a.includes(w)));
/** Whether the row of one subject and the words about another speak of one medicine or debt. */
function isThing(f: Fact, subject: string, names: readonly string[]): boolean {
  const about = plain(f.subject).split(' ');
  const said = `${plain(f.value)} ${secondOf(f.predicate).replaceAll('_', ' ')}`;
  return holds(said, plain(subject)) || (subject === 'owner' && about.every((w) => names.includes(w)));
}

/** The clause in which an amount stands, with the one before it when it says nothing beside the amount. */
function clauseAt(words: string, at: Place | null, kind: Predicate | undefined): string {
  const sentence =
    at === null ? undefined : sentencesOf(words).find((s) => s.start < at.end && at.start < s.end);
  if (at === null || sentence === undefined) return '';
  const clauses = clausesOf(sentence.text);
  const first = clauses.findIndex((c) => sentence.start + c.end > at.start);
  const last = clauses.findLastIndex((c) => sentence.start + c.start < at.end);
  const part = (a: number): string => sentence.text.slice(clauses[a]?.start ?? 0, clauses[last]?.end);
  return first > 0 && wordsIn(part(first), kind).length === 0 ? part(first - 1) : part(first);
}
/** Whether a name and an amount stand together, with nothing between them that could be the name of another thing. */
function isNextTo(
  text: string,
  names: readonly string[],
  value: string,
  kind: Predicate | undefined,
): boolean {
  const all = plain(text);
  const amount = all.indexOf(plain(amountsIn(value)[0] ?? value));
  return names.some((w) => {
    const name = all.indexOf(w);
    if (name < 0 || amount < 0) return false;
    const between = name < amount ? all.slice(name + w.length, amount) : all.slice(amount, name);
    return wordsIn(between, kind).every((x) => names.includes(x));
  });
}

const TIMES = [/morning|breakfast/, /noon|midday|lunch/, /evening|dinner/, /night|bedtime/];
export function isOtherTime(a: string, b: string): boolean {
  const [one, two] = [a, b].map((s) => TIMES.filter((w) => w.test(s.toLowerCase())));
  return one?.length !== 0 && two?.length !== 0 && one?.some((w) => two?.includes(w)) !== true;
}
