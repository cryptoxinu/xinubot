import { isDeepStrictEqual } from 'node:util';
import type { Json, JsonObject } from '@xinu/proto';
import type { Clock } from '../ports.ts';
import { type Reader, epochOf } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { WHO_WRITES, onQuestion, openAsked, putQuestion, takeBack } from '../gateway/asked.ts';
import { readMeta, writeMeta } from '../gateway/meta.ts';
import { IN_HAND } from '../gateway/owner-act.ts';
import { heldFor } from '../outbound/words.ts';
import { handleOf } from '../policy/case.ts';
import { outsideName } from '../policy/outside-name.ts';
import { TAKE_OVER, asksWhoWrites, whoWritesCard } from '../runtime/who-writes.ts';
import { type Tx, openOf } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import { NONE } from '../tools/labels.ts';
import { isAmong } from './addresses.ts';
import { type StoredDrafts, isHeld } from './drafts.ts';
import type { Editor } from './editing.ts';
import type { Waiting } from './ports.ts';
import type { AskedIn, Draft, DraftContext, Excerpt, Recipient, ThreadRef, Unanswered } from './types.ts';
import { digest, placeOf, publicPost, sayWhatWaits, waitsAt } from './who-waits.ts';
import { without } from './without.ts';

/*
 * They ask outright whether a person or a program writes to them, and the owner has not answered since (R-547, point 6). No
 * code and no model answers that. Whatever a bot has written there waits; the question goes to the owner at once, on one card
 * for the conversation. What they type on it goes to who asked, word for word, and "Take over" leaves the talk to them.
 */

/** A talk that the owner has taken over is theirs until they send a draft there, or for so long. */
const THEIRS_MS = 7 * 86_400_000;

export type WhoAsks = Pick<DraftContext, 'asksWho' | 'askedIn' | 'unread'>;

const isPost = (thread: Pick<ThreadRef, 'channel'> | undefined): boolean => thread?.channel === 'x';

/** The newest such question, with where it stands. `waiting`: null when nobody could read what else they wrote. */
export function asksWhoIn(
  excerpt: Pick<Excerpt, 'unanswered' | 'people' | 'shown'> | null,
  waiting: readonly Waiting[] | null,
  thread: ThreadRef | undefined,
): WhoAsks {
  // An answer to a mail goes to whoever wrote it, and only when nobody knows who that was to the people of its thread.
  // Elsewhere the thread is the place itself.
  const isMail = thread?.channel === 'mail';
  const inIt = ({ id, from = [] }: Unanswered, ref: ThreadRef): AskedIn => {
    if (isPost(ref)) {
      // Only the author asks, even when the post names other people.
      const shown = excerpt?.shown === undefined ? {} : { shown: excerpt.shown };
      return { thread: ref, who: talkWith({ recipients: [], ...shown }, ref).map((p) => p.handle) };
    }
    if (!isMail) return { thread: ref };
    if (from.length === 0) return { thread: ref, who: excerpt?.people ?? [] };
    return { thread: { ...ref, messageId: id }, who: from, inThread: true };
  };
  // What stands in the thread of a mail was read there, with who wrote it.
  const wasRead = isMail && excerpt !== null;
  const elsewhere = (waiting ?? []).filter((w) => !wasRead || placeOf(w.thread) !== placeOf(thread));
  const said: { text: string; in?: AskedIn }[] = [
    ...(excerpt?.unanswered ?? []).map((m) => ({
      text: m.text,
      ...(thread === undefined ? {} : { in: inIt(m, thread) }),
    })),
    ...elsewhere.map((w) => ({
      text: w.text,
      in: { thread: w.thread, ...(w.from === undefined ? {} : { who: [w.from] }) },
    })),
  ];
  const last = said
    .map((s) => ({ ...s, question: asksWhoWrites(s.text) }))
    .findLast((s) => s.question !== null);
  if (last !== undefined && last.question !== null)
    return { asksWho: last.question, ...(last.in === undefined ? {} : { askedIn: last.in }) };
  return waiting === null ? { unread: true } : {};
}
/**
 * The same at a later look. A question that was read once stands until a look that reads everything finds an answer.
 * `excerpt`: undefined when the draft answers nothing, null when it could not be read.
 */
