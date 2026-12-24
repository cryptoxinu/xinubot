import { type ChildProcess, spawn } from 'node:child_process';
import { createWriteStream, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { readdir, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { XinuError } from '../../errors.ts';
import type { Logger } from '../../log.ts';
import type { Clock } from '../../ports.ts';
import type { EgressCredential } from '../../web/egress/proxy.ts';
import { type Proc, endExactly, processes, startOf } from './processes.ts';
import { type Reach, profile } from './profile.ts';
import { SUPERVISOR } from './supervisor.ts';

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
  /** The one way out of the sandbox (L16). Without it the job has no network at all. */
  proxy?: EgressCredential;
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
}

const SANDBOX = '/usr/bin/sandbox-exec';
const BASH = '/bin/bash';
const LOOK_MS = 400;
/** Between the request to end and the end. */
const GRACE_MS = 2000;
/** By then nothing of a job is left, or it is a fault. */
const CLEAR_MS = 5000;
const READY_MS = 10_000;
const NOTE = 'processes.json';
/** `ulimit -f` of this shell counts blocks of 1,024 bytes. */
const BLOCK = 1024;

/** What is kept on the disk of a job that runs, for the start after a crash. */
interface Note {
  processes: Pick<Proc, 'pid' | 'started'>[];
}

export class MacSandbox implements SandboxRunner {
  readonly #clock: Clock;
  readonly #log: Logger;
  readonly #developer: string | null;
  readonly #running = new Set<{ stop: () => void; ended: Promise<unknown> }>();
  #holds = false;

  constructor(o: { clock: Clock; log: Logger; developer: string | null }) {
    this.#clock = o.clock;
    this.#log = o.log;
    this.#developer = o.developer;
  }

  available(): Promise<boolean> {
    return Promise.resolve(this.#holds);
  }
  /** Set by the canary alone. */
  holds(yes: boolean): void {
    this.#holds = yes;
  }

  async run(job: Job, signal: AbortSignal): Promise<JobResult> {
    if (!this.#holds) throw unavailable();
    return this.start(job, signal);
  }

  /** The same without the word of the canary, for the canary itself. */
  async start(job: Job, signal: AbortSignal): Promise<JobResult> {
    if (process.platform !== 'darwin' || !existsSync(SANDBOX)) throw unavailable();
    const stop = new AbortController();
    const parts = { clock: this.#clock, log: this.#log, developer: this.#developer };
    const run = new RunningJob(job, parts).run(AbortSignal.any([signal, stop.signal]));
    const mine = { stop: () => stop.abort(), ended: run.catch(() => undefined) };
    this.#running.add(mine);
    try {
      return await run;
    } finally {
      this.#running.delete(mine);
    }
  }

  /** Ends every job. */
  async stop(): Promise<void> {
    this.#holds = false;
    for (const { stop } of this.#running) stop();
    await Promise.all([...this.#running].map((j) => j.ended));
  }
}

/** As the common programs look for it, in both spellings. */
function wayOut({ host, port, username, password }: EgressCredential): Record<string, string> {
  const url = `http://${username}:${password}@${host}:${port}`;
  const names = ['http_proxy', 'https_proxy', 'all_proxy'].flatMap((n) => [n, n.toUpperCase()]);
  return { ...Object.fromEntries(names.map((n) => [n, url])), no_proxy: '', NO_PROXY: '' };
}

export const unavailable = (): XinuError =>
  new XinuError(
    'sandbox_unavailable',
    'commands are switched off, because the sandbox does not hold on this Mac. Nothing was run; the file tools work',
  );

interface Parts {
  clock: Clock;
  log: Logger;
  developer: string | null;
}

/** One job from its start to the proof that nothing of it is left. */
class RunningJob {
  readonly #job: Job;
  readonly #p: Parts;
  readonly #began: number;
  #known: Proc[] = [];
  #child: ChildProcess | null = null;
  #orders: Writable | null = null;
  #answers: ((line: string | null) => void)[] = [];
  #exit: number | null = null;
  /** Settles when the last of the output is on the disk. */
  #written: Promise<void> = Promise.resolve();
  /** The supervisor is gone, so nobody can be asked any more. */
  #alone = false;
  readonly #ended = Promise.withResolvers<void>();
  readonly #ready = Promise.withResolvers<boolean>();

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
      await watch;
      await this.#clear(why !== null);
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
      await rm(join(this.#job.folder, NOTE), { force: true });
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
    const { folder, reach, commandFile, cwd, limits, proxy } = this.#job;
    const env = { ...this.#job.env, ...(proxy === undefined ? {} : wayOut(proxy)) };
    const [rules, supervisor] = [join(folder, 'profile.sb'), join(folder, 'supervisor.sh')];
    const seen = { ...reach, readFiles: [...reach.readFiles, supervisor, commandFile] };
    // Paths can name what is private, so they stand in this file and not among the arguments (S2).
    writeFileSync(rules, profile(seen, this.#p.developer, proxy?.port), { mode: 0o600 });
    writeFileSync(supervisor, SUPERVISOR, { mode: 0o600 });
    // The system counts all processes of this account, not those of the job.
    const most = (await processes()).length + limits.processes;
    const blocks = Math.ceil(limits.writtenBytes / BLOCK);
    const args = ['-f', rules, BASH, '--noprofile', '--norc', supervisor, commandFile];
    const child = spawn(SANDBOX, [...args, String(blocks), String(most)], {
      ...{ cwd, env, detached: true },
      stdio: ['ignore', 'pipe', 'ignore', 'pipe', 'pipe'],
    });
    this.#child = child;
    child.on('error', () => this.#gone());
    child.on('exit', () => this.#gone());
    this.#orders = child.stdio[3] as Writable;
    // It may be gone before an order reaches it; `exit` says so.
    this.#orders.on('error', () => undefined);
    createInterface({ input: child.stdio[4] as Readable }).on('line', (l) => this.#heard(l));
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

  async #untilReady(): Promise<void> {
    const late = this.#p.clock.setTimer(READY_MS, () => this.#ready.resolve(false));
    const ready = await this.#ready.promise;
    late.cancel();
    if (!ready) throw unavailable();
  }

  #heard(line: string): void {
    const [word, rest = ''] = line.split(' ', 2);
    if (word === 'ready') return this.#ready.resolve(true);
    if (word === 'exit') {
      this.#exit = Number(rest);
      return this.#ended.resolve();
    }
    this.#answers.shift()?.(line);
  }

  #gone(): void {
    this.#alone = true;
    this.#ready.resolve(false);
    this.#ended.resolve();
    for (const answer of this.#answers.splice(0)) answer(null);
  }

  /** Null when nobody is there to answer. */
  #ask(order: string, pids: readonly number[]): Promise<string | null> {
    if (this.#alone || this.#orders === null) return Promise.resolve(null);
    const { promise, resolve } = Promise.withResolvers<string | null>();
    this.#answers.push(resolve);
    this.#orders.write(`${order} ${pids.join(' ')}\n`);
    return promise;
  }

  /** The processes of this job, each proved by the sandbox, or by what was proved before when nobody can be asked. */
  async #members(): Promise<Proc[]> {
    const all = await processes();
    const own = this.#child?.pid;
    // Anything older than the job is none of it. The start of a process is known to the second.
    const young = all.filter((p) => p.pid !== own && startOf(p) >= this.#began - 1000);
    const answer = await this.#ask(
      'probe',
      young.map((p) => p.pid),
    );
    if (answer === null) {
      const known = (p: Proc): boolean => this.#known.some((k) => k.pid === p.pid && k.started === p.started);
      return young.filter((p) => known(p) || p.pgid === own || known({ ...p, pid: p.ppid }));
    }
    const pids = new Set(answer.split(' ').slice(1).map(Number));
    return young.filter((p) => pids.has(p.pid));
  }

  #remember(members: Proc[]): void {
    this.#known = members;
    const own = this.#child?.pid;
    const note: Note = { processes: members.map(({ pid, started }) => ({ pid, started })) };
    if (own !== undefined) note.processes.push({ pid: own, started: this.#startOfOwn ?? '' });
    const path = join(this.#job.folder, NOTE);
    writeFileSync(`${path}.new`, JSON.stringify(note), { mode: 0o600 });
    renameSync(`${path}.new`, path);
  }
  #startOfOwn: string | null = null;

  async #watch(over: (why: StoppedBy) => void, signal: AbortSignal): Promise<void> {
    const { limits, reach } = this.#job;
    const own = this.#child?.pid;
    this.#startOfOwn = (await processes()).find((p) => p.pid === own)?.started ?? null;
    const before = await sizeOf(reach.writeRoots);
    while (!signal.aborted) {
      const members = await this.#members();
      this.#remember(members);
      // One of them is the shell that waits for the command.
      if (members.length > limits.processes + 1) over('processes');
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

  /** Rule 24. It returns when a look finds nothing of the job, and says a fault when that never happens. */
  async #clear(stopped: boolean): Promise<void> {
    if (this.#child?.pid === undefined) return;
    const { clock, log } = this.#p;
    if (stopped && !this.#alone) {
      await this.#signal('TERM', await this.#members());
      for (const until = clock.now() + GRACE_MS; clock.now() < until; await this.#wait(100))
        if ((await this.#members()).length === 0) break;
    }
    const until = clock.now() + CLEAR_MS;
    let left = await this.#members();
    for (; left.length > 0 && clock.now() < until; left = await this.#members()) {
      await this.#signal('KILL', left);
      await this.#wait(50);
    }
    if (left.length > 0)
      log.error('shell.survivors', new XinuError('tool_failed', 'processes of a job could not be ended'), {
        count: left.length,
      });
    // With nothing left to look after, the supervisor ends when its orders do.
    this.#orders?.end();
    if (!this.#alone) {
      const gone = new Promise<void>((resolve) => this.#child?.once('exit', () => resolve()));
      await Promise.race([gone, this.#wait(1000)]);
      if (this.#child.exitCode === null && this.#child.signalCode === null) this.#child.kill('SIGKILL');
    }
    // Whoever could still write is gone, so the pipe ends by itself; only a survivor could hold it open.
    await Promise.race([this.#written, this.#wait(1000)]);
    for (const stream of [this.#child.stdout, this.#child.stdio[4] as Readable]) stream?.destroy();
  }

  async #signal(name: 'TERM' | 'KILL', members: readonly Proc[]): Promise<void> {
    if (members.length === 0) return;
    const sent = await this.#ask(
      name,
      members.map((p) => p.pid),
    );
    if (sent !== null) return;
    const now = await processes();
    for (const p of members) endExactly(p, now);
  }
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

/** After a crash: ends what the jobs of the last daemon left, by id and start time together. */
export async function endLeftovers(workspaces: string, log: Logger): Promise<number> {
  const notes = (await readdir(workspaces, { withFileTypes: true, recursive: false }).catch(() => []))
    .filter((e) => e.isDirectory())
    .map((e) => join(workspaces, e.name, 'jobs'));
  let ended = 0;
  for (const jobs of notes)
    for (const job of await readdir(jobs).catch(() => [])) {
      const path = join(jobs, job, NOTE);
      if (!existsSync(path)) continue;
      try {
        const { processes: known } = JSON.parse(readFileSync(path, 'utf8')) as Note;
        const now = await processes();
        for (const p of known) if (endExactly(p, now)) ended += 1;
      } catch (e) {
        log.error('shell.leftovers', e);
      }
      await rm(join(dirname(path), NOTE), { force: true });
    }
  return ended;
}
