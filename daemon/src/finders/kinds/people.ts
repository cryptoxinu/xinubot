import { peopleOf } from '../../connectors/mail/people.ts';
import { oneDay } from '../days.ts';
import { isQuestion, says, wordsIn } from '../text.ts';
import type { Candidate, Find } from '../types.ts';
import { MORNING, clockAt, dayWords, plusWorkingDays } from '../words.ts';
import {
  DAY,
  type Guess,
  type Read,
  cut,
  made,
  nameOf,
  senderOf,
  sentencesFor,
  shownAs,
  strangeness,
  wordsOf,
} from './read.ts';

// What stands between the owner and another person: what was promised, what was asked and who waits.

const FEW = 3;
const FEW_READERS = 5;
/** Of a mail of two words nothing is open. */
const LEAST_WORDS = 3;
const TITLE_QUOTE = 90;
interface Person {
  handle: string;
  name: string | null;
}
/** Whom an own mail went to, when these are so few that each of them is meant. */
function meant(r: Read): Person[] {
  const all = peopleOf(r.w, r.own);
  return all.length > FEW ? [] : all;
}
const namesOf = (all: readonly Person[]): string => all.map(nameOf).join(', ');
const shownAll = (all: readonly Person[]): string => all.map((p) => shownAs(p)).join(', ');
const alikeOf = (all: readonly Person[]): string =>
  all
    .map((p) => p.handle)
    .sort()
    .join();

/** What an own mail can leave open: something that the owner said they would do, and something that they asked for. */
export function inOwnMail(r: Read): Guess[] {
  if (!r.w.sent || r.w.automatic) return [];
  const [to, lines] = [meant(r), sentencesFor(r)];
  if (to.length === 0 || wordsIn(lines.join(' ')) < LEAST_WORDS) return [];
  const promise = lines.find((s) => says('commit', s) && says('commit_verb', s));
  const asked = lines.find(isQuestion) ?? lines.find((s) => says('request', s));
  return [
    {
      ...{ kind: 'promise', isSure: false },
      make: (line) => {
        const quote = line ?? promise;
        return quote === undefined || isQuestion(quote) ? null : promised(r, quote, to);
      },
    },
    {
      ...{ kind: 'no_answer', isSure: false },
      make: (line) => {
        const quote = line ?? asked;
        return quote === undefined ? null : unanswered(r, quote, to);
      },
    },
  ];
}
function promised(r: Read, quote: string, to: readonly Person[]): Candidate {
  const said = oneDay(quote, r.day);
  const day = said ?? plusWorkingDays(r.day, 3);
  const clock = clockAt(day, MORNING, r.zone);
  const wrote = `You wrote this on ${dayWords(r.day, r.today)}`;
  return made(r, {
    ...{ kind: 'promise', key: `${r.accountId}:${r.w.id}:${quote}`, alike: alikeOf(to) },
    title: `You told ${shownAll(to)}: ${cut(quote, TITLE_QUOTE)}`,
    why: said === null ? `${wrote}, and named no day.` : `${wrote}, for ${dayWords(day, r.today)}.`,
    ...{ quote, clock, endsAt: clock + 14 * DAY },
    fields: { who: namesOf(to), handle: to[0]?.handle ?? '', handles: to.map((p) => p.handle), day },
  });
}
/** Shown after three working days. */
function unanswered(r: Read, quote: string, to: readonly Person[]): Candidate {
  const showsAt = clockAt(plusWorkingDays(r.day, 3), MORNING, r.zone);
  return made(r, {
    ...{ kind: 'no_answer', key: `${r.accountId}:${r.w.id}`, alike: alikeOf(to) },
    title: `No answer from ${shownAll(to)} yet: ${cut(quote, TITLE_QUOTE)}`,
    why: `You asked on ${dayWords(r.day, r.today)}, and nothing came back in that conversation.`,
    ...{ quote, showsAt, endsAt: showsAt + 21 * DAY },
    fields: { who: namesOf(to), handle: to[0]?.handle ?? '' },
  });
}

