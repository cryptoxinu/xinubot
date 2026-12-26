import { errorFields } from '../errors.ts';
import type { Tx } from '../store/index.ts';
import { isAskedToGoOn, laneAfterBreak, wordToGoOn } from './after-break.ts';
import { cancelTree, finishStops } from './cancel.ts';
import type { Engine } from './engine.ts';
import { fault } from './fault.ts';
import { cancelledBy } from './fence.ts';
import { STEPS, legOf, stepLimit } from './limits.ts';
import { ANSWER_NOW, hearsOwner, isBelow, timeUp } from './links.ts';
import { automationGate, linkHooks } from './registry.ts';
import { tryLater } from './retry.ts';
import { actionsWhere, isPaused, readRun } from './rows.ts';
import { type End, endRun } from './run-end.ts';
import { forWorker, moveRun, storedInputs, writeInputs } from './run-states.ts';
import {
  type Action,
  type InputEvent,
  LeaseLost,
  LegEnded,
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
const LIMIT_WAIT_MS = 24 * 60 * 60_000;
/** How long a run that was stopped, and an effect under way in it, may take to end. */
export const GRACE_MS = 2000;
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
      if (queued.state !== 'queued' || isPaused(t)) return null;
      const now = e.clock.now();
      if (queued.deadlineAt !== undefined && queued.deadlineAt <= now) {
        endRun(e, t, queued, timeUp(queued));
        return null;
      }
      if (queued.link === 'handoff') {
        const refused = linkHooks()?.starts(t, queued) ?? null;
        if (refused !== null) {
          endRun(e, t, queued, { state: 'cancelled', reason: refused });
          return null;
        }
      }
      if (queued.automation !== undefined) {
        const held = this.#gateSays(t, queued);
        if (held !== null) {
          endRun(e, t, queued, { state: 'cancelled', reason: 'held' });
          return null;
        }
      }
      const plan = e.planner.planFor(t, queued);
      const time = queued.source === 'owner' ? DEADLINE_MS.owner : DEADLINE_MS.others;
      return moveRun(t, queued, 'running', {
        set: {
          ...this.#lease(queued.generation + 1),
          ...{ mode: plan.mode, model: plan.model, budget_micro: plan.budgetMicro },
          lane: laneAfterBreak(t, queued, { lane: plan.lane, now }),
          ...{ step_limit: plan.stepLimit ?? STEPS, leg: plan.inLegs === true ? 1 : null },
          deadline_at: Math.min(queued.deadlineAt ?? Infinity, now + time),
          input_seq: headOf(t),
        },
      });
    });
    FAULT: fault('after_lease_commit');
    if (run === null) return false;
    this.#start(run, lowDisk);
    return true;
  }

  /** Null when a run of this automation may start now. Without anybody to ask, it may not. */
  #gateSays(t: Tx, run: Run): string | null {
    const gate = automationGate();
    return gate === undefined ? 'no_gate' : gate(t, run);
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
      if (waiting.state !== 'needs_owner' || isPaused(t)) return null;
      const wait = {
        needs: waiting.needs ?? 'question',
        ref: waiting.waitRef ?? '',
        until: waiting.waitUntil ?? null,
      };
      const by = waitEnd(e, t, waiting, wait);
      if (by === null) return null;
      if (by === 'expired' && wait.needs === 'limit') {
        endRun(e, t, waiting, { state: 'out_of_budget', reason: this.#limitName(t, waiting) });
        return null;
      }
      const lane = this.#laneOn(t, waiting, wait, by);
      if (lane === 'stop') {
        // What had come before the card is answered with it.
        t.prepare('UPDATE runs SET input_seq = ? WHERE id = ?').run([headOf(t), runId]);
        return { stopped: cancelTree(e, t, readRun(t, runId), 'owner') };
      }
      return { run: this.#goOn(t, waiting, by, lane), resumed: { ref: wait.ref, by } };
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

  /** A plan goes on by itself only after a short break (R-584). To give a computer back is a tap of the owner's. */
  #laneOn(t: Tx, run: Run, w: Pick<Wait, 'needs' | 'ref'>, by: ResumedBy): 'stop' | Run['lane'] {
    const now = this.#e.clock.now();
    if (isAskedToGoOn(t, w)) return wordToGoOn(t, run, by, now);
    if (w.needs === 'owner_takeover') return run.lane;
    return laneAfterBreak(t, run, { lane: run.lane, now, since: waitsSince(t, run.id) });
  }

  /**
   * Back to work under a new generation. The time it waited does not count against its deadline. Of a run that another
   * one counts on it does, but for the wait for an approval once that one has ended (R-525).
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
    const waited = Math.max(0, this.#e.clock.now() - from);
    return moveRun(t, run, 'running', {
      set: {
        ...this.#lease(run.generation + 1),
        ...{ lane, wait_ref: null, wait_until: null, waiting_since: null },
        ...(run.deadlineAt === undefined ? {} : { deadline_at: run.deadlineAt + waited }),
      },
    });
  }

  /** After a restart: recovery has given these a new generation of this process. One may have waited for its place since. */
  startRecovered(found: Run, lowDisk: boolean): void {
    const e = this.#e;
    const run = e.store.tx((t) => {
      const now = readRun(t, found.id);
      if (now.state !== 'running' || now.generation !== found.generation) return null;
      if (now.deadlineAt === undefined || now.deadlineAt > e.clock.now()) return now;
      endRun(e, t, now, timeUp(now));
      return null;
    });
    if (run !== null) this.#start(run, lowDisk, { ref: '', by: 'crash' });
  }

  #limitName(t: Pick<Tx, 'prepare'>, run: Run): string {
    const refused = storedInputs(t, run.id).findLast((i) => i.kind === 'limit');
    return this.#e.budget.reasonFor(t, run.id, refused?.limit ?? 'run');
  }

  #start(run: Run, lowDisk: boolean, resumed?: Resumed, idleWaits = 0): void {
    const held: Held = {
      ...{ run, lowDisk, abort: new AbortController(), steer: new Set(), effects: new Set() },
      ...{ acts: new Set(), makesRoom: false },
      ...{ idleWaits, unknown: false, ended: Promise.withResolvers<void>() },
      ...(resumed === undefined ? {} : { resumed }),
    };
    this.#held.set(run.id, held);
    this.#renewLater(held);
    if (run.deadlineAt !== undefined)
      this.#e.wakes.set(`deadline:${run.id}`, run.deadlineAt, () => {
        void this.stop(run.id, timeUp(run));
      });
    void this.#work(held);
  }

  #renewLater(h: Held): void {
    this.#e.wakes.set(`renew:${h.run.id}`, this.#e.clock.now() + RENEW_MS, () => {
      try {
        const { changes } = this.#e.store.tx((t) =>
          t
            .prepare(
              `UPDATE runs SET lease_until = ? WHERE id = ? AND state = 'running' AND generation = ? AND lease_owner = ?`,
            )
            .run([this.#e.clock.now() + LEASE_MS, h.run.id, h.run.generation, this.#e.self]),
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
      if (e instanceof LegEnded) outcome = { state: 'failed', reason: e.by };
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
    e.budget.settleLeft(t, run.id);
    moveRun(t, run, 'needs_owner', {
      needs: wait.needs,
      set: {
        ...{ lease_owner: null, lease_until: null, wait_ref: wait.ref, wait_until: wait.until },
        waiting_since: e.clock.now(),
      },
    });
    return null;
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
    try {
      this.#e.store.tx((t) => {
        for (const a of this.#inFlight(t, h.run))
          this.#e.states.unconfirm(t, a.id, h.verdict?.reason ?? 'stopped', null);
      });
    } catch (e) {
      this.#e.log.error('engine.force', e, { run: h.run.id });
    }
    this.#finish(h, { state: 'failed', reason: 'stopped' }, 0);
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
    return {
      ...{ run: h.run, signal: h.abort.signal, states: e.states, lowDisk: h.lowDisk },
      ...(h.resumed === undefined ? {} : { resumed: h.resumed }),
      effects: e.effects.forRun(id, generation),
      budget: e.budget.forRun(id, generation),
      takeInputs: (t) => {
        fenced(t);
        const inputs = takeInputs(t, id);
        if (inputs.length > 0) h.idleWaits = 0;
        return inputs;
      },
      onSteer: (fn) => void h.steer.add(fn),
      beginStep: (s) => {
        FAULT: fault('before_step_begin');
        const result = store.tx((t) => {
          const run = fenced(t);
          const reached = stepLimit(t, run);
          if (reached !== null) return { reached, ends: run.leg === undefined };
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
        if (!result.ends) throw new LegEnded(result.reached);
        // The engine ends the run, whatever its worker makes of this.
        void this.stop(id, { state: 'failed', reason: result.reached });
        throw new LeaseLost();
      },
      endStep: (stepId, r, also) => {
        FAULT: fault('before_step_end');
        store.tx((t) => {
          fenced(t, { ending: true });
          t.prepare(
            `UPDATE steps SET status = ?, result_blob = ifnull(?, result_blob), ended_at = ?
             WHERE id = ? AND run_id = ? AND status = 'started'`,
          ).run([r.status, r.resultBlob ?? null, clock.now(), stepId, id]);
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
  }
}

const headOf = (t: Pick<Tx, 'prepare'>): number =>
  Number(t.prepare('SELECT ifnull(max(seq), 0) AS n FROM events').get()?.['n']);
const waitsSince = (t: Pick<Tx, 'prepare'>, runId: string): number | null => {
  const since = t.prepare('SELECT waiting_since FROM runs WHERE id = ?').get([runId])?.['waiting_since'];
  return typeof since === 'number' ? since : null;
};
const nextStep = (t: Pick<Tx, 'prepare'>, runId: string): number =>
  Number(t.prepare('SELECT ifnull(max(n), 0) + 1 AS n FROM steps WHERE run_id = ?').get([runId])?.['n']);

/** What the run has not read yet, oldest first, and marks it read. */
function takeInputs(t: Tx, runId: string): InputEvent[] {
  const run = readRun(t, runId);
  const messages = hearsOwner(run) ? takeMessages(t, run) : [];
  const others = storedInputs(t, runId).filter(forWorker);
  writeInputs(t, runId, []);
  t.prepare('UPDATE runs SET input_seq = ? WHERE id = ?').run([headOf(t), runId]);
  return [...others, ...messages.map((messageId) => ({ kind: 'owner_message' as const, messageId }))];
}

/** In the order in which the store took them in: an id says what the clock said, and that may have been put back. */
function takeMessages(t: Tx, run: Run): string[] {
  const ids = t
    .prepare("SELECT id FROM messages WHERE thread_id = ? AND role = 'owner' AND run_id IS NULL ORDER BY n")
    .all([run.threadId])
    .map((r) => String(r['id']));
  t.prepare("UPDATE messages SET run_id = ? WHERE thread_id = ? AND role = 'owner' AND run_id IS NULL").run([
    ...[run.id, run.threadId],
  ]);
  return ids;
}
