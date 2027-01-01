import { XinuError, errorFields } from '../errors.ts';
import { readMandate } from '../policy/mandates/rows.ts';
import type { Tx } from '../store/index.ts';
import { letGoOfHealth } from '../tools/labels.ts';
import { isAskedToGoOn, wordToGoOn } from './after-break.ts';
import { cancelTree, finishStops } from './cancel.ts';
import type { Engine } from './engine.ts';
import { fault } from './fault.ts';
import { cancelledBy } from './fence.ts';
import { tellUnheard } from './found.ts';
import {
  LEG_DEADLINE_MS,
  LIMIT_WAIT_MS,
  endOfFiring,
  endOfHold,
  claimsAgain,
  hasAsked,
  isBudgetWait,
  hold,
  isOverdue,
  limitReason,
  lookAgain,
  takeOrder,
  takeSaid,
  takeTime,
  tellLeg,
  waitFor,
  whyNot,
} from './go-on.ts';
import { closeLeg, letGo, mayStepAside, openLeg, presentLeg } from './legs.ts';
import { DEVICE_GONE, isLeftRun } from './automation-visibility.ts';
import { STEPS, legOf, stepLimit } from './limits.ts';
import { ANSWER_NOW, DEADLINE, hearsOwner, isBelow, timeUp } from './links.ts';
import { PLAN_QUOTA, isPlanWait } from './plan-busy.ts';
import { automationGate, isReplaced, isTakenBack, linkHooks } from './registry.ts';
import { tryLater } from './retry.ts';
import { PARKED, PARKING, actionsWhere, isPaused, readRun } from './rows.ts';
import { type End, endRun } from './run-end.ts';
import { forWorker, moveRun, storedInputs, writeInputs } from './run-states.ts';
import {
  type Action,
  type InputEvent,
  LeaseLost,
  type LegEnd,
  LegEnded,
  type Legs,
  NO_MODEL,
  PROVIDER,
  type ResumedBy,
  type Run,
  type RunContext,
  type RunOutcome,
  type Step,
} from './types.ts';
import { type Wait, waitEnd } from './waits.ts';
import { takesOwner } from './word-waits.ts';

export const LEASE_MS = 30_000;
const RENEW_MS = 10_000;
const DEADLINE_MS = { owner: 30 * 60_000, others: 15 * 60_000 };
/** A step of long work that is still at it so long after the deadline hangs. */
const HUNG_MS = 15 * 60_000;
/** How long a run that was stopped, and an effect under way in it, may take to end. */
export const GRACE_MS = 2000;
/** The same before the Mac is restarted or runs out of power, as nobody waits for it there (L85b, rules 12 and 13). */
export const PARK_MS = 30_000;
/** A worker that waits again and again for what is over, and does nothing in between, would never stop by itself. */
const MAX_IDLE_WAITS = 3;

interface Resumed {
  ref: string;
  by: ResumedBy;
}
/** A run that this process works on. */
interface Held {
  run: Run;
  abort: AbortController;
  steer: Set<() => void>;
  lowDisk: boolean;
  resumed?: Resumed;
  /** Set when the engine has decided how it ends, whatever its worker says. */
  verdict?: End;
  /** Its own effects under way. */
  effects: Set<Promise<unknown>>;
  /** Waits that ended at once, since it last read something new or began a step. */
  idleWaits: number;
  /** The calls of tools that are under way. */
  acts: Set<string>;
  /** It ends as soon as none of them is. */
  makesRoom: boolean;
  /** One of its own effects ended with nobody knowing the result. */
  unknown: boolean;
  /** Put down for as long as the host is away. Nobody has stopped it. */
  isParked: boolean;
  ended: PromiseWithResolvers<void>;
}

/** The worker leases: taking a run, going on with one, and ending it. Every write checks the generation (rule 3). */
export class Workers {
  readonly #e: Engine;
  readonly #held = new Map<string, Held>();

  constructor(e: Engine) {
    this.#e = e;
  }

