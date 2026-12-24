import { type Day, absolute, firstDay, saysOnlyWhen, statedTimes, withIsoDays } from '../dates.ts';
import { type Place, type Word, placeOf } from '../place.ts';
import {
  amountsIn,
  besideKey,
  predicateKey,
  predicateOf,
  secondOf,
  spoken,
  valueKey,
  withAmount,
} from '../predicates.ts';
import { MASK } from '../secrets.ts';
import { UNSPACED, holds, plain } from '../tombstones.ts';
import type { Fact, SpaceContext } from '../types.ts';
import type { PassItem } from './ask.ts';
import { type Sentence, clausesOf, isAcknowledgement, sentencesOf, withoutNames } from './own-words.ts';
import { type Phrase, type Place as Spot, isSaidOf, saysLittle } from './phrases.ts';
import { clauseOf, isMatter, isOnlyOver, saysOver, theOne } from './over.ts';
import { type Standing, isOtherTime, standing } from './standing.ts';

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
  /** The row of another key that is over with it: one thing in the place of another. */
  instead?: string;
}
export type Decision =
  | Statement
  /** `kept`: a promise that was kept or is off. Otherwise: the owner says it is no longer so. */
  | { do: 'close'; ref: string; kept: boolean; quote: string }
  /** The owner asks for it, or may do so when not `sure`. Without `ref`, code has still to find what is meant. */
  | { do: 'forget'; ref: string | null; words: string; sure: boolean }
  | { do: 'audience'; ref: string | null; words: string; word: Word }
  /** It may be a change of one of these rows, by its bare amount `value`. `kept`: it stands beside them meanwhile. */
  | { do: 'which'; refs: string[]; statement: Statement; value: string; kept: boolean }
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
  /** What is in force in this space under a predicate, whoever knows it: for the place of a value, never to be told. */
  known: (predicate: string) => Fact[];
  /** What can come to an end by being paid, kept or called off, on the same terms. */
  matters: () => Fact[];
  /** Who shall know it, as the owner chose by hand. */
  told?: Word;
  today: Day;
  /** The day of the words at a place, when they were said on several days. */
  dayAt?: (at: Spot) => Day;
  /** Whether `sharing.yaml` lets all bots know this kind of sensitive thing. */
  shared: (predicate: string) => boolean;
}

/** Text to look for words in: small letters, days as numbers. */
const compared = (text: string, today: Day): string => plain(withIsoDays(text, today));
const overlap = (a: Spot, b: Spot): boolean => a.start < b.end && b.start < a.end;

/** Where in the owner's words an item stands, by the words that it quotes. */
function spotOf(words: string, i: PassItem): Spot | null {
  return placeIn(words, i.span) ?? placeIn(words, i.value);
}
function placeIn(words: string, part: string, from = 0): Spot | null {
  const small = (text: string): string => text.toLowerCase().replace(/[’‘]/g, "'");
  const said = small(part.trim());
  const start = said === '' ? -1 : small(words).indexOf(said, from);
  return start < 0 ? null : { start, end: start + said.length };
}

/**
 * What of an answer is kept (rule 6). A model proposes; only what stands word for word in the owner's own words is
 * believed, and only as they said it. What deletes, shares or widens needs both: the reading says so, and so do words
 * of the owner that stand in the same clause.
 */
