import { type Day, absolute, firstDay, saysOnlyWhen, statedTimes, withIsoDays } from '../dates.ts';
import { NONE_VALUE, SAID_OF, isTheirWord } from '../ledger.ts';
import { type Place, type Word, placeOf } from '../place.ts';
import {
  besideKey,
  isOneKey,
  mayBeOne,
  predicateKey,
  predicateOf,
  secondOf,
  slug,
  spoken,
  valueKey,
  withAmount,
} from '../predicates.ts';
import { MASK } from '../secrets.ts';
import { UNSPACED, holds, plain } from '../tombstones.ts';
import type { Fact, SpaceContext } from '../types.ts';
import type { PassItem } from './ask.ts';
import {
  type Evidence,
  type Found as Stands,
  type Part,
  bears,
  evidenceOf,
  isBorneOut,
  placeIn,
} from './evidence.ts';
import {
  type Answered,
  type Around,
  type Ends,
  areOfOne,
  changedBy,
  clauseAt,
  clausePlace,
  doseIn,
  endedBy,
  endsOf,
  isCared,
  isDebt,
  isMoney,
  isOneMatter,
  isOneSubject,
  isKnownDose,
  isKnownOf,
  keyIn,
  mayEnd,
  namesNothing,
  saidOfOwner,
  whoOwes,
  withPeriod,
  withWhen,
} from './matter.ts';
import { type Sentence, isAcknowledgement, sentencesOf, timesOf, withoutNames } from './own-words.ts';
import { type Phrase, type Place as Spot, isSaidOf, saysLittle } from './phrases.ts';
import { type Sentence as Read, moodOf } from './plainly.ts';

/** One thing the owner said, as code found it in their own words. */
export interface Statement extends Place {
  do: 'keep';
  kind: Fact['kind'];
  subject: string;
  predicate: string;
  value: string;
  /** The words of the owner that it was found in. */
  quote: string;
  reason?: string;
  due?: string;
  /** The first day on which it was so, as the owner says it. */
  since?: Day;
  /** The day on which it ended, as the owner says it. */
  until?: Day;
  sensitive: boolean;
  unsure: boolean;
  /** It was so and is over: history. */
  past: boolean;
  /** The bot said it of itself. */
  byBot: boolean;
  /** The rows that it speaks of and may change. They stay, tied to it. */
  of: readonly Fact[];
  /** Nothing new is said of them: only that they are over, in the owner's own sentence. */
  isEnd?: true;
  /** Those of them that are over now, by what the owner said, as the second question found. */
  settled?: readonly string[];
  /** Of the owner's own health: what it does to the rows that are known, by what the second question says of each. */
  ends?: (answerOf: (f: Fact) => Answered) => Ends;
  /** The day from which it holds in their place, as that question found. */
  starts?: Day;
  /** It stands against nothing that is known. */
  isApart?: true;
  /** The same in the owner's sentence, for where it is no value of its own. */
  sentence?: Pick<Statement, 'predicate' | 'value'>;
}
export type Decision = Decided & { from?: Evidence };
type Decided =
  | Statement
  /** The owner asks for it, or may do so when not `sure`. Without `ref`, code has still to find what is meant. */
  | { do: 'forget'; ref: string | null; words: string; sure: boolean }
  | { do: 'audience'; ref: string | null; words: string; word: Word }
  /**
   * It stands beside these rows and may be a change of one, by its bare amount `value`: the owner says, unless their words
   * have settled it.
   */
  | { do: 'which'; refs: string[]; statement: Statement; value: string }
  /** One of these is over, and the owner says which, or has said it. The statement is kept where nobody can be asked. */
  | { do: 'over'; refs: string[]; statement: Statement }
  | { do: 'teach'; kind: 'rule' | 'procedure'; start: number; end: number };

export interface Turn {
  ctx: Pick<SpaceContext, 'bot' | 'space' | 'threadId'>;
  /** The owner's own words; of a bot's promise, those of the bot. */
  words: string;
  /** The same with every day as a number, when they were said on several days. */
  dated?: string;
  previous: string;
  phrases: readonly Phrase[];
  shown: readonly Fact[];
  /** What is in force in this space under a predicate, whoever knows it: to ask the owner, never to end or tell it. */
  known: (predicate: string) => Fact[];
  /** Who shall know it, as the owner chose by hand. */
  told?: Word;
  /** Something in it is for this bot alone, and so is all of it: the owner's words say so, or the reading does. */
  isAside?: boolean;
  today: Day;
  /** The messages that the words are of, each with its day. None: they are of one, said today. */
  parts?: readonly Part[];
  /** Whether `sharing.yaml` lets all bots know this kind of sensitive thing. */
  shared: (predicate: string) => boolean;
}

