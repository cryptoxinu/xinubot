import type { ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, createReadStream, rmSync, statSync } from 'node:fs';
import { request } from 'node:http';
import { XinuError } from '../../errors.ts';
import type { Logger } from '../../log.ts';
import type { Clock } from '../../ports.ts';
import { DIMENSIONS, type Embedder } from '../types.ts';
import { residentKb, sandboxed } from './sandbox.ts';

export const SLEEP_MS = 5 * 60_000;
const START_MS = 20_000;
const LOOK_MS = 25;
const MEMORY_MS = 30_000;
const MOST_KB = 400 * 1024;
const TRIES = 3;
const TRIES_MS = 10 * 60_000;
/** A path of a Unix socket has at most this many bytes on macOS, with the zero at its end. */
const MOST_SOCKET = 103;

/** What the build names: the program, the model file with its digest, and the number under which vectors are kept. */
export interface PinnedModel {
  model: number;
  program: string;
  file: string;
  sha256: string;
  /** How the numbers of the words become those of the text. */
  pooling?: 'mean' | 'cls';
}
export interface ChildParts {
  clock: Clock;
  log: () => Logger;
  /** Null: this build came without them. */
  pinned: PinnedModel | null;
  socket: string;
  /** The program answers; it has gone. */
  woken: () => void;
  slept: () => void;
  /** The one line of the health report; null when all is well. */
  report: (why: string | null) => void;
  /** Starts the program. A test starts another one in its place. */
  start?: (p: PinnedModel, socket: string) => ChildProcess;
  memory?: (pid: number) => Promise<number>;
}

/**
 * The embedder: a program of its own that starts when a question may come and ends five minutes after its last use. It
 * has no network, no port and nothing to write to but its socket, and texts reach it over that and never as arguments.
 * With no file, a wrong one or a program that fails, `embed` throws and recall goes on by words (rules 39 and 40).
 */
export class EmbedderChild implements Embedder {
  readonly model: number;
  readonly #p: ChildParts;
  #child: ChildProcess | null = null;
  #starting = false;
  #up = false;
  #stopped = false;
  #used = 0;
  #sleep: { cancel(): void } | null = null;
  #failed: number[] = [];
  /** The size and time of the file whose digest was right. */
  #checked = '';

  constructor(p: ChildParts) {
    this.#p = p;
    this.model = p.pinned?.model ?? 0;
    if (p.pinned === null) p.report('memory finds by words alone: this build has no embedding model');
  }

  get pid(): number | undefined {
    return this.#child?.pid;
  }

  wake(): void {
    this.#touch();
    if (this.#starting || this.#child !== null || this.#stopped || this.#p.pinned === null) return;
    const now = this.#p.clock.elapsed();
    this.#failed = this.#failed.filter((at) => now - at < TRIES_MS);
    if (this.#failed.length >= TRIES) {
      this.#stopped = true;
      this.#p.report('memory finds by words alone: the embedding program does not start');
      return;
    }
    // Set before the first wait, so that a second sign of a question does not start a second one.
    this.#starting = true;
    void this.#start(this.#p.pinned).then(() => {
      this.#starting = false;
      // Told only now: one that is sent to rest and woken again on this word must start again.
      if (this.#up) this.#p.woken();
    });
  }

  async embed(texts: string[], signal: AbortSignal): Promise<Int8Array[]> {
    if (!this.#up) throw new XinuError('tool_failed', 'the embedder is not awake');
    this.#touch();
    const answer = (await this.#post(
      '/v1/embeddings',
      { input: texts, encoding_format: 'base64' },
      signal,
    )) as {
      data: { index: number; embedding: string }[];
    };
    const out: Int8Array[] = [];
    for (const d of answer.data) out[d.index] = wholeNumbers(Buffer.from(d.embedding, 'base64'));
    if (texts.some((_, i) => out[i] === undefined))
      throw new XinuError('tool_failed', 'the embedder left a text out');
    this.#touch();
    return out;
  }

  /** Gives its memory back now. The next question starts it again. */
  rest(): void {
    this.#end();
  }

  /** At the end of the daemon. */
  stop(): void {
    this.#stopped = true;
    this.#end();
  }

