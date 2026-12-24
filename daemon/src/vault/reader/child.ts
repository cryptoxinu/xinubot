import type { ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, createReadStream, rmSync, statSync } from 'node:fs';
import { request } from 'node:http';
import { XinuError } from '../../errors.ts';
import type { Logger } from '../../log.ts';
import type { Clock } from '../../ports.ts';
import { HOW, type Said, question } from './ask.ts';
import { type PinnedReader, memoryPressure, residentKb, sandboxed } from './sandbox.ts';

/** It ends so long after its last use (R-312, step 4). */
export const REST_MS = 10 * 60_000;
const START_MS = 30_000;
const ANSWER_MS = 20_000;
const LOOK_MS = 25;
const MEMORY_MS = 30_000;
const MOST_KB = 4 * 1024 * 1024;
const NORMAL = 1;
const TRIES = 3;
const TRIES_MS = 10 * 60_000;
/** A path of a Unix socket has at most this many bytes on macOS, with the zero at its end. */
const MOST_SOCKET = 103;
const MOST_TOKENS = 300;

/** Who reads what code could not decide. */
export interface VaultReader {
  /** The owner begins to type or speak, so a message may come. */
  wake(): void;
  /** What the small model answers. It is text of a stranger: only `marks` may make something of it. */
  read(said: Said): Promise<string>;
  /** Why there is no answer to be had now, for the owner; null while one can come. */
  readonly why: ReaderFault | null;
}
/** `missing`: the build came without it. `changed`: another file. `memory`: this Mac is short of it. `fails`: it does not run. */
export type ReaderFault = 'missing' | 'changed' | 'memory' | 'fails';

export interface ReaderParts {
  clock: Clock;
  log: () => Logger;
  /** Null: this build came without them. */
  pinned: PinnedReader | null;
  socket: string;
  /** Starts the program. A test starts another one in its place. */
  start?: (p: PinnedReader, socket: string) => ChildProcess;
  memory?: (pid: number) => Promise<number>;
  pressure?: () => Promise<number>;
}

interface Running {
  child: ChildProcess;
  /** Settles when it answers, or when it never will. */
  up: Promise<void>;
}

/**
 * The reader: a program of its own that starts when a message may come and ends ten minutes after its last use, so it
 * costs nothing at rest. It has no network, no port and nothing to write to but its socket; the words of a message reach
 * it over that, never as an argument, and nothing of them is logged.
 */
export class ReaderChild implements VaultReader {
  readonly #p: ReaderParts;
  #running: Running | null = null;
  #used = 0;
  #rest: { cancel(): void } | null = null;
  #failed: number[] = [];
  #why: ReaderFault | null;
  #stopped = false;
  /** The size and time of the file whose digest was right. */
  #checked = '';
  /** One message at a time: the program has one place. */
  #line: Promise<unknown> = Promise.resolve();

  constructor(p: ReaderParts) {
    this.#p = p;
    this.#why = p.pinned === null ? 'missing' : null;
  }