/** Text to look for words in: small letters, days as numbers. */
const compared = (text: string, today: Day): string => plain(withIsoDays(text, today));
const overlap = (a: Spot, b: Spot): boolean => a.start < b.end && b.start < a.end;

/**
 * What of an answer is kept (rule 6). A model proposes; only what stands word for word in the owner's own words is
 * believed, and only as they said it. What deletes, shares or widens needs both: the reading says so, and so do words
 * of the owner that stand in the same clause.
 */
export function decide(items: readonly PassItem[], given: Turn): { decisions: Decision[]; dropped: number } {
  const isAside =
    given.phrases.some((p) => p.class === 'only_you') || items.some((i) => i.who === 'only_you');
  const t = { ...given, isAside };
  const own = compared(t.dated ?? t.words, t.today);
  const said = compared(t.previous, t.today);
  const stands = items.map((i): Stands =>
    i.by === 'assistant' ? { at: null, place: null } : evidenceOf(t.words, t.parts ?? [], i),
  );
  const spots = stands.map((s) => s.at);
  const found = items.map((i, n) => {
    const where = stands[n] ?? { at: null, place: null };
    const { at, part, place, message } = where;
    const others = spots.filter((o, m) => m !== n && o !== null && !isWithin(o, at) && !isWithin(at, o));
    const from: Evidence = { place, ...(message === undefined ? {} : { message }) };
    const today = part?.day ?? t.today;
    return one(i, { ...t, today }, { own, said, where, at, others })?.map((d): Decision => ({ ...d, from }));
  });
  const gone = found.flatMap((d, n) => (d?.some((x) => x.do === 'forget') === true ? (spots[n] ?? []) : []));
  // What a request to forget repeats is no news.
  const left = found.map((d, n) => {
    const at = spots[n] ?? null;
    return items[n]?.stance !== 'forget' && at !== null && gone.some((g) => overlap(g, at)) ? null : d;
  });
  return {
    decisions: left.flatMap((d) => d ?? []),
    dropped: left.filter((d) => d === null).length,
  };
}

interface Seen {
  own: string;
  said: string;
  where: Stands;
  at: Spot | null;
  /** Where the other things of the message stand. */
  others: readonly (Spot | null)[];
}
const isWithin = (a: Spot | null, b: Spot | null): boolean =>
  a !== null && b !== null && a.start >= b.start && a.end <= b.end;

