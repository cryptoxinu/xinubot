import { isDeepStrictEqual } from 'node:util';
import type { CanSend, ErrorCode, SendTarget } from '@xinu/proto';
import { withDeadline } from '../clock.ts';
import { byOwner } from '../engine/registry.ts';
import { type Reader, epochOf, readAction, readRun } from '../engine/rows.ts';
import { keysFor } from '../engine/send-keys.ts';
import {
  type Action,
  type ActionStates,
  type EffectSpec,
  type Effects,
  LeaseLost,
  type NewAction,
} from '../engine/types.ts';
import { XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import { whyHeld } from '../policy/card-words.ts';
import { sameJson } from '../policy/case.ts';
import { type Decision, type Policy, type ProposedAction, storedFacts } from '../policy/types.ts';
import type { Clock } from '../ports.ts';
import type { Store, Tx } from '../store/index.ts';
import { type Drafts, isOwners } from '../voices/drafts.ts';
import { grantMaySend } from '../voices/grant-may-send.ts';
import {
  NOBODY,
  type OrderAnswer,
  type Theirs,
  areFiguresOrdered,
  keptByOwner,
  ownerOrder,
} from '../voices/owner-acts.ts';
import { type SentOrNot, type ToSend, type VoicesPort, targetBuilder } from '../voices/ports.ts';
import type { Draft } from '../voices/types.ts';
import { without } from '../voices/without.ts';
import { accountRow, bytesIn, draftOfAction } from './effect.ts';
import { factsOf } from './facts.ts';
import { refusalOf, waysOf } from './senders.ts';
import { heldBack } from './words.ts';

const EXPIRES_MS = 60 * 60_000;
/** For each thing that is asked outside before the answer. */
const READ_MS = 10_000;

export interface SendIfParts {
  store: () => Store;
  clock: Clock;
  log: Logger;
  drafts: () => Drafts;
  voices: () => Pick<VoicesPort, 'look'>;
  policy: () => Pick<Policy, 'evaluate' | 'refusalCode' | 'refusalText'>;
  effects: () => Pick<Effects, 'freeze' | 'insert' | 'dispatch'>;
  states: () => ActionStates;
  effect: EffectSpec;
}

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
}
interface Came {
  came: SentOrNot;
  card?: ForCard;
}
type Judged =
  | { decision: Decision; action: NewAction; order: OrderAnswer }
  | { refused: Came }
  /** Who gets it, or the signature block, is not what the card says any more. */
  | { live: SendTarget; signature?: string };

