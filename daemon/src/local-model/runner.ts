import type { ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, createReadStream, rmSync, statSync } from 'node:fs';
import { request } from 'node:http';
import { XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';
import { type ModelFiles, residentKb } from './sandbox.ts';

const LOOK_MS = 25;
const HEALTH_MS = 1_000;
const MEMORY_MS = 30_000;
const TRIES = 3;
const TRIES_MS = 10 * 60_000;
/** A path of a Unix socket has at most this many bytes on macOS, with the zero at its end. */
const MOST_SOCKET = 103;
const READ_AT_ONCE = 4 * 1024 * 1024;

/**
 * Why there is no program. `missing`: the build came without it. `changed`: its file is gone or another one. `memory`:
 * this Mac is short of it. `fails`: three times in ten minutes it did not start or gave no answer.
 */
export type ModelFault = 'missing' | 'changed' | 'memory' | 'fails';

export interface RunnerParts {
  clock: Clock;
  log: () => Logger;
  /** As a line of the log and an error name it: "the embedder". */
  name: string;
  /** Of the lines in the log: "memory.embedder". */
  event: string;
  /** Null: this build came without them. */
  pinned: ModelFiles | null;
  socket: string;
  /** It ends so long after its last use. */
  restMs: number;
  /** So long it may take until it answers. */
  startMs: number;
  /** Above this it is ended, and the next use starts another one. */
  mostKb: number;
  start: () => ChildProcess;
  memory?: ((pid: number) => Promise<number>) | undefined;
  /** Asked before each start and while it runs: false when this Mac has no room for it now. */
  hasRoom?: () => Promise<boolean>;
  /** The program answers; it has gone. */
  woken?: () => void;
  slept?: () => void;
}

interface Run {
  child: ChildProcess | null;
  /** Settles when it answers, or when it never will. */
  up: Promise<void>;
}

/**
 * A model on this Mac: a program of its own that starts when it is wanted and ends some minutes after its last use, so
 * it costs nothing at rest. It has no network, no port and nothing to write to but its socket; texts reach it over that
 * and never as arguments, and nothing of them is logged. Its file is compared with the digest before the program sees it.
 */
export class ModelRunner {
  readonly #p: RunnerParts;
  #run: Run | null = null;
  #up = false;
  #fault: ModelFault | null;
  #stopped = false;
  #used = 0;
  #rest: { cancel(): void } | null = null;
  #failed: number[] = [];
  /** The size and time of the file whose digest was right. */
  #checked = '';

  constructor(p: RunnerParts) {
    this.#p = p;
    this.#fault = p.pinned === null ? 'missing' : null;
  }

  get fault(): ModelFault | null {
    // What does not run may do so later. A file that is not there or is another one does not come by waiting.
    if (this.#fault === 'fails' && this.#tries() < TRIES) this.#fault = null;
    return this.#fault ?? (this.#tries() >= TRIES ? 'fails' : null);
  }
  get isUp(): boolean {
    return this.#up;
  }
  get pid(): number | undefined {
    return this.#run?.child?.pid;
  }

  /** Settles when the program answers, whoever started it. Null: `fault` or the end of the daemon forbids a start. */
  start(): Promise<void> | null {
    const { pinned } = this.#p;
    if (this.#stopped || pinned === null || this.#fault === 'changed') return null;
    if (this.#run !== null) {
      this.touch();
      return this.#run.up;
    }
    if (this.#tries() >= TRIES) {
      this.#fault = 'fails';
      return null;
    }
    // Set before the first wait, so that a second wish does not start a second one.
    const run: Run = { child: null, up: Promise.resolve() };
    this.#run = run;
    run.up = this.#begin(run, pinned);
    run.up.catch(() => undefined);
    return run.up;
  }

  /** It is in use, so its rest begins anew. */
  touch(): void {
    this.#used = this.#p.clock.elapsed();
    if (this.#rest === null && this.pid !== undefined) this.#sleep(this.#p.restMs);
  }

  /** Gives its memory back now. The next use starts it again. */
  rest(): void {
    this.#end();
  }

  /** For good: at the end of the daemon, or when its user wants no other try. */
  stop(): void {
    this.#stopped = true;
    this.#end();
  }

  #tries(): number {
    const now = this.#p.clock.elapsed();
    this.#failed = this.#failed.filter((at) => now - at < TRIES_MS);
    return this.#failed.length;
  }

  async #begin(run: Run, pinned: ModelFiles): Promise<void> {
    const { clock, log, socket, name, event } = this.#p;
    let isFailure = true;
    const refuse = (why: ModelFault, what: string): never => {
      this.#fault = why;
      isFailure = false;
      throw failed(what);
    };
    try {
      if (Buffer.byteLength(socket) > MOST_SOCKET)
        throw new XinuError('invalid_argument', 'the path of the data folder is too long for a socket');
      if (!(await this.#isRight(pinned))) refuse('changed', `the file of ${name} is missing or changed`);
      if (!((await this.#p.hasRoom?.()) ?? true)) refuse('memory', 'this Mac is short of memory');
      this.#fault = null;
      if (this.#run !== run) throw failed(`${name} is not wanted any more`);
      rmSync(socket, { force: true });
      const child = this.#p.start();
      run.child = child;
      const gone = (): void => {
        if (this.#run === run) this.#end(true);
      };
      child.once('error', gone);
      child.once('exit', gone);
      this.touch();
      const until = clock.elapsed() + this.#p.startMs;
      while (this.#run === run && !(await this.#answers())) {
        if (clock.elapsed() > until) throw new XinuError('timeout', `${name} did not answer`);
        await new Promise<void>((go) => clock.setTimer(LOOK_MS, go));
      }
      if (this.#run !== run) throw failed(`${name} has ended`);
      chmodSync(socket, 0o600);
      this.#up = true;
      this.#watch(run, child);
      this.#p.woken?.();
    } catch (e) {
      // After `stop` nobody waits for it.
      if (!this.#stopped) log().error(event, e);
      if (this.#run === run) this.#end(isFailure);
      throw e;
    }
  }

  /** Read whole before the first use, and again when its size or time is another. */
  async #isRight(p: ModelFiles): Promise<boolean> {
    try {
      const { size, mtimeMs } = statSync(p.file);
      const look = `${size} ${mtimeMs}`;
      if (look === this.#checked) return true;
      const hash = createHash('sha256');
      for await (const part of createReadStream(p.file, { highWaterMark: READ_AT_ONCE }))
        hash.update(part as Buffer);
      if (hash.digest('hex') !== p.sha256) return false;
      this.#checked = look;
      return true;
    } catch (e) {
      this.#p.log().error(this.#p.event, e);
      return false;
    }
  }

  #sleep(ms: number): void {
    this.#rest = this.#p.clock.setTimer(ms, () => {
      this.#rest = null;
      const left = this.#used + this.#p.restMs - this.#p.clock.elapsed();
      if (left > 0) this.#sleep(left);
      else this.#end();
    });
  }
  #end(isFailure = false): void {
    const child = this.#run?.child ?? null;
    this.#run = null;
    this.#rest?.cancel();
    this.#rest = null;
    if (isFailure) this.#failed.push(this.#p.clock.elapsed());
    if (this.#up) {
      this.#up = false;
      this.#p.slept?.();
    }
    if (child !== null && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    rmSync(this.#p.socket, { force: true });
  }
  #watch(run: Run, child: ChildProcess): void {
    this.#p.clock.setTimer(MEMORY_MS, () => void this.#look(run, child));
  }
  /** A look that fails says nothing about the program, so the next one follows all the same. */
  async #look(run: Run, child: ChildProcess): Promise<void> {
    const { pid } = child;
    if (this.#run !== run || pid === undefined) return;
    const { name, event, log, mostKb, memory = residentKb } = this.#p;
    const or = async <T>(work: () => Promise<T> | undefined, without: T): Promise<T> => {
      try {
        return (await work()) ?? without;
      } catch (e) {
        log().error(event, e);
        return without;
      }
    };
    const [kb, hasRoom] = [await or(() => memory(pid), 0), await or(() => this.#p.hasRoom?.(), true)];
    if (this.#run !== run) return;
    if (kb > mostKb) {
      // One that does so each time is no use, and Health has to say it.
      log().error(event, failed(`${name} took ${Math.round(kb / 1024)} MB`));
      this.#end(true);
    } else if (!hasRoom) {
      // Others need it more. It is no fault of the program, and the next use asks again.
      log().error(event, failed(`${name} has ended, as this Mac is short of memory`));
      this.#fault = 'memory';
      this.#end();
    } else this.#watch(run, child);
  }

  async #answers(): Promise<boolean> {
    try {
      await this.within(HEALTH_MS, (signal) => this.ask('/health', null, signal));
      return true;
    } catch {
      // Not yet: it opens its socket before it has read the model, and says so with an error.
      return false;
    }
  }

  /** Work that is given up after so long. */
  async within<T>(ms: number, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const stop = new AbortController();
    const timer = this.#p.clock.setTimer(ms, () => stop.abort());
    try {
      return await work(stop.signal);
    } finally {
      timer.cancel();
    }
  }
  /**
   * A question to a program that is up. When it has no good answer, or none within `ms`, it is ended and that counts as
   * a start that failed: one that hangs would hold up all that comes, and one that only makes errors runs for nothing.
   * `signal`: whoever asked wants the answer no more, which is no fault of the program.
   */
  async answer(path: string, body: unknown, ms: number, signal?: AbortSignal): Promise<unknown> {
    const run = this.#run;
    const given = signal === undefined ? [] : [signal];
    try {
      return await this.within(ms, (late) => this.ask(path, body, AbortSignal.any([late, ...given])));
    } catch (e) {
      if (signal?.aborted !== true && !isRefused(e) && run !== null && this.#run === run) {
        this.#p.log().error(this.#p.event, e);
        this.#end(true);
      }
      throw e;
    }
  }
  /** One question over the socket. Nothing that the program says of an error is passed on: it may repeat the text. */
  ask(path: string, body: unknown, signal: AbortSignal): Promise<unknown> {
    const { name, socket } = this.#p;
    return new Promise((resolve, reject) => {
      const lost = (): void => reject(failed(`${name} could not be asked`));
      const q = request(
        {
          ...{ socketPath: socket, path, signal, method: body === null ? 'GET' : 'POST' },
          headers: { 'content-type': 'application/json' },
        },
        (r) => {
          const parts: Buffer[] = [];
          r.on('data', (b: Buffer) => parts.push(b));
          r.on('error', lost);
          r.on('end', () => {
            const status = r.statusCode ?? 0;
            if (status !== 200) return reject(failed(`${name} answered ${status}`, { status }));
            try {
              resolve(JSON.parse(Buffer.concat(parts).toString('utf8')));
            } catch {
              reject(failed(`${name} gave no JSON`));
            }
            for (const part of parts) part.fill(0);
          });
        },
      );
      q.on('error', lost);
      const bytes = body === null ? undefined : Buffer.from(JSON.stringify(body));
      q.end(bytes, () => bytes?.fill(0));
    });
  }
}

const failed = (what: string, details?: { status: number }): XinuError =>
  new XinuError('tool_failed', what, details);
/** The program works and this question was a wrong one. */
const isRefused = (e: unknown): boolean => {
  const status = e instanceof XinuError ? e.details?.['status'] : undefined;
  return typeof status === 'number' && status >= 400 && status < 500;
};
