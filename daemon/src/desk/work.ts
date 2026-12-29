import { stripVTControlCharacters } from 'node:util';
import type { ErrorCode, HelperParams, VmJobSeen } from '@xinu/proto';
import { findRun } from '../engine/rows.ts';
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
import {
  type JobEnd,
  type Project,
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
/** The guest ends a job at its time by itself. After this long nobody waits for that. */
const LATE_MS = 60_000;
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
  life: () => Pick<MacLife, 'start' | 'restart' | 'hold' | 'begin' | 'attempt' | 'state' | 'isKnown'>;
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
  signal: AbortSignal;
  progress(line: string): void;
}

/** Only these say that nothing has begun. After any other the guest is asked. */
const NOTHING_BEGAN: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
  ...(['unsupported', 'permission_missing', 'invalid_argument', 'conflict', 'owner_in_control'] as const),
  ...(['sandbox_unavailable', 'too_large', 'not_found'] as const),
]);
const isRefused = (e: unknown): boolean => e instanceof XinuError && NOTHING_BEGAN.has(e.code);

/**
 * Programs in the account for work of the bot's own Mac (L60c). Each has a row that outlives this daemon: the next one
 * finds the job, lets its way out go on and hears its end. Nothing here ever turns to another machine, and what was lost
 * with that Mac is never begun again by itself.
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
  readonly #servers = new Map<string, { attempt: number; onLost: () => void }>();
  /** The guest that was told to stay when this daemon ends. */
  #staysIn: number | null = null;
  #isClosed = false;
  /** One begins after the other, so that each names those before it: the guest ends what it is not told of. */
  #line: Promise<unknown> = Promise.resolve();

  constructor(p: WorkParts) {
    this.#p = p;
    this.rows = new WorkRows(p.store);
  }

  /** With the daemon: what an earlier one has left running goes on. */
  recover(): void {
    if (this.rows.going().length > 0) this.#holdMac();
    this.#lookSoon(0);
  }
  close(): void {
    this.#isClosed = true;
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
    const { clock } = this.#p;
    const life = this.#p.life();
    if (copyFirst && life.attempt?.isIdle === true && !life.attempt.hasCopy) {
      g.progress("Making a copy of the bot's Mac to go back to");
      await life.restart();
    }
    const until = clock.now() + READY_MS;
    for (;;) {
      g.signal.throwIfAborted();
      const there = life.attempt;
      if (life.state === 'awake' && there !== null) return { attempt: there.id, hasCopy: there.hasCopy };
      const answer = await life.start(space, copyFirst);
      // It is on its way down, and in a moment it can begin anew.
      if (!answer.ok && answer.code !== 'host_busy') throw new XinuError(answer.code, answer.why);
      if (clock.now() >= until)
        throw answer.ok
          ? new XinuError('timeout', "the bot's Mac did not come up in time")
          : new XinuError(answer.code, answer.why);
      g.progress("Starting the bot's Mac");
      await this.#pause(LOOK_MS, g.signal);
    }
  }

  /** It runs when this answers. */
  async start(a: WorkAsk, g: Going): Promise<WorkJob> {
    const letGo = this.#p.life().hold();
    try {
      const { attempt } = await this.ready(a.project.space, g);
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
    await this.#opens(attempt, a.project.id);
    g.signal.throwIfAborted();
    return this.#begin(a, attempt);
  }
  /** Before each start: whatever is not named here ends there, and its folder goes. */
  async #opens(attempt: number, folder: string): Promise<void> {
    const { closed } = await askGuest(this.#p.helper(), 'vm.work_begin', {
      attempt,
      jobs: [...this.rows.going().map((j) => j.id), ...this.#servers.keys()],
      projects: [...new Set([folder, ...this.rows.servers(), ...this.rows.projects()])].slice(0, 500),
    });
    if (!closed)
      throw new XinuError(
        'sandbox_unavailable',
        "the place for work in the bot's Mac is not closed as it should be, so nothing runs there",
      );
  }

  /** Starts a server of a plug-in. It ends with `end`, with its Mac, at a Pause and with this daemon. */
  async serve(a: ServerAsk, signal: AbortSignal): Promise<ServerJob> {
    const letGo = this.#p.life().hold();
    try {
      const { attempt } = await this.ready(a.space, { signal, progress: () => undefined }, a.isNew);
      const mine = this.#line.then(() => this.#serves(a, attempt, signal));
      this.#line = mine.catch(() => undefined);
      return await mine;
    } finally {
      letGo();
    }
  }
  async #serves(a: ServerAsk, attempt: number, signal: AbortSignal): Promise<ServerJob> {
    signal.throwIfAborted();
    await this.#opens(attempt, a.folder);
    await a.brings(attempt);
    signal.throwIfAborted();
    const job = this.#p.newId('djb');
    const way = await this.#wayTo({ hosts: a.hosts, refused: a.refused });
    this.#servers.set(job, { attempt, onLost: a.onLost });
    this.#holdMac();
    const end = async (): Promise<void> => {
      if (!this.#servers.delete(job)) return;
      if (way !== null) this.#p.ways()?.revoke(way.id);
      this.#rest();
      if (this.#p.life().attempt?.id !== attempt) return;
      try {
        await askGuest(this.#p.helper(), 'vm.job_end', { attempt, job });
      } catch (error) {
        // The next `vm.work_begin` does not name it, and that ends it as well.
        this.#p.log().error('desk.server_end', error, { job });
      }
    };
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
      say: (data) => this.#say(attempt, job, data, false),
      end,
    };
  }

  async #begin(a: WorkAsk, attempt: number): Promise<WorkJob> {
    const { clock, newId } = this.#p;
    const { project, says, hears = false } = a;
    const seconds = 60 * Math.min(MOST_MINUTES, Math.max(1, a.minutes ?? USUAL_MINUTES));
    const [id, at] = [newId('djb'), clock.now()];
    const way = await this.#wayFor(a);
    this.rows.add({
      ...{ id, projectId: project.id, threadId: project.threadId, runId: a.runId, bot: project.bot },
      ...{ space: project.space, kind: a.kind, command: a.command, attempt, labels: project.labels },
      way: way === null ? null : { id: way.id, digest: way.digest },
      ...{ untilAt: at + seconds * 1000, createdAt: at },
    });
    if (way !== null) this.#ways.add(id);
    this.#holdMac();
    try {
      await this.#send({
        ...{ attempt, job: id, project: project.id, argv: a.argv, seconds, diskBytes: DISK_BYTES },
        ...(way === null ? {} : { way: { username: way.username, password: way.password } }),
        ...(says === undefined && !hears ? {} : { talks: true }),
        ...(a.agent === undefined ? {} : { agent: a.agent }),
      });
      if (says !== undefined) await this.#say(attempt, id, says);
    } catch (error) {
      // Nothing of it is there. Whatever else went wrong, the looks find out what became of it.
      if (isRefused(error)) {
        this.#revoke({ id, way });
        this.rows.drop(id);
        this.#rest();
        throw error;
      }
      this.#p.log().error('desk.work_start', error, { job: id });
    }
    this.rows.runs(id);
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

  async #send(p: HelperParams['vm.job_start']): Promise<void> {
    try {
      await askGuest(this.#p.helper(), 'vm.job_start', p);
    } catch (error) {
      if (isRefused(error)) throw error;
      // The same job once more starts nothing twice.
      this.#p.log().info('desk.work_again', { job: p.job });
      await askGuest(this.#p.helper(), 'vm.job_start', p);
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

  /** Ends it with everything that it has begun. `isSilent`: whoever ended it knows. */
  async stop(id: string, by: 'stopped' | 'paused' = 'stopped', isSilent = true): Promise<void> {
    const j = this.rows.read(id);
    if (j === null || j.endedAt !== null) return;
    this.#over(j, { state: 'over', endedBy: by, exitCode: null, left: [] }, isSilent);
    if (this.#p.life().attempt?.id !== j.attempt) return;
    try {
      await askGuest(this.#p.helper(), 'vm.job_end', { attempt: j.attempt, job: id });
    } catch (error) {
      // The next `vm.work_begin` does not name it, and that ends it as well.
      this.#p.log().error('desk.work_end', error, { job: id });
    }
  }
  /** The owner stopped the run, or it was taken back. */
  stopRun(runId: string): void {
    for (const j of this.rows.going()) if (j.runId === runId) void this.stop(j.id);
  }
  /** At a Pause the guest stands still or goes, and nothing in it goes on after that by itself (rule 47). */
  pauseAll(): void {
    for (const j of this.rows.going()) void this.stop(j.id, 'paused', false);
    for (const { onLost } of [...this.#servers.values()]) onLost();
  }

  #over(j: WorkJob, e: JobEnd, isSilent = false): void {
    const isWaitedFor = (this.#waiting.get(j.id)?.size ?? 0) > 0;
    this.#revoke(j);
    const ended = this.rows.end(j.id, e, this.#p.clock.now(), (t, now) => {
      if (!isSilent && !isWaitedFor && findRun(t, now.runId) !== null)
        this.#p.tell(t, now.runId, { kind: 'mac_job', jobId: now.id });
      this.rows.told(t, now.id);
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
    for (const j of this.rows.going()) {
      if (this.#isClosed) return;
      const { attempt, state } = life;
      if (attempt?.id !== j.attempt) this.#over(j, LOST);
      else if (state === 'stopping' || this.#p.isPaused()) continue;
      else {
        await this.#stays(j.attempt);
        await this.#goOn(j);
        if (state === 'awake') await this.#lookAt(j);
        // Adopted, or it had to stand still for others: whoever works in it wakes it again.
        else if (state === 'resting') await life.start(j.space);
      }
    }
  }
  async #lookAt(j: WorkJob): Promise<void> {
    const seen = await this.#seen(j, 0, 0);
    if (this.#isClosed) return;
    if (seen.state === 'gone') this.#over(j, LOST);
    else if (seen.state === 'over')
      this.#over(j, {
        state: 'over',
        endedBy: seen.endedBy ?? 'exit',
        exitCode: seen.exitCode ?? null,
        left: seen.left ?? [],
      });
    else if (j.state === 'starting') this.rows.runs(j.id);
    else if (this.#p.clock.now() > j.untilAt + LATE_MS) await this.stop(j.id, 'stopped', false);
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
