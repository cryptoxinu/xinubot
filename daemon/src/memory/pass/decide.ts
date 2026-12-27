import {
  type Day,
  absolute,
  firstDay,
  isOtherMonth,
  monthsIn,
  saysOnlyWhen,
  statedTimes,
  withIsoDays,
} from '../dates.ts';
import { type Place, type Word, placeOf } from '../place.ts';
import {
  amountsIn,
  besideKey,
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
  type End,
  type Said,
  clauseAt,
  clausePlace,
  isCared,
  isDebt,
  isKnownOf,
  isMoney,
  isOneSubject,
  isOnlyOver,
  judge,
  saysPaid,
} from './matter.ts';
import { isIn, namesIn, wordsIn } from './names.ts';
import { isLeftOver, oversIn, whoOwes } from './over.ts';
import { type Sentence, isAcknowledgement, sentencesOf, timesOf, withoutNames } from './own-words.ts';
import { type Phrase, type Place as Spot, isSaidOf, saysLittle } from './phrases.ts';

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
  /** What it ends: the row that the reading names. */
  end?: End;
}
export type Decision = Decided & { from?: Evidence };
type Decided =
  | Statement
  /** `kept`: a promise that was kept or is off. Otherwise: the owner says it is no longer so. */
  | { do: 'close'; end: End; kept: boolean; quote: string }
  /** The owner asks for it, or may do so when not `sure`. Without `ref`, code has still to find what is meant. */
  | { do: 'forget'; ref: string | null; words: string; sure: boolean }
  | { do: 'audience'; ref: string | null; words: string; word: Word }
  /** It stands beside these rows and may be a change of one, by its bare amount `value`: the owner says. */
  | { do: 'which'; refs: string[]; statement: Statement; value: string }
  /** One of these is over, and the owner says which. */
  | { do: 'over'; refs: string[]; quote: string }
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
  /** The owner's words, and their day, that a row was kept from. */
  saidOf: (f: Fact) => { words: string; day: Day } | null;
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
    decisions: apart(
      left.map((d) => d ?? []),
      t,
    ),
    dropped: left.filter((d) => d === null).length,
  };
}