  get size(): number {
    return this.#held.size;
  }
  /** Those at work that are not an answer to the owner. */
  get others(): number {
    return [...this.#held.values()].filter((h) => h.run.source !== 'owner').length;
  }
  has(runId: string): boolean {
    return this.#held.has(runId);
  }
  ids(): string[] {
    return [...this.#held.keys()];
  }
  isStopped(runId: string, gen: number): boolean {
    const h = this.#held.get(runId);
    return h?.run.generation === gen && (h.verdict !== undefined || h.unknown);
  }
  /** The generation under which this process works on the run. */
  generation(runId: string): number {
    const h = this.#held.get(runId);
    if (h === undefined) throw new LeaseLost();
    return h.run.generation;
  }

  /** Takes a queued run and starts its worker. False when it did not start: it ended, or has to wait. */
  take(runId: string, lowDisk: boolean): boolean {
    const e = this.#e;
    FAULT: fault('before_lease_commit');
    const run = e.store.tx((t) => {
      const queued = readRun(t, runId);
      if (queued.state !== 'queued' || e.pauseSwitch.isHeld || isPaused(t)) return null;
      const now = e.clock.now();
      if (queued.deadlineAt !== undefined && queued.deadlineAt <= now) {
        endRun(e, t, queued, timeUp(queued));
        return null;
      }
      // Also one that the end of another run has just queued there, or that a restore brought back.
      if (isLeftRun(t, queued.id)) {
        endRun(e, t, queued, { state: 'cancelled', reason: DEVICE_GONE });
        return null;
      }
      if (queued.link === 'handoff') {
        const board = linkHooks();
        // The part that hands work on is not there: the task waits for it.
        if (board === undefined) return null;
        const refused = board.starts(t, queued);
        if (refused !== null) {
          endRun(e, t, queued, { state: 'cancelled', reason: refused });
          return null;
        }
      }
      if (queued.automation !== undefined) {
        const gate = automationGate();
        // Without anybody to ask it may not start, and it is not lost either.
        if (gate === undefined) return null;
        if (gate(t, queued) !== null) {
          endRun(e, t, queued, { state: 'cancelled', reason: 'held' });
          return null;
        }
      }
      letGoOfHealth(t, queued);
      const plan = e.planner.planFor(t, queued);
      const inLegs = plan.inLegs === true;
      const time = inLegs
        ? LEG_DEADLINE_MS
        : queued.source === 'owner'
          ? DEADLINE_MS.owner
          : DEADLINE_MS.others;
      // Never past the day on which the mandate behind it ends.
      const ends = queued.mandate === undefined ? Infinity : readMandate(t, queued.mandate).notAfter;
      if (inLegs) openLeg(t, queued.id, 1, now);
      const { lane } = plan;
      const started = moveRun(t, queued, 'running', {
        set: {
          ...this.#lease(queued.generation + 1),
          ...{ mode: plan.mode, model: plan.model, budget_micro: plan.budgetMicro, limit_seq: 0 },
          // The sign-in the choice resolved to, for the owner-first wait to read (R-637 point 5); only on the plan lane.
          lane,
          plan_account: lane === 'runtime' && plan.planAccount !== undefined ? plan.planAccount : null,
          ...{ step_limit: plan.stepLimit ?? STEPS, leg: inLegs ? 1 : null },
          deadline_at: Math.min(queued.deadlineAt ?? Infinity, now + time, inLegs ? ends : Infinity),
          input_seq: headOf(t),
        },
      });
      takeOrder(e, t, started);
      return readRun(t, started.id);
    });
    FAULT: fault('after_lease_commit');
    if (run === null) return false;
    this.#start(run, lowDisk);
    return true;
  }

  #lease(generation: number): { generation: number; lease_owner: string; lease_until: number } {
    return { generation, lease_owner: this.#e.self, lease_until: this.#e.clock.now() + LEASE_MS };
  }

  /** Goes on with a waiting run whose wait has ended. */
  resume(runId: string, lowDisk: boolean): boolean {
    const e = this.#e;
    FAULT: fault('before_lease_commit');
    const next = e.store.tx((t) => {
      const waiting = readRun(t, runId);
      if (waiting.state !== 'needs_owner' || e.pauseSwitch.isHeld || isPaused(t)) return null;
      if (isLeftRun(t, runId)) return { stopped: cancelTree(e, t, waiting, DEVICE_GONE) };
      const wait = {
        needs: waiting.needs ?? 'question',
        ref: waiting.waitRef ?? '',
        until: waiting.waitUntil ?? null,
      };
      // The wait for a sign-in that the owner uses is the plan's own, also of a run in legs (R-637).
      const isLong = waiting.leg !== undefined && isBudgetWait(wait);
      if (isLong || (wait.needs === 'limit' && wait.ref === PROVIDER)) {
        const became = endOfHold(e, t, waiting, wait);
        if (became === null) return null;
        if ('end' in became) {
          endRun(e, t, readRun(t, runId), became.end);
          return null;
        }
        if (wait.ref === PROVIDER && isReplaced(t, waiting))
          return { stopped: cancelTree(e, t, waiting, 'outdated') };
        const { by } = became;
        return { run: this.#goOn(t, readRun(t, runId), by), resumed: { ref: wait.ref, by } };
      }
      const by = waitEnd(e, t, waiting, wait);
      if (by === null) return null;
      if (by === 'expired' && wait.needs === 'limit') {
        endRun(e, t, waiting, { state: 'out_of_budget', reason: this.#limitName(t, waiting) });
        return null;
      }
      // What an automation began without a firing has no other look at whether its order still stands.
      const isTrial = waiting.automation !== undefined && waiting.occurrenceId === undefined;
      if ((isPlanWait(wait.ref) || isTrial) && isReplaced(t, waiting))
        return { stopped: cancelTree(e, t, waiting, 'outdated') };
      const lane = this.#laneOn(t, waiting, wait, by);
      if (lane === 'stop') {
        // What had come before the card is answered with it.
        t.prepare('UPDATE runs SET input_seq = ? WHERE id = ?').run([headOf(t), runId]);
        return { stopped: cancelTree(e, t, readRun(t, runId), 'owner') };
      }
      const run = this.#goOn(t, waiting, by, lane);
      // While the owner had its computer it kept no money, so others may have taken it.
      if ((wait.needs === 'owner_takeover' || isPlanWait(wait.ref)) && !claimsAgain(e, t, run)) return null;
      return { run, resumed: { ref: wait.ref, by } };
    });
    FAULT: fault('after_lease_commit');
    if (next === null) return false;
    if ('stopped' in next) {
      void finishStops(e, next.stopped);
      return false;
    }
    this.#start(next.run, lowDisk, next.resumed);
    return true;
  }

  /** Of a waiting run that finds no place: what the owner reads of it stays true. */
  lookAgain(runId: string): void {
    const e = this.#e;
    e.store.tx((t) => {
      const waiting = readRun(t, runId);
      const wait = { needs: waiting.needs ?? 'question', ref: waiting.waitRef ?? '' };
      if (waiting.state === 'needs_owner' && isBudgetWait(wait) && !isPaused(t)) lookAgain(e, t, waiting);
    });
  }

  #laneOn(t: Tx, run: Run, w: Pick<Wait, 'needs' | 'ref'>, by: ResumedBy): 'stop' | Run['lane'] {
    if (isAskedToGoOn(t, w)) return wordToGoOn(t, w.ref, by);
    // What waited for a plan may have begun without one, when the share of that day was used up already (R-718).
    return w.needs === 'limit' && isPlanWait(w.ref) ? 'runtime' : run.lane;
  }

  /**
   * Back to work under a new generation. The time it waited does not count against its deadline. Of a run that another
   * one counts on it does, but for the wait for an approval once that one has ended (R-525). A word of the owner can be
   * for another model than what the run has done up to now (R-736), and that one may work on a plan.
   */
  #goOn(t: Tx, run: Run, by: ResumedBy, lane = run.lane): Run {
    if (by === 'owner_message') takesOwner(this.#e, t, run);
    const row = t
      .prepare(
        `SELECT r.waiting_since, p.ended_at FROM runs r LEFT JOIN runs p ON p.id = r.parent_id WHERE r.id = ?`,
      )
      .get([run.id]);
    const [since, ended] = [row?.['waiting_since'], row?.['ended_at']];
    const alone = run.needs === 'approval' && typeof ended === 'number' ? ended : Infinity;
    const from = typeof since !== 'number' ? Infinity : isBelow(run) ? Math.max(since, alone) : since;
    // That no model answers is no wait for the owner, so it counts in long work, which has more time by itself.
    const waited =
      run.waitRef === PROVIDER && run.leg !== undefined ? 0 : Math.max(0, this.#e.clock.now() - from);
    const way = lane === 'native' && by === 'owner_message' ? this.#e.planner.planFor(t, run) : null;
    return moveRun(t, run, 'running', {
      set: {
        ...this.#lease(run.generation + 1),
        ...{ lane: way?.lane ?? lane, wait_ref: null, wait_until: null, waiting_since: null },
        ...(way?.planAccount === undefined ? {} : { plan_account: way.planAccount }),
        ...(run.deadlineAt === undefined ? {} : { deadline_at: run.deadlineAt + waited }),
      },
    });
  }

  /** After a restart: recovery has given these a new generation of this process. One may have waited for its place since. */
  startRecovered(found: Run, lowDisk: boolean): void {
    const e = this.#e;
    const next = e.store.tx((t) => {
      const now = readRun(t, found.id);
      if (now.state !== 'running' || now.generation !== found.generation) return null;
      if (isLeftRun(t, now.id)) return { stopped: cancelTree(e, t, now, DEVICE_GONE) };
      if (isReplaced(t, now)) return { stopped: cancelTree(e, t, now, 'outdated') };
      if (isTakenBack(t, now)) return { stopped: cancelTree(e, t, now, 'held') };
      if (now.deadlineAt === undefined || now.deadlineAt > e.clock.now()) return { run: now };
      endRun(e, t, now, timeUp(now));
      return null;
    });
    if (next === null) return;
    if ('stopped' in next) return void finishStops(e, next.stopped);
    this.#start(next.run, lowDisk, { ref: '', by: 'crash' });
  }

  #limitName(t: Pick<Tx, 'prepare'>, run: Run): string {
    const refused = storedInputs(t, run.id).findLast((i) => i.kind === 'limit');
    return this.#e.budget.reasonFor(t, run.id, refused?.limit ?? 'run');
  }

  #start(run: Run, lowDisk: boolean, resumed?: Resumed, idleWaits = 0): void {
    const held: Held = {
      ...{ run, lowDisk, abort: new AbortController(), steer: new Set(), effects: new Set() },
      ...{ acts: new Set(), makesRoom: false },
      ...{ idleWaits, unknown: false, isParked: false, ended: Promise.withResolvers<void>() },
      ...(resumed === undefined ? {} : { resumed }),
    };
    this.#held.set(run.id, held);
    this.#renewLater(held);
    this.#watchDeadline(held);
    void this.#work(held);
  }

  /** Long work ends its leg at the next step after its deadline. Only a step that hangs ends it from here. */
  #watchDeadline(h: Held): void {
    const { id, deadlineAt, leg } = h.run;
    if (deadlineAt === undefined) return;
    if (leg === undefined) {
      this.#e.wakes.set(`deadline:${id}`, deadlineAt, () => void this.stop(id, timeUp(h.run)));
      return;
    }
    this.#e.wakes.set(`deadline:${id}`, deadlineAt + HUNG_MS, () => this.#lookIfHung(h));
  }
  #lookIfHung(h: Held): void {
    const { id } = h.run;
    if (this.#held.get(id) !== h) return;
    const now = this.#e.clock.now();
    const [run, began] = this.#e.store.readTx((r) => [
      readRun(r, id),
      r
        .prepare("SELECT max(started_at) AS at FROM steps WHERE run_id = ? AND status = 'started'")
        .get([id])?.['at'],
    ]);
    // The owner may have named another hour meanwhile.
    h.run = run;
    if ((run.deadlineAt ?? 0) + HUNG_MS > now) return this.#watchDeadline(h);
    // Every tool has a time of its own, so a step under way is let end, unless it began a whole stretch ago.
    if (run.untilAt === undefined && typeof began === 'number' && now - began < LEG_DEADLINE_MS)
      return this.#e.wakes.set(`deadline:${id}`, now + HUNG_MS, () => this.#lookIfHung(h));
    void this.stop(id, { state: 'out_of_budget', reason: DEADLINE });
  }

