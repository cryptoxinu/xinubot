import { type Predicate, amountsIn, besideAmounts, predicateOf, secondOf, shownKey } from '../predicates.ts';
import { UNSPACED, holds, plain } from '../tombstones.ts';
import type { Fact } from '../types.ts';
import { clausesOf, sentencesOf } from './own-words.ts';
import { type Phrase, type Place, isSaidOf, saysLittle } from './phrases.ts';

/** A new value, and the owner's words in which it stands. */
export interface Said {
  subject: string;
  /** As it is kept. */
  key: string;
  value: string;
  at: Place | null;
  words: string;
  phrases: readonly Phrase[];
  /** The value replaces what the owner only considered when it speaks of no other month than that did. */
  isOtherMonth: (row: Fact) => boolean;
}

/** Of these the owner is asked in doubt: a wrong dose, allergy or sum is worse than a question. */
export const isAsked = (kind: Predicate | undefined): boolean =>
  kind?.sensitive === 'money' || kind?.slug === 'medication' || kind?.slug === 'allergic_to';
const headOf = (key: string): string => key.split('/')[0]?.toLowerCase() ?? '';
export const isOneSubject = (a: string, b: string): boolean => plain(a) === plain(b);

/**
 * Whether a new value ends the row that the reading names as the one it replaces. No other row is ever looked for, and
 * where one of these does not hold both rows stay: to lose a fact is worse than to have it twice.
 * `same`: the matter of the row has a new value. `other`: another thing is in its place. Null: the row stays.
 */
export function endsAs(s: Said, row: Fact): 'same' | 'other' | null {
  const kind = predicateOf(s.key);
  if (!isOneSubject(row.subject, s.subject) || headOf(row.predicate) !== headOf(s.key)) return null;
  if (isAdded(s)) return null;
  // What the owner only considered gives way to what they decided.
  if (row.unsure) return s.isOtherMonth(row) ? null : isSame(s, row, kind) ? 'same' : 'other';
  if (isPart(s, kind)) return null;
  if (isSame(s, row, kind)) return 'same';
  return isInPlaceOf(s, row, kind) ? 'other' : null;
}

/** The rows that the owner is asked about, when a new value stands beside them and may be a change of one. */
export function inDoubt(s: Said, named: Fact | undefined, rows: readonly Fact[]): Fact[] {
  const kind = predicateOf(s.key);
  if (!isAsked(kind) || isAdded(s)) return [];
  // "The dose of Quokkaril" is about a medicine that somebody takes.
  const isThing = (f: Fact): boolean =>
    kind?.slug === 'medication' && namesOf(f.predicate, f.value, kind).includes(plain(s.subject));
  const own = rows.filter((f) => isOneSubject(f.subject, s.subject) || isThing(f));
  const told = own.find((f) => f.id === named?.id);
  if (told !== undefined) return [told];
  const isBare = amountsIn(s.value).length > 0 && wordsOfMatter(s, kind).length === 0;
  return own.filter(
    (f) =>
      f.predicate === s.key ||
      isOneOf(s.key, f.predicate) ||
      (isBare && amountsIn(f.value).length > 0) ||
      isAmountOf(s, f, kind) ||
      (isThing(f) && amountsIn(s.value).length > 0),
  );
}

const isAdded = ({ phrases, at }: Said): boolean =>
  phrases.some(
    (p) => p.class === 'adds' && (at === null || (p.sentence.start < at.end && at.start < p.sentence.end)),
  );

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
  if (own.length > 0) return areAlike(own, there);
  const said = wordsOfMatter(s, kind);
  return said.length > 0 && said.every((w) => there.includes(w));
}
const isChange = ({ phrases, at }: Said): boolean =>
  (['correction', 'newer', 'instead'] as const).some((c) => isSaidOf(phrases, c, at, false));

/** "Metformin instead of ramipril", "not Porto but Lisbon": the old thing stands in the same words as the new one. */
function isInPlaceOf(s: Said, row: Fact, kind: Predicate | undefined): boolean {
  const old = namesOf(row.predicate, row.value, kind);
  const says = (text: string): boolean => old.some((w) => holds(plain(text), w));
  const clause = clauseAt(s.words, s.at, kind);
  if (s.phrases.some((p) => p.class === 'instead' && holds(plain(clause), plain(p.said))))
    return says(clause);
  const [, not, but] = NOT_BUT.exec(sentenceAt(s.words, s.at)) ?? [];
  return not !== undefined && but !== undefined && says(not) && holds(plain(but), plain(s.value));
}
const NOT_BUT =
  /(?<!\p{L})(?:not|nicht|kein\p{L}*|no|pas|non)(?!\p{L})((?:\s+\S+){1,4}?),?\s+(?:but|sondern|sino|mais|ma)(?!\p{L})(.+)/iu;