/** Two of a kind in one breath are two things, unless the owner says that one became the other: then that one was. */
function apart(found: readonly Decision[][], t: Turn): Decision[] {
  const all = found.flat();
  const keyOf = (d: Statement): string => JSON.stringify([d.scope, plain(d.subject), d.predicate]);
  return all.flatMap((d, n) => {
    if (d.do !== 'keep' || d.past) return [d];
    const later = all.slice(n + 1).find((x) => x.do === 'keep' && !x.past && keyOf(x) === keyOf(d));
    if (later?.do !== 'keep' || plain(later.value) === plain(d.value)) return [d];
    const at = later.from?.place ?? placeIn(t.words, later.quote);
    const isChange = (['correction', 'newer', 'instead'] as const).some((c) =>
      isSaidOf(t.phrases, c, at, false),
    );
    return [isChange ? { ...d, past: true } : { ...d, predicate: besideKey(d.predicate, d.value) }];
  });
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
  const isNews = i.stance === 'affirmed' && !byBot;
  const isSettling =
    isNews &&
    !isLeftOver(clauseAt(t.words, valueAt, undefined)) &&
    (isDebt(key) || (row !== undefined && isDebt(row.predicate))) &&
    saysPaid(t.words, at);
  const isOver = isNews && (isSettling || (row !== undefined && isOnlyOver(i.value)));
  const now: Said = {
    ...{ subject, key, value: i.value, at: valueAt, words: t.words, phrases: t.phrases },
    over: i.stance === 'denied' || i.stance === 'done' ? i.stance : isOver ? 'said' : null,
    isSameOccasion: (f) => isSameOccasion(t, `${i.value} ${wideOf(t.words, valueAt)}`, f),
    heard(f) {
      const then = t.saidOf(f);
      return then === null ? '' : wideOf(then.words, placeIn(then.words, f.value));
    },
  };
  const of = (k: string): Fact[] => t.known(k.split('/')[0] ?? '');
  const known = of(key);
  const quote = i.span === '' ? i.value : i.span;
  const { end, ask } = isEnd || isNews ? judge(now, row, of) : { end: null, ask: [] };
  const over = (rows: readonly Fact[]): Decided => ({ do: 'over', refs: rows.map((f) => f.id), quote });
  const closing: Decided[] =
    end?.as === 'over'
      ? [{ do: 'close', end, kept: i.stance !== 'denied' && end.row.kind === 'promise', quote }]
      : [];
  if (now.over !== null && (closing.length > 0 || ask.length > 0))
    return ask.length > 0 ? [over(ask)] : closing;
  // Of a debt that nobody knew of, none is open now. What was paid of one that is open is kept beside it.
  const isPayment = end === null && isDebt(key) && known.length > 0 && saysPaid(t.words, at);
  if (isSettling && known.length === 0) return [];
  // What was paid and settles nothing is kept in the words of its clause: a bare sum would read as one more debt.
  const paid = clauseAt(t.words, at, undefined).replace(/^[\s,;]+|[\s,;.!]+$/gu, '');
  if (isEnd && !isPayment && end === null) {
    // Something is over, and which row that is stays open: the words are kept beside all of them.
    const isOff = oversIn(t.words, at).some((o) => o.class !== 'paid');
    if (!isOff || paid === '' || [key, row?.predicate ?? ''].some((k) => isCared(k) || isMoney(k)))
      return null;
    const status = { ...now, key: 'status', value: paid };
    return keeping({ ...i, kind: 'fact', value: paid, stance: 'affirmed' }, t, {
      ...{ own, said, where, at, others, now: status, end, known: of('status'), isNews, ask, beside: [] },
    });
  }
  const kept =
    isPayment && paid !== '' && paid.length <= MOST_AROUND ? paid : isEnd && end === null ? quote : i.value;
  const as = isEnd ? ('affirmed' as const) : i.stance;
  return keeping({ ...i, kind: i.kind, value: kept, stance: as }, t, {
    ...{ own, said, where, at, others, now: { ...now, value: kept }, end, known, isNews },
    ask,
    beside:
      ask.length > 0 && row !== undefined && isCared(row.predicate) && !isCared(key) ? [over(ask)] : closing,
  });
}