  #renewLater(h: Held): void {
    this.#e.wakes.set(`renew:${h.run.id}`, this.#e.clock.now() + RENEW_MS, () => {
      try {
        const { changes } = this.#e.store.tx((t) =>
          t
            .prepare(
              `UPDATE runs SET lease_until = ? WHERE id = ? AND state = 'running' AND generation = ? AND lease_owner IN (?, ?)`,
            )
            .run([this.#e.clock.now() + LEASE_MS, h.run.id, h.run.generation, this.#e.self, PARKING]),
        );
        if (changes === 0) return this.#lost(h);
      } catch (e) {
        this.#e.log.error('engine.renew', e, { run: h.run.id });
      }
      this.#renewLater(h);
    });
  }

  /** The run is somebody else's now: the worker stops and nothing of it is written. */
  #lost(h: Held): void {
    h.abort.abort(new LeaseLost());
    this.#forget(h);
  }

  #forget(h: Held): void {
    if (this.#held.get(h.run.id) === h) {
      this.#held.delete(h.run.id);
      for (const key of ['renew', 'deadline', 'grace', 'finish']) this.#e.wakes.clear(`${key}:${h.run.id}`);
    }
    h.ended.resolve();
    this.#e.queue.pulse();
  }

  async #work(h: Held): Promise<void> {
    let outcome: RunOutcome;
    try {
      outcome = await this.#e.worker.execute(this.#context(h));
    } catch (e) {
      const known = h.verdict !== undefined || h.unknown || e instanceof LeaseLost;
      // It knows of no way to the next leg, so it is the owner who says whether there is one.
      if (e instanceof LegEnded)
        outcome = { state: 'needs_owner', needs: 'limit', ref: 'no_progress', until: null };
      else {
        if (!known) this.#e.log.error('engine.worker', e, { run: h.run.id });
        outcome = { state: 'failed', reason: known ? 'stopped' : errorFields(e).error };
      }
    }
    // An effect that the worker did not wait for still gets its receipt.
    while (h.effects.size > 0) await Promise.allSettled(h.effects);
    // Stopped with the daemon and not by anybody's wish: the next start goes on with it.
    if (this.#e.stopping && h.verdict === undefined) return;
    if (this.#held.get(h.run.id) !== h) return;
    if (h.isParked && h.verdict === undefined) return this.#putDown(h);
    this.#finish(h, outcome, 0);
  }

  /** Writes the end or the wait. A disk that fails for a moment does not lose it: it is tried again. */
  #finish(h: Held, outcome: RunOutcome, tries: number): void {
    const waits = outcome.state === 'needs_owner';
    let next: { run: Run; resumed: Resumed } | null;
    try {
      if (waits) FAULT: fault('before_wait_commit');
      else FAULT: fault('before_terminal_commit');
      next = this.#e.store.tx((t) => this.#settle(t, h, outcome));
      if (waits) FAULT: fault('after_wait_commit');
      else FAULT: fault('after_terminal_commit');
    } catch (e) {
      if (e instanceof LeaseLost) return this.#lost(h);
      this.#e.log.error('engine.finish', e, { run: h.run.id });
      tryLater(this.#e, `finish:${h.run.id}`, tries, () => {
        if (this.#held.get(h.run.id) === h) this.#finish(h, outcome, tries + 1);
      });
      return;
    }
    this.#forget(h);
    if (next !== null) this.#start(next.run, h.lowDisk, next.resumed, h.idleWaits + 1);
  }

  /** The run to go on with at once, when its wait had ended before it began. */
  #settle(t: Tx, h: Held, outcome: RunOutcome): { run: Run; resumed: Resumed } | null {
    const e = this.#e;
    const run = e.fence.run(t, h.run.id, h.run.generation, { ending: true });
    const by = cancelledBy(run);
    if (h.verdict !== undefined || by !== null) {
      endRun(e, t, run, h.verdict ?? { state: 'cancelled', reason: by ?? 'owner' });
      return null;
    }
    if (h.unknown) {
      endRun(e, t, run, { state: 'outcome_unknown' });
      return null;
    }
    const isRoutine = run.automation !== undefined && run.mandate === undefined;
    if (run.leg !== undefined) {
      // A firing that never got further than its first leg ends as every firing does, and its automation hears of that.
      if (outcome.state === 'out_of_budget' && (run.attended || legOf(run) > 1) && !isRoutine)
        return this.#hold(t, h, run, { ref: 'budget', until: null });
      if (outcome.state === 'needs_owner' && isBudgetWait(outcome)) {
        const over = endOfFiring(e, t, run, outcome.ref);
        if (over !== null) {
          endRun(e, t, run, over);
          return null;
        }
        if (!isRoutine || outcome.ref !== PROVIDER) return this.#hold(t, h, run, outcome);
      }
    }
    if (outcome.state === 'needs_owner' && outcome.needs === 'limit' && outcome.ref === PROVIDER) {
      this.#waitForModel(t, run, outcome.until);
      return null;
    }
    // Of a run below another one it is that one that hears of it.
    if (outcome.state === 'out_of_budget' && (!run.attended || isBelow(run))) {
      endRun(e, t, run, { state: 'out_of_budget', reason: e.budget.reasonFor(t, run.id, outcome.limit) });
      return null;
    }
    if (outcome.state !== 'needs_owner' && outcome.state !== 'out_of_budget') {
      const reason = 'reason' in outcome ? { reason: outcome.reason } : {};
      endRun(e, t, run, { state: outcome.state, ...reason });
      return null;
    }
    // An attended run never ends for a limit before the owner had the time to raise it (rule 22).
    const wait =
      outcome.state === 'needs_owner'
        ? { ...outcome, until: outcome.needs === 'owner_takeover' ? null : outcome.until }
        : { needs: 'limit' as const, ref: '', until: e.clock.now() + LIMIT_WAIT_MS };
    // What came meanwhile for the card that asks whether to go on is looked at once the run waits (`resume`).
    const ended = isAskedToGoOn(t, wait) ? null : waitEnd(e, t, run, wait);
    if (ended !== null) {
      if (h.idleWaits >= MAX_IDLE_WAITS) {
        endRun(e, t, run, { state: 'failed', reason: 'inputs_unread' });
        return null;
      }
      return { run: this.#goOn(t, run, ended), resumed: { ref: wait.ref, by: ended } };
    }
    if (wait.ref === PLAN_QUOTA)
      t.prepare(`UPDATE steps SET status = 'interrupted' WHERE ${UNANSWERED}`).run([run.id, run.id]);
    e.budget.settleLeft(t, run.id);
    // Nobody knows for how long the owner has its computer, so its money is free meanwhile.
    if (wait.needs === 'owner_takeover' || isPlanWait(wait.ref)) letGo(t, run.id);
    const reason = wait.needs !== 'limit' ? undefined : wait.ref === '' ? limitReason(e, t, run) : wait.ref;
    moveRun(t, run, 'needs_owner', {
      needs: wait.needs,
      ...(reason === undefined ? {} : { reason }),
      set: {
        ...{ lease_owner: null, lease_until: null, wait_ref: wait.ref, wait_until: wait.until },
        waiting_since: e.clock.now(),
      },
    });
    tellUnheard(t, run);
    return null;
  }

  /**
   * Long work waits, with one card, or by itself when no model answers. It goes on at once when what held it is over: a
   * limit that was raised while the worker looked.
   */
  #hold(
    t: Tx,
    h: Held,
    was: Run,
    w: { ref: string; until: number | null },
  ): { run: Run; resumed: Resumed } | null {
    const e = this.#e;
    const now = e.clock.now();
    const run = takeTime(t, was, now);
    if (w.ref === PROVIDER && !isOverdue(t, run, now)) {
      const until = Math.min(
        w.until ?? now + nextTry(t, run),
        run.deadlineAt ?? Infinity,
        run.untilAt ?? Infinity,
      );
      this.#tryLater(t, run, until);
      return null;
    }
    if (w.ref === PROVIDER) closeLeg(t, run, 'deadline', now);
    const why = whyNot(e, t, run, hasAsked(t, run.id));
    if (why !== null) {
      hold(e, t, run, why);
      return null;
    }
    if (h.idleWaits < MAX_IDLE_WAITS)
      return { run: this.#goOn(t, run, 'limit'), resumed: { ref: w.ref, by: 'limit' } };
    endRun(e, t, run, { state: 'failed', reason: 'inputs_unread' });
    return null;
  }

  /**
   * A firing waits a day for a model, from the first try that nobody answered: a question before it may have waited longer
   * for the owner (R-707). What fires meanwhile is one with it. Then it ends, and its routine says so.
   */
  #waitForModel(t: Tx, was: Run, resetsAt: number | null): void {
    const now = this.#e.clock.now();
    const run = takeTime(t, was, now);
    const ends = unansweredSince(t, run) + LIMIT_WAIT_MS;
    if (now >= ends) return void endRun(this.#e, t, run, { state: 'failed', reason: NO_MODEL });
    // A try that nobody answered is none of the steps that it has for its work.
    t.prepare('UPDATE runs SET step_limit = step_limit + 1 WHERE id = ?').run([run.id]);
    const next = resetsAt ?? now + nextTry(t, run);
    // One in legs is looked at before its hours are over, so that it has new ones.
    this.#tryLater(
      t,
      run,
      Math.min(next, ends, run.leg === undefined ? Infinity : (run.deadlineAt ?? Infinity)),
    );
  }
  #tryLater(t: Tx, run: Run, until: number): void {
    // They were not its own failures, and it shall not end for them.
    t.prepare(`UPDATE steps SET status = 'interrupted' WHERE ${UNANSWERED}`).run([run.id, run.id]);
    waitFor(this.#e, t, run, { ref: PROVIDER, until, tells: true });
  }

  /**
   * Stops a run at work: its signal fires and it starts nothing more. Its worker and an effect under way have two
   * seconds; then the run ends without them. Resolves when it has ended.
   */
  stop(runId: string, verdict: End): Promise<void> {
    const h = this.#held.get(runId);
    if (h === undefined) return Promise.resolve();
    if (h.verdict === undefined) {
      h.verdict = verdict;
      h.abort.abort(new LeaseLost());
      this.#e.wakes.set(`grace:${runId}`, this.#e.clock.now() + GRACE_MS, () => this.#force(h));
    }
    return h.ended.promise;
  }

  /** The same for every run at work, without a word in the store: each end is written once the disk takes it. */
  stopAll(verdict: End): Promise<unknown> {
    return Promise.all(this.ids().map((id) => this.stop(id, verdict)));
  }

  /** Whether what it has on its way may take the longer time. */
  isParked(runId: string): boolean {
    return this.#held.get(runId)?.isParked === true;
  }
  /** With the pause itself: from its commit on none of them counts as crashed, whether it can be put down or not. */
  noteParking(t: Tx): void {
    t.prepare("UPDATE runs SET lease_owner = ? WHERE state = 'running' AND lease_owner = ?").run([
      PARKING,
      this.#e.self,
    ]);
  }
  /** Tells every run at work to put down what it does. Resolves when all have. */
  parkAll(): Promise<unknown> {
    const working = [...this.#held.values()].filter((h) => h.verdict === undefined);
    for (const h of working) {
      if (h.isParked) continue;
      h.isParked = true;
      h.abort.abort(new LeaseLost());
    }
    return Promise.all(working.map((h) => h.ended.promise));
  }
  /** Those that did not in time. What they have on its way is looked up afterwards, and never done again. */
  leaveParked(): void {
    for (const h of [...this.#held.values()].filter((x) => x.isParked && x.verdict === undefined)) {
      this.#unconfirmAll(h, 'pause');
      this.#putDown(h);
    }
  }
  #putDown(h: Held): void {
    try {
      this.#e.store.tx((t) =>
        t
          .prepare("UPDATE runs SET lease_owner = ? WHERE id = ? AND state = 'running' AND generation = ?")
          .run([PARKED, h.run.id, h.run.generation]),
      );
    } catch (e) {
      this.#e.log.error('engine.park', e, { run: h.run.id });
    }
    this.#forget(h);
    // The pause was over before this one had come to its end.
    if (!this.#e.barrier) this.#e.goOnParked();
  }

  /** Ends it for the word of the owner that waits behind it, once the act that is under way has come to its end. */
  makeRoom(runId: string): void {
    const h = this.#held.get(runId);
    if (h === undefined) return;
    h.makesRoom = true;
    this.#mayEnd(h);
  }
  #mayEnd(h: Held): void {
    if (h.makesRoom && h.acts.size === 0)
      void this.stop(h.run.id, { state: 'cancelled', reason: ANSWER_NOW });
  }

  #force(h: Held): void {
    if (this.#held.get(h.run.id) !== h) return;
    this.#unconfirmAll(h, h.verdict?.reason ?? 'stopped');
    this.#finish(h, { state: 'failed', reason: 'stopped' }, 0);
  }

  #unconfirmAll(h: Held, reason: string): void {
    try {
      this.#e.store.tx((t) => {
        for (const a of this.#inFlight(t, h.run)) this.#e.states.unconfirm(t, a.id, reason, null);
      });
    } catch (e) {
      this.#e.log.error('engine.force', e, { run: h.run.id });
    }
  }

  #inFlight(t: Tx, run: Run): Action[] {
    return actionsWhere(t, "run_id = ? AND state = 'dispatched'", [run.id]).filter(
      (a) => !this.#e.effects.isEngines(a.id),
    );
  }

  /** The message is stored already, so a worker that misses this call reads it at its next step. */
  steer(runId: string): void {
    for (const fn of this.#held.get(runId)?.steer ?? []) {
      try {
        fn();
      } catch (e) {
        this.#e.log.error('engine.steer', e, { run: runId });
      }
    }
  }

  /** Keeps an effect of the run's own, so that the run does not end before its receipt. */
  track<T>(runId: string, effect: Promise<T>): Promise<T> {
    const h = this.#held.get(runId);
    if (h !== undefined) {
      h.effects.add(effect);
      void effect.catch(() => undefined).finally(() => h.effects.delete(effect));
    }
    return effect;
  }

  /** Resolves when this process no longer works on the run. */
  ended(runId: string): Promise<void> {
    return this.#held.get(runId)?.ended.promise ?? Promise.resolve();
  }

  signal(runId: string): AbortSignal | undefined {
    return this.#held.get(runId)?.abort.signal;
  }

  /** At a stop of the daemon: each worker and each of its effects hears of it at once. No run ends by this. */
  abortAll(): void {
    for (const h of this.#held.values()) h.abort.abort(new LeaseLost());
  }

  /** The run cannot know what its own effect did, so it ends (rule 15). */
  unknownEffect(runId: string): void {
    const h = this.#held.get(runId);
    if (h === undefined || this.#e.stopping) return;
    h.unknown = true;
    h.abort.abort(new LeaseLost());
    this.#e.wakes.set(`grace:${runId}`, this.#e.clock.now() + GRACE_MS, () => this.#force(h));
  }

  #context(h: Held): RunContext {
    const e = this.#e;
    const { id, generation } = h.run;
    const { store, clock } = e;
    const fenced = (t: Tx, o?: { ending: true }): Run => e.fence.run(t, id, generation, o);
    const begin = (
      s: Parameters<RunContext['beginStep']>[0],
      reaches: (t: Tx, run: Run) => LegEnd | null,
    ): Step => {
      FAULT: fault('before_step_begin');
      const result = store.tx((t) => {
        const run = fenced(t);
        const reached = reaches(t, run);
        if (reached !== null) return { reached, inLegs: run.leg !== undefined };
        const step: Step = { id: e.newId('stp'), runId: id, n: nextStep(t, id), ...s };
        t.prepare(
          `INSERT INTO steps (id, run_id, n, kind, tool, operation, args_digest, leg, labels, status, started_at, created_at)
           SELECT ?, ?, ?, ?, ?, ?, ?, ?, labels, 'started', ?, ? FROM threads WHERE id = ?`,
        ).run([
          ...[step.id, id, step.n, s.kind, s.tool ?? null, s.operation ?? null, s.argsDigest ?? null],
          ...[legOf(run), clock.now(), clock.now(), run.threadId],
        ]);
        return step;
      });
      FAULT: fault('after_step_begin');
      if (!('reached' in result)) {
        h.idleWaits = 0;
        if (s.kind === 'tool') h.acts.add(result.id);
        return result;
      }
      if (result.inLegs) throw new LegEnded(result.reached);
      // The engine ends the run, whatever its worker makes of this.
      void this.stop(id, { state: 'failed', reason: result.reached });
      throw new LeaseLost();
    };
    const ctx: RunContext = {
      get run() {
        return h.run;
      },
      ...{ signal: h.abort.signal, states: e.states, lowDisk: h.lowDisk },
      ...(h.resumed === undefined ? {} : { resumed: h.resumed }),
      effects: e.effects.forRun(id, generation),
      budget: e.budget.forRun(id, generation),
      takeInputs: (t, later) => {
        fenced(t);
        const inputs = takeInputs(t, id, later);
        const read = inputs.flatMap((i) => (i.kind === 'owner_message' ? [i.messageId] : []));
        takeSaid(e, t, readRun(t, id), read);
        if (inputs.length > 0) h.idleWaits = 0;
        return inputs;
      },
      leaveInputs: (t, later) => {
        const { threadId } = fenced(t);
        const upTo = beforeThese(t, threadId, later);
        t.prepare('UPDATE runs SET input_seq = min(input_seq, ?) WHERE id = ?').run([upTo, id]);
      },
      onSteer: (fn) => void h.steer.add(fn),
      beginStep: (s) => begin(s, (t, run) => this.#reached(t, run)),
      endStep: (stepId, r, also) => {
        FAULT: fault('before_step_end');
        store.tx((t) => {
          fenced(t, { ending: true });
          const ended = t
            .prepare(
              `UPDATE steps SET status = ?, result_blob = ifnull(?, result_blob), ended_at = ?
             WHERE id = ? AND run_id = ? AND status = 'started'`,
            )
            .run([r.status, r.resultBlob ?? null, clock.now(), stepId, id]);
          if (r.settlement !== undefined) {
            if (Number(ended.changes) !== 1) throw new LeaseLost();
            const { ticket, usage } = r.settlement;
            const mine = t
              .prepare(
                "SELECT 1 FROM reservations WHERE id = ? AND run_id = ? AND step_id = ? AND state = 'held'",
              )
              .get([ticket, id, stepId]);
            if (mine === undefined) throw new LeaseLost();
            e.budget.settleIn(t, ticket, usage);
          }
          also?.(t);
        });
        FAULT: fault('after_step_end');
        h.acts.delete(stepId);
        this.#mayEnd(h);
      },
      commit: (fn) =>
        store.tx((t) => {
          fenced(t);
          fn(t);
        }),
      endHandled: ({ by, readTo }, fn) => {
        FAULT: fault('before_terminal_commit');
        store.tx((t) => {
          const run = fenced(t);
          fn(t);
          endRun(e, t, run, { state: 'succeeded', readTo, handledBy: by });
        });
        FAULT: fault('after_terminal_commit');
        this.#forget(h);
      },
    };
    if (h.run.leg !== undefined) ctx.legs = this.#legs(h, ctx, begin, fenced);
    return ctx;
  }

  /** The limit that this step meets. Of a run in legs it closes the leg, in the same transaction. */
  #reached(t: Tx, run: Run): LegEnd | null {
    if (run.leg === undefined) return stepLimit(t, run);
    const over = presentLeg(t, run)?.endedBy;
    if (over !== undefined && over !== 'end') return over;
    const now = this.#e.clock.now();
    const reached = isOverdue(t, run, now) ? DEADLINE : stepLimit(t, run);
    if (reached !== null) closeLeg(t, run, reached, now);
    return reached;
  }

  #legs(
    h: Held,
    ctx: RunContext,
    begin: (s: Parameters<RunContext['beginStep']>[0], reaches: (t: Tx, run: Run) => LegEnd | null) => Step,
    fenced: (t: Tx) => Run,
  ): Legs {
    const e = this.#e;
    const closed: Legs['closed'] = () =>
      e.store.readTx((r) => {
        const leg = presentLeg(r, readRun(r, h.run.id));
        if (leg?.endedBy === undefined || leg.endedBy === 'end') return null;
        return { leg: leg.leg, by: leg.endedBy, ...(leg.digest === undefined ? {} : { digest: leg.digest }) };
      });
    return {
      closed,
      get aside() {
        return {
          ...ctx,
          beginStep: (s) => begin(s, (t, run) => (mayStepAside(t, run) ? null : 'step_limit')),
        } satisfies RunContext;
      },
      checkpoint: ({ digest, line }, fn) => {
        FAULT: fault('before_checkpoint_commit');
        e.store.tx((t) => {
          const run = fenced(t);
          const leg = presentLeg(t, run);
          if (leg?.endedBy === undefined || leg.digest !== undefined) return;
          fn(t);
          t.prepare('UPDATE run_legs SET checkpoint_digest = ? WHERE run_id = ? AND leg = ?').run([
            ...[digest, run.id, leg.leg],
          ]);
          tellLeg(e, t, run, line);
        });
        FAULT: fault('after_checkpoint_commit');
      },
      next: (fn) => {
        FAULT: fault('before_leg_commit');
        const result = e.store.tx((t) => {
          const run = takeTime(t, fenced(t), e.clock.now());
          if (presentLeg(t, run)?.endedBy === undefined)
            throw new XinuError('conflict', 'the present leg is not over');
          // Those at work since yesterday come before the next leg of another one.
          e.budget.renew(t);
          const why = whyNot(e, t, run, hasAsked(t, run.id));
          if (why !== null) return why;
          fn(t, e.signals.nextLeg(t, run.id));
          return readRun(t, run.id);
        });
        FAULT: fault('after_leg_commit');
        if (typeof result === 'string')
          return { state: 'needs_owner', needs: 'limit', ref: result, until: null };
        h.run = result;
        h.idleWaits = 0;
        return null;
      },
    };
  }
}