const DAYS = `(?:mon|tues|wednes|thurs|fri|satur|sun)day|(?:montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonnabend|sonntag)|lunes|martes|miércoles|jueves|viernes|sábado|domingo|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche|lunedì|martedì|mercoledì|giovedì|venerdì|sabato|domenica`;
const HOURS = `mornings?|noon|midday|afternoons?|evenings?|nights?|bedtime|breakfast|lunch|dinner|morgens?|früh|mittags?|nachmittags?|abends?|nachts?|nacht|frühstück|mittagessen|abendessen|mañanas?|mediodía|tardes?|noches?|desayuno|cena|matin|midi|soir|nuit|petit-déjeuner|mattina|pomeriggio|sera|notte|colazione|pranzo`;
const TIMES = new RegExp(
  `(?<!\\p{L})(?:${DAYS}|weekends?|weekdays?|wochenenden?|wochentags|werktags|fin(?:es)? de semana|week-ends?|fine settimana|${HOURS})s?(?!\\p{L})`,
  'iu',
);
/** "This morning" and "yesterday evening" are when it changed. */
const ONCE =
  /(?<!\p{L})(?:this|yesterday|last|tomorrow|heute|gestern|diesen|letzten|esta|ayer|ce|hier|questa|ieri) (?:\p{L}+)/giu;
/** Whether it holds for a part only: a dose of the evening, a place of the weekend, "more", "half". */
function isPart(s: Said, kind: Predicate | undefined): boolean {
  const isGrave = kind?.sensitive === 'health' || kind?.sensitive === 'money';
  const clause = clauseAt(s.words, s.at, kind);
  if (s.phrases.some((p) => p.class === 'part' && holds(plain(clause), plain(p.said)))) return true;
  // The day can be the value itself, or that of a change that is over.
  const rest = kind?.many === true ? clause : clause.replace(s.value, ' ');
  return TIMES.test(rest.replace(ONCE, ' ')) && (isGrave || !(isChange(s) || MOVED.test(rest)));
}
const MOVED =
  /(?<!\p{L})(?:moved|changed|started|starts|switched|became|left|since|seit|umgezogen|gewechselt|angefangen)(?!\p{L})/iu;

// -- What the owner's words name

/** Words that name nothing: how much, how often, and what one does with it. */
const TALK = new Set(
  `take takes taking took get gets got have has had owe owes owed pay pays paid earn put puts went goes going down only
  still amount daily day days week weeks month months year every each per once twice today there then than its her his
  their our total bank account accounts instead after before right just the for with and was are raised lowered
  increased reduced changed way finally currently ich mein meine meinen meinem nehme habe schulde schuldet mir dir ihm ihr für den die der dem
  jetzt nur noch auf wurde ist sind bin erhöht gesenkt reduziert geändert beträgt nun mittlerweile inzwischen tomo debo
  ahora prends dois maintenant prendo devo adesso`.split(/\s+/),
);
/** When a medicine is taken. "For lunch" says what a debt is for. */
const WHEN = new Set(
  `dose doses doctor morning mornings evening evenings night nights noon midday breakfast lunch dinner bedtime morgens
  abends mittags nachts`.split(/\s+/),
);
export function wordsIn(text: string, kind: Predicate | undefined): string[] {
  const known = new Set([kind?.slug ?? '', ...(kind?.words ?? [])].flatMap((w) => plain(w).split(/[ _-]/)));
  return (plain(besideAmounts(text)).match(/[\p{L}\p{N}]+/gu) ?? []).filter(
    (w) =>
      (w.length > 2 || UNSPACED.test(w)) &&
      !/^\d+$/.test(w) &&
      !saysLittle(w) &&
      !TALK.has(w) &&
      !(kind?.sensitive === 'health' && WHEN.has(w)) &&
      !known.has(w) &&
      !known.has(w.replace(/s$/, '')),
  );
}
/** The words that tell a thing from others of its kind: its name in the key and in the value. */
export const namesOf = (key: string, value: string, kind: Predicate | undefined): string[] => [
  ...new Set([value, secondOf(key).replaceAll('_', ' ')].flatMap((w) => wordsIn(w, kind))),
];
/** What a new amount is said to be the amount of, by its key and value, or else by its clause. */
function wordsOfMatter(s: Said, kind: Predicate | undefined): string[] {
  const own = namesOf(s.key, s.value, kind);
  if (own.length > 0) return own;
  const about = plain(s.subject).split(' ');
  return wordsIn(clauseAt(s.words, s.at, kind), kind).filter((w) => !about.includes(w));
}
const areAlike = (a: readonly string[], b: readonly string[]): boolean =>
  a.length > 0 && b.length > 0 && (a.every((w) => b.includes(w)) || b.every((w) => a.includes(w)));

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
function clauseAt(words: string, at: Place | null, kind: Predicate | undefined): string {
  const place = clausePlace(words, at, kind);
  return place === null ? '' : words.slice(place.start, place.end);
}
