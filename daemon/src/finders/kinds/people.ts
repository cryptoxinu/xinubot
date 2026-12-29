import { sha256Hex } from '@xinu/proto/signing';
import { peopleOf } from '../../connectors/mail/people.ts';
import { oneDay } from '../days.ts';
import { LINKS, isQuestion, says, wordsIn } from '../text.ts';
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
  // Without a verdict keep only direct words. Leave conditions, small talk and group questions to the judge.
  const hedged = (s: string) =>
    /\b(?:if|unless|maybe|perhaps|might|not|never|won't|cannot|couldn't|no longer)\b/i.test(
      s.replaceAll('’', "'"),
    );
  const directPromise = lines.find(
    (s) =>
      says('commit', s) &&
      says('commit_verb', s) &&
      !isQuestion(s) &&
      !hedged(s) &&
      !/^let me know\b/i.test(s),
  );
  const directAsk =
    to.length === 1 && !lines.some((s) => says('request_none', s))
      ? lines.find(
          (s) =>
            !says('small_talk', s) &&
            !hedged(s) &&
            !/^let me know (?:when|whether) you need/i.test(s) &&
            (says('request', s) || (isQuestion(s) && says('asks', s))),
        )
      : undefined;
  const asked = directAsk ?? lines.find(isQuestion) ?? lines.find((s) => says('request', s));
  return [
    {
      ...{ kind: 'promise', isSure: directPromise !== undefined },
      make: (line) => {
        const quote = line ?? directPromise ?? promise;
        return quote === undefined || isQuestion(quote) ? null : promised(r, quote, to);
      },
    },
    {
      ...{ kind: 'no_answer', isSure: directAsk !== undefined },
      make: (line) => {
        const quote = line ?? asked;
        return quote === undefined ? null : unanswered(r, quote, to);
      },
    },
  ];
}
/** Provider ids differ across mailboxes. Bind the fingerprint to the owner, audience and actual content. */
function sentIdentity(r: Read, to: readonly Person[]): string {
  if (r.w.internetId)
    return sha256Hex(JSON.stringify(['message', r.w.from?.handle.value, alikeOf(to), r.w.internetId]));
  return sha256Hex(
    JSON.stringify([
      r.w.from?.handle.value,
      alikeOf(to),
      Math.floor(r.w.date / 1000),
      r.m.subject,
      r.m.text,
      r.w.attachments.map((a) => a.name),
    ]),
  );
}
function promised(r: Read, quote: string, to: readonly Person[]): Candidate {
  const said = oneDay(quote, r.day);
  const day = said ?? plusWorkingDays(r.day, 3);
  const clock = clockAt(day, MORNING, r.zone);
  const wrote = `You wrote this on ${dayWords(r.day, r.today)}`;
  return made(r, {
    ...{ kind: 'promise', key: sentIdentity(r, to), alike: alikeOf(to) },
    title: `You told ${shownAll(to)}: ${cut(quote, TITLE_QUOTE)}`,
    why: said === null ? `${wrote}, and named no day.` : `${wrote}, for ${dayWords(day, r.today)}.`,
    ...{ quote, clock, endsAt: clock + 14 * DAY },
    fields: {
      who: namesOf(to),
      handle: to[0]?.handle ?? '',
      handles: to.map((p) => p.handle),
      day,
      links: linksOf(r),
    },
  });
}
/** Shown after three working days. */
function unanswered(r: Read, quote: string, to: readonly Person[]): Candidate {
  const showsAt = clockAt(plusWorkingDays(r.day, 3), MORNING, r.zone);
  return made(r, {
    ...{ kind: 'no_answer', key: sentIdentity(r, to), alike: alikeOf(to) },
    title: `No answer from ${shownAll(to)} yet: ${cut(quote, TITLE_QUOTE)}`,
    why: `You asked on ${dayWords(r.day, r.today)}, and nothing came back in that conversation.`,
    ...{ quote, showsAt, endsAt: showsAt + 21 * DAY },
    fields: { who: namesOf(to), handle: to[0]?.handle ?? '', handles: to.map((p) => p.handle) },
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
/** The files that hang on a mail. The picture of a signature stands in the text and is none. */
export const filesOf = (r: Read): string[] =>
  r.m.attachments.flatMap((a, i) => (r.w.attachments[i]?.isInline === true ? [] : [a.name]));
const digestOf = (link: string): string => sha256Hex(`link:${link.toLowerCase()}`).slice(0, 16);
/** The links of a mail that lead to something. The address of a site alone, as below a name, brings nothing. */
const linksIn = (r: Read): string[] =>
  [...wordsOf(r).matchAll(LINKS)]
    .map(([link]) => link.replace(/[)\]>.,;:!?"'”’]+$/, ''))
    .filter((link) => /^(?:https?:\/\/)?[^/?#]+[/?#]./i.test(link));
export const linksOf = (r: Read): string[] => [...new Set(linksIn(r).map(digestOf))];

/**
 * Whether the owner has done by this mail what they had said they would do: it goes to that person or stands in that
 * conversation, it is later, and it brings the thing by its name or says of it that it is done. A mail to them that says
 * none of it may have done it all the same: that is `perhaps`, and a model judges it. A link that stood in an earlier mail
 * of theirs is the one of a signature.
 */
export function keptBy(r: Read, f: Pick<Find, 'fields' | 'quote' | 'accountId'>): Kept {
  const { handle = '', handles = [handle], askedAt = 0, threadId, messageId, links = [] } = f.fields;
  if (!r.w.sent || r.w.date <= askedAt || r.w.id === messageId) return 'no';
  const to = [...r.w.to, ...r.w.cc].map((p) => p.handle.value);
  const isSameTalk = f.accountId === r.accountId && threadId === r.w.threadId;
  if (!isSameTalk && !handles.some((h) => to.includes(h))) return 'no';
  const things = thingsIn(f.quote ?? '');
  const names = (where: string): boolean =>
    things.some((w) => new RegExp(`(?<!\\p{L})${w}`, 'u').test(where.toLowerCase()));
  const files = filesOf(r);
  const fresh = linksIn(r).filter((link) => !links.includes(digestOf(link)));
  const isBringing = files.length > 0 || fresh.length > 0;
  const lines = sentencesFor(r);
  // "The plan takes until Monday" is written to them too, about the very thing, and sometimes with another file.
  const open = lines.filter((s) => says('not_yet', s) && !says('kept', s));
  if (open.length > 0 && (!isBringing || open.some(names))) return 'perhaps';
  if (files.some(names) || fresh.some((link) => names(link.replace(/^(?:https?:\/\/)?[^/?#]+/i, ''))))
    return 'yes';
  // The subject of an answer names the matter of the talk, whatever the answer is about.
  const isOfIt = !isSameTalk && isBringing && names(r.m.subject);
  return lines.some((s) => says('kept', s) && !isQuestion(s) && (isOfIt || names(s))) ? 'yes' : 'perhaps';
}
