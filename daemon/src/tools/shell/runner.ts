import { type ChildProcess, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createWriteStream, existsSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { readdir, rm } from 'node:fs/promises';
import { constants } from 'node:os';
import { basename, join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { text } from 'node:stream/consumers';
import { XinuError } from '../../errors.ts';
import type { Logger } from '../../log.ts';
import { pause } from '../../clock.ts';
import type { Clock } from '../../ports.ts';
import type { EgressCredential } from '../../web/egress/proxy.ts';
import { sizeOf, watchDisk, workOf } from './disk-watch.ts';
import { KeeperLink, type KeeperParts, type Order } from './keeper-link.ts';
import { isMark } from './members.ts';
import { type Reach, profile } from './profile.ts';
import type { Runtime } from './runtime.ts';

export interface Limits {
  timeoutMs: number;
  outputBytes: number;
  memoryBytes: number;
  processes: number;
  writtenBytes: number;
  /** Processor time of all its processes together. Without it only the time that passes counts. */
  cpuMs?: number;
  /** The time between two looks at what it uses. */
  lookMs?: number;
  /** Between two looks at the processes that are known already, which cost nearly nothing. */
  peekMs?: number;
  /**
   * The system is asked at the end for the most that the job ever held. Over the limit it counts as ended by it. Of a
   * program that stays only the looks are asked.
   */
  isPeakBound?: boolean;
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
  /** The one way out of the sandbox (L16). Without it the job has no network at all. */
  proxy?: EgressCredential;
  /** Ports of this Mac on which the daemon itself waits for this job, asked without the proxy. */
  ports?: readonly number[];
  /** For a program that ends when it cannot ask for its settings on this Mac. It is told none (`profile.ts`). */
  asksPreferences?: true;
  /** For a program that ends when it can open no port on this Mac (`profile.ts`). */
  listens?: true;
  /** What its standard input gives, and then ends. Without it there is nothing to read. */
  input?: Uint8Array;
  /** It works beside everything else that the Mac does, and comes after what somebody waits for. */
  background?: true;
  /** After it the command does not begin any more. One that has begun goes on until its signal ends it. */
  stopping?: AbortSignal;
  /** Recheck approved files after the keeper is ready and immediately before launch. */
  beforeStart?: () => Promise<void>;
  /** The sandbox has actually handed control to the command. */
  onStart?: () => void;
}
export type StoppedBy = 'time' | 'cpu' | 'output' | 'memory' | 'processes' | 'disk';
export interface JobResult {
  status: 'exited' | 'timed_out' | 'killed' | 'cancelled';
  exitCode?: number;
  /** The limit that ended it. */
  limit?: StoppedBy;
  /** The file with everything it wrote. */
  output: string;
  durationMs: number;
  /** The most that the looks have seen, and with `isPeakBound` the most that the system knows of. */
  used: Used;
  /** The names of what was still at work when the command had ended by itself. It was ended then. */
  leftRunning?: string[];
}
export interface Used {
  memoryBytes: number;
  cpuMs: number;
}
export interface SandboxRunner {
  /** False until the canary has shown that the sandbox holds on this Mac (rule 20). */
  available(): Promise<boolean>;
  /**
   * Throws `sandbox_unavailable` when the sandbox could not be put up. Then nothing has run. `outcome_unknown`: the command
   * had begun and was ended, because it could not be watched.
   */
  run(job: Job, signal: AbortSignal): Promise<JobResult>;
  /**
   * Starts a program that stays, in the same sandbox and under the same limits, and hands over its three pipes (L28a).
   * Its time is over when `kill` is called, the signal ends it or it goes by itself; a `timeoutMs` of `Infinity` is
   * none. Throws `sandbox_unavailable` like `run`.
   */
  serve(job: Job, signal: AbortSignal): Promise<ServerChild>;
  /** Whether something of the job in this folder may still be alive. Then no job runs any more. */
  isAlive(folder: string): boolean;
  /** Says that whoever ran it goes away, though something of the job in this folder may be alive. */
  leave(folder: string): void;
}
export interface ServerChild {
  stdin: Writable;
  stdout: Readable;
  stderr: Readable;
  /** How it ended, once nothing of it is left. */
  exited: Promise<JobResult>;
  /** Ends it and everything that it has started, and resolves when that is proved or was tried long enough. */
  kill(): Promise<void>;
}

const SANDBOX = '/usr/bin/sandbox-exec';
/**
 * Becomes the sandbox. In it nobody may set a priority, so this comes before. The lowest one, `-b`, gets no processor at
 * all on a Mac that is overloaded: such a job never began.
 */
const BEHIND_OTHERS = ['/usr/sbin/taskpolicy', '-c', 'utility', SANDBOX];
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
if [ "$4" = peak ]; then
  exec /usr/bin/time -l /bin/bash --noprofile --norc -c '
    exec 4>&-
    exec /bin/bash --noprofile --norc "$0" 2>&1
  ' "$command" 2>&4
fi
exec /bin/bash --noprofile --norc "$command" 2>&1
`;
/** What `time -l` says of the program that it has waited for. The job has no hold of the pipe that it says it into. */
const PEAK = /^\s*(\d+)\s+(?:maximum resident set size|peak memory footprint)$/gm;
/** The same for a program whose own words must not get between its messages. It stays, so it has no peak at its end. */
const START_PIPED = START.replace(/ 2>&1\n$/, '\n');

/** What is kept on the disk while something of a job may live: the mark by which it is found after a crash. */
interface Note {
  mark: string;
}

export class MacSandbox implements SandboxRunner {
  #holds = false;
  readonly #parts: Parts;
  readonly #running = new Set<{ folder: string; stop: () => void; ended: Promise<unknown> }>();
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
  }
  isAlive(folder: string): boolean {
    return this.#alive.has(folder);
  }
  /** Something may be alive for which `takeOver` was not called yet. */
  get hasAlive(): boolean {
    return this.#alive.size > 0;
  }
  /** Whoever calls this sees to what is left of the job in this folder. */
  takeOver(folder: string): void {
    this.#alive.delete(folder);
  }
  leave(folder: string): void {
    this.takeOver(folder);
    this.#parts.onLeft?.();
  }
  /** The names of the folders of the jobs that run now, and of the programs that stay. */
  atWork(): string[] {
    return [...this.#running].map((j) => basename(j.folder));
  }

  async run(job: Job, signal: AbortSignal): Promise<JobResult> {
    if (!this.#holds) throw unavailable();
    return this.start(job, signal);
  }

  /** The same without the word of the canary, for the canary itself. */
  start(job: Job, signal: AbortSignal): Promise<JobResult> {
    return this.#start(job, signal);
  }

  serve(job: Job, signal: AbortSignal): Promise<ServerChild> {
    if (!this.#holds) return Promise.reject(unavailable());
    const stop = new AbortController();
    const up = Promise.withResolvers<ServerChild>();
    const exited = this.#start(job, AbortSignal.any([signal, stop.signal]), ({ stdin, stdout, stderr }) => {
      if (stdin === null || stdout === null || stderr === null) return up.reject(unavailable());
      const kill = async (): Promise<void> => {
        stdin.end();
        stop.abort();
        await exited.catch(() => undefined);
      };
      up.resolve({ stdin, stdout, stderr, exited, kill });
    });
    // One that has gone before it was up.
    exited.then(() => up.reject(unavailable()), up.reject);
    return up.promise;
  }

  async #start(job: Job, signal: AbortSignal, up?: (child: ChildProcess) => void): Promise<JobResult> {
    if (process.platform !== 'darwin' || !existsSync(SANDBOX)) throw unavailable();
    const stop = new AbortController();
    const running = new RunningJob(job, this.#parts, up);
    const run = running.run(AbortSignal.any([signal, stop.signal]));
    const mine = { folder: job.folder, stop: () => stop.abort(), ended: run.catch(() => undefined) };
    this.#running.add(mine);
    try {
      return await atWorkIn(job.folder, () => run);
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

/** As the common programs look for it, in both spellings. */
function wayOut(
  { host, port, username, password }: EgressCredential,
  ports: readonly number[],
): Record<string, string> {
  const url = `http://${username}:${password}@${host}:${port}`;
  const names = ['http_proxy', 'https_proxy', 'all_proxy'].flatMap((n) => [n, n.toUpperCase()]);
  // The rules of the sandbox still open those ports alone.
  const direct = ports.length === 0 ? '' : '127.0.0.1';
  return { ...Object.fromEntries(names.map((n) => [n, url])), no_proxy: direct, NO_PROXY: direct };
}

export const unavailable = (): XinuError =>
  new XinuError(
    'sandbox_unavailable',
    'commands are switched off, because the sandbox does not hold on this Mac. Nothing was run; the file tools work',
  );

/** The word of the sandbox had come, so the command was at work, and what it did until its end nobody knows. */
const unwatched = (): XinuError =>
  new XinuError(
    'outcome_unknown',
    'the command had begun and was ended, because nobody could watch it. Look at the files before you run it again',
  );

interface Parts extends KeeperParts {
  log: Logger;
  developer: string | null;
  runtime: Runtime | null;
  /** Sees to what is left of a job whose caller has gone. */
  onLeft?: () => void;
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
  /** What the system says at the end. Empty without `isPeakBound`. */
  #told: Promise<string> = Promise.resolve('');
  /** Settles when the last of the output is on the disk. */
  #written: Promise<void> = Promise.resolve();
  readonly #ended = Promise.withResolvers<void>();
  readonly #ready = Promise.withResolvers<boolean>();
  /** Of a program that stays: takes its pipes once it is up. */
  readonly #up: ((child: ChildProcess) => void) | null;
  /** Until it is proved that nothing is left. */
  isAlive = false;
  readonly #used: Used = { memoryBytes: 0, cpuMs: 0 };
  #leftRunning: string[] = [];
  /** What its processes had done at the last look. */
  #work = '';

  constructor(job: Job, p: Parts, up?: (child: ChildProcess) => void) {
    this.#job = job;
    this.#p = p;
    this.#up = up ?? null;
    this.#began = p.clock.now();
  }

  async run(signal: AbortSignal): Promise<JobResult> {
    const { clock } = this.#p;
    if (signal.aborted) return this.#result('cancelled');
    const over = Promise.withResolvers<'cancelled' | StoppedBy>();
    const cancel = (): void => over.resolve('cancelled');
    signal.addEventListener('abort', cancel, { once: true });
    const { timeoutMs } = this.#job.limits;
    const timers: ReturnType<Clock['setTimer']>[] = [];
    const looking = new AbortController();
    try {
      if (!(await this.#launch(over.resolve, signal))) {
        await this.#clear(false);
        return this.#result('cancelled');
      }
      // The time is that of the command. What the sandbox needs to come up has a limit of its own.
      const begins = (): void => {
        if (Number.isFinite(timeoutMs)) timers.push(clock.setTimer(timeoutMs, () => over.resolve('time')));
      };
      await this.#untilReady(begins);
      if (this.#child !== null) this.#up?.(this.#child);
      if (this.#job.input !== undefined) this.#child?.stdin?.end(this.#job.input);
      this.#watch(over.resolve, looking.signal).catch(() => over.resolve('time'));
      void this.#watchDisk(over.resolve, looking.signal);
      const why = await Promise.race([this.#ended.promise.then(() => null), over.promise]);
      looking.abort();
      await this.#clear(why !== null);
      if (why === null) {
        const peak = Math.max(0, ...[...(await this.#told).matchAll(PEAK)].map((m) => Number(m[1])));
        this.#used.memoryBytes = Math.max(this.#used.memoryBytes, peak);
        if (peak > this.#job.limits.memoryBytes) return { ...this.#result('killed'), limit: 'memory' };
        return this.#result(this.#exit === null ? 'killed' : 'exited');
      }
      if (why === 'cancelled') return this.#result('cancelled');
      return { ...this.#result(why === 'time' ? 'timed_out' : 'killed'), limit: why };
    } catch (e) {
      looking.abort();
      await this.#clear(true);
      throw e;
    } finally {
      for (const timer of timers) timer.cancel();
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
      used: { ...this.#used },
      ...(this.isAlive || this.#leftRunning.length === 0 ? {} : { leftRunning: this.#leftRunning }),
    };
  }

  /** False when it was stopped before the command began. */
  async #launch(over: (why: StoppedBy) => void, signal: AbortSignal): Promise<boolean> {
    const {
      folder,
      reach,
      commandFile,
      cwd,
      limits,
      proxy,
      ports = [],
      asksPreferences,
      listens,
    } = this.#job;
    const env = { ...this.#job.env, ...(proxy === undefined ? {} : wayOut(proxy, ports)) };
    const [rules, start] = [join(folder, 'profile.sb'), join(folder, 'start.sh')];
    const { developer, runtime } = this.#p;
    // The job cannot change this folder, so the name leads where it should.
    const node = join(folder, 'node');
    if (runtime !== null) symlinkSync(runtime.program, node);
    writeFileSync(start, this.#up === null ? START : START_PIPED, { mode: 0o600 });
    writeFileSync(join(folder, NOTE), JSON.stringify({ mark: this.#mark } satisfies Note), { mode: 0o600 });
    // It must be there before the job, so that at no moment a job runs which nobody would end.
    const kept = await KeeperLink.start(this.#mark, this.#p);
    if (kept === null) throw unavailable();
    this.#keeper = kept.keeper;
    // The keeper can take seconds to come up. Use the file origins from the final check in the profile.
    await this.#job.beforeStart?.();
    if (signal.aborted || this.#job.stopping?.aborted === true) return false;
    const seen = { ...reach, readFiles: [...reach.readFiles, start, commandFile, node] };
    // Paths can name what is private, so they stand in this file and not among the arguments (S2).
    writeFileSync(
      rules,
      profile(seen, {
        ...{ developer, runtime, mark: this.#mark, ports },
        ...(proxy && { proxy: proxy.port }),
        ...(asksPreferences === undefined ? {} : { asksPreferences }),
        ...(listens === undefined ? {} : { listens }),
      }),
      { mode: 0o600 },
    );
    const blocks = Math.ceil(limits.writtenBytes / BLOCK);
    const most = kept.all + limits.processes + SPARE;
    const isPeakBound = limits.isPeakBound === true && this.#up === null;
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
      isPeakBound ? 'peak' : '',
    ];
    const given = this.#job.input === undefined ? 'ignore' : 'pipe';
    const pipes: ('ignore' | 'pipe')[] =
      this.#up === null ? [given, 'pipe', 'ignore'] : ['pipe', 'pipe', 'pipe'];
    const [program = SANDBOX, ...first] = this.#job.background === true ? BEHIND_OTHERS : [SANDBOX];
    const child = spawn(program, [...first, ...args], {
      ...{ cwd, detached: true },
      env: runtime === null ? env : { ...env, PATH: `${env['PATH'] ?? ''}:${folder}` },
      stdio: [...pipes, 'pipe', isPeakBound ? 'pipe' : 'ignore'],
    });
    this.#child = child;
    this.isAlive = true;
    child.on('error', () => this.#gone(null));
    child.on('exit', (code, name) => {
      // One that ended by a signal has the number that a shell would give it, unless it was ended from outside.
      this.#gone(name === null ? code : name === 'SIGKILL' ? null : 128 + constants.signals[name]);
    });
    const ready = child.stdio[3] as Readable;
    ready.once('data', () => {
      this.#job.onStart?.();
      this.#ready.resolve(true);
    });
    ready.on('error', () => undefined);
    ready.on('close', () => this.#ready.resolve(false));
    if (isPeakBound) this.#told = text(child.stdio[4] as Readable).catch(() => '');
    // One that reads nothing has closed it already.
    child.stdin?.on('error', () => undefined);
    if (this.#up === null) this.#written = this.#keepOutput(child.stdout as Readable, () => over('output'));
    // Whoever writes to one that has just gone would else end the daemon.
    else for (const pipe of [child.stdout, child.stderr]) pipe?.on('error', () => undefined);
    return true;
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
  async #untilReady(begins: () => void): Promise<void> {
    const { clock } = this.#p;
    if ((await within(clock, READY_MS, this.#ready.promise)) !== true) throw unavailable();
    begins();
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
      // Of a program that stays nobody has had an answer yet.
      throw this.#up === null ? unwatched() : unavailable();
  }

  #gone(exit: number | null): void {
    this.#exit = exit;
    this.#ready.resolve(false);
    this.#ended.resolve();
  }

  async #watch(over: (why: StoppedBy) => void, signal: AbortSignal): Promise<void> {
    const { limits } = this.#job;
    const { clock } = this.#p;
    const lookMs = limits.lookMs ?? LOOK_MS;
    let next = 0;
    while (!signal.aborted) {
      // Only a look at all processes of the account finds one that the job has started.
      const isWhole = clock.now() >= next;
      if (isWhole) next = clock.now() + lookMs;
      const now = await this.#keeper?.ask(isWhole ? 'look' : 'peek');
      // Nobody can say any more what the job does, so it has had its time.
      if (now == null) return over('time');
      const { members } = now;
      this.#work = workOf(members);
      if (members.length > limits.processes) over('processes');
      const used = this.#used;
      const memory = members.reduce((sum, p) => sum + p.memory, 0);
      used.memoryBytes = Math.max(used.memoryBytes, memory);
      used.cpuMs = Math.max(
        used.cpuMs,
        members.reduce((sum, p) => sum + p.cpu, 0),
      );
      if (memory > limits.memoryBytes) over('memory');
      if (used.cpuMs > (limits.cpuMs ?? Infinity)) over('cpu');
      await pause(clock, limits.peekMs ?? lookMs, signal);
    }
  }

  /** Beside the other looks. A job that may write nowhere has nothing to count. */
  async #watchDisk(over: (why: StoppedBy) => void, signal: AbortSignal): Promise<void> {
    const { limits, reach } = this.#job;
    if (reach.writeRoots.length === 0) return;
    // The job is at work already; what it has made since its start was not there before.
    const before = await sizeOf(reach.writeRoots, signal, this.#began);
    const size = async (): Promise<number> => (await sizeOf(reach.writeRoots, signal)) - before;
    await watchDisk(
      {
        ...{ clock: this.#p.clock, size, work: () => this.#work },
        ...{ mostBytes: limits.writtenBytes, lookMs: limits.lookMs ?? LOOK_MS },
      },
      () => over('disk'),
      signal,
    );
  }

  /** Rule 24. Whatever is silent, it returns in time; `isAlive` says whether something may be left. */
  async #clear(stopped: boolean): Promise<void> {
    const { clock, log } = this.#p;
    if (this.#child !== null) {
      const ended = await within(clock, CLEAR_MS, this.#endAll(stopped));
      this.isAlive = ended !== true;
      if (this.isAlive)
        log.error('shell.survivors', new XinuError('tool_failed', 'processes of a job could not be ended'));
      // It is our own child, so its id is still its own. This reaches one that never got into its sandbox.
      if (this.#child.exitCode === null && this.#child.signalCode === null) this.#child.kill('SIGKILL');
      // Whoever could still write is gone, so the pipe ends by itself; only a survivor could hold it open.
      await within(clock, 1000, this.#written);
      const { stdin, stdout, stderr } = this.#child;
      for (const stream of [stdin, stdout, stderr, this.#child.stdio[3] as Readable]) stream?.destroy();
    }
    this.#keeper?.close();
  }

  /** True when a look has proved that nothing is left. */
  async #endAll(stopped: boolean): Promise<boolean> {
    const { clock } = this.#p;
    if (stopped) {
      let left = await this.#keeper?.ask('term');
      for (const until = clock.now() + GRACE_MS; left?.members.length && clock.now() < until;) {
        await pause(clock, 100);
        left = await this.#keeper?.ask('look');
      }
    } else if (this.#up === null)
      this.#leftRunning = (await this.#keeper?.ask('look'))?.members.map((p) => p.name) ?? [];
    const end = await this.#keeper?.ask('end');
    if (end != null) return end.members.length === 0;
    return endByMark(this.#mark, this.#p);
  }
}

/** Ends what has this mark, with a keeper of its own. True when nothing is left. */
async function endByMark(mark: string, o: KeeperParts): Promise<boolean> {
  const left = await askNew(mark, o, 'end');
  if (left !== null) return left === 0;
  // Silent as well. One that only looks can still say whether anything is there; as in a sweep, two looks count.
  return (await askNew(mark, o, 'look', 'look')) === 0;
}
/** How many members a new keeper has seen in all its answers. Null when it was silent. */
async function askNew(mark: string, o: KeeperParts, ...orders: Order[]): Promise<number | null> {
  const kept = await KeeperLink.start(mark, o);
  let seen: number | null = kept === null ? null : 0;
  for (const order of orders) {
    const answer = (await kept?.keeper.ask(order)) ?? null;
    seen = answer === null || seen === null ? null : seen + answer.members.length;
  }
  kept?.keeper.close();
  return seen;
}

/**
 * The names of the folders of all jobs that run in this process, whichever runner has them. A look for what others left
 * asks here at each folder, so a job that began after the look did is not taken for one of them.
 */
const AT_WORK = new Set<string>();
/** From before its folder can be found until its end. */
export async function atWorkIn<T>(folder: string, work: () => Promise<T>): Promise<T> {
  const name = basename(folder);
  AT_WORK.add(name);
  try {
    return await work();
  } finally {
    AT_WORK.delete(name);
  }
}

/**
 * Ends what earlier jobs left, by the marks in their notes, and clears their folders away, for nobody has looked through
 * them for secrets. Answers the runs of which something is still alive. `atWork`: the names of the folders of jobs that
 * this daemon has in hand now; nothing here is about them.
 */
export async function endLeftovers(
  workspaces: string,
  o: Omit<KeeperParts, 'records'> & { log: Logger; records?: string; atWork?: ReadonlySet<string> },
): Promise<string[]> {
  const alive = new Set<string>();
  const names = (path: string): Promise<string[]> => readdir(path).catch(() => []);
  for (const run of await names(workspaces))
    for (const job of await names(join(workspaces, run, 'jobs'))) {
      if (AT_WORK.has(job) || o.atWork?.has(job) === true) continue;
      const folder = join(workspaces, run, 'jobs', job);
      try {
        const mark = markIn(join(folder, NOTE));
        if (mark !== null && !(await endByMark(mark, { ...o, records: o.records ?? null }))) {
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

/** Null without a note. Throws for one that names anything but a mark of ours. */
function markIn(note: string): string | null {
  if (!existsSync(note)) return null;
  const { mark } = JSON.parse(readFileSync(note, 'utf8')) as Partial<Note>;
  if (!isMark(mark)) throw new XinuError('tool_failed', 'the note of a job names no mark');
  return mark;
}