function one(i: PassItem, t: Turn, { own, said, where, at, others }: Seen): Decided[] | null {
  if (i.kind === 'rule' || i.kind === 'procedure') {
    const start = i.span === '' ? -1 : t.words.toLowerCase().indexOf(i.span.toLowerCase());
    return start < 0 ? null : [{ do: 'teach', kind: i.kind, start, end: start + i.span.length }];
  }
  if (i.stance === 'asked') return null;
  const row = t.shown.find((f) => f.id === i.updates && f.validTo === null);
  const byBot = i.by === 'assistant';
  const isMeant = row !== undefined && !byBot && (touches(own, row, i, t) || pointsBack(t, at));
  if (i.stance === 'forget') {
    const keeps = t.phrases.some((p) => p.said.includes('forget') && p.class === 'fact' && isAbout(p, at));
    // "No forget that" can be either.
    const isEither = /(?<!\p{L})no,?\s+forget(?!\p{L})/iu.test(t.words);
    if (byBot || (keeps && !isEither)) return null;
    const sure = !keeps && quotes(own, i, t) && asksToForget(t.words, at);
    const words = at === null ? t.words : `${i.span} ${i.value}`;
    return [{ do: 'forget', ref: isMeant || (!sure && row !== undefined) ? row.id : null, words, sure }];
  }
  const isEnd = i.stance === 'denied' || i.stance === 'done';
  if (isEnd && (byBot || !quotes(own, i, t))) return null;
  if (byBot && i.kind !== 'promise') return null;
  const value = compared(i.value, t.today);
  // "On Friday" is a day of the calendar to code, and may be one of every week to the owner: then the word counts.
  const isSaid = byBot
    ? bears(t.previous, i.value) || bears(withIsoDays(t.previous, t.today), withIsoDays(i.value, t.today))
    : isBorneOut(t.words, i.value, where, t.today);
  const isStored = row !== undefined && plain(row.value) === plain(i.value);
  if (!isEnd && (value === '' || isStored || !isSaid)) {
    const word = byBot || (i.who === undefined && !isStored) ? undefined : wordOf(i, t, at);
    if (word !== undefined && t.told === undefined && (row === undefined || isMeant))
      return [{ do: 'audience', ref: row?.id ?? null, words: `${i.span} ${i.value}`, word }];
    if (value === '' || !isSaid) return null;
  }
  const valueAt = where.place;
  const { subject, key } = aboutOf(i, t, valueAt, row);
  const clause = clauseAt(t.words, valueAt);
  const known = t.known(key.split('/')[0] ?? '');
  // What the owner says of their own medicines, allergies and illnesses.
  const about = { subject, predicate: key, value: i.value };
  const isMany = isCared(key) && predicateOf(key)?.many === true;
  const isOwn = !byBot && isMany && saidOfOwner(about, known) !== null;
  const read = sentenceAt(t.words, isEnd ? (at ?? valueAt) : valueAt, others);
  const mood = isOwn ? moodOf(read, isEnd) : 'says';
  // "Is my ramipril 10 mg?" says nothing.
  if (mood === 'asks') return [];
  const isDose = isOwn && predicateOf(key)?.each === true;
  const now = { ...about, value: isDose ? withWhen(i.value, clause) : i.value };
  // "I paid Otto back €500" can be read as the debt that is known, and says no word of owing.
  const isPaid = isStored && isDebt(key) && whoOwes(clause) === null;
  const isOnlyWished = mood === 'wishes';
  if ((isEnd || isPaid) && !isOnlyWished) return ending(i, t, { at, valueAt, row, now, known, read });

  if (subject === '' || key === '') return null;
  // What is said again keeps its row, whichever word it comes under.
  const again = known.find(
    (x) =>
      isOneSubject(x.subject, subject) &&
      plain(x.value) === (isDose ? compared(now.value, t.today) : value) &&
      mayBeOne(x.predicate, key) &&
      (withAmount(x.value, x.value) === null || isOneKey(x.predicate, key)),
  );
  const isNews = i.stance === 'affirmed' && !byBot;
  const isHealth = isNews && (isCared(key) || (row !== undefined && isCared(row.predicate)));
  const rest = known.filter((f) => f.id !== again?.id);
  const named = row?.id === again?.id ? undefined : row;
  const around: Around = {
    ...{ sentence: read, clause, words: t.words, previous: t.previous },
    ...(again === undefined ? {} : { again }),
  };
  const ends = isHealth ? newsOfHealth(now, t, { row: named, known: rest, around }) : undefined;
  const ask = ends !== undefined ? mayEnd(ends) : isHealth ? changedBy(now, row, known, t.words) : [];
  const still = ends !== undefined && ask.length === 0 ? ends(() => null) : undefined;
  // Only the owner's own word makes it known. That of an import or a bot goes when it is taken back, and theirs stays.
  const isSaid = (f: Fact): boolean => isKnownOf(now, [f]) || isKnownDose(now, [f]);
  const there = isHealth && isCared(key) && again === undefined ? known.filter(isSaid) : [];
  const isSettled = still !== undefined && still.isApart !== true && still.isSentence !== true;
  if (there.some(isTheirWord) && (ends === undefined || isSettled)) return [];
  const old = row !== undefined && !byBot && isOneMatter(now, row) ? row : undefined;
  // A name that only the reading gives is a guess.
  const keyed = isOwn ? keyIn(now, known, around) : key;
  // The word of the owner takes the place of nothing that says more.
  const isFree = there.some((f) => f.origin !== 'owner' && isOneKey(f.predicate, keyed));
  const predicate = again?.predicate ?? (isFree ? besideKey(keyed, now.value) : keyed);
  const kind = predicateOf(predicate);
  const isOfKind = old?.predicate.split('/')[0] === predicate.split('/')[0];
  const sensitive =
    isSensitive(i, subject, kind?.slug, kind?.sensitive ?? null) || (isOfKind && old?.sensitive === true);
  const place = placeOf({
    ...{ ctx: t.ctx, about: i.about, subject, predicate: kind, sensitive, shared: t.shared(predicate) },
    word: byBot ? undefined : (wordOf(i, t, valueAt) ?? wordOf(i, t, at)),
    bothSpaces: !byBot && i.who === 'every_space' && isSaidOf(t.phrases, 'both_spaces', at, false),
  });
  const there = byBot ? said : own;
  const due = i.due === undefined ? undefined : dueIn(i.due, there);
  const isReason = i.reason !== undefined && isBorneOut(t.words, i.reason, { ...where, at: null }, t.today);
  const times =
    i.kind === 'fact' || i.kind === 'preference' ? statedTimes(timeClause(t.words, valueAt), t.today) : {};
  const isOpen = (spot: Spot): boolean => !others.some((o) => o !== null && overlap(o, spot));
  const spoken = { ...now, predicate: keyed };
  const full = byBot || again !== undefined ? now.value : inWords(spoken, t.words, valueAt, isOpen);
  const inSentence = sentenceOf(read.text || i.span, clause, t.today);
  const statement: Statement = {
    ...{ do: 'keep', kind: i.kind, subject, predicate, quote: i.value },
    ...{ value: absolute(full, t.today) },
    // Something new about their own health is added, and stands against nothing that the words do not speak of.
    of: ask.length > 0 ? ask : old === undefined || ends !== undefined ? [] : [old],
    ...(old === undefined || !isOfKind ? place : staying(old, place, t.ctx.space)),
    ...(isReason ? { reason: i.reason ?? '' } : {}),
    ...(due === undefined ? {} : { due }),
    ...(times.from === undefined ? {} : { since: times.from }),
    ...(times.to === undefined ? {} : { until: times.to }),
    ...{ sensitive, past: i.stance === 'past' || times.to !== undefined, byBot },
    unsure: i.stance === 'guessed' || !isNamedIn(subject, `${own} ${said}`, t.shown),
    ...(ends === undefined ? {} : { sentence: inSentence }),
  };
  // "My doctor wants to raise it to 10 mg" is no dose of today: their sentence is kept, and nothing is changed or asked.
  if (isOnlyWished || (mood === 'to_come' && isNews && ask.length === 0))
    return [{ ...statement, ...inSentence, kind: 'fact', of: [], unsure: isOnlyWished }];
  if (isHealth && !isCared(key) && ends === undefined)
    return [...(ending(i, t, { at, valueAt, row, now, known, read }) ?? []), { ...statement, of: [] }];
  if (still !== undefined && isCared(key)) return [asEnded(statement, still)];
  if (ask.length === 0 || statement.past || (ends !== undefined && statement.unsure)) return [statement];
  const which = { ...statement, ...(ends === undefined ? {} : { ends }) };
  // Of the very same medicine the dose alone changes, and what else is known of it stays.
  const dose = isDose && areOfOne(spoken, ask) ? doseIn(now.value) : now.value;
  return [{ do: 'which', refs: ask.map((x) => x.id), statement: which, value: absolute(dose, t.today) }];
}