/** The model steps at the end of the run that no model answered. */
const UNANSWERED = `run_id = ? AND kind = 'model' AND status IN ('failed', 'interrupted')
  AND n > (SELECT ifnull(max(n), 0) FROM steps WHERE run_id = ? AND (kind <> 'model' OR status NOT IN ('failed', 'interrupted')))`;
const FIRST_TRY_MS = 60_000;
const LAST_TRY_MS = 15 * 60_000;
/** Twice as long after each try, up to a quarter of an hour. */
function nextTry(t: Pick<Tx, 'prepare'>, run: Run): number {
  const tries = Number(
    t.prepare(`SELECT count(*) AS n FROM steps WHERE ${UNANSWERED}`).get([run.id, run.id])?.['n'],
  );
  return Math.min(LAST_TRY_MS, FIRST_TRY_MS * 2 ** Math.min(10, Math.max(0, tries - 1)));
}

/** When the first of those tries began. A plan can refuse before a step is written: then it is the end of the last one. */
function unansweredSince(t: Pick<Tx, 'prepare'>, run: Run): number {
  const at = t
    .prepare(
      `SELECT ifnull((SELECT min(created_at) FROM steps WHERE ${UNANSWERED}),
         (SELECT max(ended_at) FROM steps WHERE run_id = ?)) AS at`,
    )
    .get([run.id, run.id, run.id])?.['at'];
  return typeof at === 'number' ? at : run.createdAt;
}