/** Somebody asks the owner for something. Shown when the owner usually would have answered by then. */
export function waitsForYou(r: Read): Guess[] {
  const { w } = r;
  const { handle } = senderOf(r);
  if (
    w.sent ||
    w.automatic ||
    w.away ||
    w.authenticated === 'fail' ||
    handle === '' ||
    r.own.includes(handle)
  )
    return [];
  if (w.to.length + w.cc.length > FEW_READERS || !w.to.some((p) => r.own.includes(p.handle.value))) return [];
  const lines = sentencesFor(r);
  if (wordsIn(lines.join(' ')) < LEAST_WORDS) return [];
  // They want something of the owner, and say so with a question mark. How somebody is asks for nothing.
  const direct = lines.find((s) => isQuestion(s) && says('asks', s) && !says('small_talk', s));
  const likely = direct ?? lines.find((s) => isQuestion(s) || says('request', s));
  const isSure = direct !== undefined && r.isKnown(handle) && !lines.some((s) => says('request_none', s));
  return [
    {
      ...{ kind: 'waits_for_you', isSure },
      make: (line) => {
        const quote = line ?? likely;
        return quote === undefined ? null : waiting(r, quote);
      },
    },
  ];
}
function waiting(r: Read, quote: string): Candidate {
  const from = senderOf(r);
  const showsAt =
    r.takes === undefined
      ? clockAt(plusWorkingDays(r.day, 2), MORNING, r.zone)
      : r.w.date + Math.min(5 * DAY, Math.max(DAY, 2 * r.takes));
  const usual =
    r.takes === undefined ? '' : ` You usually answer within ${Math.max(1, Math.round(r.takes / DAY))} days.`;
  return made(r, {
    // The same mail in two mailboxes of the owner is one question, so the mailbox is no part of it.
    ...{ kind: 'waits_for_you', key: `${from.handle}:${r.day}:${r.m.subject}`, alike: from.handle },
    title: `${shownAs(from)} waits for your answer: ${cut(quote, TITLE_QUOTE)}`,
    why: `They asked on ${dayWords(r.day, r.today)}, and you have not written back.${usual}`,
    ...{ quote, showsAt, endsAt: showsAt + 21 * DAY },
    fields: { who: nameOf(from), handle: from.handle, ...strangeness(r) },
  });
}

/** What a later mail of the owner's own says of something they had promised. */
export type Kept = 'yes' | 'perhaps' | 'no';
const STOP = 4;
/** The words that name a thing: long enough to be none of the small ones, and none of the promise itself. */
const thingsIn = (quote: string): string[] =>
  [...new Set(quote.toLowerCase().match(/\p{L}[\p{L}\p{N}-]*/gu) ?? [])].filter(
    (w) => w.length >= STOP && !says('plain', w) && !says('commit_verb', w),
  );
/**
 * Whether the owner has done by this mail what they had said they would do: it goes to that person or stands in that
 * conversation, it is later, and it brings a file, a link or the thing itself. A mail to them that says none of it may
 * have done it all the same, and only `perhaps` says so.
 */
export function keptBy(r: Read, f: Pick<Find, 'fields' | 'quote' | 'accountId'>): Kept {
  const { handle = '', handles = [handle], askedAt = 0, threadId, messageId } = f.fields;
  if (!r.w.sent || r.w.date <= askedAt || r.w.id === messageId) return 'no';
  const to = [...r.w.to, ...r.w.cc].map((p) => p.handle.value);
  const isSameTalk = f.accountId === r.accountId && threadId === r.w.threadId;
  if (!isSameTalk && !handles.some((h) => to.includes(h))) return 'no';
  const quote = f.quote ?? '';
  const words = wordsOf(r);
  const lines = sentencesFor(r);
  const text = `${words}\n${r.w.attachments.map((a) => a.name).join('\n')}`.toLowerCase();
  const isIn = (word: string, where: string): boolean => new RegExp(`(?<!\\p{L})${word}`, 'u').test(where);
  const named = thingsIn(quote).filter((w) => isIn(w, text));
  const brings = r.w.hasAttachment || r.w.attachments.length > 0 || /https?:\/\//i.test(words);
  // "The plan takes until Monday" is written to them too, about the very thing, and sometimes with another file.
  const open = lines.filter((s) => says('not_yet', s) && !says('kept', s)).map((s) => s.toLowerCase());
  if (open.length > 0 && (!brings || named.some((w) => open.some((s) => isIn(w, s))))) return 'perhaps';
  if (brings && says('giving', quote) && (named.length > 0 || isSameTalk)) return 'yes';
  const saysSo = lines.some((s) => says('kept', s) && !isQuestion(s));
  return named.length > 0 && (saysSo || brings) ? 'yes' : 'perhaps';
}