  get why(): ReaderFault | null {
    // What does not run may do so later. A file that is not there or is another one does not come by waiting.
    if (this.#why === 'fails' && this.#tries() < TRIES) this.#why = null;
    return this.#why;
  }
  get pid(): number | undefined {
    return this.#running?.child.pid;
  }

  wake(): void {
    this.#start()?.up.catch(() => undefined);
  }

  async read(said: Said): Promise<string> {
    const running = this.#start();
    if (running === null) throw gone();
    const answer = this.#line.then(async () => {
      await running.up;
      this.#touch();
      const out = await this.#ask(said);
      this.#touch();
      return out;
    });
    this.#line = answer.catch(() => undefined);
    return answer;
  }

  /** At the end of the daemon. */
  stop(): void {
    this.#stopped = true;
    this.#end();
  }

  #tries(): number {
    const now = this.#p.clock.elapsed();
    this.#failed = this.#failed.filter((at) => now - at < TRIES_MS);
    return this.#failed.length;
  }

  #start(): Running | null {
    const { pinned } = this.#p;
    if (this.#stopped || pinned === null || this.#why === 'missing' || this.#why === 'changed') return null;
    if (this.#running !== null) {
      this.#touch();
      return this.#running;
    }
    if (this.#tries() >= TRIES) {
      this.#why = 'fails';
      return null;
    }
    const { socket, log } = this.#p;
    if (Buffer.byteLength(socket) > MOST_SOCKET) {
      this.#why = 'fails';
      log().error(
        'vault.reader',
        new XinuError('invalid_argument', 'the path of the data folder is too long for a socket'),
      );
      return null;
    }
    let child: ChildProcess;
    try {
      rmSync(socket, { force: true });
      child = (this.#p.start ?? sandboxed)(pinned, socket);
    } catch (e) {
      log().error('vault.reader', e);
      this.#failed.push(this.#p.clock.elapsed());
      return null;
    }
    const gone = Promise.withResolvers<never>();
    const lost = (): void => {
      gone.reject(failed('the reader has ended'));
      if (this.#running?.child === child) this.#end(true);
    };
    child.once('error', lost);
    child.once('exit', lost);
    // The program reads the file while it is checked, and is asked nothing before it was the right one.
    const up = Promise.race([
      Promise.all([this.#comes(child), this.#isRight(pinned), this.#hasRoom()]),
      gone.promise,
    ]).then(
      () => {
        this.#why = null;
        chmodSync(socket, 0o600);
        this.#watch(child);
      },
      (e: unknown) => {
        log().error('vault.reader', e);
        if (this.#running?.child === child) this.#end(this.#why === null);
        throw e;
      },
    );
    gone.promise.catch(() => undefined);
    up.catch(() => undefined);
    this.#running = { child, up };
    this.#touch();
    // The words of the question are the same each time, so they are read before the first message comes.
    this.#line = this.#line.then(() => up.then(() => this.#ask({ text: '.' }))).catch(() => undefined);
    return this.#running;
  }

  async #comes(child: ChildProcess): Promise<void> {
    const { clock } = this.#p;
    const until = clock.elapsed() + START_MS;
    while (child.exitCode === null && child.signalCode === null && !child.killed) {
      if (await this.#answers()) return;
      if (clock.elapsed() > until || this.#stopped) break;
      await new Promise<void>((go) => clock.setTimer(LOOK_MS, go));
    }
    throw failed('the reader did not answer');
  }
  async #hasRoom(): Promise<void> {
    const level = await (this.#p.pressure ?? memoryPressure)().catch(() => NORMAL);
    if (level <= NORMAL) {
      if (this.#why === 'memory') this.#why = null;
      return;
    }
    this.#why = 'memory';
    throw failed('this Mac is short of memory');
  }
  /** Read whole before the first use, and again when its size or time is another. */
  async #isRight(p: PinnedReader): Promise<void> {
    const { size, mtimeMs } = statSync(p.file);
    const look = `${size} ${mtimeMs}`;
    if (look === this.#checked) return;
    const hash = createHash('sha256');
    for await (const part of createReadStream(p.file, { highWaterMark: 4 * 1024 * 1024 }))
      hash.update(part as Buffer);
    if (hash.digest('hex') !== p.sha256) {
      this.#why = 'changed';
      throw failed('the file of the reader is another one');
    }
    this.#checked = look;
  }

  #touch(): void {
    this.#used = this.#p.clock.elapsed();
    if (this.#rest === null && this.#running !== null) this.#sleep(REST_MS);
  }
  #sleep(ms: number): void {
    this.#rest = this.#p.clock.setTimer(ms, () => {
      this.#rest = null;
      const left = this.#used + REST_MS - this.#p.clock.elapsed();
      if (left > 0) this.#sleep(left);
      else this.#end();
    });
  }
  #end(isFailure = false): void {
    const child = this.#running?.child;
    this.#running = null;
    this.#rest?.cancel();
    this.#rest = null;
    if (isFailure) this.#failed.push(this.#p.clock.elapsed());
    if (child !== undefined && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    rmSync(this.#p.socket, { force: true });
  }
  #watch(child: ChildProcess): void {
    this.#p.clock.setTimer(MEMORY_MS, () => {
      if (this.#running?.child !== child || child.pid === undefined) return;
      (this.#p.memory ?? residentKb)(child.pid)
        .then((kb) => {
          if (this.#running?.child !== child) return;
          if (kb > MOST_KB) this.#end();
          else this.#watch(child);
        })
        .catch((e: unknown) => this.#p.log().error('vault.reader_memory', e));
    });
  }

  async #answers(): Promise<boolean> {
    try {
      await this.#post('/health', null, 1_000);
      return true;
    } catch {
      // Not yet: it opens its socket before it has read the model, and says so with an error.
      return false;
    }
  }
  async #ask(said: Said): Promise<string> {
    const body = {
      messages: [
        { role: 'system', content: HOW },
        { role: 'user', content: question(said) },
      ],
      ...{ temperature: 0, max_tokens: MOST_TOKENS, cache_prompt: true },
      chat_template_kwargs: { enable_thinking: false },
    };
    const answer = (await this.#post('/v1/chat/completions', body, ANSWER_MS)) as {
      choices?: { message?: { content?: unknown } }[];
    };
    const words = answer.choices?.[0]?.message?.content;
    if (typeof words !== 'string') throw failed('the reader gave no text');
    return words;
  }
  #post(path: string, body: unknown, ms: number): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const stop = new AbortController();
      const timer = this.#p.clock.setTimer(ms, () => stop.abort());
      const end = (e: Error): void => {
        timer.cancel();
        reject(e);
      };
      const q = request(
        {
          ...{
            socketPath: this.#p.socket,
            path,
            signal: stop.signal,
            method: body === null ? 'GET' : 'POST',
          },
          headers: { 'content-type': 'application/json' },
        },
        (r) => {
          const parts: Buffer[] = [];
          r.on('data', (b: Buffer) => parts.push(b));
          r.on('error', end);
          r.on('end', () => {
            timer.cancel();
            // Its own words are not passed on: they may repeat the message.
            if (r.statusCode !== 200) return reject(failed(`the reader answered ${r.statusCode ?? 0}`));
            try {
              resolve(JSON.parse(Buffer.concat(parts).toString('utf8')));
            } catch {
              reject(failed('the reader gave no JSON'));
            }
            for (const part of parts) part.fill(0);
          });
        },
      );
      q.on('error', () => end(failed('the reader could not be asked')));
      const bytes = body === null ? undefined : Buffer.from(JSON.stringify(body));
      q.end(bytes, () => bytes?.fill(0));
    });
  }
}

const failed = (what: string): XinuError => new XinuError('tool_failed', what);
const gone = (): XinuError => failed('there is no reader');