  #touch(): void {
    this.#used = this.#p.clock.elapsed();
    if (this.#sleep !== null || this.#child === null) return;
    this.#rest(SLEEP_MS);
  }
  #rest(ms: number): void {
    this.#sleep = this.#p.clock.setTimer(ms, () => {
      this.#sleep = null;
      const left = this.#used + SLEEP_MS - this.#p.clock.elapsed();
      if (left > 0) this.#rest(left);
      else this.#end();
    });
  }

  async #start(pinned: PinnedModel): Promise<void> {
    const { clock, log, socket } = this.#p;
    let child: ChildProcess | null = null;
    try {
      if (Buffer.byteLength(socket) > MOST_SOCKET)
        throw new XinuError('invalid_argument', 'the path of the data folder is too long for a socket');
      if (!(await this.#isRight(pinned))) {
        this.#stopped = true;
        this.#p.report('memory finds by words alone: the file of the embedding model is missing or changed');
        return;
      }
      if (this.#stopped) return;
      rmSync(socket, { force: true });
      const starting = (this.#p.start ?? sandboxed)(pinned, socket);
      child = starting;
      this.#child = child;
      child.once('error', () => this.#gone(starting));
      child.once('exit', () => this.#gone(starting));
      this.#touch();
      const until = clock.elapsed() + START_MS;
      while (this.#child === child) {
        if (await this.#answers()) break;
        if (clock.elapsed() > until) throw new XinuError('timeout', 'the embedder did not answer');
        await new Promise<void>((go) => clock.setTimer(LOOK_MS, go));
      }
      if (this.#child !== child) return;
      chmodSync(socket, 0o600);
      this.#up = true;
      this.#p.report(null);
      this.#watch(child);
    } catch (e) {
      log().error('memory.embedder', e);
      if (child === null) this.#failed.push(clock.elapsed());
      else if (this.#child === child) this.#end(true);
    }
  }

  /** Read whole before the first use, and again when its size or time is another. */
  async #isRight(p: PinnedModel): Promise<boolean> {
    try {
      const { size, mtimeMs } = statSync(p.file);
      const look = `${size} ${mtimeMs}`;
      if (look === this.#checked) return true;
      const hash = createHash('sha256');
      for await (const part of createReadStream(p.file)) hash.update(part as Buffer);
      if (hash.digest('hex') !== p.sha256) return false;
      this.#checked = look;
      return true;
    } catch (e) {
      this.#p.log().error('memory.model_file', e);
      return false;
    }
  }

  /** It ended by itself, or never began. */
  #gone(child: ChildProcess): void {
    if (this.#child !== child) return;
    this.#end(true);
  }
  #end(failed = false): void {
    const child = this.#child;
    this.#child = null;
    this.#sleep?.cancel();
    this.#sleep = null;
    if (failed) this.#failed.push(this.#p.clock.elapsed());
    if (this.#up) {
      this.#up = false;
      this.#p.slept();
    }
    if (child !== null && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    rmSync(this.#p.socket, { force: true });
  }

  #watch(child: ChildProcess): void {
    this.#p.clock.setTimer(MEMORY_MS, () => {
      if (this.#child !== child || child.pid === undefined) return;
      (this.#p.memory ?? residentKb)(child.pid)
        .then((kb) => {
          if (this.#child !== child) return;
          if (kb > MOST_KB) this.#end();
          else this.#watch(child);
        })
        .catch((e: unknown) => this.#p.log().error('memory.embedder', e));
    });
  }

  async #answers(): Promise<boolean> {
    const stop = new AbortController();
    const timer = this.#p.clock.setTimer(1_000, () => stop.abort());
    try {
      await this.#post('/health', null, stop.signal);
      return true;
    } catch {
      // Not yet: it opens its socket before it has read the model, and says so with an error.
      return false;
    } finally {
      timer.cancel();
    }
  }
  #post(path: string, body: unknown, signal: AbortSignal): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const q = request(
        {
          ...{ socketPath: this.#p.socket, path, signal, method: body === null ? 'GET' : 'POST' },
          headers: { 'content-type': 'application/json' },
        },
        (r) => {
          const parts: Buffer[] = [];
          r.on('data', (b: Buffer) => parts.push(b));
          r.on('error', reject);
          r.on('end', () => {
            // Its own words are not passed on: they may repeat the text that was sent.
            if (r.statusCode !== 200)
              return reject(new XinuError('tool_failed', `the embedder answered ${r.statusCode ?? 0}`));
            try {
              resolve(JSON.parse(Buffer.concat(parts).toString('utf8')));
            } catch {
              reject(new XinuError('tool_failed', 'the embedder gave no JSON'));
            }
          });
        },
      );
      q.on('error', reject);
      q.end(body === null ? undefined : JSON.stringify(body));
    });
  }
}

/** 384 numbers of a unit vector in one byte each. */
export function wholeNumbers(b: Buffer): Int8Array {
  if (b.length !== DIMENSIONS * 4) throw new XinuError('tool_failed', 'the embedder gave another size');
  const v = new Float64Array(DIMENSIONS);
  for (let i = 0; i < DIMENSIONS; i++) v[i] = b.readFloatLE(i * 4);
  // The same scale for all, so that the fronts of two vectors compare without their lengths.
  return Int8Array.from(v, (x) => Math.max(-127, Math.min(127, Math.round(x * SCALE))));
}
const SCALE = 400;
