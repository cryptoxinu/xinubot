import { type Day, absolute, withIsoDays } from '../dates.ts';
import { type Place, type Word, placeOf } from '../place.ts';
import { predicateKey, predicateOf, slug } from '../predicates.ts';
import { holds, plain } from '../tombstones.ts';
import type { Fact, SpaceContext } from '../types.ts';
import type { PassItem } from './ask.ts';
import { type Sentence, isAcknowledgement, sentencesOf, withoutNames } from './own-words.ts';
import type { Phrase } from './phrases.ts';

/** One thing the owner said, as code found it in their own words. */
export interface Statement extends Place {
  do: 'keep';
  kind: Fact['kind'];
  subject: string;
  predicate: string;
  value: string;
  reason?: string;
  due?: string;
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
  | { do: 'close'; ref: string; kept: boolean }
  | { do: 'teach'; kind: 'rule' | 'procedure'; start: number; end: number };

export interface Turn {
  ctx: Pick<SpaceContext, 'bot' | 'space' | 'threadId'>;
  /** The owner's own words; of a bot's promise, those of the bot. */
  words: string;
  previous: string;
  phrases: readonly Phrase[];
  shown: readonly Fact[];
  today: Day;
  /** Whether `sharing.yaml` lets all bots know this kind of sensitive thing. */
  shared: (predicate: string) => boolean;
}

export const wordIn = (phrases: readonly Phrase[]): Word | undefined =>
  phrases.some((p) => p.class === 'only_you')
    ? 'only_you'
    : phrases.some((p) => p.class === 'everyone')
      ? 'everyone'
      : undefined;

/** Text to look for words in: small letters, days as numbers. */
const compared = (text: string, today: Day): string => plain(withIsoDays(text, today));

/**
 * What of an answer is kept (rule 6). A model proposes; only what stands word for word in the owner's own words is
 * believed, and only as they said it.
 */
export function decide(items: readonly PassItem[], t: Turn): { decisions: Decision[]; dropped: number } {
  const own = compared(t.words, t.today);
  const said = compared(t.previous, t.today);
  const decisions: Decision[] = [];
  let dropped = 0;
  for (const i of items) {
    const found = one(i, t, own, said);
    if (found === null) dropped++;
    else decisions.push(found);
  }
  return { decisions, dropped };
}

function one(i: PassItem, t: Turn, own: string, said: string): Decision | null {
  if (i.kind === 'rule' || i.kind === 'procedure') {
    const start = i.span === '' ? -1 : t.words.toLowerCase().indexOf(i.span.toLowerCase());
    return start < 0 ? null : { do: 'teach', kind: i.kind, start, end: start + i.span.length };
  }
  if (i.stance === 'asked') return null;
  const row = t.shown.find((f) => f.id === i.updates && f.validTo === null);
  const byBot = i.by === 'assistant';
  if (i.stance === 'denied' || i.stance === 'done') {
    // Only what the owner's words touch: a row that they do not name was not meant.
    if (row === undefined || byBot || !touches(own, row, i, t.today)) return null;
    if (i.stance === 'done') return row.kind === 'promise' ? { do: 'close', ref: row.id, kept: true } : null;
    return { do: 'close', ref: row.id, kept: false };
  }
  if (byBot && i.kind !== 'promise') return null;
  const there = byBot ? said : own;
  const value = compared(i.value, t.today);
  // "On Friday" is a day of the calendar to code, and may be one of every week to the owner: then the word counts.
  const asSaid = holds(plain(byBot ? t.previous : t.words), plain(i.value));
  if (value === '' || !(holds(there, value) || asSaid)) return null;
  const guessed = i.stance === 'guessed';
  // A row that is shown keeps its key, so that the new value takes the place of the old one.
  const target = guessed || byBot || i.stance === 'past' ? undefined : (row ?? corrected(i, t));
  const subject = target?.subject ?? subjectOf(i, t);
  const predicate = target?.predicate ?? predicateKey(i.predicate, i.value);
  if (subject === '' || predicate === '') return null;
  const known = predicateOf(predicate);
  const sensitive = i.sensitive || (known?.sensitive ?? null) !== null;
  const place = placeOf({
    ...{ ctx: t.ctx, about: i.about, subject, predicate: known, sensitive, shared: t.shared(predicate) },
    word: byBot ? undefined : wordIn(t.phrases),
    bothSpaces: t.phrases.some((p) => p.class === 'both_spaces'),
  });
  const due = i.due === undefined ? undefined : dueIn(i.due, there);
  const reason = i.reason === undefined ? undefined : compared(i.reason, t.today);
  return {
    ...{ do: 'keep', kind: i.kind, subject, predicate, value: absolute(i.value, t.today) },
    ...(target === undefined ? place : staying(target, place, t.ctx.space)),
    ...(reason === undefined || !holds(own, reason) ? {} : { reason: i.reason ?? '' }),
    ...(due === undefined ? {} : { due }),
    ...{ sensitive, past: i.stance === 'past', byBot },
    unsure: guessed || !isNamed(subject, `${own} ${said}`, t.shown),
  };
}
/**
 * Of a kind with many values, "it is now ..." is about the one that is known; with several known, about none, and both
 * values stand with their days.
 */
function corrected(i: PassItem, t: Turn): Fact | undefined {
  if (!t.phrases.some((p) => p.class === 'correction')) return undefined;
  const [base = ''] = predicateKey(i.predicate, i.value).split('/');
  if (predicateOf(base)?.many !== true) return undefined;
  const there = t.shown.filter(
    (f) =>
      f.validTo === null && f.predicate.split('/')[0] === base && plain(f.subject) === plain(subjectOf(i, t)),
  );
  return there.length === 1 ? there[0] : undefined;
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
  const words = plain(subject).match(/[\p{L}\p{N}]+/gu) ?? [];
  return words.some((w) => holds(text, w) || holds(text, `${w}s`));
};

/** A day that stands in the words, and no other. */
const dueIn = (due: string, words: string): string | undefined => {
  const day = /\d{4}-\d{2}-\d{2}/.exec(due)?.[0];
  return day !== undefined && words.includes(day) ? day : undefined;
};

/** Words of a row that the owner used, or the words by which the model says they did. */
function touches(own: string, row: Fact, i: PassItem, today: Day): boolean {
  if (i.span === '' || !holds(own, compared(i.span, today))) return false;
  const words = `${row.subject === 'owner' ? '' : row.subject} ${row.predicate} ${row.value}`;
  const parts = (plain(words).match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => w.length > 2);
  return parts.some((w) => holds(own, w)) || /(?:no longer|not true|any ?more|already|done|did)/.test(own);
}

/** A sentence that says how something is, and no title or wish. */
export const STATES =
  /(?<!\p{L})(?:is|are|was|were|am|will|has|have|had|like|love|hate|prefer|need|want|moved?|works?|lives?|costs?|agreed|decided|promised|['’](?:s|m|re|ll|ve|d))(?!\p{L})/iu;
const QUESTION = /\?\s*$/;
/**
 * With no model to ask (rule 7): sentences after "remember that" and its like, and statements that name something a
 * fact can say, as they stand.
 */
export function byCode(t: Turn, named: (text: string) => string[]): Statement[] {
  const held = new Map<number, string>();
  for (const p of t.phrases)
    if (p.class === 'fact' || p.class === 'correction') held.set(p.sentence.start, p.rest);
  const about = new Map<number, string[]>();
  return sentencesOf(t.words).flatMap((s: Sentence): Statement[] => {
    const rest = held.get(s.start);
    if (QUESTION.test(s.text)) return [];
    const text = (rest ?? s.text).replace(/^[\s,;:.–-]+/u, '').trim();
    if (text.length < 4 || isAcknowledgement(text)) return [];
    about.set(s.start, named(withoutNames(text)));
    const predicates = about.get(s.start) ?? [];
    const words = text.match(/[\p{L}\p{N}]+/gu) ?? [];
    if (rest === undefined && (predicates.length === 0 || words.length < 4 || !STATES.test(text))) return [];
    const sensitive = predicates.some((p) => (predicateOf(p)?.sensitive ?? null) !== null);
    const place = placeOf({
      ...{ ctx: t.ctx, about: undefined, subject: 'owner', predicate: undefined, sensitive },
      ...{ shared: predicates.every((p) => t.shared(p)), word: wordIn(t.phrases) },
      bothSpaces: t.phrases.some((p) => p.class === 'both_spaces'),
    });
    return [
      {
        ...{ do: 'keep', kind: 'fact', subject: 'owner', predicate: `${SAID}/${slug(text)}` },
        ...{ value: absolute(text, t.today).slice(0, 500), ...place, sensitive },
        ...{ unsure: false, past: false, byBot: false },
      },
    ];
  });
}
/** The predicate of a sentence that code kept as it stands. */
export const SAID = 'said';
