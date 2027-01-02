import { randomUUID } from 'node:crypto';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import type { MessageBlock } from '@xinu/proto';
import type { Host } from '../host.ts';
import { type IdPrefix, idMaker, timeOfId } from '../ids.ts';
import type { Logger } from '../log.ts';
import type { AuditSink, Clock, EngineControl } from '../ports.ts';
import type { DispatchGate } from '../policy/types.ts';
import type { DataDir } from '../store/datadir.ts';
import type { BlobStore, EventRow, Store, Tx } from '../store/index.ts';
import { StoredActionStates } from './action-states.ts';
import { Admission } from './admission.ts';
import { AuditTrail } from './audit-trail.ts';
import { Budgets } from './budget.ts';
import { cancelRun } from './cancel.ts';
import { HostPieces } from './big-pieces.ts';
import { stopRunsOf } from './disowned.ts';
import { HostRoom } from './disk.ts';
import { StoredEffects } from './effects.ts';
import { fault } from './fault.ts';
import { Fence } from './fence.ts';
import { HealthReports } from './health.ts';
import { SystemJobs } from './jobs.ts';
import { Workers } from './lease.ts';
import { LinkedRuns } from './linked-runs.ts';
import { isUnderWay } from './links.ts';
import { OwnerDispatch } from './owner-dispatch.ts';
import { PauseSwitch } from './pause.ts';
import { Planning } from './planner.ts';
import { Purges } from './purge.ts';
import { Queue } from './queue.ts';
import { StorageQuotas } from './quotas.ts';
import { Lookups } from './reconcile.ts';
import { recover, takeOverAll } from './recovery.ts';
import { automationAccounts } from './registry.ts';
import { Leases } from './resource-leases.ts';
import { isPaused, runsWhere } from './rows.ts';
import { Signals } from './signals.ts';
import { runStoppedBy } from './stop-words.ts';
import type { HostProbe, Run, RunWorker } from './types.ts';
import { Wakes } from './wakes.ts';

/** The parts of the run engine and what they share. The truth is in the store; this holds only what is under way. */
export class Engine implements EngineControl {
  readonly h: Host;
  readonly clock: Clock;
  readonly log: Logger;
  /** This process start. A lease of any other holds nothing. */
  readonly self = randomUUID();
  readonly newId: (p: IdPrefix) => string;
  readonly wakes: Wakes;
  readonly health = new HealthReports();
  readonly trail: AuditTrail;
  readonly fence: Fence;
  readonly states: StoredActionStates;
  readonly effects: StoredEffects;
  readonly lookups: Lookups;
  readonly budget: Budgets;
  readonly leases: Leases;
  readonly quotas: StorageQuotas;
  readonly purge: Purges;
  readonly signals: Signals;
  readonly workers: Workers;
  readonly queue: Queue;
  readonly linked: LinkedRuns;
  readonly host: HostRoom;
  readonly pieces: HostPieces;
  readonly admission: Admission;
  readonly planner: Planning;
  readonly ownerDispatch: OwnerDispatch;
  readonly jobs: SystemJobs;
  readonly pauseSwitch: PauseSwitch;
  readonly #ownProbe: HostProbe;
  readonly #dir: Pick<DataDir, 'startPaused' | 'spare'>;
  /** Where the ids of this process begin, also when the clock was put back since the last one: a session is read by them. */
  #idsFrom = 0;
  /** Set before a pause is written, so that not even a dispatch that has just committed goes out. */
  paused = false;
  stopping = false;

