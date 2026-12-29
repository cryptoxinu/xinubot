import type { Receipt } from '@xinu/proto';
import { withDeadline } from '../clock.ts';
import { XinuError, errorFields } from '../errors.ts';
import { readGroups } from '../policy/mandates/groups.ts';
import { isOver } from '../policy/mandates/rows.ts';
import { readAccess } from '../policy/store-access.ts';
import { RefusedNow, type StoreAccess, StricterAnswer } from '../policy/types.ts';
import type { Tx } from '../store/index.ts';
import type { Engine } from './engine.ts';
import { failPart, faultAt } from './fault.ts';
import { freeze, insert, payloadOf } from './freeze.ts';
import { putNotice } from './health.ts';
import { GRACE_MS, PARK_MS } from './lease.ts';
import { askAgain, duplicateDecision } from './reask.ts';
import { goesByItself, sentByEngine, specOf } from './registry.ts';
import { tryLater } from './retry.ts';
import { epochOf, findRun, isBlanked, isPaused, readAction } from './rows.ts';
import {
  type Action,
  type EffectCall,
  EffectNotApplied,
  type EffectSpec,
  type Effects,
  type Frozen,
  LeaseLost,
  type NewAction,
  NotNow,
  type Refusal,
  isUnseen,
  unknownBy,
} from './types.ts';

/** A part of the dispatch transaction that could not be written. Nothing went out. */
class PartFailed extends Error {
  readonly part: 'audit' | 'record';
  constructor(part: 'audit' | 'record', cause: unknown) {
    super('a part of the dispatch could not be written', { cause });
    this.part = part;
  }
}
/** The owner's undo time runs, or somebody has taken it away. */
class NotDue extends Error {}
/** What the owner has set does not let it go any more. */
class NoLonger extends Error {
  readonly by: XinuError;
  constructor(by: XinuError) {
    super(by.message);
    this.by = by;
  }
}
class OverBudget extends Error {
  readonly refusal: Refusal;
  constructor(refusal: Refusal) {
    super('a spending limit is reached');
    this.refusal = refusal;
  }
}

/** Failures after which this action can never go: it was made or approved for another state of things. */
const SUPERSEDES = new Set([
  ...['stale_policy', 'superseded', 'approval_mismatch', 'bad_signature', 'stale_epoch', 'device_revoked'],
]);

const NEVER_CALLED = new Set(['paused_before_call', 'stopped_before_call']);

type Result = { receipt: Receipt } | { notApplied: string } | { unknown: string };
/** Who sends it: the worker of a run, for the actions of that run, or the engine under a lease on this action. */
type Holder = { run: number; runId: string } | { actionLease: string };

/**
 * The only path to the outside (R-013). One transaction allows an effect, moves its action to `dispatched` and leaves
 * its audit row; only then is the outside called, once; a second transaction keeps what came of it.
 */
export class StoredEffects implements Effects {
  readonly #e: Engine;
  /** Actions that the engine itself sends now, whatever their run is doing. */
  readonly #engines = new Map<string, Promise<unknown>>();
  /** From the commit of a dispatch to that of its receipt. */
  readonly #out = new Set<Promise<Action>>();
  /** What cuts off each call that is on its way. */
  readonly #calls = new Set<AbortController>();

  constructor(e: Engine) {
    this.#e = e;
  }

  isEngines(actionId: string): boolean {
    return this.#engines.has(actionId);
  }
  enginesUnderWay(): string[] {
    return [...this.#engines.keys()];
  }

  freeze(a: NewAction): Promise<Frozen> {
    return freeze(this.#e, a);
  }
  insert(t: Tx, f: Frozen): Action {
    return insert(this.#e, t, f);
  }
  propose(a: NewAction): Promise<Action> {
    return this.#propose(a, () => undefined);
  }

  async #propose(a: NewAction, check: (t: Tx) => void): Promise<Action> {
    const frozen = await this.freeze(a);
    FAULT: await faultAt('before_propose_commit');
    const action = this.#e.store.tx((t) => {
      check(t);
      return this.insert(t, frozen);
    });
    FAULT: await faultAt('after_propose_commit');
    return action;
  }

  /** What the worker of a run gets: every call is fenced by the generation it works under. */
  forRun(runId: string, gen: number): Effects {
    const fenced = (t: Tx): void => void this.#e.fence.run(t, runId, gen);
    return {
      freeze: (a) => this.freeze(a),
      insert: (t, f) => {
        fenced(t);
        return this.insert(t, f);
      },
      propose: (a) => this.#propose(a, fenced),
      dispatch: (id, fn) => this.#e.workers.track(runId, this.dispatchAs(id, { runId, run: gen }, fn)),
      reconcile: (id) => this.reconcile(id),
    };
  }