interface Found extends Seen {
  now: Said;
  end: End | null;
  ask: Fact[];
  known: Fact[];
  isNews: boolean;
  /** What else becomes of the row that was named. */
  beside: Decided[];
}
/** What is new, as a row of its own or in the place of the one that it ends. */
function keeping(i: PassItem & Pick<Fact, 'kind'>, t: Turn, f: Found): Decided[] | null {
  const { own, said, where, at, others, now, known, ask, beside, isNews } = f;
  const { subject, key, at: valueAt } = now;
  const byBot = i.by === 'assistant';
  const there = byBot ? said : own;
  if (subject === '' || key === '') return null;
  // What is said again keeps its row, whichever word it comes under.
  const again = known.find(
    (x) =>
      isOneSubject(x.subject, subject) &&
      plain(x.value) === plain(i.value) &&
      (withAmount(x.value, x.value) === null || x.predicate === key),
  );
  if (isNews && again === undefined && ask.length === 0 && isCared(key) && isKnownOf(now, known)) return [];
  const end = f.end !== null && f.end.as !== 'over' && again === undefined ? f.end : null;
  const target = end?.as === 'same' ? end.row : undefined;
  const predicate = target?.predicate ?? again?.predicate ?? key;
  const kind = predicateOf(predicate);
  const sensitive = isSensitive(i, subject, kind?.slug, kind?.sensitive ?? null);
  const place = placeOf({
    ...{ ctx: t.ctx, about: i.about, subject, predicate: kind, sensitive, shared: t.shared(predicate) },
    word: byBot ? undefined : (wordOf(i, t, valueAt) ?? wordOf(i, t, at)),
    bothSpaces: !byBot && i.who === 'every_space' && isSaidOf(t.phrases, 'both_spaces', at, false),
  });
  const due = i.due === undefined ? undefined : dueIn(i.due, there);
  const isReason = i.reason !== undefined && isBorneOut(t.words, i.reason, { ...where, at: null }, t.today);
  const times = i.kind === 'fact' || i.kind === 'preference' ? statedTimes(around(t, valueAt), t.today) : {};
  const isNew = absolute(i.value, t.today);
  const isOpen = (spot: Spot): boolean => !others.some((o) => o !== null && overlap(o, spot));
  const alone = target === undefined && again === undefined ? withName(now, isOpen) : i.value;
  const statement: Statement = {
    ...{ do: 'keep', kind: i.kind, subject: end?.row.subject ?? subject, predicate, quote: i.value },
    value: target === undefined ? absolute(alone, t.today) : (withAmount(target.value, isNew) ?? isNew),
    ...(target === undefined ? place : staying(target, place, t.ctx.space)),
    ...(isReason ? { reason: i.reason ?? '' } : {}),
    ...(due === undefined ? {} : { due }),
    ...(times.from === undefined ? {} : { since: times.from }),
    ...(times.to === undefined ? {} : { until: times.to }),
    ...(end === null ? {} : { end }),
    ...{ sensitive, past: i.stance === 'past' || times.to !== undefined, byBot },
    unsure: i.stance === 'guessed' || !isNamedIn(subject, `${own} ${said}`, t.shown),
  };
  // What is known already of a thing that only the owner can settle may be the answer to what they were asked.
  if (ask.length === 0 || beside.length > 0 || statement.past || (again !== undefined && !isCared(key)))
    return [...beside, statement];
  return [{ do: 'which', refs: ask.map((x) => x.id), statement, value: isNew }];
}
/** Whether what is decided now is about the month or the occasion of what the owner had considered. */
function isSameOccasion(t: Turn, now: string, f: Fact): boolean {
  const then = t.saidOf(f);
  if (then === null) return false;
  const theirs = wideOf(then.words, placeIn(then.words, f.value));
  const [mine, old] = [monthsIn(now, t.today), monthsIn(theirs, then.day)];
  if (isOtherMonth(now, t.today, theirs, then.day)) return false;
  const names = namesIn(now);
  return [...mine].some((m) => old.has(m)) || namesIn(`${theirs} ${f.value}`).some((w) => isIn(names, w));
}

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
  const owes = whoOwes(clauseAt(t.words, at, predicateOf(key)));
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

/** An amount alone is kept with the words of its clause that say what it is of, unless something else stands there. */
function withName(s: Said, isOpen: (spot: Spot) => boolean): string {
  const kind = predicateOf(s.key);
  const isBare = amountsIn(s.value).length === 1 && withAmount(s.value, s.value) !== null;
  const place = clausePlace(s.words, s.at, kind);
  if (!isBare || kind?.many !== true || secondOf(s.key) !== '' || place === null) return s.value;
  const text = s.words.slice(place.start, place.end).replace(/^[\s,;]+|[\s,;.!]+$/gu, '');
  const about = plain(s.subject).split(' ');
  const names = wordsIn(text, kind).filter((w) => !about.includes(w));
  return names.length === 0 || text.length > MOST_AROUND || !isOpen(place) ? s.value : text;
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
function around(t: Turn, at: Spot | null): string {
  const sentence = at === null ? undefined : sentencesOf(t.words).find((s) => overlap(s, at));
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

/** The clause of something, or its whole sentence when the clause names no month. */
function wideOf(words: string, at: Spot | null): string {
  const clause = clauseAt(words, at, undefined);
  const sentence = at === null ? undefined : sentencesOf(words).find((s) => overlap(s, at));
  return monthsIn(clause).size > 0 ? clause : (sentence?.text ?? '');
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
        ...{ unsure: false, past: false, byBot: false },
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