  constructor(h: Host, probe: HostProbe, dir: Pick<DataDir, 'startPaused' | 'spare'>) {
    this.h = h;
    this.#dir = dir;
    this.clock = h.clock;
    this.log = h.log;
    this.#ownProbe = probe;
    this.newId = idMaker({ now: () => Math.max(h.clock.now(), this.#idsFrom) });
    this.wakes = new Wakes(h.clock, h.log);
    this.trail = new AuditTrail(this);
    this.fence = new Fence(this);
    this.states = new StoredActionStates(this);
    this.effects = new StoredEffects(this);
    this.lookups = new Lookups(this);
    this.budget = new Budgets(this);
    this.leases = new Leases(this);
    this.quotas = new StorageQuotas(this);
    this.purge = new Purges(this);
    this.signals = new Signals(this);
    this.workers = new Workers(this);
    this.queue = new Queue(this);
    this.linked = new LinkedRuns(this);
    this.host = new HostRoom(this);
    this.pieces = new HostPieces(this);
    this.admission = new Admission(this);
    this.planner = new Planning(this);
    this.ownerDispatch = new OwnerDispatch(this);
    this.jobs = new SystemJobs(this);
    this.pauseSwitch = new PauseSwitch(this);
  }

  /** Nothing goes out while it is up. */
  get barrier(): boolean {
    return this.paused || this.stopping;
  }
  get store(): Store {
    return this.h.store;
  }
  get blobs(): BlobStore {
    return this.h.port('blobs');
  }
  get gate(): DispatchGate {
    return this.h.port('gate');
  }
  get audit(): AuditSink {
    return this.h.port('audit');
  }
  get worker(): RunWorker {
    return this.h.port('worker');
  }
  get probe(): HostProbe {
    return this.h.optional('hostProbe') ?? this.#ownProbe;
  }

  activeRuns(t: Pick<Tx, 'prepare'>): Run[] {
    return runsWhere(t, "state IN ('queued', 'running', 'needs_owner')");
  }

  accountKindsOf(run: Run): string[] {
    const accounts = automationAccounts()?.(run) ?? [];
    return this.store.readTx((r) =>
      r
        .prepare('SELECT DISTINCT kind FROM accounts WHERE id IN (SELECT value FROM json_each(?))')
        .all([JSON.stringify(accounts)])
        .map((x) => String(x['kind'])),
    );
  }

  /** Waits on the engine's one timer. One key has one waiter. */
  sleep(key: string, ms: number): Promise<void> {
    return new Promise((resolve) => this.wakes.set(key, this.clock.now() + Math.max(0, ms), resolve));
  }

  notify(threadId: string): void {
    this.log.info('engine.notify', { thread: threadId });
    this.queue.pulse();
  }
  steer(runId: string, messageId: string): void {
    this.log.info('engine.steer', { run: runId, message: messageId });
    this.workers.steer(runId);
    this.queue.pulse();
  }
  /** Returns once nothing new starts for this run; it ends within two seconds. */
  cancel(runId: string, by: string): void {
    const { ended } = cancelRun(this, runId, by);
    ended.catch((error: unknown) => this.log.error('engine.cancel', error, { run: runId }));
    this.queue.pulse();
  }
  underWay(runId: string): boolean {
    return this.store.readTx((r) => isUnderWay(r, runId));
  }
  stopsRun(threadId: string, blocks: MessageBlock[]): string | null {
    return this.store.readTx((r) => runStoppedBy(r, threadId, blocks));
  }
  stopRunsOf(t: Tx, o: Parameters<typeof stopRunsOf>[2]): number {
    return stopRunsOf(this, t, o).stopped.length;
  }
  pause(by: string, expectedBackAt?: number): Promise<void> {
    return this.pauseSwitch.set(true, by, expectedBackAt);
  }
  async lookAgain(actionId: string): Promise<void> {
    await this.lookups.once(actionId);
  }
  resume(by: string): Promise<void> {
    return this.pauseSwitch.set(false, by);
  }

  /** What was put down for the host goes on, once it may. Nothing of it was stopped, so nobody is asked. */
  goOnParked(): void {
    if (this.barrier) return;
    try {
      const left = (run: Run): boolean => !this.workers.has(run.id) && !this.queue.hasRecovered(run.id);
      for (const run of this.store.tx((t) => takeOverAll(this, t, left))) this.queue.recovered(run);
      this.queue.pulse();
    } catch (error) {
      this.log.error('engine.go_on', error);
    }
  }

  /** Step `reconcile` of a start: local rows only. */
  reconcile(): void {
    const newest = this.store.readTx((r) => r.prepare('SELECT max(id) AS id FROM steps').get())?.['id'];
    if (typeof newest === 'string') this.#idsFrom = timeOfId(newest) + 1;
    const marked = existsSync(this.#dir.startPaused);
    const { runs, unconfirmed } = this.store.tx((t) => {
      // The Mac is back from the restart that this pause was for, so the runs go on where they were put down.
      this.h.optional('hostReturn')?.letGo(t);
      // In one transaction with the recovery, so that no run goes on and nothing is sent in between.
      if (marked) this.pauseSwitch.write(t, true, 'host');
      const found = recover(this, t);
      this.leases.endAll(t);
      return found;
    });
    if (marked) this.forgetMark();
    this.paused = this.store.readTx(isPaused);
    for (const run of runs) this.queue.recovered(run);
    this.jobs.reconcile();
    this.store.onCommit((events) => this.#saw(events));
    if (runs.length + unconfirmed > 0) this.log.info('engine.recovered', { runs: runs.length, unconfirmed });
  }

  /** The pause is in the store now. A mark that cannot be taken away pauses the next start too, which is safe. */
  forgetMark(): void {
    try {
      rmSync(this.#dir.startPaused, { force: true });
    } catch (error) {
      this.log.error('engine.paused_mark', error);
    }
  }

  /** For a pause that the full disk did not take: the next start begins paused. What was kept free makes room for it. */
  markPaused(): void {
    try {
      rmSync(this.#dir.spare, { force: true });
      writeFileSync(this.#dir.startPaused, '', { mode: 0o600, flush: true });
    } catch (error) {
      this.log.error('engine.paused_mark', error);
    }
  }

  /** A commit of anybody can make something due. */
  #saw(events: readonly EventRow[]): void {
    this.health.saw(events);
    FAULT: if (
      events.some((e) => e.type === 'action.state' && (e.payload as { state: string }).state === 'approved')
    )
      fault('after_approve_commit');
    if (events.some((e) => WAKING.has(e.type))) this.queue.pulse();
  }

  /** `signal`: of this try. Once the engine works, only a stop of the daemon fires it, before any part has its turn. */
  async work(signal: AbortSignal): Promise<void> {
    await this.host.read();
    if (signal.aborted) return;
    this.queue.begin();
    this.jobs.begin();
    this.leases.begin();
    signal.addEventListener('abort', () => this.close(), { once: true });
  }

  /**
   * From here on nothing begins and nothing goes out, however long the gateway still has with a request. Every run hears of
   * it in the same moment: one that went on would read that Xinu Bot is paused, and say so to the owner.
   */
  close(): void {
    this.stopping = true;
    this.queue.close();
    this.workers.abortAll();
  }

  /** Waits for the receipts of what is under way. Whatever is left is recovery's. */
  async stop(): Promise<void> {
    this.close();
    await this.effects.waitForAll();
    this.wakes.close();
  }
}

const WAKING: ReadonlySet<string> = new Set([
  ...['run.state', 'action.state', 'message.created', 'card.updated', 'draft.changed', 'system.resumed'],
  // Long work may wait for its standing order.
  ...['mandate.changed', 'automation.changed'],
]);