/** A statement as code keeps it once it knows what it does to the rows that are known. */
export function asEnded(s: Statement, { beside, isApart, isSentence }: Ends): Statement {
  const { sentence, ...plainly } = s;
  if (isSentence === true && sentence !== undefined) return { ...plainly, ...sentence, kind: 'fact', of: [] };
  return { ...plainly, of: beside, ...(isApart === true ? { isApart } : {}) };
}
/** The key and the value of a sentence that is kept as it stands. */
function sentenceOf(sentence: string, clause: string, today: Day): Pick<Statement, 'predicate' | 'value'> {
  const words = (sentence.length > MOST_AROUND ? clause || sentence : sentence).slice(0, MOST_AROUND);
  return { predicate: `${SAID_OF}_${valueKey(words)}`, value: absolute(words, today) };
}
/** The sentence in which something is said, with the places in it of that and of what else was read there. */
function sentenceAt(words: string, at: Spot | null, others: readonly (Spot | null)[]): Read {
  const s = at === null ? undefined : sentencesOf(words).find((x) => overlap(x, at));
  if (at === null || s === undefined) return { text: words, own: null, others: [] };
  const inside = (p: Spot): Spot => ({ start: p.start - s.start, end: p.end - s.start });
  return {
    text: s.text,
    own: inside(clausePlace(words, at) ?? at),
    others: others.flatMap((o) => (o !== null && overlap(o, s) ? [inside(o)] : [])),
  };
}

