import { type Day, absolute, firstDay, statedTimes, withIsoDays } from '../dates.ts';
import { type Place, type Word, placeOf } from '../place.ts';
import { amountsIn, nameOf, predicateKey, predicateOf, spoken, valueKey, withAmount } from '../predicates.ts';
import { MASK } from '../secrets.ts';
import { UNSPACED, holds, plain } from '../tombstones.ts';
import type { Fact, SpaceContext } from '../types.ts';
import type { PassItem } from './ask.ts';
import { type Sentence, clausesOf, isAcknowledgement, sentencesOf, withoutNames } from './own-words.ts';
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
}
export type Decision =
  | Statement
  /** `kept`: a promise that was kept or is off. Otherwise: the owner says it is no longer so. */
  | { do: 'close'; ref: string; kept: boolean; quote: string }
  /** The owner asks for it. Without `ref`, code has still to find what is meant. */
  | { do: 'forget'; ref: string | null; words: string }
  | { do: 'audience'; ref: string | null; words: string; word: Word }
  /** A new amount, and more than one row that it can be of. */
  | { do: 'which'; refs: string[]; statement: Statement }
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
  const text = words.toLowerCase().replace(/[’‘]/g, "'");
  for (const part of [i.span, i.value]) {
    const said = part.trim().toLowerCase().replace(/[’‘]/g, "'");
    const start = said === '' ? -1 : text.indexOf(said);
    if (start >= 0) return { start, end: start + said.length };
  }
  return null;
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
    return one(i, today === undefined ? t : { ...t, today }, {
      own,
      said,
      at,
      alone: isAlone(t.words, at, spots),
    });
  });
  const gone = found.flatMap((d, n) => (d?.some((x) => x.do === 'forget') === true ? (spots[n] ?? []) : []));
  // What a request to forget repeats is no news.
  const left = found.map((d, n) => {
    const at = spots[n] ?? null;
    return items[n]?.stance !== 'forget' && at !== null && gone.some((g) => overlap(g, at)) ? null : d;
  });
  return { decisions: left.flatMap((d) => d ?? []), dropped: left.filter((d) => d === null).length };
}

interface Seen {
  own: string;
  said: string;
  at: Spot | null;
  /** No other item is of the same sentence. */
  alone: boolean;
}

function one(i: PassItem, t: Turn, { own, said, at, alone }: Seen): Decision[] | null {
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
    if (byBot || keeps || !quotes(own, i, t) || !asksToForget(t.words, at)) return null;
    return [{ do: 'forget', ref: isMeant ? row.id : null, words: `${i.span} ${i.value}` }];
  }
  if (i.stance === 'denied' || i.stance === 'done') {
    // Only what the owner's words touch: a row that they do not name was not meant.
    if (row === undefined || byBot || !touches(own, row, i, t)) return null;
    if (i.stance === 'done')
      return row.kind === 'promise' ? [{ do: 'close', ref: row.id, kept: true, quote: i.span }] : null;
    return [{ do: 'close', ref: row.id, kept: false, quote: i.span }];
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
  // A row that is shown keeps its key, so that the new value takes the place of the old one.
  const old = guessed || byBot || i.stance === 'past' ? null : (row ?? corrected(i, t, given, at));
  // Another person took the place: the new words say of whom the new row is.
  const passed =
    row !== undefined &&
    old === row &&
    !holds(plain(row.value), plain(given)) &&
    isAnother(row.subject, given, own, t.words);
  const target = old === null || Array.isArray(old) || passed ? undefined : old;
  const subject = target?.subject ?? given;
  const predicate = target?.predicate ?? predicateKey(i.predicate, i.value);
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
  const times =
    i.kind === 'fact' || i.kind === 'preference' ? statedTimes(around(t, at, alone), t.today) : {};
  const isNew = absolute(i.value, t.today);
  const statement: Statement = {
    ...{ do: 'keep', kind: i.kind, subject, predicate, quote: i.value },
    value: target === undefined ? isNew : (withAmount(target.value, isNew) ?? isNew),
    ...(target === undefined ? place : staying(target, place, t.ctx.space)),
    ...(reason === undefined || !holds(own, reason) ? {} : { reason: i.reason ?? '' }),
    ...(due === undefined ? {} : { due }),
    ...(times.from === undefined ? {} : { since: times.from }),
    ...(times.to === undefined ? {} : { until: times.to }),
    ...{ sensitive, past: i.stance === 'past' || times.to !== undefined, byBot },
    unsure: guessed || !isNamed(subject, `${own} ${said}`, t.shown),
  };
  if (Array.isArray(old)) return [{ do: 'which', refs: old.map((f) => f.id), statement }];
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

/**
 * The row whose place a new value takes although nobody was shown it: "it is now 10 mg" is about the one medicine that
 * is known. Of a thing with several rows it takes the one of the same name, or the only one that an amount can be of; more
 * than one of those is for the owner to say. Of things that stand side by side, a correction has to be said as one.
 */
function corrected(i: PassItem, t: Turn, subject: string, at: Spot | null): Fact | Fact[] | null {
  const key = predicateKey(i.predicate, i.value);
  const [base = ''] = key.split('/');
  const kind = predicateOf(base);
  const same = (a: string, b: string): boolean => plain(a) === plain(b);
  const all = t
    .known(base)
    .filter((f) => !f.scope.startsWith('thread:') || f.scope === `thread:${t.ctx.threadId}`);
  const rows = all.filter((f) => same(f.subject, subject));
  if (kind?.many !== true)
    return kind?.sensitive != null ? (rows.find((f) => f.predicate === key) ?? null) : null;
  if (amountsIn(i.value).length > 0) {
    // "Quokkaril: 10 mg" and "5 mg Quokkaril" of the owner are one thing.
    const named = [
      ...rows,
      ...all.filter((f) => !same(f.subject, subject) && holds(plain(f.value), plain(subject))),
    ];
    const [one, ...more] = named.filter(
      (f) => amountsIn(f.value).length > 0 && (same(nameOf(f.value), nameOf(i.value)) || !rows.includes(f)),
    );
    if (one !== undefined && more.length === 0) return one;
    const fits = named.filter((f) => withAmount(f.value, i.value) !== null);
    if (fits.length > 0) return fits.length === 1 ? (fits[0] ?? null) : fits;
  }
  return rows.length === 1 && isSaidOf(t.phrases, 'correction', at, false) ? (rows[0] ?? null) : null;
}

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

/** The words around an item in which a time is said of it: its sentence, or its clause when that holds more things. */
function around(t: Turn, at: Spot | null, alone: boolean): string {
  if (at === null) return '';
  const sentence = sentencesOf(t.words).find((s) => overlap(s, at));
  if (sentence === undefined || alone) return sentence?.text ?? '';
  return clausesOf(sentence.text)
    .filter((c) => overlap({ start: sentence.start + c.start, end: sentence.start + c.end }, at))
    .map((c) => sentence.text.slice(c.start, c.end))
    .join(' ');
}
function isAlone(words: string, at: Spot | null, spots: readonly (Spot | null)[]): boolean {
  const sentence = at === null ? undefined : sentencesOf(words).find((s) => overlap(s, at));
  return sentence !== undefined && spots.filter((s) => s !== null && overlap(s, sentence)).length === 1;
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
const ENGLISH = /(?<!\p{L})(?:the|and|is|are|was|that|this|it|you|not|my|has|have|of|to|with|for)(?!\p{L})/iu;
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
