import { stripVTControlCharacters } from 'node:util';
import type { ErrorCode, HelperParams, VmJobSeen } from '@xinu/proto';
import { findRun } from '../engine/rows.ts';
import { putNotice } from '../engine/health.ts';
import type { InputEvent } from '../engine/types.ts';
import { XinuError } from '../errors.ts';
import type { Helper } from '../helper/client.ts';
import type { NewId } from '../ids.ts';
import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';
import type { Store, Tx } from '../store/index.ts';
import type { MachineProxy, WorkRequest } from '../web/egress/proxy.ts';
import { askGuest } from './guest-node.ts';
import type { MacLife } from './lifecycle.ts';
import { macId } from './source.ts';
import {
  type JobEnd,
  type Project,
  type StopReason,
  checkRoom,
  serverWaits,
  type WorkJob,
  type WorkKind,
  WorkRows,
  type WorkWay,
} from './work-rows.ts';

/** So many run there at once. */
export const MOST_JOBS = 4;
/** One that nobody gave a time has this much, and none has more than a day. */
export const USUAL_MINUTES = 60;
export const MOST_MINUTES = 24 * 60;
/** What one job may write to the disk there (L60, rule 45). */
const DISK_BYTES = 10 * 1024 ** 3;
/** How long the Mac may take to be there: its start, and one try more. */
const READY_MS = 240_000;
const LOOK_MS = 2000;
const WAIT_FOR_OWNER = "Waiting for you to give back the bot's Mac";
/** So long the guest stays without a daemon while something runs in it: an update and a start after a crash. */
export const HOLD_S = 600;
/** What comes back of an output at once. */
export const MOST_OUTPUT = 262_144;

type Ways = Pick<MachineProxy, 'issueToWork' | 'keepWork' | 'revoke'>;
export interface WorkParts {
  clock: Clock;
  log: () => Logger;
  store: () => Store;
  newId: NewId;
  life: () => Pick<
    MacLife,
    | 'start'
    | 'restart'
    | 'control'
    | 'hold'
    | 'begin'
    | 'attempt'
    | 'state'
    | 'isKnown'
    | 'shutdowns'
    | 'wanted'
  >;
  helper: () => Helper;
  ways: () => Ways | null;
  /** News for whoever works in the thread of that run. */
  tell(t: Tx, runId: string, input: Extract<InputEvent, { kind: 'mac_job' }>): void;
  isPaused(): boolean;
}
export interface WorkAsk {
  runId: string;
  project: Project;
  kind: WorkKind;
  /** What the owner and the bot read of it. */
  command: string;
  argv: string[];
  minutes?: number;
  /** All that it reads. Without it its input is empty. */
  says?: Uint8Array;
  /** It hears more while it runs, by `tell`. */
  hears?: boolean;
  agent?: 'codex' | 'claude';
}
/** A program that stays there and is talked to: a server that came with a plug-in (R-729). */
export interface ServerAsk {
  runId?: string;
  space: string;
  /** The folder of this server alone. It stays there between its starts. */
  folder: string;
  hosts: readonly string[];
  argv: string[];
  /** What it reads first. It can hold secrets, so it is in no argument, no row and no log. */
  first: Uint8Array;
  /** Its files are of strangers and come for the first time, so a copy of that Mac is made before. */
  isNew: boolean;
  /** Lays its files there, once that Mac is awake. */
  brings: (attempt: number) => Promise<void>;
  refused: (host: string) => void;
  /** That Mac goes away under it, or everything is paused. */
  onLost: () => void;
}
/** One that runs. */
export interface ServerJob {
  look(from: number): Promise<VmJobSeen>;
  say(data: Uint8Array): Promise<void>;
  end(): Promise<void>;
}
export interface Going {
  runId?: string;
  signal: AbortSignal;
  progress(line: string): void;
}