const headOf = (t: Pick<Tx, 'prepare'>): number =>
  Number(t.prepare('SELECT ifnull(max(seq), 0) AS n FROM events').get()?.['n']);
const nextStep = (t: Pick<Tx, 'prepare'>, runId: string): number =>
  Number(t.prepare('SELECT ifnull(max(n), 0) + 1 AS n FROM steps WHERE run_id = ?').get([runId])?.['n']);

/** What the run has not read yet, oldest first, and marks it read. `later`: messages that it leaves to the next run. */
function takeInputs(t: Tx, runId: string, later: readonly string[] = []): InputEvent[] {
  const run = readRun(t, runId);
  const messages = hearsOwner(run) ? takeMessages(t, run, later) : [];
  const others = storedInputs(t, runId).filter(forWorker);
  // "Go on" is about the way to the next leg. While that is not taken yet, reading does not use the word up.
  const isBetween = presentLeg(t, run)?.endedBy !== undefined;
  writeInputs(t, runId, isBetween ? storedInputs(t, runId).filter((i) => i.kind === 'go_on') : []);
  t.prepare('UPDATE runs SET input_seq = ? WHERE id = ?').run([beforeThese(t, run.threadId, later), runId]);
  return [...others, ...messages.map((messageId) => ({ kind: 'owner_message' as const, messageId }))];
}

/** In the order in which the store took them in: an id says what the clock said, and that may have been put back. */
function takeMessages(t: Tx, run: Run, later: readonly string[]): string[] {
  const ids = t
    .prepare("SELECT id FROM messages WHERE thread_id = ? AND role = 'owner' AND run_id IS NULL ORDER BY n")
    .all([run.threadId])
    .map((r) => String(r['id']))
    .filter((id) => !later.includes(id));
  t.prepare('UPDATE messages SET run_id = ? WHERE id IN (SELECT value FROM json_each(?))').run([
    ...[run.id, JSON.stringify(ids)],
  ]);
  return ids;
}
/** The last event before the first of these messages came, so that the end of the run does not count them as read. */
function beforeThese(t: Tx, threadId: string, ids: readonly string[]): number {
  if (ids.length === 0) return headOf(t);
  const first = t
    .prepare(
      `SELECT min(seq) AS seq FROM events WHERE thread_id = ? AND type = 'message.created'
         AND json_extract(payload, '$.message.id') IN (SELECT value FROM json_each(?))`,
    )
    .get([threadId, JSON.stringify(ids)])?.['seq'];
  return typeof first === 'number' ? first - 1 : headOf(t);
}