  dispatch(actionId: string, fn: EffectCall): Promise<Action> {
    const { runId } = this.#e.store.readTx((r) => readAction(r, actionId));
    return this.forRun(runId, this.#e.workers.generation(runId)).dispatch(actionId, fn);
  }

  reconcile(actionId: string): Promise<Action> {
    return this.#e.lookups.once(actionId);
  }

  /** For the engine's own sends: keeps track of them, so that a pause or a stop can wait for them. */
  dispatchOwned(actionId: string, lease: string, spec: EffectSpec): Promise<Action> {
    const sent = this.dispatchAs(actionId, { actionLease: lease }, async (key, signal, action, payload) => {
      if (spec.run === undefined) throw new EffectNotApplied();
      return spec.run(action, key, signal, payload);
    });
    this.#engines.set(actionId, sent);
    return sent.finally(() => this.#engines.delete(actionId));
  }
  waitForEngines(): Promise<unknown> {
    return Promise.allSettled(this.#engines.values());
  }
  /** At a stop: until no call is out and every receipt is written. What is on its way has as long as in a pause. */
  async waitForAll(): Promise<void> {
    this.#e.wakes.set('cut', this.#e.clock.now() + GRACE_MS, () => {
      for (const abort of this.#calls) abort.abort();
    });
    while (this.#out.size > 0) await Promise.allSettled(this.#out);
  }

  async dispatchAs(id: string, holder: Holder, fn: EffectCall): Promise<Action> {
    const e = this.#e;
    const a = e.store.readTx((r) => readAction(r, id));
    if (a.state !== 'approved' || isBlanked(a))
      throw new XinuError('conflict', `an action that is ${a.state} is not dispatched`, { state: a.state });
    const spec = specOf(a.tool, a.operation);
    try {
      // Whoever may not send it has no say in what becomes of it either.
      e.store.readTx((r) => this.#mayDispatch(r, a, holder, spec));
    } catch (error) {
      throw error instanceof NotDue ? notDue() : error;
    }
    let payload: Uint8Array;
    try {
      payload = await payloadOf(e, a);
      await this.#precheck(a, spec);
    } catch (error) {
      if (error instanceof NotNow) throw error;
      this.#leave(id, holder, (t) => e.states.supersede(t, id, errorFields(error).error));
      throw error;
    }
    // Last, so that as little as possible can change between this and the write (R-269).
    const [fresh] = await Promise.all([
      readAccess(e, { ...a.facts, tool: a.tool, operation: a.operation, target: a.target }),
      readGroups(e, { ...a.facts, target: a.target }, { isAnew: true }),
    ]);
    FAULT: await faultAt('before_dispatch_commit');
    let reservation: string | null;
    try {
      reservation = e.store.tx((t) => this.#allow(t, id, holder, spec, fresh));
    } catch (error) {
      return this.#notCommitted(a, spec, payload, holder, error);
    }
    const out = this.#send(a, holder, spec, fn, payload, reservation);
    this.#out.add(out);
    const after = await out.finally(() => this.#out.delete(out));
    if (after.state !== 'unconfirmed') return after;
    const looked = await e.lookups.settle(id);
    if (looked.state === 'unconfirmed' && 'run' in holder) e.workers.unknownEffect(a.runId);
    return looked;
  }

  /** From the commit to the receipt. */
  async #send(
    ...[a, holder, spec, fn, payload, reservation]: [
      ...[Action, Holder, EffectSpec, EffectCall, Uint8Array],
      string | null,
    ]
  ): Promise<Action> {
    FAULT: await faultAt('after_dispatch_commit');
    const result = await this.#call(a, holder, spec, fn, payload);
    return this.#record(a.id, result, reservation);
  }

  /**
   * The one check of who may send this now, for the port, the context of a run and the engine itself (rule 8). What the
   * owner approved on a card or ordered in their open app is the engine's to send. Whoever sends it, its undo time is
   * over by then, and while it is held for "Send now" nobody does.
   */
  #mayDispatch(t: Pick<Tx, 'prepare'>, a: Action, holder: Holder, spec: EffectSpec): void {
    this.#e.fence.check(t, a, holder);
    if (spec.by !== 'engine') return;
    const isOver = a.undoUntil !== undefined && a.undoUntil <= this.#e.clock.now();
    // What a rule or a grant allowed is the run's, and waits only when it was to.
    if ('run' in holder && !goesByItself(a) && (a.undoUntil === undefined || isOver)) return;
    if ('run' in holder || !isOver) throw new NotDue();
  }

  /** The dispatch transaction, in the order of rule 10. Any throw takes all of it back. Answers the reservation. */
  #allow(t: Tx, id: string, holder: Holder, spec: EffectSpec, fresh?: StoreAccess): string | null {
    const e = this.#e;
    FAULT: failPart('pause');
    if (e.barrier || isPaused(t)) throw new XinuError('paused', 'Xinu Bot is paused');
    FAULT: failPart('lease');
    const a = readAction(t, id);
    this.#mayDispatch(t, a, holder, spec);
    if (a.state !== 'approved')
      throw new XinuError('conflict', `an action that is ${a.state} is not dispatched`, { state: a.state });
    if (a.expiresAt <= e.clock.now()) throw new XinuError('approval_expired', 'the approval has expired');
    if (a.epoch !== epochOf(t)) throw new XinuError('stale_epoch', 'the data was restored since');
    try {
      spec.still?.(t, a);
    } catch (error) {
      throw error instanceof XinuError ? new NoLonger(error) : error;
    }
    FAULT: failPart('gate');
    e.gate.verifyAndConsume(t, id, fresh);
    FAULT: failPart('reserve');
    const reservation = this.#reserve(t, a, spec);
    try {
      e.states.dispatchWith(t, id, id, holder, () => this.#auditDispatch(t, a));
    } catch (error) {
      if (error instanceof LeaseLost || error instanceof PartFailed) throw error;
      throw new PartFailed('record', error);
    }
    return reservation;
  }

  #auditDispatch(t: Tx, a: Action): void {
    try {
      FAULT: failPart('audit');
      this.#e.trail.write(t, {
        kind: 'dispatch',
        body: {
          ...{ actionId: a.id, runId: a.runId, tool: a.tool, operation: a.operation, digest: a.digest },
          ...{ authorisedBy: a.authorisedBy ?? '', policyVersion: a.policyVersion },
        },
      });
    } catch (error) {
      throw new PartFailed('audit', error);
    }
  }

  #reserve(t: Tx, a: Action, spec: EffectSpec): string | null {
    const amountMicro = spec.costMicro?.(a) ?? 0;
    if (amountMicro === 0) return null;
    const answer = this.#e.budget.reserveIn(t, {
      ...{ runId: a.runId, stepId: a.stepId, attempt: 1, amountMicro, priceVersion: 0 },
      ...{ provider: a.tool, model: a.operation },
    });
    if (!answer.ok) throw new OverBudget(answer);
    return answer.id;
  }

  async #precheck(a: Action, spec: EffectSpec): Promise<void> {
    if (spec.precheck === undefined) return;
    await withDeadline(this.#e.clock, spec.timeoutMs, spec.precheck(a), () => late('the check before it'));
  }

  /**
   * What made the policy stricter since the check can also be what the content itself says, such as who sees a calendar.
   * Then the same content is no card any more: the action ends as superseded, and is made anew from what is so now.
   */
  async #saysWhatWas(a: Action, spec: EffectSpec): Promise<XinuError | null> {
    try {
      await this.#precheck(a, spec);
    } catch (error) {
      if (error instanceof XinuError && error.code === 'superseded') return error;
      // Whatever else it is, the owner is asked, and it is checked again before anything goes out.
      this.#e.log.error('engine.precheck', error, { action: a.id });
    }
    return null;
  }

  /** Records why nothing went out (rule 13). Always throws. */
  async #notCommitted(
    ...[a, spec, payload, holder, error]: [Action, EffectSpec, Uint8Array, Holder, unknown]
  ): Promise<never> {
    const e = this.#e;
    if (error instanceof LeaseLost) throw error;
    if (error instanceof NotDue) throw notDue();
    if (error instanceof NoLonger) {
      this.#leave(a.id, holder, (t) => e.states.supersede(t, a.id, error.by.code));
      throw error.by;
    }
    if (error instanceof StricterAnswer) {
      const old = await this.#saysWhatWas(a, spec);
      if (old !== null) {
        this.#leave(a.id, holder, (t) => {
          error.trace?.note(t, a.id);
          e.states.supersede(t, a.id, old.code);
        });
        throw old;
      }
      return askAgain(e, a, payload, holder, {
        ...{ decision: error.decision, trace: error.trace, reason: 'stricter' },
      });
    }
    const code = error instanceof XinuError ? error.code : null;
    if (code === 'duplicate_unresolved') {
      const known = error instanceof RefusedNow ? error : null;
      const decision = known?.decision ?? duplicateDecision(a, error as XinuError);
      return askAgain(e, a, payload, holder, {
        ...{ decision, trace: known?.trace ?? null, reason: 'duplicate_unresolved' },
      });
    }
    // Somebody else was first, and has written what became of it.
    if (code === 'conflict') throw error;

    const own = 'run' in holder;
    this.#leave(a.id, holder, (t) => {
      if (error instanceof RefusedNow) error.trace.note(t, a.id);
      if (code === 'approval_expired') e.states.expire(t, a.id);
      else if (code !== null && SUPERSEDES.has(code)) e.states.supersede(t, a.id, code);
      else if (code === 'paused' && own) e.states.supersede(t, a.id, code);
      else if (!own) this.holdBack(t, a);
      if (error instanceof OverBudget) this.#noteRefusal(t, a);
    });
    if (error instanceof OverBudget)
      throw new XinuError('out_of_budget', error.message, { ...withoutOk(error.refusal) });
    if (error instanceof PartFailed) {
      e.log.error('engine.dispatch', error.cause, { action: a.id, part: error.part });
      if (error.part === 'audit') e.trail.failed();
      throw new XinuError('tool_failed', 'this could not be written down, so it was not done');
    }
    throw error;
  }

  /** The refusal in the first transaction was taken back with it, and with it what tells the owner. */
  #noteRefusal(t: Tx, a: Action): void {
    const amount = specOf(a.tool, a.operation).costMicro?.(a) ?? 0;
    const again = this.#e.budget.reserveIn(t, {
      ...{ runId: a.runId, stepId: a.stepId, attempt: 1, amountMicro: amount, priceVersion: 0 },
    });
    if (again.ok) this.#e.budget.settleIn(t, again.id, null);
  }

  /** The second transaction of a dispatch that did not commit. When it fails too, the action stays as it was. */
  #leave(id: string, holder: Holder, fn: (t: Tx) => void): void {
    try {
      this.#e.store.tx((t) => {
        const a = readAction(t, id);
        if (a.state !== 'approved') return;
        this.#e.fence.check(t, a, holder);
        fn(t);
      });
    } catch (error) {
      if (!(error instanceof LeaseLost)) this.#e.log.error('engine.leave', error, { action: id });
    }
  }

  /**
   * Nothing sends it by itself any more (rule 32). A draft's card offers "Send now". Any other expires, and since the owner
   * had said yes, a card says that it was not done.
   */
  holdBack(t: Tx, a: Action): void {
    if (!sentByEngine(a)) {
      this.#e.states.expire(t, a.id, 'held');
      const run = findRun(t, a.runId);
      putNotice(t, {
        ...{ code: 'approval_lapsed', actionId: a.id, runId: a.runId, actions: ['open', 'ack'] },
        text: 'You approved this, but Xinu Bot could not do it then. It was not done, and it will not happen by itself.',
        ...(run === null ? {} : { threadId: run.threadId }),
      });
    } else if (a.undoUntil !== undefined) this.#e.states.hold(t, a.id);
  }

  async #call(
    a: Action,
    holder: Holder,
    spec: EffectSpec,
    fn: EffectCall,
    payload: Uint8Array,
  ): Promise<Result> {
    const e = this.#e;
    const abort = new AbortController();
    const stopped = 'run' in holder ? e.workers.signal(a.runId) : undefined;
    const cut = `cut:${a.id}`;
    // What is on its way may still end: a request cut off at once would leave nobody knowing what it did (rules 17, 18).
    const pass = (): void =>
      e.wakes.set(cut, e.clock.now() + (e.workers.isParked(a.runId) ? PARK_MS : GRACE_MS), () =>
        abort.abort(),
      );
    FAULT: await faultAt('before_effect_call');
    // From here to the call without a pause. A stop that came after the commit still keeps the call from happening.
    if (e.barrier || (stopped === undefined ? 'run' in holder : stopped.aborted))
      return { notApplied: e.barrier ? 'paused_before_call' : 'stopped_before_call' };
    const dispatched = this.#stillOut(a.id);
    if (dispatched === null) return { notApplied: 'stopped_before_call' };
    stopped?.addEventListener('abort', pass, { once: true });
    this.#calls.add(abort);
    let result: Result;
    try {
      const work = (async () => fn(a.id, abort.signal, dispatched, payload))();
      result = { receipt: await withDeadline(e.clock, spec.timeoutMs, work, () => late('the effect')) };
    } catch (error) {
      abort.abort();
      if (error instanceof EffectNotApplied) {
        const reason =
          a.facts.own?.signedText === true && error.cause instanceof XinuError
            ? error.cause.code
            : 'not_applied';
        result = { notApplied: reason };
      } else {
        e.log.error('engine.effect', error, { action: a.id });
        result = { unknown: unknownBy(error) };
      }
    } finally {
      stopped?.removeEventListener('abort', pass);
      this.#calls.delete(abort);
      e.wakes.clear(cut);
    }
    FAULT: await faultAt('after_effect_call');
    return result;
  }

  /** The row just before the call; null when somebody has given it up meanwhile, and the owner may have been told so. */
  #stillOut(id: string): Action | null {
    try {
      return this.#e.store.readTx((r) => {
        const a = readAction(r, id);
        return a.state === 'dispatched' && !isOver(r, a, this.#e.clock.now()) ? a : null;
      });
    } catch (error) {
      this.#e.log.error('engine.effect', error, { action: id });
      return null;
    }
  }

  /** The receipt transaction (rule 12). A disk that fails for a moment does not lose it: it is tried again. */
  async #record(id: string, result: Result, reservation: string | null): Promise<Action> {
    const e = this.#e;
    for (let tries = 0; ; tries++) {
      try {
        FAULT: await faultAt('before_receipt_commit');
        const after = e.store.tx((t) => this.#receipt(t, id, result, reservation));
        FAULT: await faultAt('after_receipt_commit');
        return after;
      } catch (error) {
        e.log.error('engine.receipt', error, { action: id });
        await new Promise<void>((resolve) => tryLater(e, `receipt:${id}`, tries, resolve));
      }
    }
  }

  #receipt(t: Tx, id: string, result: Result, reservation: string | null): Action {
    const e = this.#e;
    const a = readAction(t, id);
    // Whatever has become of the action meanwhile, its money is accounted for here and nowhere else.
    if (reservation !== null) this.#settle(t, a, reservation, result);
    if (a.state === 'unconfirmed' && 'notApplied' in result && NEVER_CALLED.has(result.notApplied)) {
      // It was given up while it waited to be called, and then never was.
      e.states.resolve(t, id, 'failed', 'lookup');
      return readAction(t, id);
    }
    if (a.state !== 'dispatched') {
      e.log.info('engine.late_result', { action: id, state: a.state });
      return a;
    }
    if ('receipt' in result && isUnseen(result.receipt)) e.states.unconfirm(t, id, 'unseen', null);
    else if ('receipt' in result) e.states.confirm(t, id, result.receipt, null);
    else if ('notApplied' in result) e.states.fail(t, id, result.notApplied, null);
    else e.states.unconfirm(t, id, result.unknown, null);
    this.noteReceipt(t, id);
    return readAction(t, id);
  }

  noteReceipt(t: Tx, id: string): void {
    const a = readAction(t, id);
    this.#e.trail.note(t, {
      kind: 'receipt',
      body: {
        ...{ actionId: id, state: a.state },
        ...(a.receiptLevel === undefined ? {} : { level: a.receiptLevel }),
      },
    });
  }

  #settle(t: Tx, a: Action, reservation: string, result: Result): void {
    const costMicro = specOf(a.tool, a.operation).costMicro?.(a) ?? 0;
    this.#e.budget.settleIn(
      t,
      reservation,
      'notApplied' in result
        ? null
        : {
            ...{ provider: a.tool, model: a.operation, input: 0, cachedRead: 0, cacheWrite: 0, output: 0 },
            ...{ units: { call: 1 }, requestBytes: 0, costMicro, estimated: 'unknown' in result },
          },
    );
  }
}

const notDue = (): XinuError => new XinuError('conflict', 'the action waits for the owner');
const late = (what: string): XinuError => new XinuError('timeout', `${what} took too long`);
const withoutOk = ({ limit, spent, ceiling, mark }: Refusal): Record<string, string | number> => ({
  ...{ limit, spent, ceiling },
  ...(mark === undefined ? {} : { mark }),
});