/** Only these say that nothing has begun. After any other the guest is asked. */
const NOTHING_BEGAN: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
  ...(['unsupported', 'permission_missing', 'invalid_argument', 'conflict', 'owner_in_control'] as const),
  ...(['sandbox_unavailable', 'too_large', 'not_found'] as const),
]);
const isRefused = (e: unknown): boolean => e instanceof XinuError && NOTHING_BEGAN.has(e.code);
export const LOST_NOTICE = 'mac_job_lost';
/** Only a local build or test, with no extra shell words, input, account or network. */
const LOCAL_CHECKS = new Set([
  'swift test',
  'swift build',
  'npm test',
  'npm run build',
  'pnpm test',
  'pnpm build',
  'cargo test',
  'cargo build',
  'go test ./...',
  'go build ./...',
  'make test',
  'make build',
  'pytest',
  'python3 -m pytest',
]);
const shell = (command: string): string[] => ['/bin/bash', '--noprofile', '--norc', '-c', command];
function retryable(a: WorkAsk): boolean {
  return (
    a.kind === 'command' &&
    !a.hears &&
    a.says === undefined &&
    a.project.hosts.length === 0 &&
    LOCAL_CHECKS.has(a.command) &&
    JSON.stringify(a.argv) === JSON.stringify(shell(a.command))
  );
}

/**
 * Programs in the account for work of the bot's own Mac (L60c). Each has a row that outlives this daemon: the next one
 * finds the job, lets its way out go on and hears its end. Nothing here ever turns to another machine, and what was lost
 * with that Mac needs the owner unless it is a local check that can start again once.
 */
export class MacWork {
  readonly rows: WorkRows;
  readonly #p: WorkParts;
  readonly #waiting = new Map<string, Set<() => void>>();
  /** The jobs whose way out this daemon has opened. */
  readonly #ways = new Set<string>();
  #timer: { cancel(): void } | null = null;
  #unhold: (() => void) | null = null;
  /** The servers of plug-ins that run, by their job. They have no row, since each ends with this daemon. */
  readonly #servers = new Map<
    string,
    { attempt: number; folder: string; onLost: () => void; stopping: Promise<void> | null }
  >();
  readonly #starting = new Set<string>();
  readonly #stopping = new Set<string>();
  readonly #closing = new AbortController();
  /** The guest that was told to stay when this daemon ends. */
  #staysIn: number | null = null;
  #isClosed = false;
  /** One begins after the other, so that each names those before it: the guest ends what it is not told of. */
  #line: Promise<unknown> = Promise.resolve();

  constructor(p: WorkParts) {
    this.#p = p;
    this.rows = new WorkRows(p.store);
  }