export function askedSince(
  before: DraftContext,
  excerpt: Excerpt | null | undefined,
  waiting: readonly Waiting[] | null | undefined,
): { asks: WhoAsks; isRead: boolean } {
  const now = asksWhoIn(excerpt ?? null, waiting === undefined ? [] : waiting, before.thread);
  if (excerpt !== null && Array.isArray(waiting)) return { asks: now, isRead: true };
  const kept: WhoAsks = {
    ...(before.asksWho === undefined ? {} : { asksWho: before.asksWho }),
    ...(before.askedIn === undefined ? {} : { askedIn: before.askedIn }),
    ...(before.unread === true && waiting === undefined ? { unread: true as const } : {}),
  };
  // Where a new question stands is told anew, or is not known.
  return {
    asks: { ...(now.asksWho === undefined ? kept : without(kept, 'askedIn')), ...now },
    isRead: false,
  };
}

/** A post is written to nobody by name. Whoever wrote the one above it is who the owner talks with there. */
export function talkWith(
  { recipients, shown }: Pick<DraftContext, 'recipients' | 'shown'>,
  thread: ThreadRef | undefined,
): readonly Recipient[] {
  if (!isPost(thread)) return recipients;
  const { author } = (shown?.['answers'] ?? {}) as { author?: string };
  return author === undefined || author === '' ? [] : [{ kind: 'to', handle: author }];
}
/** Who gets what the owner types. */
function answeredTo({ recipients, askedIn }: DraftContext): Recipient[] {
  if (isPost(askedIn?.thread))
    return (askedIn?.who ?? []).map((handle) => ({ kind: 'to', handle, name: `@${handle}` }));
  const to = recipients.filter((p) => p.kind === 'to');
  if (askedIn?.who === undefined) return to;
  const { who } = askedIn;
  const asked = to.filter((p) => isAmong(who, p.handle));
  if (asked.length > 0) return asked;
  // Whoever gets only a copy and asks is answered as well, and then it is they who are written to.
  const copied = recipients.filter((p) => isAmong(who, p.handle)).map((p) => ({ ...p, kind: 'to' as const }));
  const [writer] = who;
  if (copied.length > 0 || askedIn.inThread !== true || writer === undefined) return copied;
  return [{ kind: 'to', handle: writer }];
}
const peopleIn = (to: readonly Recipient[]): string => digest(...to.map((p) => handleOf(p.handle)));

export interface WhoAsksParts {
  clock: Clock;
  drafts: StoredDrafts;
  edit: Editor;
  /** After the commit: sends the answer that this draft is. */
  send: (draftId: string) => void;
}

/** So long the service may take to show an answer that has gone out through here. */
const SHOWN_IN_MS = 10 * 60_000;
/**
 * They have typed their answer already: it is on its way, waits for them on a card of its own, or has gone just now. Or they
 * have sent a draft there themself while this was asked.
 */