/** The same of something new, which may also be news of another kind: "my migraines article is out" ends none. */
function newsOfHealth(
  now: Pick<Fact, 'subject' | 'predicate' | 'value'>,
  t: Turn,
  o: { row: Fact | undefined; known: readonly Fact[]; around: Around },
): Statement['ends'] {
  if (isCared(now.predicate) || o.row === undefined) return ofHealth(now, false, o);
  const { predicate } = o.row;
  const known = t.known(predicate.split('/')[0] ?? '');
  const ends = ofHealth({ ...now, predicate, value: '' }, true, { ...o, known });
  return ends === undefined ? undefined : (a) => ({ over: ends(a).over, ask: [], beside: [] });
}
/** What words of the owner about their own health do to the rows that are known. Nothing: they are about somebody else. */
function ofHealth(
  now: Pick<Fact, 'subject' | 'predicate' | 'value'>,
  isEnd: boolean,
  { row, known, around }: { row: Fact | undefined; known: readonly Fact[]; around: Around },
): Statement['ends'] {
  const rows = [
    ...new Map([...(row === undefined ? [] : [row]), ...known].map((f) => [f.id, f])).values(),
  ].filter((f) => f.value !== NONE_VALUE);
  const said = saidOfOwner(now, rows);
  return said === null ? undefined : (answerOf) => endsOf(said, isEnd, rows, around, answerOf);
}

/**
 * The owner says that something is over, or so the reading has it. Their sentence is kept as it stands, beside the row
 * that it speaks of: where that belongs, for whom it is and as protected as it is. Of a debt, a plan or a task that
 * nobody knew of nothing is over.
 */
function ending(
  i: PassItem,
  t: Turn,
  o: {
    at: Spot | null;
    valueAt: Spot | null;
    row: Fact | undefined;
    now: Pick<Fact, 'subject' | 'predicate' | 'value'>;
    known: readonly Fact[];
    read: Read;
  },
): Decided[] | null {
  const { at, now, row, read } = o;
  const spot = at ?? o.valueAt;
  const sentence = sentencesOf(t.words).find((s) => spot !== null && overlap(s, spot))?.text ?? i.span;
  // Where the reading names no thing, the owner's sentence does.
  const found = endedBy({ ...now, value: now.value.trim() === '' ? sentence : now.value }, o.known);
  const isGuarded = (key: string): boolean => isCared(key) || isMoney(key);
  // "The migraines are history" may be read as anything about them.
  const about =
    isCared(now.predicate) || row === undefined ? now : { ...now, predicate: row.predicate, value: '' };
  const known = about === now ? o.known : t.known(about.predicate.split('/')[0] ?? '');
  const around = { sentence: read, clause: sentence, words: t.words, previous: t.previous };
  const ends = isCared(about.predicate) ? ofHealth(about, true, { row, known, around }) : undefined;
  const rows =
    ends !== undefined
      ? mayEnd(ends)
      : row === undefined || isGuarded(row.predicate)
        ? [...new Map([...(row === undefined ? [] : [row]), ...found].map((f) => [f.id, f])).values()]
        : [row];
  const [first] = rows;
  if (first === undefined && (i.stance === 'done' || isDebt(now.predicate))) return null;
  const words = (sentence.length > MOST_AROUND ? clauseAt(t.words, spot) || i.span : sentence).slice(
    0,
    MOST_AROUND,
  );
  const kind = predicateOf(now.predicate);
  const isOwnSecret = isSensitive(i, now.subject, kind?.slug, kind?.sensitive ?? null);
  const sensitive = rows.some((f) => f.sensitive) || isOwnSecret;
  // Whoever may know of the dentist may not for that know of the therapist, whichever row the reading names.
  const isOfRow = first !== undefined && (!isOwnSecret || isOneKey(first.predicate, now.predicate));
  const word = wordOf(i, t, spot);
  const place = placeOf({
    ...{ ctx: t.ctx, about: i.about, subject: now.subject, predicate: kind, sensitive, word },
    ...{ shared: t.shared(now.predicate), bothSpaces: false },
  });
  const statement: Statement = {
    ...{ do: 'keep', kind: 'fact', subject: first?.subject ?? now.subject, quote: i.span },
    ...{ predicate: `${SAID_OF}_${valueKey(words)}`, value: absolute(words, t.today), of: rows, isEnd: true },
    ...(isOfRow && word !== 'only_you' ? asKnown(first, t.ctx.bot) : place),
    ...{ sensitive, unsure: false, past: false, byBot: false },
    ...(ends === undefined ? {} : { ends }),
  };
  const cared = rows.filter((f) => isCared(f.predicate));
  return cared.length > 0 ? [{ do: 'over', refs: cared.map((f) => f.id), statement }] : [statement];
}
/** Where a row stands and who knows it, with the bot that was told of it now. */
const asKnown = ({ scope, space, knownTo, knownBy }: Fact, bot: string): Place => ({
  ...{ scope, space, knownBy },
  knownTo: knownTo === null ? null : [...new Set([...knownTo, bot])],
});

