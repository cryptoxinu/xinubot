import { isDeepStrictEqual } from 'node:util';
import type { CanSend, ErrorCode, SendTarget } from '@xinu/proto';
import { grantLimit } from '../connectors/shared/send-guard.ts';
import { withDeadline } from '../clock.ts';
import { byOwner, goesByItself } from '../engine/registry.ts';
import { type Reader, epochOf, isPaused, readAction, readRun } from '../engine/rows.ts';
import { keysFor } from '../engine/send-keys.ts';
import {
  type Action,
  type ActionStates,
  type EffectSpec,
  type Effects,
  type EngineSignals,
  LeaseLost,
  type NewAction,
} from '../engine/types.ts';
import { XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import { whyHeld } from '../policy/card-words.ts';
import { earlierCopies } from '../policy/duplicates.ts';
import { floorSentence } from '../policy/floor.data.ts';
import { recipientsOf, sameJson } from '../policy/case.ts';
import { isStanding } from '../policy/standing-order.ts';
import { hasClosedRequest, requiresProof } from '../policy/closed-app.ts';
import { isEnoughSaid } from '../policy/typed-answer.ts';
import {
  type Decision,
  type OrderAnswer,
  type OwnerOrder,
  type Policy,
  type ProposedAction,
  storedFacts,
} from '../policy/types.ts';
import type { Clock } from '../ports.ts';
import type { Store, Tx } from '../store/index.ts';
import { type Drafts, isOwners } from '../voices/drafts.ts';
import { putNotice } from '../engine/health.ts';
import { grantMaySend } from '../voices/grant-may-send.ts';
import { NOBODY, type Theirs, areFiguresOrdered, keptByOwner } from '../voices/owner-acts.ts';
import { type SentOrNot, type ToSend, type VoicesPort, targetBuilder } from '../voices/ports.ts';
import type { Draft } from '../voices/types.ts';
import { placeOf, publicPost } from '../voices/who-waits.ts';
import { without } from '../voices/without.ts';
import { accountRow, bytesIn, draftOfAction } from './effect.ts';
import { SEND, factsOf } from './facts.ts';
import type { UndoTime } from './release.ts';
import { refusalOf, waysOf } from './senders.ts';
import { partsOf } from './series.ts';
import { answerHeld, heldBack, heldFor, notAfterAll } from './words.ts';

const EXPIRES_MS = 60 * 60_000;
/** For each thing that is asked outside before the answer. */
const READ_MS = 10_000;

export interface SendIfParts {
  store: () => Store;
  clock: Clock;
  log: Logger;
  drafts: () => Drafts;
  voices: () => Pick<VoicesPort, 'look'>;
  ownerOrder: () => OwnerOrder;
  policy: () => Pick<Policy, 'evaluate' | 'refusalCode' | 'refusalText'>;
  effects: () => Pick<Effects, 'freeze' | 'insert' | 'dispatch'>;
  states: () => ActionStates;
  signals: () => Pick<EngineSignals, 'decided'>;
  effect: EffectSpec;
  undoTime: Pick<UndoTime, 'over'>;
}

// X takes one answer. There is no second message to release and no reason to keep paying to read the post.
const waitsForReply = (d: Draft): boolean => d.channel !== 'x' || d.context.asksWho === undefined;

/** So long a message waits for the owner's word on who writes. What it says can be of its day. */
const WAITS_MS = 24 * 60 * 60_000;
/** What keeps it for the owner's word alone, so that it goes once that is given. */
const FOR_THEIR_WORD: ReadonlySet<string | undefined> = new Set(['who_writes', 'taken_over']);
/** Nothing is wrong with the message, so one that waits is tried again later. */
const LATER: ReadonlySet<string> = new Set([
  ...['timeout', 'provider_capacity', 'conflict', 'paused', 'host_locked', 'host_busy', 'disk_low'],
]);

/** One that waited for the owner's word does not go after all. They think that it has. */
export const tellNotAfterAll = (t: Tx, d: Pick<Draft, 'threadId'>, notSent: string): void =>
  void putNotice(t, { code: 'draft_not_sent', threadId: d.threadId, text: notAfterAll(notSent) });

/** One that the owner signed, and that did not go although it was on its way or waited for its moment. */
export const tellSignedNotSent = (t: Tx, d: Pick<Draft, 'threadId'>, why: string): void =>
  void putNotice(t, {
    ...{ code: 'draft_not_sent', threadId: d.threadId },
    text: `${why.replace(/^(?:It|This time it) was/, 'A message that you sent was')} It is on its card.`,
  });

/** Of an answer of the owner that did not go, or came back. */
export const tellNotSent = (t: Tx, d: Pick<Draft, 'threadId'>, why: string): void =>
  void putNotice(t, {
    ...{ code: 'answer_not_sent', threadId: d.threadId },
    text: `${why.replace(/^(?:It|This time it) was/, 'Your answer was')} It is on its card.`,
  });

/** The draft as it was before anything was asked outside, and all that may not have moved since (R-128). */
interface Noted {
  d: Draft;
  account: ReturnType<typeof accountRow>;
  epoch: number;
}
/** What the owner reads on the card of a draft that did not go by itself, where nothing else on it says so. */
interface ForCard {
  notSent?: string;
  /** The ids of earlier copies that may have gone. */
  copies?: string[];
  canSend?: CanSend;
  toGo?: { since: number; toSign: number };
}
interface Came {
  came: SentOrNot;
  card?: ForCard;
  /** An earlier message is on its way or its send still counts against the hourly limit. */
  isBehind?: true;
}
type Judged =
  | { decision: Decision; action: NewAction; order: OrderAnswer }
  | { refused: Came }
  /** Who gets it, or the signature block, is not what the card says any more. */
  | { live: SendTarget; signature?: string };

const destinations = (target: SendTarget): string[] =>
  recipientsOf(target, []).map(({ account, handle }) => JSON.stringify([account, handle]));

/** A previous pass can have approved a send whose receipt has yet to come. */
export function sendingHeld(r: Reader): Set<string> {
  const active = r
    .prepare(
      `SELECT d.target FROM drafts d JOIN actions a ON a.id = d.action_id
       WHERE d.state IN ('prepared','sending') AND d.context ->> '$.toGo.held' = 1
         AND a.state IN ('approved','dispatched')`,
    )
    .all();
  return new Set(active.flatMap((row) => destinations(JSON.parse(String(row['target'])) as SendTarget)));
}

const not = (code: ErrorCode, why?: string): SentOrNot => ({
  notSent: { code, ...(why === undefined ? {} : { why }) },
});
/** All of a draft but what others write on it: a look at its thread, another draft, a try. `keptFor` judges those each time. */
const ownPart = (d: Draft): unknown => ({
  ...without(d, 'newestMessageId'),
  context: {
    ...without(d.context, 'flags', 'notes', 'openFigures', 'replySource', 'afterOwn', 'canSend', 'notSent'),
    ...{ copies: undefined, asksWho: undefined, askedIn: undefined, unread: undefined, toGo: undefined },
  },
});
/** By whom it goes, too: the same person who signs in again can have another right and another address. */
const isAsNoted = (then: Noted, now: Noted): boolean =>
  isDeepStrictEqual(ownPart(then.d), ownPart(now.d)) &&
  then.account.binding === now.account.binding &&
  then.account.signIn === now.account.signIn &&
  then.epoch === now.epoch;
const MOVED: Came = { came: not('conflict', 'the draft has changed since') };
const STOPPED: Came = { came: not('needs_approval', 'the run was stopped') };
/** Somebody did something to the draft while the outside was asked. */
class HasMoved extends Error {}
/** The conversation did not say in time how it stands. */
class Unread extends XinuError {
  constructor() {
    super('needs_approval', 'the conversation could not be read again');
  }
}
const UNREAD: ForCard = {
  notSent: heldBack('The conversation could not be read again, so a newer message may be there.'),
};

type Kept = { code: ErrorCode; why: string };
/** What the card says of those of them that nothing else on it shows. */
const THEIRS: Readonly<Partial<Record<string, string>>> = {
  see_first: 'You wanted to see it first.',
  not_ordered: 'You have not asked for it to go now.',
  shown: 'It was written for you to look at.',
  edited: 'You have changed this one on its card, so it is yours to send.',
  put_away:
    'You put away, changed or stopped an earlier one like it, so this one is yours to send. Once you have, the next may go by itself.',
  after_own: 'The last message there is from you already.',
} satisfies Partial<Record<Theirs | 'see_first', string>>;
/** `tells`: somebody's health or money stands in it. What they did not order is held before a rule could say so (R-713). */
const heldAs = ({ code, why }: Kept, context: Draft['context'], tells = false): Came => {
  const says = THEIRS[why];
  const more = tells && why === 'not_ordered' ? ` ${floorSentence('floor.health_or_money')}` : '';
  const card: ForCard = says === undefined ? heldFor(context) : { notSent: heldBack(`${says}${more}`) };
  return { came: not(code, why), ...(card.notSent === undefined ? {} : { card }) };
};

/** Figures that are open are judged with the order, as they can be the owner's own (`keptFor`). */
const withoutFigures = (d: Draft): Draft => ({
  ...d,
  context: { ...d.context, flags: d.context.flags.filter((f) => f !== 'claim_open') },
});
/** Why nothing but the owner's own Send may send this draft, whatever they have ordered or permitted, or null. */
function neverBy(d: Draft, forSignature: boolean, ordered: boolean): Kept | null {
  // The owner asked for it to look at it, has had a hand in it, or has just said who this is.
  const theirs: string | null =
    d.context.seeFirst === true
      ? 'see_first'
      : isOwners(d)
        ? 'edited'
        : d.context.stale === true
          ? 'voice_changes'
          : null;
  if (theirs !== null) return { code: 'needs_approval', why: theirs };
  const why = grantMaySend(withoutFigures(d), { forSignature, isOrdered: ordered });
  if (why !== null)
    return { code: why === 'lint' || why === 'exemplars' ? 'voice_not_qualified' : 'needs_approval', why };
  if (d.context.takenOver === true) return { code: 'needs_approval', why: 'taken_over' };
  if (d.context.asksWho !== undefined) return { code: 'needs_approval', why: 'who_writes' };
  const { flags, notes } = d.context;
  if (flags.includes('you_replied')) return { code: 'needs_approval', why: 'you_replied' };
  // The note alone stands there when the thread could not be read again.
  const hasMoved = notes.some((n) => n.flag === 'thread_moved');
  if (hasMoved) return { code: 'needs_approval', why: 'thread_moved' };
  return d.context.unread === true ? { code: 'needs_approval', why: 'unread' } : null;
}
/**
 * The same with all that depends on whether they ordered it: what they have done with an earlier one like it counts (rule
 * 32), and so does what is new in its thread (rule 44). `runId`: the run that would send it.
 */
function keptFor(
  r: Reader,
  d: Draft,
  runId: string,
  order: OrderAnswer,
  forSignature = d.channel === 'text' && requiresProof(r),
): Kept | null {
  const why = neverBy(d, forSignature, isOrdered(r, d, runId));
  if (why !== null) return why;
  if (d.context.flags.includes('claim_open') && !areFiguresOrdered(r, d, runId, order))
    return { code: 'needs_approval', why: 'claim' };
  const before = keptByOwner(r, d, runId, order);
  return before === null ? null : { code: 'needs_approval', why: before };
}

/** The routine of this run was made to write to exactly these people. */
const isOrdered = (r: Reader, d: Draft, runId: string): boolean => {
  const people = recipientsOf(d.target as unknown as SendTarget, []).map(({ handle }) => handle);
  const target = d.target as unknown as SendTarget;
  return isStanding(
    r,
    runId,
    { ...SEND, account: d.accountId, people },
    target.channel === 'text' ? target.chat : undefined,
  );
};

const inTime = <T>(clock: Clock, work: () => Promise<T>, late: () => XinuError): Promise<T> =>
  withDeadline(clock, READ_MS, Promise.try(work), late);

/**
 * The effect as it is registered. What goes under a policy or a grant is held against its conversation once more, as the last
 * thing that is asked before it leaves, and against the draft in the transaction that lets it go. What the owner has sent
 * themself is not: they have read it there.
 */
export function heldToDraft(
  effect: EffectSpec,
  o: Pick<SendIfParts, 'store' | 'clock' | 'drafts' | 'voices'>,
): EffectSpec {
  const mustBeFree = (r: Reader, a: Action): void => {
    const d = draftOfAction(r, o.drafts(), a.id);
    const kept = keptFor(r, d, a.runId, d.context.ordered ?? NOBODY, a.facts.own?.signedText === true);
    if (kept !== null) throw new XinuError(kept.code, `only the owner may send this: ${kept.why}`);
  };
  return {
    ...effect,
    async precheck(a) {
      await effect.precheck?.(a);
      if (byOwner(a)) return;
      const { id } = o.store().readTx((r) => draftOfAction(r, o.drafts(), a.id));
      const look = (): Promise<void> => o.voices().look(id);
      await inTime(o.clock, look, () => new Unread());
      o.store().readTx((r) => mustBeFree(r, a));
    },
    still(r, a) {
      effect.still?.(r, a);
      if (!byOwner(a)) mustBeFree(r, a);
    },
  };
}

/**
 * Sends a draft of a run that is to send it, when the rules let it go without the owner (rule 31). Whatever keeps it, its
 * card is there and the owner can send it. Nothing is asked here, and no use of a grant is counted that sends nothing.
 */
export function sendIfAllowedBy(o: SendIfParts): {
  ifAllowed: (draftId: string, by: ToSend) => Promise<SentOrNot>;
  /** What the owner has typed on the card of the question who writes, as they typed it. */
  answer: (draftId: string) => Promise<void>;
  /** One that has waited for the owner's word: it goes, once, when nothing keeps it any more. It never throws. */
  release: (draftId: string, busy: Set<string>) => Promise<void>;
} {
  const { clock, log } = o;
  const note = (r: Reader, id: string): Noted => {
    const d = o.drafts().read(r, id);
    return { d, account: accountRow(r, d.accountId), epoch: epochOf(r) };
  };

  return { ifAllowed, answer, release };

  async function ifAllowed(draftId: string, by: ToSend): Promise<SentOrNot> {
    try {
      const { came, card } = await sent(draftId, by);
      if ('notSent' in came) tell(draftId, by.rev, card, FOR_THEIR_WORD.has(came.notSent.why));
      return came;
    } catch (e) {
      if (e instanceof LeaseLost) throw e;
      if (e instanceof HasMoved) return MOVED.came;
      log.error('outbound.send_if_allowed', e, { draft: draftId });
      const known = e instanceof XinuError ? e : new XinuError('tool_failed', 'this could not be sent');
      tell(draftId, by.rev, { notSent: heldBack(known.code) }, false);
      return not(known.code, known.message);
    }
  }

  async function release(draftId: string, busy: Set<string>): Promise<void> {
    try {
      const d = o.store().readTx((r) => (isPaused(r) ? null : o.drafts().read(r, draftId)));
      if (d?.state !== 'open' || d.actionId !== null || d.context.takenOver === true || isOwners(d)) return;
      const { toGo } = d.context;
      if (toGo?.held !== true) return;
      // Includes drafts held by an earlier version.
      if (!waitsForReply(d)) return tell(draftId, d.rev, undefined, false);
      if (clock.now() - toGo.since > WAITS_MS)
        return giveUp(d, { notSent: heldBack('It has waited for your answer for a day.') });
      // Keep a place for the whole pass. If the receipt arrives after we skip the second draft,
      // the third must still wait for the next pass, which the receipt itself schedules.
      const to = destinations(d.target as unknown as SendTarget);
      const reserve = (): void => {
        for (const key of to) busy.add(key);
      };
      if (to.some((key) => busy.has(key))) return reserve();
      // The run that wrote it is over, as a rule, so it is judged for that run and sent by the engine.
      const by = {
        runId: d.runId,
        stepId: `release:${d.id}`,
        rev: d.rev,
        signal: new AbortController().signal,
      };
      const made = await allowed(draftId, by, null);
      if ('id' in made) {
        reserve();
        return o.signals().decided(made.id);
      }
      const { came, card, isBehind } = made;
      if (isBehind) return reserve();
      if (!('notSent' in came)) return;
      const { code, why } = came.notSent;
      if (FOR_THEIR_WORD.has(why)) tell(draftId, d.rev, card, true);
      else if (!LATER.has(code) && why !== 'unread' && card !== UNREAD) giveUp(d, card, why);
    } catch (e) {
      // It waits as before, and is tried again for as long as it may wait.
      if (!(e instanceof HasMoved)) log.error('outbound.release', e, { draft: draftId });
    }
  }
  /** An answer elsewhere can settle it. Otherwise it stays on its card for the owner. */
  function giveUp({ id, rev, context }: Draft, card: ForCard = {}, reason?: string): void {
    const why = { notSent: heldBack('needs_approval'), ...card };
    o.store().tx((t) => {
      const d = o.drafts().read(t, id);
      if (d.state !== 'open' || d.actionId !== null || isOwners(d)) return;
      // A fresh reply by the owner in the very talk that held this draft settles it. A separate message still goes.
      const { thread, askedIn } = context;
      if (
        reason === 'you_replied' &&
        d.rev === rev &&
        d.context.toGo?.held === true &&
        d.context.takenOver !== true &&
        d.context.asksWho === undefined &&
        d.context.unread !== true &&
        d.context.replySource?.startsWith('message:') &&
        thread !== undefined &&
        askedIn !== undefined &&
        placeOf(thread) === placeOf(askedIn.thread)
      ) {
        o.drafts().withdraw(t, d);
        putNotice(t, {
          code: 'draft_not_sent',
          threadId: d.threadId,
          text: 'You already replied in this conversation, so I withdrew the draft.',
        });
        return;
      }
      o.drafts().save(t, { ...d, context: { ...without(d.context, 'toGo', 'canSend', 'copies'), ...why } });
      if (d.rev >= rev) tellNotAfterAll(t, d, why.notSent);
    });
  }

  async function answer(draftId: string): Promise<void> {
    try {
      const { card } = await answered(draftId);
      if (card !== undefined) keep(draftId, card);
    } catch (e) {
      log.error('outbound.answer', e, { draft: draftId });
      const code = e instanceof HasMoved ? 'approval_mismatch' : e instanceof XinuError ? e.code : 'failed';
      keep(draftId, code);
    }
  }
  /** It waits for one tap of the owner, who thinks that it has gone. So they hear of it. */
  function keep(draftId: string, reason: ForCard | string): void {
    try {
      o.store().tx((t) => {
        const d = o.drafts().read(t, draftId);
        const { ownAnswer } = d.context;
        if (d.state !== 'open' || d.actionId !== null || ownAnswer === undefined) return;
        const missingPost = reason === 'not_found' && d.channel === 'x';
        const card =
          typeof reason === 'string'
            ? { notSent: answerHeld(missingPost ? 'The post is no longer available on X.' : reason) }
            : reason;
        const context = { ...d.context, ownAnswer: { ...ownAnswer, tried: true as const }, ...card };
        o.drafts().save(t, { ...d, context });
        tellNotSent(t, d, card.notSent ?? answerHeld('unsupported'));
      });
    } catch (e) {
      log.error('outbound.answer', e, { draft: draftId });
    }
  }
  /**
   * The words are the owner's, and they were typed for these people on the card that named them. So a rule that only wants
   * the owner to see who gets a message is met; any other keeps it on its card. The engine sends it, and may be told not to
   * while the time to undo runs.
   */
  async function answered(draftId: string): Promise<Pick<Came, 'card'>> {
    const seen = o.store().readTx((r) => {
      const d = o.drafts().read(r, draftId);
      const due = d.state === 'open' && d.actionId === null && d.context.ownAnswer?.tried === undefined;
      return due && d.context.ownAnswer !== undefined
        ? { noted: note(r, draftId), own: d.context.ownAnswer }
        : null;
    });
    if (seen === null) return {};
    const { own } = seen;
    if (own.proved !== true && o.store().readTx(requiresProof))
      return { card: { notSent: answerHeld('Your app was closed. Send it from its card.') } };
    if (own.epoch !== seen.noted.epoch)
      return { card: { notSent: answerHeld('It may have gone already, before your data was put back.') } };
    const { d: before, account } = seen.noted;
    if (clock.now() - before.createdAt > EXPIRES_MS)
      return { card: { notSent: answerHeld('It waited too long. Send it again.') } };
    const builder = targetBuilder(account.kind);
    if (builder === null) return { card: { notSent: answerHeld('unsupported') } };
    const { recipients, subject, thread } = before.context;
    const target = await inTime(
      ...([clock, () => builder.build(account, recipients, subject, thread)] as const),
      () => new XinuError('timeout', 'the service did not answer in time'),
    );
    if (before.channel === 'x') {
      const post = o.store().readTx((r) => publicPost(r, before));
      if (post === undefined || post.key !== own.post || !sameJson(target, before.target))
        return { card: { notSent: answerHeld('approval_mismatch') } };
    }
    const noted = change(seen.noted, (t, d) => {
      if (!sameJson(target, d.target))
        o.drafts().save(t, { ...d, target: target as unknown as Draft['target'], rev: d.rev + 1 });
      return note(t, draftId);
    });
    if (noted === null) throw new HasMoved();
    const { d } = noted;
    const text = o.store().readTx((r) => o.drafts().textOf(r, d));
    const by = { runId: d.runId, stepId: d.intentId, rev: d.rev, signal: new AbortController().signal };
    const j = await judged(noted, text, by, true);
    if ('refused' in j) {
      const { came, card } = j.refused;
      const code = 'notSent' in came ? came.notSent.code : 'failed';
      return { card: { ...card, notSent: answerHeld(code) } };
    }
    if ('live' in j) return { card: { notSent: answerHeld('approval_mismatch') } };
    if (!isEnoughSaid(j.decision, { ...j.action.facts, target: j.action.target })) {
      const words = o.store().readTx((r) => whyHeld(r, j.decision));
      return {
        card: { ...heldBy(j.decision, 'needs_approval', undefined).card, notSent: answerHeld(words) },
      };
    }
    const frozen = await o.effects().freeze(j.action);
    const id = change(noted, (t, d) => {
      if (!o.drafts().shows(t, d, text)) return null;
      const { id } = o.effects().insert(t, frozen);
      const context = { ...d.context, ownAnswer: { ...own, tried: true as const } };
      o.drafts().save(t, { ...d, context, state: 'prepared', actionId: id });
      o.states().approve(t, id, `answer:${own.card}`, null);
      return { id };
    });
    if (id === null) throw new HasMoved();
    o.signals().decided(id.id);
    return {};
  }

  /**
   * On its card, as long as the draft waits there as the bot left it. `isHeld`: it goes by itself once the owner has given their
   * word. Whatever else keeps it, only their Send sends it from now on.
   */
  function tell(draftId: string, rev: number, card: ForCard | undefined, isHeld: boolean): void {
    try {
      o.store().tx((t) => {
        const d = o.drafts().read(t, draftId);
        if (d.state !== 'open' || d.actionId !== null || isOwners(d)) return;
        // Another call has written it again meanwhile, and what is to become of that text is not known here.
        if (card === undefined && d.rev !== rev) return;
        const { toGo } = d.context;
        const closed = d.rev === rev && hasClosedRequest(t, d.runId);
        const context = {
          ...without(d.context, 'toGo', ...(card === undefined ? [] : (['canSend', 'copies'] as const))),
          ...card,
          ...(isHeld && waitsForReply(d) && toGo !== undefined
            ? { toGo: { ...toGo, held: true as const } }
            : {}),
          ...(closed ? { toGo: { since: clock.now(), closed: rev } } : {}),
        };
        if (!isDeepStrictEqual(context, d.context)) o.drafts().save(t, { ...d, context });
      });
    } catch (e) {
      log.error('outbound.held', e, { draft: draftId });
    }
  }

  async function sent(draftId: string, by: ToSend): Promise<Came> {
    const run = o.store().readTx((r) => readRun(r, by.runId).generation);
    const made = await allowed(draftId, by, run);
    if (!('id' in made)) return made;
    const action = o.store().readTx((r) => readAction(r, made.id));
    if (goesByItself(action) && action.undoUntil !== undefined) return { came: { goesAt: action.undoUntil } };
    return out(made.id, draftId, by.signal);
  }
  /**
   * Its action, approved by the rules or a permission. `run`: under which it is allowed, so that nothing goes when somebody else
   * has the run by then. Null: for no run, and the engine sends it at once.
   */
  async function allowed(draftId: string, by: ToSend, run: number | null): Promise<Came | { id: string }> {
    // Before anything is waited for: whatever the owner does from here on makes it another draft.
    const first = o.store().readTx((r) => {
      const d = o.drafts().read(r, draftId);
      // The owner was quicker, or the step had come this far already.
      if (d.actionId !== null) return { came: stands(readAction(r, d.actionId)) };
      if (d.state !== 'open') return { came: stood(d) };
      if (d.rev !== by.rev) return MOVED;
      // Whoever asked who writes can have the owner's answer since, and what could not be read may be there now: it is looked at.
      const forSignature = d.channel === 'text' && requiresProof(r);
      const context = without(d.context, 'asksWho', 'unread');
      const kept = neverBy({ ...d, context }, forSignature, isOrdered(r, d, by.runId));
      // A view of the card can have raised a warning before the scheduled look. Read the thread again on release.
      const checkAgain = run === null && (kept?.why === 'you_replied' || kept?.why === 'thread_moved');
      if (kept !== null && kept.why !== 'answers_elsewhere' && !checkAgain) return heldAs(kept, context);
      return { noted: note(r, draftId), text: o.drafts().textOf(r, d), forSignature };
    });
    if ('came' in first) return first;
    const { noted, text, forSignature } = first;
    try {
      await inTime(
        clock,
        () => o.voices().look(draftId),
        () => new Unread(),
      );
    } catch (e) {
      // Nobody knows what the thread says by now, so the owner looks at it.
      log.error('outbound.look', e, { draft: draftId });
      return { came: not('needs_approval', 'the conversation could not be read again'), card: UNREAD };
    }
    const d = asNoted(noted);
    const kept = o.store().readTx((r) => neverBy(d, forSignature, isOrdered(r, d, by.runId)));
    if (kept !== null && kept.why !== 'answers_elsewhere') return heldAs(kept, d.context);

    const j = await judged({ ...noted, d }, text, by);
    if ('refused' in j) return j.refused;
    if ('live' in j) {
      const shown = change(noted, (t, d) => o.drafts().save(t, withLive(d, noted.account.label, j)));
      return shown === null
        ? MOVED
        : { came: not('needs_approval', 'who gets it has changed, so the owner has to see it first') };
    }
    const { decision, action, order } = j;
    // An address from the mail goes through policy too. Only the owner can send this draft.
    if (kept !== null) return heldAs(kept, d.context);
    if (decision.isOrdered === true)
      return {
        came: not('needs_approval', 'the app of the owner signs it'),
        card: {
          toGo: { since: clock.now(), toSign: d.rev },
          ...(d.channel === 'text' ? { notSent: 'This text is waiting for your signature in the app.' } : {}),
        },
      };
    if (decision.answer !== 'allow') {
      const held = heldBy(decision, 'needs_approval', decision.rules.at(-1)?.ruleId);
      if (
        run === null &&
        decision.answer === 'ask' &&
        decision.rules.some((r) => r.ruleId === 'grant.limit')
      ) {
        const limit = o.store().readTx((r) => grantLimit(r, { target: action.target }, clock.now()));
        if (limit?.limit === 'sends_to_one_an_hour') {
          tell(
            draftId,
            by.rev,
            { notSent: 'This message is waiting for the hourly sending limit to clear.' },
            true,
          );
          return { ...held, isBehind: true };
        }
      }
      if (
        forSignature &&
        decision.earlier.length === 0 &&
        decision.rules.some((r) => r.ruleId === 'floor.text_signature')
      )
        return {
          came: not('needs_approval', 'signature'),
          card: { notSent: 'Open the app to review and sign this text.' },
        };
      return held;
    }
    const frozen = await o.effects().freeze(action);
    if (by.signal.aborted) return STOPPED;

    const made = change(noted, (t, d): { id: string } | Came => {
      // Another draft for the same conversation, or a message in it, can have come since.
      const kept = keptFor(t, d, by.runId, order, decision.own?.signedText === true);
      if (kept !== null) return heldAs(kept, d.context);
      // What the card cannot show whole is not sent for anybody.
      if (!o.drafts().shows(t, d, text))
        return {
          came: not('policy_blocked', 'there is a password or a key in this message'),
          card: { notSent: heldBack('There is a password or a key in it.') },
        };
      const { id } = o.effects().insert(t, frozen);
      const context = {
        ...without(d.context, 'ordered'),
        ...(order.answer === 'ordered' ? { ordered: order } : {}),
      };
      o.drafts().save(t, { ...d, context, state: 'prepared', actionId: id });
      const who = decision.grantId === undefined ? 'policy' : (`grant:${decision.grantId}` as const);
      o.states().approve(t, id, who, run === null ? null : { run, runId: by.runId }, run !== null);
      return { id };
    });
    return made ?? MOVED;
  }

  /** The draft as it is now. Throws when the owner, or anybody else, has done something to it since. */
  function asNoted(then: Noted): Draft {
    const now = o.store().readTx((r) => note(r, then.d.id));
    if (!isAsNoted(then, now)) throw new HasMoved();
    return now.d;
  }
  /** What a rule keeps is the owner's to send, and their card says which one it was. */
  function heldBy(decision: Decision, code: ErrorCode, why: string | undefined): Came {
    const words = o.store().readTx((r) => whyHeld(r, decision));
    const { earlier } = decision;
    return {
      came: not(code, why),
      card: { notSent: heldBack(words), ...(earlier.length === 0 ? {} : { copies: earlier }) },
      ...(decision.rules.some((x) => x.ruleId === 'dup.other_text') ? { isBehind: true as const } : {}),
    };
  }

  /**
   * Asks the channel and the rules about the message as it would go out. No transaction is open, and nothing is kept.
   * `isTheirs`: the owner has typed it for these people.
   */
  async function judged(noted: Noted, text: string, by: ToSend, isTheirs = false): Promise<Judged> {
    const { d, account, epoch } = noted;
    if (account.why !== null) {
      const { code, message } = account.why;
      return { refused: { came: not(code, message), card: { notSent: heldBack(code) } } };
    }
    const target = d.target as unknown as SendTarget;
    const payload = bytesIn(text, d);
    const ways = waysOf(account.kind);
    const service = async <T>(work: () => Promise<T>): Promise<T> => {
      const late = (): XinuError => new XinuError('timeout', 'the service did not answer in time');
      const said = await inTime(clock, work, late);
      asNoted(noted);
      return said;
    };
    // Each part is a message of its own, and what lets one go says nothing of the next.
    if (partsOf(account.kind, target, text).length > 1)
      return { refused: { came: not('needs_approval', 'series'), card: { notSent: heldBack('series') } } };
    const who = { runId: by.runId, stepId: by.stepId, typedAnswer: d.context.ownAnswer !== undefined };
    const keys = keysFor(o.store(), target, new TextDecoder().decode(payload));
    const { textDigest } = keys;
    const written = { account: account.id, target, intentId: d.intentId, textDigest, writtenAt: d.editedAt };
    // Even where the reading itself has held the draft, the owner sees what they would be signing over.
    const withCopies = (held: Came): Came => {
      if (target.channel !== 'x' || target.replyTo !== undefined || target.edits !== undefined) return held;
      const copies = o.store().readTx((r) =>
        earlierCopies(
          r,
          {
            ...keys,
            intentId: d.intentId,
            writtenAt: d.editedAt,
            bare: null,
            actionId: null,
            send: target,
          },
          clock.now(),
        ).map((copy) => copy.id),
      );
      return copies.length === 0 ? held : { ...held, card: { ...held.card, copies } };
    };
    try {
      await service(async () => ways?.lookFirst?.(written, who));
    } catch (e) {
      if (!(e instanceof XinuError) || e.details?.['stands'] === undefined) throw e;
      return {
        refused: withCopies({
          came: not(e.code, e.message + ' Ask for another post to send it again.'),
          card: { notSent: heldBack(e.message) },
        }),
      };
    }
    const canSend: CanSend =
      ways === null
        ? 'unsupported'
        : await service(async () => (await ways.canSend?.(target, payload, who)) ?? 'ok');
    const no = refusalOf(canSend);
    if (no !== null) return { refused: { came: not(no.code, no.message), card: { canSend } } };
    const live = await service(async () => (await ways?.liveTarget?.(target, who)) ?? target);
    const block = d.withSignature
      ? await service(async () => (await targetBuilder(account.kind)?.signature?.(account)) ?? null)
      : null;
    const signature = block === null || block.trim() === '' ? undefined : block;
    const isOther = d.withSignature && signature !== d.context.signature;
    if (isOther || !sameJson(live, target))
      return { live, ...(signature === undefined ? {} : { signature }) };

    const facts = await service(() => factsOf(d, account, target, payload));
    const labels = o.store().readTx((r) => o.drafts().labelsOf(r, d));
    // The run that sends it, which need not be the one that wrote the draft first.
    const p: ProposedAction = {
      ...{ ...facts, bare: keysFor(o.store(), target, text).textDigest },
      ...{ runId: by.runId, stepId: by.stepId, intentId: d.intentId, payload, labels },
      ...(d.context.openFigures === undefined ? {} : { figures: d.context.openFigures }),
    };
    const order = isTheirs ? NOBODY : await o.ownerOrder().of(p);
    asNoted(noted);
    // What the owner has typed themself waits for no word of theirs. Only the rules judge it.
    const kept = isTheirs ? null : o.store().readTx((r) => keptFor(r, d, by.runId, order));
    if (kept !== null && kept.why !== 'answers_elsewhere')
      return { refused: withCopies(heldAs(kept, d.context, p.tells !== undefined)) };
    // Nothing keeps it any more, and the rules hear so.
    p.draftHolds = d.context.untouched;
    const decision = await o.policy().evaluate(p);
    if (decision.answer === 'block') {
      const why = o.policy().refusalText(decision) ?? 'the rules of the owner do not allow this';
      if (decision.which !== undefined && d.channel === 'text')
        return {
          refused: { came: not('ambiguous_target', why), card: { notSent: 'Who should get this text?' } },
        };
      return { refused: heldBy(decision, o.policy().refusalCode(decision), why) };
    }
    return {
      ...{ decision, order },
      action: {
        ...{ runId: p.runId, stepId: p.stepId, tool: p.tool, operation: p.operation, machine: p.machine },
        ...{ target: p.target, payload, facts: storedFacts(p), labels, decision },
        ...{ intentId: d.intentId, expiresAt: clock.now() + EXPIRES_MS, binding: account.binding, epoch },
      },
    };
  }

  /** Does it when the draft, its account and the data are still as they were. Null: they are not. */
  function change<T>(then: Noted, fn: (t: Tx, now: Draft) => T): T | null {
    return o.store().tx((t) => {
      const now = note(t, then.d.id);
      return isAsNoted(then, now) ? fn(t, now.d) : null;
    });
  }

  /** Under the lease of the run, once the undo time is over. The run waits for it, so what it says of it is so. */
  async function out(actionId: string, draftId: string, signal: AbortSignal): Promise<Came> {
    const { effect } = o;
    await o.undoTime.over(actionId, signal);
    const kept = o.store().tx((t): Came | null => {
      const a = readAction(t, actionId);
      if (a.stateReason === 'undone') return { came: not('needs_approval', 'the owner has taken it back') };
      if (a.state !== 'approved') return { came: stands(a) };
      if (!signal.aborted) return null;
      // Whoever has the run after this knows nothing of it.
      o.states().supersede(t, actionId, 'run_ended');
      return STOPPED;
    });
    if (kept !== null) return kept;
    try {
      const a = await o.effects().dispatch(actionId, (key, signal, a, payload) => {
        if (effect.run === undefined) throw new XinuError('unsupported', 'nothing sends this');
        return effect.run(a, key, signal, payload);
      });
      return { came: stands(a) };
    } catch (e) {
      if (e instanceof LeaseLost) throw e;
      log.error('outbound.send_if_allowed', e, { action: actionId });
      const a = o.store().tx((t) => {
        const a = readAction(t, actionId);
        // Nobody comes back for it, so it may not stay allowed: the draft is the owner's again.
        if (a.state === 'approved')
          o.states().supersede(t, actionId, e instanceof XinuError ? e.code : 'failed');
        return readAction(t, actionId);
      });
      if (['confirmed', 'unconfirmed', 'dispatched'].includes(a.state)) return { came: stands(a) };
      const came = not(e instanceof XinuError ? e.code : 'tool_failed', a.stateReason);
      const { context } = o.store().readTx((r) => o.drafts().read(r, draftId));
      const isTheirs = context.takenOver === true;
      if (isTheirs || context.asksWho !== undefined)
        return {
          came: not('needs_approval', isTheirs ? 'taken_over' : 'who_writes'),
          card: heldFor(context),
        };
      if (context.unread === true) return { came, card: heldFor(context) };
      // Why it did not go stands on the card since the action ended (`DraftStates`).
      if (e instanceof Unread) return { came, card: UNREAD };
      const copies = e instanceof XinuError ? e.details?.['earlier'] : undefined;
      return Array.isArray(copies) && copies.length > 0
        ? { came, card: { copies: copies.map(String) } }
        : { came };
    }
  }
}

/** Puts on the card what the channel says now, for the owner to see before anything goes. */
function withLive(d: Draft, accountName: string, j: { live: SendTarget; signature?: string }): Draft {
  const { signature } = j;
  // The owner has to see it first, so it does not go by itself any more.
  const context = without(d.context, 'toGo', ...(d.withSignature ? (['signature'] as const) : []));
  return {
    ...{ ...d, target: j.live as unknown as Draft['target'], rev: d.rev + 1 },
    context: {
      ...{ ...context, accountName, notSent: heldBack('approval_mismatch') },
      ...(signature === undefined ? {} : { signature }),
    },
    withSignature: d.withSignature && signature !== undefined,
  };
}

function stands(a: Action): SentOrNot {
  switch (a.state) {
    case 'confirmed':
      return { sent: { receiptLevel: a.receiptLevel ?? 'submitted' } };
    case 'dispatched':
    case 'unconfirmed':
      return not('outcome_unknown', 'it may have gone, and nothing sends it again by itself');
    case 'proposed':
    case 'approved':
      return not('needs_approval', 'the owner is sending it');
    case 'refused':
    case 'expired':
    case 'superseded':
    case 'failed':
      return not('tool_failed', a.stateReason);
  }
}
const stood = (d: Draft): SentOrNot =>
  d.state === 'sent' ? { sent: { receiptLevel: 'submitted' } } : not('conflict', `the draft is ${d.state}`);