function isAnswered(r: Reader, { accountId, context }: Draft, now: number): boolean {
  const { asksWho, askedIn } = context;
  if (asksWho === undefined || askedIn === undefined) return false;
  // X never says that a post was answered, so what went out from here says it for good.
  const since = isPost(askedIn.thread) ? 0 : now - SHOWN_IN_MS;
  const own = r
    .prepare(
      `SELECT 1 AS n FROM drafts d WHERE d.account_id = ? AND d.context ->> '$.ownAnswer.place' = ?
         AND d.context ->> '$.ownAnswer.asked' = ? AND (d.state IN ('open', 'prepared', 'sending')
           OR d.state = 'sent' AND EXISTS (SELECT 1 FROM actions a WHERE a.id = d.action_id AND a.confirmed_at > ?))`,
    )
    .get([accountId, placeOf(askedIn.thread), digest(asksWho), since]);
  if (own !== undefined) return true;
  const sent = r
    .prepare(
      `SELECT d.context ->> '$.askedIn.thread' AS thread FROM drafts d JOIN actions a ON a.id = d.action_id
       WHERE d.account_id = ? AND d.context ->> '$.asksWho' = ? AND a.authorised_by GLOB 'approval:*'
         AND (a.state IN ('dispatched', 'unconfirmed') OR a.state = 'confirmed' AND a.confirmed_at > ?)`,
    )
    .all([accountId, asksWho, since]);
  const place = placeOf(askedIn.thread);
  return sent.some(
    ({ thread }) => typeof thread === 'string' && placeOf(JSON.parse(thread) as ThreadRef) === place,
  );
}
/** Whether the owner has the question of this draft before them, or has answered it. */
export function isAsked(r: Reader, d: Draft, now: number): boolean {
  const { askedIn } = d.context;
  if (askedIn === undefined) return false;
  const place = placeOf(askedIn.thread);
  return openAsked(r, WHO_WRITES).some((q) => q.kept['place'] === place) || isAnswered(r, d, now);
}
/** Puts the question of this draft before the owner, once. */
export function askOwner(t: Tx, { clock, drafts }: Pick<WhoAsksParts, 'clock' | 'drafts'>, d: Draft): void {
  const { asksWho, askedIn, takenOver } = d.context;
  if (asksWho === undefined || askedIn === undefined || takenOver === true) return;
  const people = answeredTo(d.context);
  if (people.length === 0) return;
  const [place, asked, to] = [placeOf(askedIn.thread), digest(asksWho), peopleIn(people)];
  if (isAnswered(t, d, clock.now())) return;
  const open = openAsked(t, WHO_WRITES).filter((q) => q.kept['place'] === place);
  const post = publicPost(t, d);
  if (isPost(askedIn.thread) && post === undefined) return;
  const same = open.find(
    (q) => q.kept['asked'] === asked && q.kept['to'] === to && q.kept['post'] === post?.key,
  );
  const names = people.map((p) => outsideName(p.name ?? p.handle, 60));
  if (same !== undefined) return sayWhatWaits(t, askedIn);
  const { prompt, options } = whoWritesCard(asksWho, {
    to: names.join(', '),
    waits: waitsAt(t, place),
    ...(post === undefined ? {} : { post }),
  });
  // Another question in the same conversation takes the place of the one before.
  putQuestion(t, {
    ...{ kind: WHO_WRITES, asks: place, prompt, options, allowFreeText: true, threadId: d.threadId },
    labels: unionLabels(drafts.labelsOf(t, d), { ...NONE, private: true, untrusted: true }),
    kept: { draftId: d.id, place, asked, to, ...(post === undefined ? {} : { post: post.key }) },
  });
}
/**
 * The owner's own answer stands there as the newest message, and the draft knows all that was written before it. Then it says
 * nothing of what the draft is about, and the draft that waited for it is as new as it was.
 */
export function readWithAnswer(r: Reader, d: Draft, now: Excerpt | null): Draft {
  const { thread, asksWho } = d.context;
  if (
    !isHeld(d) ||
    thread === undefined ||
    asksWho === undefined ||
    now?.newest.own !== true ||
    now.newestIncomingId !== d.newestMessageId
  )
    return d;
  const typed = r
    .prepare(
      `SELECT c.body ->> 'answer' AS answer FROM drafts d JOIN cards c ON c.id = d.context ->> '$.ownAnswer.card'
       WHERE d.account_id = ? AND d.state IN ('sending', 'sent')
         AND d.context ->> '$.ownAnswer.place' = ? AND d.context ->> '$.ownAnswer.asked' = ?`,
    )
    .all([d.accountId, placeOf(thread), digest(asksWho)]);
  const isIt = typed.some(
    ({ answer }) => typeof answer === 'string' && now.newest.text.trim() === answer.trim(),
  );
  return isIt ? { ...d, newestMessageId: now.newest.id } : d;
}
/** The owner has answered there in another way, so nobody asks them any more. */
export function askNoMore(t: Tx, { askedIn }: DraftContext): void {
  if (askedIn === undefined) return;
  const place = placeOf(askedIn.thread);
  for (const { cardId, kept } of openAsked(t, WHO_WRITES)) if (kept['place'] === place) takeBack(t, cardId);
}

const takenKey = (account: string, { handle }: Pick<Recipient, 'handle'>): `taken_over:${string}` =>
  `taken_over:${digest(account, handleOf(handle))}`;