// -- Who shall know it

/** Two have to say it before more bots know a thing; to keep a message with one bot, one of them is enough. */
function wordOf(i: PassItem, t: Turn, at: Spot | null): Word | undefined {
  if (t.told !== undefined) return t.told;
  if (t.isAside === true) return 'only_you';
  return i.who === 'everyone' && isSaidOf(t.phrases, 'everyone', at, false) ? 'everyone' : undefined;
}
const isAbout = (p: Phrase, at: Spot | null): boolean => at === null || p.about.some((a) => overlap(a, at));

const FIRM =
  /(?<!\p{L})(?:gmbh|ag|ltd|llc|inc|co|corp|company|firm|office|clinic|hospital|practice|pharmacy|hotel|restaurant|caf[eé]|bar|bank|insurance|school|university|library|museum|shop|store|garage|studio|agency|airline|airport|station|hotline|helpline|support|service|services|reception|desk|council|city hall|embassy|church|gym|club|capital|partners|group|holdings?|logistics|plumbing|electrics?|taxi|cab|bakery|salon|dentist|surgery|vet|plumber|electrician|landlord|caretaker)(?!\p{L})/iu;
/** Whether it stays with the bot that was told. The number of a firm is in every directory, that of a person in none. */
function isSensitive(i: PassItem, subject: string, slug: string | undefined, kind: string | null): boolean {
  if (slug === 'phone') return i.sensitive || !FIRM.test(subject);
  return i.sensitive || kind !== null;
}

// -- Which row it is about

const PRONOUN =
  /^(?:he|she|it|they|this|that|these|those|him|her|them|his|its|their|theirs|hers|er|sie|es)$/i;
/** Whom an item is about, and its key. Who owes whom is part of both: subject and second part. */
function aboutOf(
  i: PassItem,
  t: Turn,
  at: Spot | null,
  row: Fact | undefined,
): { subject: string; key: string } {
  const given = subjectOf(i, t);
  const key = predicateKey(i.predicate, i.value);
  if (row !== undefined && PRONOUN.test(given)) return { subject: row.subject, key };
  // "It is only considered" and "it is decided" say of one matter how sure it is.
  if (row?.unsure === true && key.startsWith('decision/') && secondOf(key) === '')
    return { subject: given, key: predicateKey(row.predicate.split('/')[0] ?? '', i.value) };
  if (!isDebt(key)) return { subject: given, key };
  const owes = whoOwes(clauseAt(t.words, at));
  if (owes === 'me' && given !== 'owner') return { subject: 'owner', key: `debt/${slug(given)}` };
  const other = secondOf(key).replaceAll('_', ' ');
  if (owes === 'them' && given === 'owner' && other !== '') {
    const spot = placeIn(t.words, other);
    return {
      subject: spot === null ? other : t.words.slice(spot.start, spot.end),
      key: predicateKey('debt', i.value),
    };
  }
  return { subject: given, key };
}