export function decide(items: readonly PassItem[], t: Turn): { decisions: Decision[]; dropped: number } {
  const own = compared(t.dated ?? t.words, t.today);
  const said = compared(t.previous, t.today);
  const spots = items.map((i) => (i.by === 'assistant' ? null : spotOf(t.words, i)));
  const found = items.map((i, n) => {
    const at = spots[n] ?? null;
    const today = at === null ? undefined : t.dayAt?.(at);
    return one(i, today === undefined ? t : { ...t, today }, { own, said, at });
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

/** Two of a kind in one breath are two things, unless the owner says that one became the other. */
function apart(found: readonly Decision[][], t: Turn): Decision[] {
  const seen = new Map<string, string>();
  return found.flat().map((d) => {
    if (d.do !== 'keep' || d.past || predicateOf(d.predicate)?.many !== true) return d;
    const key = JSON.stringify([d.scope, plain(d.subject), d.predicate]);
    const before = seen.get(key);
    seen.set(key, d.value);
    if (before === undefined || plain(before) === plain(d.value)) return d;
    const at = placeIn(t.words, d.quote);
    const isChange = (['correction', 'newer'] as const).some((c) => isSaidOf(t.phrases, c, at, false));
    if (isChange && !isOtherTime(before, d.value)) return d;
    return { ...d, predicate: besideKey(d.predicate, d.value) };
  });
}

interface Seen {
  own: string;
  said: string;
  at: Spot | null;
}

function one(i: PassItem, t: Turn, { own, said, at }: Seen): Decision[] | null {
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
  if (i.stance === 'denied' || i.stance === 'done') {
    // Only what the owner's words name: a row that they do not name was not meant.
    if (byBot || !quotes(own, i, t)) return null;
    const clause = clauseOf(t.words, at);
    const rows = [...(row === undefined ? [] : [row]), ...t.known(kindOf(i)), ...t.matters()];
    const said = theOne(clause, unique(rows), row) ?? (ENGLISH.test(clause) ? null : (row ?? null));
    if (said === null || (i.stance === 'done' && !isMatter(said))) return null;
    return [closed(said, i.stance === 'done', i)];
  }
  if (byBot && i.kind !== 'promise') return null;
  const word = byBot ? undefined : wordOf(i, t, at);
  const there = byBot ? said : own;
  const value = compared(i.value, t.today);
  // "On Friday" is a day of the calendar to code, and may be one of every week to the owner: then the word counts.
  const asSaid = holds(plain(byBot ? t.previous : t.words), plain(i.value));
  const isStored = row !== undefined && plain(row.value) === plain(i.value);
  if (value === '' || isStored || !(holds(there, value) || asSaid)) {
    if (word !== undefined && t.told === undefined && (row === undefined || isMeant))
      return [{ do: 'audience', ref: row?.id ?? null, words: `${i.span} ${i.value}`, word }];
    if (value === '' || !(holds(there, value) || asSaid)) return null;
  }
  const guessed = i.stance === 'guessed';
  const given = subjectOf(i, t);
  // Settled, paid back, cancelled: the matter that the clause names is over, and is not in force beside this.
  const clause = clauseOf(t.words, at);
  const matter =
    byBot || guessed || i.kind === 'promise' || !saysOver(clause)
      ? null
      : theOne(clause, unique([...(row !== undefined && isMatter(row) ? [row] : []), ...t.matters()]), row);
  if (matter !== null && isMatter(matter)) return [closed(matter, true, i)];
  // What is said to be over and known of nowhere is no news under the name of something else.
  if (saysOver(clause) && isOnlyOver(i.value) && row !== undefined) return null;
  const valueAt = placeIn(t.words, i.value, at?.start) ?? at;
  const stands =
    guessed || byBot || i.stance === 'past' ? NOWHERE : standingOf(i, t, own, given, valueAt, row);
  const old = stands.takes;
  // Another person took the place: the new words say of whom the new row is.
  const passed =
    row !== undefined &&
    old === row &&
    !stands.own &&
    !holds(plain(row.value), plain(given)) &&
    isAnother(row.subject, given, own, t.words);
  // A row whose place is taken keeps its key.
  const target = old === null || passed || stands.own ? undefined : old;
  const subject = target?.subject ?? given;
  const predicate = target?.predicate ?? keyOf(i, t, stands, subject);
  if (subject === '' || predicate === '') return null;
  const known = predicateOf(predicate);
  const sensitive = isSensitive(i, subject, known?.slug, known?.sensitive ?? null);
  const place = placeOf({
    ...{ ctx: t.ctx, about: i.about, subject, predicate: known, sensitive, shared: t.shared(predicate) },
    word,
    bothSpaces: !byBot && i.who === 'every_space' && isSaidOf(t.phrases, 'both_spaces', at, false),
  });
  const due = i.due === undefined ? undefined : dueIn(i.due, there);
  const reason = i.reason === undefined ? undefined : compared(i.reason, t.today);
  const times = i.kind === 'fact' || i.kind === 'preference' ? statedTimes(around(t, valueAt), t.today) : {};
  const isNew = absolute(i.value, t.today);
  const alone = stands.own && old === null ? named(i, t, subject, valueAt) : i.value;
  const statement: Statement = {
    ...{ do: 'keep', kind: i.kind, subject, predicate, quote: i.value },
    value: target === undefined ? absolute(alone, t.today) : (withAmount(target.value, isNew) ?? isNew),
    ...(target === undefined ? place : staying(target, place, t.ctx.space)),
    ...(reason === undefined || !holds(own, reason) ? {} : { reason: i.reason ?? '' }),
    ...(due === undefined ? {} : { due }),
    ...(times.from === undefined ? {} : { since: times.from }),
    ...(times.to === undefined ? {} : { until: times.to }),
    ...(stands.own && old !== null ? { instead: old.id } : {}),
    ...{ sensitive, past: i.stance === 'past' || times.to !== undefined, byBot },
    unsure: guessed || !isNamed(subject, `${own} ${said}`, t.shown),
  };
  if (stands.ask.length > 0 && !statement.past)
    return [{ do: 'which', refs: stands.ask.map((f) => f.id), statement, value: isNew, kept: stands.kept }];
  // What the other one was is over when the new row says the very same of somebody else.
  const handed =
    passed &&
    old !== null &&
    [`${given} ${i.value}`, i.value].some(
      (s) => holds(plain(s), plain(old.value)) || holds(plain(old.value), plain(s)),
    );
  return [...(handed ? [{ do: 'close' as const, ref: old.id, kept: false, quote: i.value }] : []), statement];
}

// -- Who shall know it

/** Two have to say it before more bots know a thing; to keep it with one bot, the owner's words are enough. */
function wordOf(i: PassItem, t: Turn, at: Spot | null): Word | undefined {
  if (t.told !== undefined) return t.told;
  if (i.who === 'only_you' || isSaidOf(t.phrases, 'only_you', at, true)) return 'only_you';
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

const kindOf = (i: PassItem): string => predicateKey(i.predicate, i.value).split('/')[0] ?? '';
const unique = (rows: readonly Fact[]): Fact[] => [...new Map(rows.map((f) => [f.id, f])).values()];
/** A promise is kept or off and stays findable; anything else is followed by a row that says it is over. */
const closed = (f: Fact, isDone: boolean, i: PassItem): Decision => ({
  ...{ do: 'close', ref: f.id, kept: isDone && f.kind === 'promise' },
  quote: i.span === '' ? i.value : i.span,
});

const NOWHERE: Standing = { takes: null, own: false, ask: [], kept: true };
/** What the new value does to the rows of its kind, also to those that nobody was shown: "it is now 10 mg". */
function standingOf(
  i: PassItem,
  t: Turn,
  own: string,
  given: string,
  at: Spot | null,
  shown: Fact | undefined,
): Standing {
  const key = predicateKey(i.predicate, i.value);
  const rows = t
    .known(kindOf(i))
    .filter((f) => !f.scope.startsWith('thread:') || f.scope === `thread:${t.ctx.threadId}`);
  return standing(
    {
      ...{ subject: given, predicate: i.predicate, key, value: i.value, at, shown },
      isAnother: shown !== undefined && isAnother(shown.subject, given, own, t.words),
    },
    { words: t.words, phrases: t.phrases, rows },
  );
}
/** What stands beside a row never gets its key, under which it would take its place. */
function keyOf(i: PassItem, t: Turn, stands: Standing, subject: string): string {
  let key = predicateKey(i.predicate, i.value);
  const isTaken = (): boolean =>
    t
      .known(key)
      .some((f) => f.predicate === key && plain(f.subject) === plain(subject) && f.id !== stands.takes?.id);
  // A key that only tells values apart stays when its value changes, so what comes under it later can be another thing.
  const isOwn = stands.own || (predicateOf(key)?.many === true && secondOf(key) === '');
  while (isOwn && isTaken()) key = besideKey(key, i.value);
  return key;
}
/** An amount alone that stands beside others is kept with the owner's words around it, which say what it is of. */
function named(i: PassItem, t: Turn, subject: string, at: Spot | null): string {
  const isBare = amountsIn(i.value).length === 1 && withAmount(i.value, i.value) !== null;
  if (!isBare || subject !== 'owner' || i.predicate.includes('/') || at === null) return i.value;
  const sentence = sentencesOf(t.words).find((s) => overlap(s, at))?.text ?? '';
  return sentence.length > MOST_AROUND || !sentence.includes(i.value)
    ? i.value
    : sentence.replace(/[\s.!]+$/, '');
}
const MOST_AROUND = 200;

const PRONOUN = /^(?:he|she|it|they|this|that|these|those|him|her|them|his|its|their|theirs|hers)$/i;
/** Whether the words name somebody else than the row does. A longer or shorter form of a name is the same one. */
function isAnother(old: string, now: string, own: string, words: string): boolean {
  const parts = (s: string): string[] => plain(s).match(/[\p{L}\p{N}]+/gu) ?? [];
  if (plain(old) === plain(now) || PRONOUN.test(now.trim())) return false;
  if (now === 'owner') return /(?<!\p{L})(?:i|me|my|mine|i['’]m)(?!\p{L})/iu.test(words);
  const before = new Set(parts(old));
  return !parts(now).some((w) => before.has(w)) && holds(own, plain(now));
}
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
const isNamed = (subject: string, text: string, shown: readonly Fact[]): boolean => {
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
  const clauses = clausesOf(sentence.text).map((c) => ({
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
export function byCode(t: Turn, named: (text: string) => string[]): Statement[] {
  const held = new Map<number, Phrase>();
  for (const p of t.phrases)
    if (p.class === 'fact' || p.class === 'correction') held.set(p.sentence.start, p);
  return sentencesOf(t.words).flatMap((s: Sentence): Statement[] => {
    const phrase = held.get(s.start);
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
      word: t.told ?? (isSaidOf(t.phrases, 'only_you', s, true) ? 'only_you' : undefined),
    });
    // "Don't forget the recital on 9 May" is something to do on that day.
    const day = phrase?.said.includes('forget') === true ? firstDay(text, t.today) : null;
    const due = day !== null && day >= t.today ? day : null;
    return [
      {
        ...{ do: 'keep', kind: due === null ? 'fact' : 'promise', subject: 'owner' },
        ...{
          predicate: `${SAID}/${valueKey(text)}`,
          value: absolute(text, t.today).slice(0, 500),
          quote: text,
        },
        ...{ ...place, sensitive, ...(due === null ? {} : { due }) },
        ...{ unsure: false, past: false, byBot: false },
      },
    ];
  });
}
/** The predicate of a sentence that code kept as it stands. */
export const SAID = 'said';