/** Whether the owner writes to one of these people themself by now. */
export const isTakenOver = (r: Reader, account: string, to: readonly Recipient[], now: number): boolean =>
  to.some((p) => {
    const since = readMeta<number>(r, takenKey(account, p), 0);
    return since > 0 && since <= now && now - since < THEIRS_MS;
  });
/** They have sent a draft of a bot there themself, so the bot may go on. */
export function giveBack(t: Tx, d: Draft): void {
  if (d.context.takenOver !== true) return;
  for (const p of talkWith(d.context, d.context.thread))
    t.prepare('DELETE FROM meta WHERE key = ?').run([takenKey(d.accountId, p)]);
}

/** A card that says why its draft did not go by itself says this from now on. */
const saidOf = (d: Draft): { notSent?: string } =>
  d.context.notSent === undefined || d.context.ownAnswer !== undefined ? {} : heldFor({ takenOver: true });

/** In `wire`: what follows when the owner answers the card. */
export function onWhoAnswer(o: WhoAsksParts): void {
  const { clock, drafts, edit } = o;
  onQuestion(WHO_WRITES, {
    takes: (t, { kept, answer }, c) => {
      // A script or a bot can have a command line in its hand, and then no person has said it.
      const isTheirs = t.prepare(`SELECT 1 AS n FROM devices WHERE ${IN_HAND} AND id = ?`).get([c.deviceId]);
      if (isTheirs === undefined)
        throw new XinuError(
          'policy_blocked',
          'only the owner answers this, in the app on a device of theirs',
        );
      const d = draftOf(t, kept);
      if (d === null || (answer === TAKE_OVER && d.channel !== 'x')) return;
      const at = placeIn(d, kept);
      if (at === null)
        throw new XinuError('conflict', 'who gets this has changed since; answer on the draft itself');
      const { askedIn } = at;
      if (isPost(askedIn.thread) || kept['post'] !== undefined) {
        const post = publicPost(t, d);
        if (
          post === undefined ||
          post.key !== kept['post'] ||
          d.context.asksWho === undefined ||
          digest(d.context.asksWho) !== kept['asked'] ||
          !isDeepStrictEqual(askedIn.thread, d.context.thread)
        )
          throw new XinuError(
            'conflict',
            'the post changed since this question was shown. Read it again before answering',
          );
      }
    },
    act: (t, card, { answer, kept }, c) => {
      const d = draftOf(t, kept);
      if (d === null) return;
      if (answer === TAKE_OVER) return takeOver(t, d);
      const at = placeIn(d, kept);
      if (at === null) return;
      const id = answerOf(t, d, at.people, at.askedIn, {
        ...kept,
        card: card.id,
        text: answer.trim(),
        proved: c.provedAnswer,
      });
      openOf(t).afterCommit.push(() => o.send(id));
    },
    // An answer in another way ends it at once (`askNoMore`).
    over: (r, { kept }) =>
      draftOf(r, kept) === null ? 'The message that this was about is gone, so nothing was sent.' : null,
  });
  function draftOf(r: Reader, kept: JsonObject): Draft | null {
    const id = kept['draftId'] as string;
    const isThere = r.prepare('SELECT 1 AS n FROM drafts WHERE id = ?').get([id]) !== undefined;
    return isThere ? drafts.read(r, id) : null;
  }
  function placeIn({ context }: Draft, kept: JsonObject): { people: Recipient[]; askedIn: AskedIn } | null {
    const people = answeredTo(context);
    const { askedIn } = context;
    // They asked in one conversation, so nobody else gets it and it goes nowhere else.
    const isThere = askedIn !== undefined && placeOf(askedIn.thread) === kept['place'];
    return isThere && peopleIn(people) === kept['to'] ? { people, askedIn } : null;
  }

  function takeOver(t: Tx, d: Draft): void {
    const now = clock.now();
    for (const p of talkWith(d.context, d.context.thread)) writeMeta(t, takenKey(d.accountId, p), now, now);
    for (const one of drafts.alive(t))
      if (
        one.accountId === d.accountId &&
        isTakenOver(t, d.accountId, talkWith(one.context, one.context.thread), now)
      )
        drafts.save(t, { ...one, context: { ...one.context, takenOver: true, ...saidOf(one) } });
  }

  /** A draft of the owner's own, to who asked, where they asked. No word of a bot is in it, and no signature block. */
  function answerOf(
    t: Tx,
    d: Draft,
    recipients: Recipient[],
    { thread }: AskedIn,
    { card, text, ...kept }: { card: string; text: string; [k: string]: unknown },
  ): string {
    const { accountName, byHand, conversation, subject, shown } = d.context;
    const isSame = isDeepStrictEqual({ ...thread }, { ...d.context.thread });
    const context: DraftContext = {
      ...{
        recipients: isPost(thread) ? [] : recipients,
        thread,
        flags: [],
        notes: [],
        missing: [],
        accepted: 0,
      },
      ...{ modelText: '', writtenFor: [], untouched: false, touched: true },
      ask: { brief: '', points: [], verbatim: [] },
      ...(accountName === undefined ? {} : { accountName }),
      ...(byHand === undefined ? {} : { byHand }),
      ...(isSame && conversation !== undefined ? { conversation } : {}),
      ...(isSame && subject !== undefined ? { subject } : {}),
      ...(isSame && shown !== undefined ? { shown } : {}),
      ownAnswer: {
        ...(kept['proved'] === true ? { proved: true as const } : {}),
        ...{ card, asked: String(kept['asked']), place: String(kept['place']), epoch: epochOf(t) },
        ...(typeof kept['post'] === 'string' ? { post: kept['post'] } : {}),
      },
    };
    const about = without(
      d,
      ...(['id', 'cardId', 'textBlob', 'rev', 'state', 'actionId', 'editedAt', 'createdAt'] as const),
    );
    const key = `who_asks:${card}`;
    const made = drafts.add(t, {
      ...{
        ...about,
        target: targetIn(d.target, thread, recipients),
        context,
        claims: [],
        exemplarIds: [],
        withSignature: false,
      },
      ...{ intentId: key, stepId: key, text, labels: { ...NONE, spaces: [d.space] } },
    });
    // As any words of theirs in the editor: a figure in it is looked up, and its language is read.
    return edit(t, made, { rev: made.rev, text }, 'send').id;
  }
}
/** Where the answer goes, until its channel has made the target of it: its card never shows the place of another draft. */
function targetIn(before: Json, thread: ThreadRef, to: readonly Recipient[]): JsonObject {
  const { threadId = '', messageId = '', conversation = '', threadTs = '' } = thread;
  const target = { ...(before as JsonObject), attachments: [] };
  if (thread.channel === 'mail')
    return { ...target, to: to.map((p) => p.handle), cc: [], bcc: [], replyTo: { threadId, messageId } };
  return thread.channel === 'slack'
    ? { ...target, conversation, ...(threadTs === '' ? {} : { threadTs }) }
    : target;
}
/**
 * Whether the newest message there is what the owner has typed on the card of that question. It answers that alone, so the
 * bot may go on with its own.
 */
export function isTypedThere(r: Reader, thread: ThreadRef, newest: Excerpt['newest']): boolean {
  if (!newest.own) return false;
  const row = r
    .prepare(
      `SELECT k.body ->> 'text' AS text FROM drafts d JOIN cards k ON k.id = d.card_id
       WHERE d.account_id = ? AND d.state IN ('sent', 'sending') AND d.context ->> '$.ownAnswer.place' = ?
       ORDER BY d.rowid DESC LIMIT 1`,
    )
    .get([thread.account, placeOf(thread)]);
  // Its words can be purged by now.
  if (typeof row?.['text'] !== 'string') return false;
  // A mail breaks its lines anew.
  const inOne = (text: string): string => text.replace(/\s+/g, ' ').trim();
  return inOne(newest.text) === inOne(row['text']);
}
/** Answers that a stop has kept from going. */
export const answersDue = (r: Reader): string[] =>
  r
    .prepare(
      `SELECT id FROM drafts WHERE state = 'open' AND action_id IS NULL
         AND context ->> '$.ownAnswer.card' IS NOT NULL AND context ->> '$.ownAnswer.tried' IS NULL`,
    )
    .all()
    .map((d) => String(d['id']));