/**
 * A value with what the owner said around it, where it says too little alone: an amount with its month or year, one of
 * nothing with its clause, and a sum of a debt with its clause too unless that says who owes, as it may have been paid.
 */
function inWords(
  { predicate, value }: Pick<Fact, 'predicate' | 'value'>,
  words: string,
  at: Spot | null,
  isOpen: (spot: Spot) => boolean,
): string {
  const place = clausePlace(words, at);
  const text = clauseAt(words, at);
  const isBare = withAmount(value, value) !== null;
  const isUnnamed = isBare && predicateOf(predicate)?.many === true && secondOf(predicate) === '';
  const isWhole =
    place !== null &&
    isOpen(place) &&
    text.length <= MOST_AROUND &&
    !namesNothing({ predicate, value: text });
  if (isWhole && (isUnnamed || (isDebt(predicate) && whoOwes(text) === null))) return text;
  return withPeriod(words, at, value);
}
const MOST_AROUND = 200;

/** The new value stands where the old one stood, unless it is a sensitive one that may not. */
function staying(target: Fact, place: Place, space: string): Place {
  if (target.scope.startsWith('space:')) return { ...place, scope: target.scope, space };
  if (target.scope === 'owner' && place.knownTo !== null) return place;
  return { scope: target.scope, space: target.space, knownTo: null, knownBy: 'rule' };
}

const SELF = /^(?:owner|the owner|i|me|my|myself|user|the user|we|us)$/i;
function subjectOf(i: PassItem, t: Turn): string {
  if (i.by === 'assistant') return t.ctx.bot;
  return SELF.test(i.subject) ? 'owner' : i.subject.slice(0, 120);
}
/** Whether somebody named it: a subject that only the model knows makes the row unsure. */
const isNamedIn = (subject: string, text: string, shown: readonly Fact[]): boolean => {
  if (subject === 'owner' || shown.some((f) => plain(f.subject) === plain(subject))) return true;
  if (UNSPACED.test(subject)) return holds(text, plain(subject));
  const words = plain(subject).match(/[\p{L}\p{N}]+/gu) ?? [];
  return words.some((w) => holds(text, w) || holds(text, `${w}s`));
};

/** A day that stands in the words, and no other. */
const dueIn = (due: string, words: string): string | undefined => {
  const day = /\d{4}-\d{2}-\d{2}/.exec(due)?.[0];
  return day !== undefined && words.includes(day) ? day : undefined;
};

/** The clause of a value, in which a time is said of it, with those beside it that say only a time. */
export function timeClause(words: string, at: Spot | null): string {
  const sentence = at === null ? undefined : sentencesOf(words).find((s) => overlap(s, at));
  if (at === null || sentence === undefined) return '';
  const clauses = timesOf(sentence.text).map((c) => ({
    ...{
      text: sentence.text.slice(c.start, c.end),
      start: sentence.start + c.start,
      end: sentence.start + c.end,
    },
  }));
  let first = clauses.findIndex((c) => overlap(c, at));
  let last = clauses.findLastIndex((c) => overlap(c, at));
  while (last + 1 < clauses.length && saysOnlyWhen(clauses[last + 1]?.text ?? '')) last++;
  // Before it, only what opens the sentence: anything else belongs to the clause before that.
  if (clauses.slice(0, first).every((c) => saysOnlyWhen(c.text))) first = 0;
  return clauses
    .slice(first, last + 1)
    .map((c) => c.text)
    .join('');
}

/** Whether the model quotes words that the owner used. */
const quotes = (own: string, i: PassItem, t: Turn): boolean =>
  i.span !== '' && holds(own, compared(i.span, t.today));
/** "Forget that": words that name nothing themselves are about what was just said or shown. */
const pointsBack = (t: Turn, at: Spot | null): boolean =>
  t.phrases.some((p) => isAbout(p, at) && saysLittle(p.rest));