  /** Before dispatch, join the same durable takeover wait as the desktop. */
  before(space: string, g: Going): void {
    if (this.#p.life().control !== 'owner') return;
    g.progress(WAIT_FOR_OWNER);
    throw new XinuError('owner_in_control', "the owner has the bot's Mac", { computer: macId(space) });
  }

  /** Servers have no tool call to park. A take can also race an already dispatched call. */
  async #handBack(g: Going): Promise<void> {
    const life = this.#p.life();
    const shutdowns = life.shutdowns;
    const signal = AbortSignal.any([g.signal, this.#closing.signal]);
    g.progress(WAIT_FOR_OWNER);
    while (life.control !== null) {
      signal.throwIfAborted();
      await this.#pause(LOOK_MS, signal);
      if (life.shutdowns !== shutdowns)
        throw new XinuError('superseded', "The owner shut down the bot's Mac.");
    }
    signal.throwIfAborted();
  }

  /** With the daemon: what an earlier one has left running goes on. */
  recover(): void {
    if (this.rows.going().length > 0) this.#holdMac();
    this.#lookSoon(0);
  }
  close(): void {
    this.#isClosed = true;
    this.#closing.abort();
    this.#timer?.cancel();
    this.#unhold?.();
    for (const id of this.#waiting.keys()) this.#wake(id);
    for (const { onLost } of [...this.#servers.values()]) onLost();
  }

  /**
   * The Mac is awake when this answers. `copyFirst`: code of strangers comes, so one that nobody uses is shut down and
   * copied before it begins. False: there is no such copy, as others were at work there.
   */
  async ready(space: string, g: Going, copyFirst = false): Promise<{ attempt: number; hasCopy: boolean }> {
    g.signal.throwIfAborted();
    this.#p.life().wanted(g.runId);
    return this.#awake(space, g, copyFirst);
  }
  async #awake(space: string, g: Going, copyFirst = false): Promise<{ attempt: number; hasCopy: boolean }> {
    const { clock } = this.#p;
    const life = this.#p.life();
    const shutdowns = life.shutdowns;
    const before = life.attempt;
    if (
      copyFirst &&
      before?.isIdle === true &&
      !before.isGoing &&
      life.state !== 'starting' &&
      life.control === null
    ) {
      g.progress("Making a copy of the bot's Mac to go back to");
      await life.restart(true);
    }
    const until = clock.now() + READY_MS;
    let waiting = false;
    for (;;) {
      g.signal.throwIfAborted();
      if (life.shutdowns !== shutdowns)
        throw new XinuError('superseded', "The owner shut down the bot's Mac.");
      if (life.control !== null) {
        await this.#handBack(g);
        continue;
      }
      const there = life.attempt;
      if (life.state === 'awake' && there !== null)
        return { attempt: there.id, hasCopy: there.hasCopy && (!copyFirst || there.id !== before?.id) };
      const answer = await life.start(space, copyFirst, g);
      // It is on its way down, and in a moment it can begin anew.
      if (!answer.ok && answer.code !== 'host_busy') throw new XinuError(answer.code, answer.why);
      if (clock.now() >= until)
        throw answer.ok
          ? new XinuError('timeout', "the bot's Mac did not come up in time")
          : new XinuError(answer.code, answer.why);
      if (!waiting) g.progress("Starting the bot's Mac");
      waiting = true;
      await this.#pause(LOOK_MS, g.signal);
    }
  }

  /** It runs when this answers. */
  async start(a: WorkAsk, g: Going): Promise<WorkJob> {
    const letGo = this.#p.life().hold();
    try {
      this.#p.life().wanted(a.runId);
      const { attempt } = await this.#awake(a.project.space, g);
      const mine = this.#line.then(() => this.#next(a, attempt, g));
      this.#line = mine.catch(() => undefined);
      return await mine;
    } finally {
      letGo();
    }
  }
  async #next(a: WorkAsk, attempt: number, g: Going): Promise<WorkJob> {
    g.signal.throwIfAborted();
    const going = this.rows.going();
    if (going.length >= MOST_JOBS)
      throw new XinuError(
        'host_busy',
        `${MOST_JOBS} things run in the bot's Mac already. Stop one, or wait for one`,
      );
    await this.#opens(attempt, a.project.id, g);
    g.signal.throwIfAborted();
    return this.#begin(a, attempt, g);
  }
  /** Before each start: whatever is not named here ends there, and its folder goes. */
  async #opens(attempt: number, folder: string, g: Going): Promise<void> {
    if (this.#p.life().control !== null) await this.#handBack(g);
    g.signal.throwIfAborted();
    this.#checkAttempt(attempt);
    const projects = [
      ...new Set([
        folder,
        ...[...this.#servers.values()].map((s) => s.folder),
        ...this.rows.servers(),
        ...this.rows.projects(),
      ]),
    ];
    checkRoom(projects.length);
    const { closed } = await askGuest(this.#p.helper(), 'vm.work_begin', {
      attempt,
      jobs: [...this.rows.going().map((j) => j.id), ...this.#servers.keys()],
      projects,
    });
    if (!closed)
      throw new XinuError(
        'sandbox_unavailable',
        "The place for work in the bot's Mac is not closed as it should be. Ask the owner to restart that Mac.",
      );
  }

  /** Starts a server of a plug-in. It ends with `end`, with its Mac, at a Pause and with this daemon. */
  async serve(a: ServerAsk, signal: AbortSignal): Promise<ServerJob> {
    signal.throwIfAborted();
    if (a.runId !== undefined) this.#p.life().wanted(a.runId);
    else if (serverWaits(this.#p.store(), this.#p.clock))
      throw new XinuError('conflict', "The owner shut down the bot's Mac. Start it before reconnecting.");
    const { attempt } = await this.#awake(a.space, { signal, progress: () => undefined }, a.isNew);
    const letGo = this.#p.life().hold();
    try {
      const mine = this.#line.then(() => this.#serves(a, attempt, signal));
      this.#line = mine.catch(() => undefined);
      return await mine;
    } finally {
      letGo();
    }
  }
  async #serves(a: ServerAsk, attempt: number, signal: AbortSignal): Promise<ServerJob> {
    signal.throwIfAborted();
    await this.#opens(attempt, a.folder, { signal, progress: () => undefined });
    await a.brings(attempt);
    signal.throwIfAborted();
    this.#checkAttempt(attempt);
    const job = this.#p.newId('djb');
    const way = await this.#wayTo({ hosts: a.hosts, refused: a.refused });
    try {
      if (this.#p.life().control !== null) await this.#handBack({ signal, progress: () => undefined });
      signal.throwIfAborted();
      this.#checkAttempt(attempt);
    } catch (error) {
      if (way !== null) this.#p.ways()?.revoke(way.id);
      throw error;
    }
    const server = { attempt, folder: a.folder, onLost: a.onLost, stopping: null as Promise<void> | null };
    this.#servers.set(job, server);
    this.#holdMac();
    const stop = async (): Promise<void> => {
      if (way !== null) this.#p.ways()?.revoke(way.id);
      let delay = LOOK_MS;
      while (this.#p.life().attempt?.id === attempt) {
        try {
          await askGuest(this.#p.helper(), 'vm.job_end', { attempt, job });
          break;
        } catch (error) {
          if (error instanceof XinuError && error.code === 'not_found') break;
          this.#p.log().error('desk.server_end', error, { job });
          await this.#pause(delay, this.#closing.signal);
          delay = Math.min(delay * 2, 30000);
        }
      }
      this.#servers.delete(job);
      this.#rest();
    };
    const end = (): Promise<void> => (server.stopping ??= stop());
    try {
      await this.#send({
        ...{ attempt, job, project: a.folder, argv: a.argv, talks: true },
        ...{ seconds: 60 * MOST_MINUTES, diskBytes: DISK_BYTES },
        ...(way === null ? {} : { way: { username: way.username, password: way.password } }),
      });
      await this.#say(attempt, job, a.first, false);
    } catch (error) {
      await end();
      throw error;
    }
    return {
      look: (from) => this.#seen({ attempt, id: job }, from, MOST_OUTPUT),
      say: (data) =>
        server.stopping === null
          ? this.#say(attempt, job, data, false)
          : Promise.reject(new XinuError('conflict', 'The server is stopping.')),
      end,
    };
  }

  async #begin(a: WorkAsk, attempt: number, g: Going): Promise<WorkJob> {
    const { signal } = g;
    const { clock, newId } = this.#p;
    const { project, says, hears = false } = a;
    const seconds = 60 * Math.min(MOST_MINUTES, Math.max(1, a.minutes ?? USUAL_MINUTES));
    const [id, at] = [newId('djb'), clock.now()];
    const way = await this.#wayFor(a);
    try {
      if (this.#p.life().control !== null) await this.#handBack(g);
      signal.throwIfAborted();
      this.#checkAttempt(attempt);
    } catch (error) {
      if (way !== null) this.#p.ways()?.revoke(way.id);
      throw error;
    }
    this.rows.add({
      ...{ id, projectId: project.id, threadId: project.threadId, runId: a.runId, bot: project.bot },
      ...{ space: project.space, kind: a.kind, command: a.command, attempt, labels: project.labels },
      way: way === null ? null : { id: way.id, digest: way.digest },
      canRetry: retryable(a),
      ...{ untilAt: at + seconds * 1000, createdAt: at },
    });
    if (way !== null) this.#ways.add(id);
    this.#holdMac();
    this.#starting.add(id);
    let began = false;
    try {
      await this.#send({
        ...{ attempt, job: id, project: project.id, argv: a.argv, seconds, diskBytes: DISK_BYTES },
        ...(way === null ? {} : { way: { username: way.username, password: way.password } }),
        ...(says === undefined && !hears ? {} : { talks: true }),
        ...(a.agent === undefined ? {} : { agent: a.agent }),
      });
      began = true;
    } catch (error) {
      // Nothing of it is there. Whatever else went wrong, the looks find out what became of it.
      if (isRefused(error)) {
        this.#starting.delete(id);
        this.#revoke({ id, way });
        this.rows.drop(id);
        this.#rest();
        throw error;
      }
      this.#p.log().error('desk.work_start', error, { job: id });
    }
    try {
      if (says !== undefined && this.#known(id).stopRequested === null) {
        if (!began) throw new XinuError('outcome_unknown', 'The agent did not confirm its start.');
        await this.#say(attempt, id, says);
      }
    } catch (error) {
      this.#p.log().error('desk.work_input', error, { job: id });
      this.rows.request(id, 'input_failed');
    } finally {
      this.#starting.delete(id);
    }
    const pending = this.#known(id).stopRequested;
    if (pending !== null) await this.stop(id, pending);
    else if (began) this.rows.runs(id);
    const current = this.#known(id);
    if (current.endedAt !== null) return current;
    // Only from here on it is worth a guest without a daemon.
    await this.#stays(attempt);
    this.#lookSoon(LOOK_MS);
    return this.#known(id);
  }
  #known(id: string): WorkJob {
    const row = this.rows.read(id);
    if (row === null) throw new XinuError('not_found', 'there is no such job any more');
    return row;
  }
  #checkAttempt(id: number): void {
    const life = this.#p.life();
    if (life.attempt?.id !== id || life.state !== 'awake')
      throw new XinuError('node_offline', "The bot's Mac is no longer awake.");
  }

  async #send(p: HelperParams['vm.job_start']): Promise<void> {
    try {
      await askGuest(this.#p.helper(), 'vm.job_start', p);
    } catch (error) {
      if (isRefused(error)) throw error;
      // The same job once more starts nothing twice.
      this.#p.log().info('desk.work_again', { job: p.job });
      try {
        await askGuest(this.#p.helper(), 'vm.job_start', p);
      } catch (second) {
        this.#p.log().error('desk.work_unconfirmed', second, { job: p.job });
        throw new XinuError(
          'outcome_unknown',
          'The start was not confirmed. Check the job before starting another.',
        );
      }
    }
  }
  /** One that hears reads this now. It is written down nowhere. */
  async tell(j: WorkJob, text: string): Promise<void> {
    await this.#say(j.attempt, j.id, new TextEncoder().encode(text), false);
  }
  async #say(attempt: number, job: string, all: Uint8Array, isAll = true): Promise<void> {
    for (let at = 0; at === 0 || at < all.byteLength; at += MOST_OUTPUT) {
      const data = Buffer.from(all.subarray(at, at + MOST_OUTPUT)).toString('base64');
      const last = isAll && at + MOST_OUTPUT >= all.byteLength;
      await askGuest(this.#p.helper(), 'vm.job_say', { attempt, job, data, last });
    }
  }

  // -- What becomes of it

  /** Holds until it is over, `ms` have gone by or nobody waits any more. Null: nobody knows of it now. */
  async hold(id: string, ms: number, g: Going): Promise<WorkJob | null> {
    const row = this.rows.read(id);
    if (row === null || row.endedAt !== null || this.#isClosed) return row;
    const { promise, resolve } = Promise.withResolvers<void>();
    const all = this.#waiting.get(id) ?? new Set();
    this.#waiting.set(id, all.add(resolve));
    const timer = this.#p.clock.setTimer(ms, resolve);
    g.signal.addEventListener('abort', () => resolve(), { once: true });
    if (g.signal.aborted) resolve();
    g.progress(row.kind === 'agent' ? 'The coding agent is at work' : "Working in the bot's Mac");
    await promise;
    timer.cancel();
    all.delete(resolve);
    if (all.size === 0) this.#waiting.delete(id);
    return this.rows.read(id);
  }

  /** A piece of what it has written, as the guest has it. After that Mac has gone there is none. */
  async output(j: WorkJob, o: { from?: number; most: number }): Promise<Output> {
    const { bytes, state } = await this.#seen(j, 0, 0);
    if (state === 'gone') throw new XinuError('not_found', "its output went with the bot's Mac");
    const from = o.from ?? Math.max(0, bytes - o.most);
    const { data = '' } = from < bytes ? await this.#seen(j, from, Math.min(o.most, MOST_OUTPUT)) : {};
    const raw = Buffer.from(data, 'base64');
    return { text: plain(raw), from, next: from + raw.byteLength, bytes };
  }
  #seen(j: Pick<WorkJob, 'attempt' | 'id'>, from: number, most: number): Promise<VmJobSeen> {
    const { attempt, state } = this.#p.life();
    if (attempt?.id !== j.attempt) throw new XinuError('not_found', "its output went with the bot's Mac");
    if (state !== 'awake') throw new XinuError('node_offline', "the bot's Mac stands still now");
    return askGuest(this.#p.helper(), 'vm.job_look', { attempt: j.attempt, job: j.id, from, most });
  }

  /** Revoke access at once. A lost answer leaves a durable request for the next look. */
  async stop(id: string, by: StopReason = 'stopped'): Promise<void> {
    const j = this.rows.request(id, by);
    if (j === null || j.endedAt !== null) return;
    this.#revoke(j);
    if (this.#starting.has(id) || this.#stopping.has(id)) return;
    this.#stopping.add(id);
    try {
      const life = this.#p.life();
      if (!life.isKnown) return;
      if (life.attempt?.id === j.attempt) {
        try {
          if (life.state === 'resting' && !this.#p.isPaused()) {
            await life.start(j.space);
            return;
          }
          await askGuest(this.#p.helper(), 'vm.job_end', { attempt: j.attempt, job: id });
        } catch (error) {
          if (!(error instanceof XinuError && error.code === 'not_found')) {
            this.#p.log().error('desk.work_end', error, { job: id });
            return;
          }
        }
      }
      const endedBy = j.stopRequested ?? by;
      this.#over(j, { state: 'over', endedBy, exitCode: null, left: [] }, endedBy === 'stopped');
    } finally {
      this.#stopping.delete(id);
    }
  }
  /** The owner stopped the run, or it was taken back. */
  stopRun(runId: string): void {
    for (const j of this.rows.going()) if (j.runId === runId) void this.stop(j.id);
  }
  /** At a Pause the guest stands still or goes, and nothing in it goes on after that by itself (rule 47). */
  pauseAll(): void {
    for (const j of this.rows.going()) void this.stop(j.id, 'paused');
    for (const { onLost } of [...this.#servers.values()]) onLost();
  }

  #over(j: WorkJob, e: JobEnd, isSilent = false): void {
    const isWaitedFor = (this.#waiting.get(j.id)?.size ?? 0) > 0;
    this.#revoke(j);
    const ended = this.rows.end(j.id, e, this.#p.clock.now(), (t, now) => {
      if (findRun(t, now.runId) === null) return;
      if (now.state === 'lost') {
        putNotice(t, {
          code: LOST_NOTICE,
          text:
            (now.endedBy === 'shutdown'
              ? "You shut down the bot's Mac before the job finished."
              : "The bot's Mac restarted before the job finished.") +
            ' Some changes may already be there. Start again asks the bot to check the project and resume the work.',
          threadId: now.threadId,
          runId: now.runId,
          labels: now.labels,
          actions: ['other'],
          other: { label: 'Start again', about: now.id },
        });
      }
      if (!isSilent && !isWaitedFor) this.#p.tell(t, now.runId, { kind: 'mac_job', jobId: now.id });
    });
    if (ended !== null) this.#wake(j.id);
    this.#rest();
  }
  #wake(id: string): void {
    for (const go of this.#waiting.get(id) ?? []) go();
  }

  // -- The looks

  #lookSoon(ms: number): void {
    this.#timer?.cancel();
    this.#timer = null;
    if (this.#isClosed) return;
    // The last one may have been purged.
    if (this.rows.going().length === 0) return this.#rest();
    this.#timer = this.#p.clock.setTimer(ms, () => {
      void this.#look()
        .catch((e: unknown) => this.#p.log().error('desk.work_look', e))
        .finally(() => this.#lookSoon(LOOK_MS));
    });
  }
  async #look(): Promise<void> {
    const life = this.#p.life();
    if (!life.isKnown) await life.begin();
    if (this.#isClosed || !life.isKnown) return;
    for (const { id } of this.rows.going()) {
      if (this.#isClosed) return;
      const j = this.rows.read(id);
      if (!j || j.endedAt !== null || this.#starting.has(id)) continue;
      try {
        await this.#check(j);
      } catch (error) {
        this.#p.log().error('desk.work_look', error, { job: id });
      }
    }
  }
  async #check(j: WorkJob): Promise<void> {
    const life = this.#p.life();
    if (j.endedBy === 'shutdown') {
      this.#revoke(j);
      if (life.attempt?.id !== j.attempt) this.#over(j, { ...LOST, endedBy: 'shutdown' });
      return;
    }
    if (j.stopRequested !== null) return this.stop(j.id, j.stopRequested);
    if (this.#p.isPaused()) return this.stop(j.id, 'paused');
    if (j.state === 'starting' && j.kind === 'agent') return this.stop(j.id, 'input_failed');
    if (life.attempt?.id !== j.attempt) {
      if (j.canRetry && LOCAL_CHECKS.has(j.command) && this.rows.project(j.projectId)?.hosts.length === 0) {
        this.#startAgain(j);
      } else this.#over(j, LOST);
      return;
    }
    if (life.state === 'stopping') return;
    await this.#stays(j.attempt);
    await this.#goOn(j);
    if (life.state === 'awake') await this.#lookAt(j);
    else if (life.state === 'resting') await life.start(j.space);
  }
  #startAgain(j: WorkJob): void {
    this.#starting.add(j.id);
    const again = this.#line.then(async () => {
      if (this.#isClosed || !this.rows.read(j.id)?.canRetry) return;
      const { attempt } = await this.#awake(j.space, {
        signal: this.#closing.signal,
        progress: () => undefined,
      });
      if (this.#isClosed || !this.rows.read(j.id)?.canRetry) return;
      if (this.rows.project(j.projectId)?.hosts.length !== 0) return this.#over(j, LOST);
      await this.#opens(attempt, j.projectId, { signal: this.#closing.signal, progress: () => undefined });
      if (this.#isClosed || this.#p.isPaused() || !this.rows.retry(j.id, attempt)) return;
      const seconds = Math.max(1, Math.min(MOST_MINUTES * 60, Math.floor((j.untilAt - j.createdAt) / 1000)));
      await this.#send({
        attempt,
        job: j.id,
        project: j.projectId,
        argv: shell(j.command),
        seconds,
        diskBytes: DISK_BYTES,
      });
      if (this.#isClosed) return;
      this.rows.runs(j.id);
      await this.#stays(attempt);
    });
    this.#line = again
      .catch((error: unknown) => {
        if (this.#isClosed) return;
        this.#p.log().error('desk.work_restart', error, { job: j.id });
        const now = this.rows.read(j.id);
        if (
          now &&
          now.endedBy !== 'shutdown' &&
          now.stopRequested === null &&
          (now.attempt === j.attempt || isRefused(error))
        )
          this.#over(now, LOST);
      })
      .finally(() => {
        this.#starting.delete(j.id);
        if (this.#isClosed) return;
        const now = this.rows.read(j.id);
        if (now?.stopRequested) void this.stop(j.id, now.stopRequested);
      });
  }
  async #lookAt(j: WorkJob): Promise<void> {
    const seen = await this.#seen(j, 0, 0);
    const current = this.rows.read(j.id);
    if (this.#isClosed || current?.stopRequested !== null || current.endedBy === 'shutdown') return;
    if (seen.state === 'gone') this.#over(j, LOST);
    else if (seen.state === 'over')
      this.#over(j, {
        state: 'over',
        endedBy: seen.endedBy ?? 'exit',
        exitCode: seen.exitCode ?? null,
        left: seen.left ?? [],
      });
    else if (j.state === 'starting') this.rows.runs(j.id);
    // Only the guest measures active seconds. An owner takeover stops that clock.
  }

  // -- Its way out, and the Mac around it

  #wayFor(a: WorkAsk): Promise<Awaited<ReturnType<Ways['issueToWork']>> | null> {
    return this.#wayTo({ runId: a.runId, hosts: a.project.hosts });
  }
  async #wayTo(s: WorkRequest): Promise<Awaited<ReturnType<Ways['issueToWork']>> | null> {
    if (s.hosts.length === 0 && s.refused === undefined) return null;
    const ways = this.#p.ways();
    if (ways === null) throw new XinuError('tool_failed', 'the way to the web is not open');
    return ways.issueToWork(s);
  }
  /** After a start of the daemon: the job holds its credential still. */
  async #goOn(j: WorkJob): Promise<void> {
    const project = j.way === null || this.#ways.has(j.id) ? null : this.rows.project(j.projectId);
    if (j.way === null || project === null) return;
    await this.#p.ways()?.keepWork({ runId: j.runId, hosts: project.hosts, kept: j.way });
    const current = this.rows.read(j.id);
    if (current?.stopRequested !== null || current.endedBy === 'shutdown') {
      this.#revoke(j);
      return;
    }
    this.#ways.add(j.id);
  }
  #revoke(j: { id: string; way: Pick<WorkWay, 'id'> | null }): void {
    this.#ways.delete(j.id);
    if (j.way !== null) this.#p.ways()?.revoke(j.way.id);
  }
  #holdMac(): void {
    this.#unhold ??= this.#p.life().hold();
  }
  #rest(): void {
    if (this.rows.going().length > 0) return;
    // For these alone the guest does not stay without a daemon.
    this.#staysNot();
    if (this.#servers.size > 0) return;
    this.#unhold?.();
    this.#unhold = null;
  }
  #staysNot(): void {
    const { attempt } = this.#p.life();
    if (attempt !== null && attempt.id === this.#staysIn) void this.#stay(attempt.id, 0);
    this.#staysIn = null;
  }
  /** Said once for each guest, and once more by the next daemon: that ends the time that the last one had left it. */
  async #stays(attempt: number): Promise<void> {
    if (this.#staysIn === attempt) return;
    this.#staysIn = attempt;
    await this.#stay(attempt, HOLD_S);
  }
  async #stay(attempt: number, seconds: number): Promise<void> {
    try {
      await askGuest(this.#p.helper(), 'vm.hold', { attempt, seconds });
    } catch (error) {
      // Then a restart of the daemon ends the work, and that is told as lost.
      this.#p.log().error('desk.work_hold', error);
    }
  }
  async #pause(ms: number, signal: AbortSignal): Promise<void> {
    const { promise, resolve } = Promise.withResolvers<void>();
    const timer = this.#p.clock.setTimer(ms, resolve);
    const over = (): void => resolve();
    signal.addEventListener('abort', over, { once: true });
    await promise;
    timer.cancel();
    signal.removeEventListener('abort', over);
  }
}

export interface Output {
  text: string;
  from: number;
  next: number;
  bytes: number;
}
const LOST: JobEnd = { state: 'lost', endedBy: null, exitCode: null, left: [] };

/** What a terminal would show: no colours, and of a line that was written over only how it ended. */
export const plain = (raw: Uint8Array): string =>
  stripVTControlCharacters(new TextDecoder().decode(raw))
    .replaceAll('\r\n', '\n')
    .replaceAll(/[^\n]*\r(?!\n)/g, '')
    .replaceAll(/(?![\t\n])\p{Cc}/gu, '');