const not = (code: ErrorCode, why?: string): SentOrNot => ({
  notSent: { code, ...(why === undefined ? {} : { why }) },
});
/** All of a draft but what others write on it: a look at its thread, another draft, a try. `keptFor` judges those each time. */
const ownPart = (d: Draft): unknown => ({
  ...d,
  context: without(
    d.context,
    ...([
      'flags',
      'notes',
      'openFigures',
      'replySource',
      'afterOwn',
      'canSend',
      'notSent',
      'copies',
    ] as const),
  ),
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
const heldAs = ({ code, why }: Kept): Came => {
  const says = THEIRS[why];
  return { came: not(code, why), ...(says === undefined ? {} : { card: { notSent: heldBack(says) } }) };
};

/** Figures that are open are judged with the order, as they can be the owner's own (`keptFor`). */
const withoutFigures = (d: Draft): Draft => ({
  ...d,
  context: { ...d.context, flags: d.context.flags.filter((f) => f !== 'claim_open') },
});
/** Why nothing but the owner's own Send may send this draft, whatever they have ordered or permitted, or null. */
function neverBy(d: Draft): Kept | null {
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
  const why = grantMaySend(withoutFigures(d));
  if (why !== null)
    return { code: why === 'lint' || why === 'exemplars' ? 'voice_not_qualified' : 'needs_approval', why };
  const { flags, notes } = d.context;
  if (flags.includes('you_replied')) return { code: 'needs_approval', why: 'you_replied' };
  // The note alone stands there when the thread could not be read again.
  const hasMoved = notes.some((n) => n.flag === 'thread_moved');
  return hasMoved ? { code: 'needs_approval', why: 'thread_moved' } : null;
}
/**
 * The same with all that depends on whether they ordered it: what they have done with an earlier one like it counts (rule
 * 32), and so does what is new in its thread (rule 44). `runId`: the run that would send it.
 */
function keptFor(r: Reader, d: Draft, runId: string, order: OrderAnswer): Kept | null {
  const why = neverBy(d);
  if (why !== null) return why;
  if (d.context.flags.includes('claim_open') && !areFiguresOrdered(r, d, runId, order))
    return { code: 'needs_approval', why: 'claim' };
  const before = keptByOwner(r, d, runId, order);
  return before === null ? null : { code: 'needs_approval', why: before };
}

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
    const kept = keptFor(r, d, a.runId, d.context.ordered ?? NOBODY);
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
export function sendIfAllowedBy(o: SendIfParts): (draftId: string, by: ToSend) => Promise<SentOrNot> {
  const { clock, log } = o;
  const note = (r: Reader, id: string): Noted => {
    const d = o.drafts().read(r, id);
    return { d, account: accountRow(r, d.accountId), epoch: epochOf(r) };
  };

  return async (draftId, by) => {
    try {
      const { came, card } = await sent(draftId, by);
      if (card !== undefined) tell(draftId, card);
      return came;
    } catch (e) {
      if (e instanceof LeaseLost) throw e;
      if (e instanceof HasMoved) return MOVED.came;
      log.error('outbound.send_if_allowed', e, { draft: draftId });
      const known = e instanceof XinuError ? e : new XinuError('tool_failed', 'this could not be sent');
      tell(draftId, { notSent: heldBack(known.code) });
      return not(known.code, known.message);
    }
  };

  /** On its card, as long as the draft waits there as the bot left it. */
  function tell(draftId: string, card: ForCard): void {
    try {
      o.store().tx((t) => {
        const d = o.drafts().read(t, draftId);
        if (d.state !== 'open' || d.actionId !== null || isOwners(d)) return;
        const context = { ...without(d.context, 'canSend', 'copies'), ...card };
        if (!isDeepStrictEqual(context, d.context)) o.drafts().save(t, { ...d, context });
      });
    } catch (e) {
      log.error('outbound.held', e, { draft: draftId });
    }
  }

  async function sent(draftId: string, by: ToSend): Promise<Came> {
    // Before anything is waited for: whatever the owner does from here on makes it another draft.
    const first = o.store().readTx((r) => {
      const d = o.drafts().read(r, draftId);
      // The owner was quicker, or the step had come this far already.
      if (d.actionId !== null) return { came: stands(readAction(r, d.actionId)) };
      if (d.state !== 'open') return { came: stood(d) };
      if (d.rev !== by.rev) return MOVED;
      const kept = neverBy(d);
      if (kept !== null) return heldAs(kept);
      // The run under which it is allowed: when somebody else has the run by then, nothing goes.
      const run = readRun(r, by.runId).generation;
      return { noted: note(r, draftId), text: o.drafts().textOf(r, d), run };
    });
    if ('came' in first) return first;
    const { noted, text, run } = first;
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
    const kept = neverBy(d);
    if (kept !== null) return heldAs(kept);

    const j = await judged({ ...noted, d }, text, by);
    if ('refused' in j) return j.refused;
    if ('live' in j) {
      const shown = change(noted, (t, d) => o.drafts().save(t, withLive(d, noted.account.label, j)));
      return shown === null
        ? MOVED
        : { came: not('needs_approval', 'who gets it has changed, so the owner has to see it first') };
    }
    const { decision, action, order } = j;
    if (decision.answer !== 'allow') return heldBy(decision, 'needs_approval', decision.rules.at(-1)?.ruleId);
    const frozen = await o.effects().freeze(action);
    if (by.signal.aborted) return STOPPED;

    const made = change(noted, (t, d): { id: string } | Came => {
      // Another draft for the same conversation, or a message in it, can have come since.
      const kept = keptFor(t, d, by.runId, order);
      if (kept !== null) return heldAs(kept);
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
      o.states().approve(t, id, who, { run, runId: by.runId });
      return { id };
    });
    if (made === null) return MOVED;
    return 'id' in made ? out(made.id) : made;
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
    };
  }

  /** Asks the channel and the rules about the message as it would go out. No transaction is open, and nothing is kept. */
  async function judged(noted: Noted, text: string, by: ToSend): Promise<Judged> {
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
    const canSend: CanSend =
      ways === null
        ? 'unsupported'
        : await service(async () => (await ways.canSend?.(target, payload)) ?? 'ok');
    const no = refusalOf(canSend);
    if (no !== null) return { refused: { came: not(no.code, no.message), card: { canSend } } };
    const live = await service(async () => (await ways?.liveTarget?.(target)) ?? target);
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
    const order = await ownerOrder.of(p);
    asNoted(noted);
    const kept = o.store().readTx((r) => keptFor(r, d, by.runId, order));
    if (kept !== null) return { refused: heldAs(kept) };
    // Nothing keeps it any more, and the rules hear so.
    p.draftHolds = d.context.untouched;
    const decision = await o.policy().evaluate(p);
    if (decision.answer === 'block') {
      const why = o.policy().refusalText(decision) ?? 'the rules of the owner do not allow this';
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

  /** Under the lease of the run, with no time to undo it: nobody is asked, so nobody waits for one. */
  async function out(actionId: string): Promise<Came> {
    const { effect } = o;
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
  const context = d.withSignature ? without(d.context, 'signature') : d.context;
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
