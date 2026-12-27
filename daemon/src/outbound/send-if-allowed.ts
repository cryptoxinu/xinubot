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
import { sameJson } from '../policy/case.ts';
import { type Decision, type Policy, type ProposedAction, storedFacts } from '../policy/types.ts';
import type { Clock } from '../ports.ts';
import type { Store, Tx } from '../store/index.ts';
import type { Drafts } from '../voices/drafts.ts';
import { grantMaySend } from '../voices/grant-may-send.ts';
import { type SentOrNot, type ToSend, type VoicesPort, targetBuilder } from '../voices/ports.ts';
import type { Draft } from '../voices/types.ts';
import { without } from '../voices/without.ts';
import { accountRow, bytesIn, draftOfAction } from './effect.ts';
import { factsOf } from './facts.ts';
import { refusalOf, waysOf } from './senders.ts';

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

/** The draft as it was when the outside was first asked, and all that may not have moved since (R-128). */
interface Noted {
  d: Draft;
  account: ReturnType<typeof accountRow>;
  epoch: number;
}
type Judged =
  | { decision: Decision; action: NewAction }
  | { refused: SentOrNot; canSend?: CanSend }
  /** Who gets it, or the signature block, is not what the card says any more. */
  | { live: SendTarget; signature?: string };

const not = (code: ErrorCode, why?: string): SentOrNot => ({
  notSent: { code, ...(why === undefined ? {} : { why }) },
});
/** By whom it goes, too: the same person who signs in again can have another right and another address. */
const isAsNoted = (then: Noted, now: Noted): boolean =>
  then.d.rev === now.d.rev &&
  then.d.actionId === now.d.actionId &&
  then.d.state === now.d.state &&
  then.account.binding === now.account.binding &&
  then.account.signIn === now.account.signIn &&
  then.epoch === now.epoch;
const MOVED = not('conflict', 'the draft has changed since');
const STOPPED = not('needs_approval', 'the run was stopped');

/**
 * Why nothing but the owner's own Send may send this draft, or null. What is new in its thread counts as well: the owner
 * may have answered, or somebody has written what the draft knows nothing of (rule 44).
 */
function keptFor(d: Draft): { code: ErrorCode; why: string } | null {
  const why = grantMaySend(d);
  if (why !== null)
    return { code: why === 'lint' || why === 'exemplars' ? 'voice_not_qualified' : 'needs_approval', why };
  const { flags, notes } = d.context;
  if (flags.includes('you_replied')) return { code: 'needs_approval', why: 'you_replied' };
  // The note alone stands there when the thread could not be read again.
  const hasMoved = notes.some((n) => n.flag === 'thread_moved');
  return hasMoved ? { code: 'needs_approval', why: 'thread_moved' } : null;
}

/**
 * The effect as it is registered. Under a policy or a grant it looks at the draft once more, in the transaction that lets it
 * go: what was found since it was judged keeps it at home.
 */
export const heldToDraft = (effect: EffectSpec, drafts: () => Drafts): EffectSpec => ({
  ...effect,
  still(r, a) {
    effect.still?.(r, a);
    if (byOwner(a)) return;
    const kept = keptFor(draftOfAction(r, drafts(), a.id));
    if (kept !== null) throw new XinuError(kept.code, `only the owner may send this: ${kept.why}`);
  },
});

/**
 * Sends a draft of a run that is to send it, when the rules let it go without the owner (rule 31). Whatever keeps it, its
 * card is there and the owner can send it. Nothing is asked here, and no use of a grant is counted that sends nothing.
 */
