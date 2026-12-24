import { type ChildProcess, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createWriteStream, existsSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { readdir, rm, stat } from 'node:fs/promises';
import { constants } from 'node:os';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { XinuError } from '../../errors.ts';
import type { Logger } from '../../log.ts';
import type { Clock } from '../../ports.ts';
import { KeeperLink, type KeeperParts } from './keeper-link.ts';
import { type Reach, profile } from './profile.ts';
import type { Runtime } from './runtime.ts';

export interface Limits {
  timeoutMs: number;
  outputBytes: number;
  memoryBytes: number;
  processes: number;
  writtenBytes: number;
}
export const JOB_LIMITS: Limits = {
  timeoutMs: 120_000,
  outputBytes: 10_000_000,
  memoryBytes: 1024 ** 3,
  processes: 64,
  writtenBytes: 1024 ** 3,
};

export interface Job {
  /** A folder of this job alone. It gets the profile, the output and the note of its processes. */
  folder: string;
  /** The text to run, a file in `folder`. */
  commandFile: string;
  cwd: string;
  reach: Reach;
  env: Record<string, string>;
  limits: Limits;
}
export type StoppedBy = 'time' | 'output' | 'memory' | 'processes' | 'disk';
export interface JobResult {
  status: 'exited' | 'timed_out' | 'killed' | 'cancelled';
  exitCode?: number;
  /** The limit that ended it. */
  limit?: StoppedBy;
  /** The file with everything it wrote. */
  output: string;
  durationMs: number;
}
export interface SandboxRunner {
  /** False until the canary has shown that the sandbox holds on this Mac (rule 20). */
  available(): Promise<boolean>;
  /** Throws `sandbox_unavailable` when the sandbox could not be put up. Then nothing has run. */
  run(job: Job, signal: AbortSignal): Promise<JobResult>;
  /** Whether something of the job in this folder may still be alive. Then no job runs any more. */
  isAlive(folder: string): boolean;
}

const SANDBOX = '/usr/bin/sandbox-exec';
const BASH = '/bin/bash';
const LOOK_MS = 400;
/** Between the request to end and the end. */
const GRACE_MS = 2000;
/** The whole end of a job, whoever is silent. */
const CLEAR_MS = 15_000;
/** A stop of the daemon has ten seconds for everything, so all jobs together get half of them. */
const STOP_MS = 5000;
const READY_MS = 10_000;
const NOTE = 'job.json';
/** `ulimit -f` of this shell counts blocks of 1,024 bytes. */
const BLOCK = 1024;
/**
 * The system counts all processes of the account, and others start some too. This is only against a job that grows
 * between two looks; the looks count its own.
 */
const SPARE = 256;

/** The first program in the sandbox. It says that the sandbox is up and becomes the command. */
const START = `
command=$1
ulimit -c 0
ulimit -f "$2"
ulimit -u "$3" 2>/dev/null
echo ready >&3
exec 3>&-
exec /bin/bash --noprofile --norc "$command" 2>&1
`;

/** What is kept on the disk while something of a job may live: the mark by which it is found after a crash. */
interface Note {
  mark: string;
}

export class MacSandbox implements SandboxRunner {
  #holds = false;
  readonly #parts: Parts;
  readonly #running = new Set<{ stop: () => void; ended: Promise<unknown> }>();
  readonly #alive = new Set<string>();

  /** `runtime`: what a job gets as `node`. `records`: the folder of the records that Stop reads. */
  constructor(o: Omit<Parts, 'records'> & { records?: string }) {
    this.#parts = { ...o, records: o.records ?? null };
  }

  available(): Promise<boolean> {
    return Promise.resolve(this.#holds);
  }
  /** Set by the canary, and taken away when something of a job could not be ended. */
  holds(yes: boolean): void {
    this.#holds = yes;
    if (yes) this.#alive.clear();
  }
  isAlive(folder: string): boolean {
    return this.#alive.has(folder);
  }

  async run(job: Job, signal: AbortSignal): Promise<JobResult> {
    if (!this.#holds) throw unavailable();
    return this.start(job, signal);
  }

  /** The same without the word of the canary, for the canary itself. */
  async start(job: Job, signal: AbortSignal): Promise<JobResult> {
    if (process.platform !== 'darwin' || !existsSync(SANDBOX)) throw unavailable();
    const stop = new AbortController();
    const running = new RunningJob(job, this.#parts);
    const run = running.run(AbortSignal.any([signal, stop.signal]));
    const mine = { stop: () => stop.abort(), ended: run.catch(() => undefined) };
    this.#running.add(mine);
    try {
      return await run;
    } finally {
      this.#running.delete(mine);
      if (running.isAlive) {
        this.#holds = false;
        this.#alive.add(job.folder);
      }
    }
  }

  /** Ends every job, within one limit for all. What is late then is ended by its keeper when the daemon is gone. */
  async stop(): Promise<void> {
    this.#holds = false;
    for (const { stop } of this.#running) stop();
    const all = Promise.all([...this.#running].map((j) => j.ended));
    await within(this.#parts.clock, STOP_MS, all);
  }
}

export const unavailable = (): XinuError =>
  new XinuError(
    'sandbox_unavailable',
    'commands are switched off, because the sandbox does not hold on this Mac. Nothing was run; the file tools work',
  );

interface Parts extends KeeperParts {
  log: Logger;
  developer: string | null;
  runtime: Runtime | null;
}

/** Null when it takes longer. */
function within<T>(clock: Clock, ms: number, work: Promise<T>): Promise<T | null> {
  const late = Promise.withResolvers<null>();
  const timer = clock.setTimer(ms, () => late.resolve(null));
  return Promise.race([work, late.promise]).finally(() => timer.cancel());
}

/** One job from its start to the proof that nothing of it is left. */
class RunningJob {
  readonly #job: Job;
  readonly #p: Parts;
  readonly #began: number;
  readonly #mark = `xinu.job.${randomUUID()}`;
  #keeper: KeeperLink | null = null;
  #child: ChildProcess | null = null;
  #exit: number | null = null;
  /** Settles when the last of the output is on the disk. */
  #written: Promise<void> = Promise.resolve();
  readonly #ended = Promise.withResolvers<void>();
  readonly #ready = Promise.withResolvers<boolean>();
  /** Until it is proved that nothing is left. */
  isAlive = false;

  constructor(job: Job, p: Parts) {
    this.#job = job;
    this.#p = p;
    this.#began = p.clock.now();
  }

  async run(signal: AbortSignal): Promise<JobResult> {
    const { clock } = this.#p;
    if (signal.aborted) return this.#result('cancelled');
    const over = Promise.withResolvers<'cancelled' | StoppedBy>();
    const cancel = (): void => over.resolve('cancelled');
    signal.addEventListener('abort', cancel, { once: true });
    const timer = clock.setTimer(this.#job.limits.timeoutMs, () => over.resolve('time'));
    const looking = new AbortController();
    try {
      await this.#launch(over.resolve);
      await this.#untilReady();
      const watch = this.#watch(over.resolve, looking.signal);
      const why = await Promise.race([this.#ended.promise.then(() => null), over.promise]);
      looking.abort();
      await this.#clear(why !== null, watch);
      if (why === null) return this.#result(this.#exit === null ? 'killed' : 'exited');
      if (why === 'cancelled') return this.#result('cancelled');
      return { ...this.#result(why === 'time' ? 'timed_out' : 'killed'), limit: why };
    } catch (e) {
      looking.abort();
      await this.#clear(true);
      throw e;
    } finally {
      timer.cancel();
      signal.removeEventListener('abort', cancel);
      if (!this.isAlive) await rm(join(this.#job.folder, NOTE), { force: true });
    }
  }

  #result(status: JobResult['status']): JobResult {
    return {
      status,
      ...(status === 'exited' && this.#exit !== null ? { exitCode: this.#exit } : {}),
      output: join(this.#job.folder, 'output'),
      durationMs: this.#p.clock.now() - this.#began,
    };
  }

  async #launch(over: (why: StoppedBy) => void): Promise<void> {
    const { folder, reach, commandFile, cwd, env, limits } = this.#job;
    const [rules, start] = [join(folder, 'profile.sb'), join(folder, 'start.sh')];
    const { developer, runtime } = this.#p;
    // The job cannot change this folder, so the name leads where it should.
    const node = join(folder, 'node');
    if (runtime !== null) symlinkSync(runtime.program, node);
    const seen = { ...reach, readFiles: [...reach.readFiles, start, commandFile, node] };
    // Paths can name what is private, so they stand in this file and not among the arguments (S2).
    writeFileSync(rules, profile(seen, { developer, runtime, mark: this.#mark }), { mode: 0o600 });
    writeFileSync(start, START, { mode: 0o600 });
    writeFileSync(join(folder, NOTE), JSON.stringify({ mark: this.#mark } satisfies Note), { mode: 0o600 });
    // It must be there before the job, so that at no moment a job runs which nobody would end.
    const kept = await KeeperLink.start(this.#mark, this.#p);
    if (kept === null) throw unavailable();
    this.#keeper = kept.keeper;
    const blocks = Math.ceil(limits.writtenBytes / BLOCK);
    const most = kept.all + limits.processes + SPARE;
    const args = [
      '-f',
      rules,
      BASH,
      '--noprofile',
      '--norc',
      start,
      commandFile,
      String(blocks),
      String(most),
    ];
    const child = spawn(SANDBOX, args, {
      ...{ cwd, detached: true },
      env: runtime === null ? env : { ...env, PATH: `${env['PATH'] ?? ''}:${folder}` },
      stdio: ['ignore', 'pipe', 'ignore', 'pipe'],
    });
    this.#child = child;
    this.isAlive = true;
    child.on('error', () => this.#gone(null));
    child.on('exit', (code, name) => {
      // One that ended by a signal has the number that a shell would give it, unless it was ended from outside.
      this.#gone(name === null ? code : name === 'SIGKILL' ? null : 128 + constants.signals[name]);
    });
    const ready = child.stdio[3] as Readable;
    ready.once('data', () => this.#ready.resolve(true));
    ready.on('error', () => undefined);
    ready.on('close', () => this.#ready.resolve(false));
    this.#written = this.#keepOutput(child.stdout as Readable, () => over('output'));
  }

  #keepOutput(from: Readable, tooMuch: () => void): Promise<void> {
    const file = createWriteStream(join(this.#job.folder, 'output'), { mode: 0o600, flags: 'w' });
    const end = Promise.withResolvers<void>();
    let left = this.#job.limits.outputBytes;
    from.on('data', (chunk: Buffer) => {
      if (left > 0 && !file.write(chunk.subarray(0, left))) {
        from.pause();
        file.once('drain', () => from.resume());
      }
      left -= chunk.byteLength;
      if (left < 0) tooMuch();
    });
    from.on('error', () => undefined);
    from.on('close', () => file.end());
    file.on('error', () => tooMuch());
    file.on('close', () => end.resolve());
    return end.promise;
  }

  /** The sandbox is up, and the keeper sees the job in it. Without the second nothing could end the job later. */
  async #untilReady(): Promise<void> {
    const { clock } = this.#p;
    if ((await within(clock, READY_MS, this.#ready.promise)) !== true) throw unavailable();
    const seen = await this.#keeper?.ask('look');
    if (seen?.members.some((p) => p.pid === this.#child?.pid)) return;
    // A short command is over before anybody can look.
    if (
      seen == null ||
      (await within(
        clock,
        1000,
        this.#ended.promise.then(() => true),
      )) === null
    )
      throw unavailable();
  }

  #gone(exit: number | null): void {
    this.#exit = exit;
    this.#ready.resolve(false);
    this.#ended.resolve();
  }

  async #watch(over: (why: StoppedBy) => void, signal: AbortSignal): Promise<void> {
    const { limits, reach } = this.#job;
    const before = await sizeOf(reach.writeRoots);
    while (!signal.aborted) {
      const now = await this.#keeper?.ask('look');
      // Nobody can say any more what the job does, so it has had its time.
      if (now == null) return over('time');
      const { members } = now;
      if (members.length > limits.processes) over('processes');
      if (members.reduce((sum, p) => sum + p.memory, 0) > limits.memoryBytes) over('memory');
      if ((await sizeOf(reach.writeRoots)) - before > limits.writtenBytes) over('disk');
      await this.#wait(LOOK_MS, signal);
    }
  }

  #wait(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const timer = this.#p.clock.setTimer(ms, resolve);
      const cut = (): void => {
        timer.cancel();
        resolve();
      };
      if (signal?.aborted === true) cut();
      else signal?.addEventListener('abort', cut, { once: true });
    });
  }

  /** Rule 24. Whatever is silent, it returns in time; `isAlive` says whether something may be left. */
  async #clear(stopped: boolean, watch: Promise<void> = Promise.resolve()): Promise<void> {
    const { clock, log } = this.#p;
    if (this.#child !== null) {
      const ended = await within(
        clock,
        CLEAR_MS,
        watch.then(() => this.#endAll(stopped)),
      );
      this.isAlive = ended !== true;
      if (this.isAlive)
        log.error('shell.survivors', new XinuError('tool_failed', 'processes of a job could not be ended'));
      // It is our own child, so its id is still its own. This reaches one that never got into its sandbox.
      if (this.#child.exitCode === null && this.#child.signalCode === null) this.#child.kill('SIGKILL');
      // Whoever could still write is gone, so the pipe ends by itself; only a survivor could hold it open.
      await within(clock, 1000, this.#written);
      for (const stream of [this.#child.stdout, this.#child.stdio[3] as Readable]) stream?.destroy();
    }
    this.#keeper?.close();
  }

  /** True when a look has proved that nothing is left. */
  async #endAll(stopped: boolean): Promise<boolean> {
    const { clock } = this.#p;
    if (stopped) {
      let left = await this.#keeper?.ask('term');
      for (const until = clock.now() + GRACE_MS; left?.members.length && clock.now() < until;) {
        await this.#wait(100);
        left = await this.#keeper?.ask('look');
      }
    }
    const end = await this.#keeper?.ask('end');
    if (end != null) return end.members.length === 0;
    return endByMark(this.#mark, this.#p);
  }
}

/** Ends what has this mark, with a keeper of its own. True when nothing is left. */
async function endByMark(mark: string, o: KeeperParts): Promise<boolean> {
  const kept = await KeeperLink.start(mark, o);
  const end = await kept?.keeper.ask('end');
  kept?.keeper.close();
  return end?.members.length === 0;
}

/** The bytes in these folders. What cannot be looked at counts nothing. */
async function sizeOf(folders: readonly string[]): Promise<number> {
  let sum = 0;
  for (const folder of folders) {
    const entries = await readdir(folder, { withFileTypes: true, recursive: true }).catch(() => []);
    for (const e of entries)
      if (e.isFile())
        sum += await stat(join(e.parentPath, e.name)).then(
          (s) => s.blocks * 512,
          () => 0,
        );
  }
  return sum;
}

/**
 * After a crash: ends what the jobs of the last daemon left, by the marks in their notes, and clears their folders
 * away, for nobody has looked through them for secrets. Answers the runs of which something is still alive.
 */
export async function endLeftovers(
  workspaces: string,
  o: Omit<KeeperParts, 'records'> & { log: Logger; records?: string },
): Promise<string[]> {
  const alive = new Set<string>();
  const names = (path: string): Promise<string[]> => readdir(path).catch(() => []);
  for (const run of await names(workspaces))
    for (const job of await names(join(workspaces, run, 'jobs'))) {
      const folder = join(workspaces, run, 'jobs', job);
      try {
        const note = join(folder, NOTE);
        const { mark } = existsSync(note) ? (JSON.parse(readFileSync(note, 'utf8')) as Partial<Note>) : {};
        if (mark !== undefined && !(await endByMark(mark, { ...o, records: o.records ?? null }))) {
          alive.add(run);
          continue;
        }
      } catch (e) {
        o.log.error('shell.leftovers', e);
      }
      await rm(folder, { recursive: true, force: true });
    }
  return [...alive];
}