const FORGET =
  /(?<!\p{L})(?:forget|erase|delete|remove|drop|scrap|wipe|clear|unlearn|strike|get rid of|don['’]?t (?:keep|store|save|remember))(?!\p{L})/iu;
/** Whether the owner's sentence asks for it. In other languages than English the reading alone knows. */
function asksToForget(words: string, at: Spot | null): boolean {
  const near = sentencesOf(words).filter((s) => at === null || overlap(s, at));
  const text = near.map((s) => s.text).join(' ');
  return FORGET.test(text) || !ENGLISH.test(text);
}
const ENGLISH =
  /(?<!\p{L})(?:the|and|is|are|was|that|this|it|you|not|my|has|have|of|to|with|for|we|he|she|they|am|do|don['’]?t|take|longer|any ?more|about)(?!\p{L})/iu;
/** Words of a row that the owner used, or the words by which they say so. In other languages the reading alone knows. */
function touches(own: string, row: Fact, i: PassItem, t: Turn): boolean {
  if (!quotes(own, i, t)) return false;
  const words = `${row.subject === 'owner' ? '' : row.subject} ${spoken(row.predicate)} ${row.value}`;
  const parts = (plain(words).match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => w.length > 2 || UNSPACED.test(w));
  return (
    parts.some((w) => holds(own, w)) ||
    /(?:no longer|not true|any ?more|already|done|did)/.test(own) ||
    !ENGLISH.test(own)
  );
}

/** A sentence that says how something is, and no title or wish. */
export const STATES =
  /(?<!\p{L})(?:is|are|was|were|am|will|has|have|had|like|love|hate|prefer|need|want|moved?|works?|lives?|costs?|agreed|decided|promised|['’](?:s|m|re|ll|ve|d))(?!\p{L})/iu;
const QUESTION = /\?\s*$/;
/**
 * With no model to ask (rule 7): sentences after "remember that" and its like, and statements that name something a
 * fact can say, as they stand. Nothing is shared more widely or forgotten this way.
 */
export function byCode(t: Turn, named: (text: string) => string[]): Decision[] {
  const held = new Map<number, Phrase>();
  for (const p of t.phrases)
    if (p.class === 'fact' || p.class === 'correction') held.set(p.sentence.start, p);
  return sentencesOf(t.words).flatMap((s: Sentence): Decision[] => {
    const phrase = held.get(s.start);
    const message = t.parts?.find((p) => p.start <= s.start && s.start < p.end)?.id;
    if (QUESTION.test(s.text) || isSaidOf(t.phrases, 'forget', s, false)) return [];
    const text = (phrase?.rest ?? s.text)
      .replace(/^[\s,;:.–-]+/u, '')
      .replace(phrase?.said.includes('forget') === true ? /^(?:that|about|to)\s+/iu : /^$/, '')
      .trim();
    if (text.length < 4 || isAcknowledgement(text) || text.includes(MASK)) return [];
    const predicates = named(withoutNames(text));
    const words = text.match(/[\p{L}\p{N}]+/gu) ?? [];
    if (phrase === undefined && (predicates.length === 0 || words.length < 4 || !STATES.test(text)))
      return [];
    const sensitive = predicates.some(
      (p) => (predicateOf(p)?.sensitive ?? null) !== null && !(p === 'phone' && FIRM.test(text)),
    );
    const place = placeOf({
      ...{ ctx: t.ctx, about: undefined, subject: 'owner', predicate: undefined, sensitive },
      ...{ shared: predicates.every((p) => t.shared(p)), bothSpaces: false },
      word: t.told ?? (t.phrases.some((p) => p.class === 'only_you') ? 'only_you' : undefined),
    });
    // "Don't forget the recital on 9 May" is something to do on that day.
    const day = phrase?.said.includes('forget') === true ? firstDay(text, t.today) : null;
    const due = day !== null && day >= t.today ? day : null;
    return [
      {
        ...{ do: 'keep' as const, kind: due === null ? 'fact' : 'promise', subject: 'owner' },
        ...{
          predicate: `${SAID}/${valueKey(text)}`,
          value: absolute(text, t.today).slice(0, 500),
          quote: text,
        },
        ...{ ...place, sensitive, ...(due === null ? {} : { due }) },
        ...{ unsure: false, past: false, byBot: false, of: [] },
        from: { place: within(t.words, s, text), ...(message === undefined ? {} : { message }) },
      },
    ];
  });
}
/** The place of some words of a sentence, or of all of it. */
function within(words: string, s: Sentence, text: string): Spot {
  const place = placeIn(words, text, s.start);
  return place !== null && place.end <= s.end ? place : { start: s.start, end: s.end };
}
/** The predicate of a sentence that code kept as it stands. */
export const SAID = 'said';