export function sendIfAllowedBy(o: SendIfParts): (draftId: string, by: ToSend) => Promise<SentOrNot> {
  const { clock, log } = o;
  const read = <T>(what: string, work: () => Promise<T>): Promise<T> =>
    withDeadline(
      ...([clock, READ_MS, Promise.try(work)] as const),
      () => new XinuError('timeout', `${what} did not answer in time`),
    );
  const note = (r: Reader, id: string): Noted => {
    const d = o.drafts().read(r, id);
    return { d, account: accountRow(r, d.accountId), epoch: epochOf(r) };
  };

  return async (draftId, by) => {
    try {
      return await sent(draftId, by);
    } catch (e) {
      if (e instanceof LeaseLost) throw e;
      log.error('outbound.send_if_allowed', e, { draft: draftId });
      return e instanceof XinuError ? not(e.code, e.message) : not('tool_failed');
    }
  };

  async function sent(draftId: string, by: ToSend): Promise<SentOrNot> {
    // The run under which it is allowed: when somebody else has the run by then, nothing goes.
    const { d, behind, run } = o.store().readTx((r) => {
      const d = o.drafts().read(r, draftId);
      return {
        ...{ d, run: readRun(r, by.runId).generation },
        behind: d.actionId === null ? null : readAction(r, d.actionId),
      };
    });
    // The owner was quicker, or the step had come this far already.
    if (behind !== null) return stands(behind);
    if (d.state !== 'open') return stood(d);
    const first = keptFor(d);
    if (first !== null) return not(first.code, first.why);
    try {
      await read('the thread', () => o.voices().look(draftId));
    } catch (e) {
      // Nobody knows what the thread says by now, so the owner looks at it.
      log.error('outbound.look', e, { draft: draftId });
      return not('needs_approval', 'the conversation could not be read again');
    }
    const { noted, text } = o.store().readTx((r) => {
      const noted = note(r, draftId);
      return { noted, text: o.drafts().textOf(r, noted.d) };
    });
    const now = keptFor(noted.d);
    if (now !== null) return not(now.code, now.why);

    const j = await judged(noted, text, by);
    if ('refused' in j) {
      const { canSend } = j;
      if (canSend !== undefined)
        change(noted, (t, d) => o.drafts().save(t, { ...d, context: { ...d.context, canSend } }));
      return j.refused;
    }
    if ('live' in j) {
      const shown = change(noted, (t, d) => o.drafts().save(t, withLive(d, noted.account.label, j)));
      return shown === null
        ? MOVED
        : not('needs_approval', 'who gets it has changed, so the owner has to see it first');
    }
    const { decision, action } = j;
    if (decision.answer !== 'allow') return not('needs_approval', decision.rules.at(-1)?.ruleId);
    const frozen = await o.effects().freeze(action);
    if (by.signal.aborted) return STOPPED;

    const made = change(noted, (t, d): { id: string } | SentOrNot => {
      // What the card cannot show whole is not sent for anybody.
      if (!o.drafts().shows(t, d, text))
        return not('policy_blocked', 'there is a password or a key in this message');
      const { id } = o.effects().insert(t, frozen);
      o.drafts().save(t, { ...d, state: 'prepared', actionId: id });
      const who = decision.grantId === undefined ? 'policy' : (`grant:${decision.grantId}` as const);
      o.states().approve(t, id, who, { run, runId: by.runId });
      return { id };
    });
    if (made === null) return MOVED;
    return 'id' in made ? out(made.id) : made;
  }

  /** Asks the channel and the rules about the message as it would go out. No transaction is open, and nothing is kept. */
  async function judged({ d, account, epoch }: Noted, text: string, by: ToSend): Promise<Judged> {
    if (account.state !== 'ok')
      return { refused: not('needs_sign_in', 'this account needs the owner to sign in again') };
    const target = d.target as unknown as SendTarget;
    const payload = bytesIn(text, d);
    const ways = waysOf(account.kind);
    const service = <T>(work: () => Promise<T>): Promise<T> => read('the service', work);
    const canSend: CanSend =
      ways === null
        ? 'unsupported'
        : await service(async () => (await ways.canSend?.(target, payload)) ?? 'ok');
    const no = refusalOf(canSend);
    if (no !== null) return { refused: not(no.code, no.message), canSend };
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
    };
    const decision = await o.policy().evaluate(p);
    if (decision.answer === 'block') {
      const why = o.policy().refusalText(decision) ?? 'the rules of the owner do not allow this';
      return { refused: not(o.policy().refusalCode(decision), why) };
    }
    return {
      decision,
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
  async function out(actionId: string): Promise<SentOrNot> {
    const { effect } = o;
    try {
      return stands(
        await o.effects().dispatch(actionId, (key, signal, a, payload) => {
          if (effect.run === undefined) throw new XinuError('unsupported', 'nothing sends this');
          return effect.run(a, key, signal, payload);
        }),
      );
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
      if (['confirmed', 'unconfirmed', 'dispatched'].includes(a.state)) return stands(a);
      return not(e instanceof XinuError ? e.code : 'tool_failed', a.stateReason);
    }
  }
}

/** Puts on the card what the channel says now, for the owner to see before anything goes. */
function withLive(d: Draft, accountName: string, j: { live: SendTarget; signature?: string }): Draft {
  const { signature } = j;
  const context = d.withSignature ? without(d.context, 'signature') : d.context;
  return {
    ...{ ...d, target: j.live as unknown as Draft['target'], rev: d.rev + 1 },
    context: { ...context, accountName, ...(signature === undefined ? {} : { signature }) },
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
