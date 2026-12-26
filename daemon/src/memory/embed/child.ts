import type { ChildProcess } from 'node:child_process';
import { XinuError } from '../../errors.ts';
import { ModelRunner } from '../../local-model/runner.ts';
import { type ModelFiles, sandboxed } from '../../local-model/sandbox.ts';
import type { Logger } from '../../log.ts';
import type { Clock } from '../../ports.ts';
import { DIMENSIONS, type Embedder } from '../types.ts';

export const SLEEP_MS = 5 * 60_000;
const START_MS = 20_000;
/** For the longest batch on a busy Mac. Whoever waits for a question gives up long before. */
const ANSWER_MS = 60_000;
const MOST_KB = 400 * 1024;

/** The program, the model file with its digest, and the number under which vectors are kept. */
export interface PinnedModel extends ModelFiles {
  model: number;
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
 * Two threads (R-300). A thread too many waits at every step for a processor: with four on a Mac of three, a batch took
 * 40 seconds in place of one and a half, and no question had its vector in time. Beside a build machine every Mac is so.
 */
export const FLAGS = [
  ...['--embedding', '--device', 'none', '-ngl', '0', '-c', '2048', '-np', '1'],
  ...['-b', '2048', '-ub', '2048', '-t', '2'],
];
const embedderIn = (p: PinnedModel, socket: string): ChildProcess =>
  sandboxed(p, socket, ['--pooling', p.pooling ?? 'mean', ...FLAGS]);

/**
 * The embedder: a program of its own that starts when a question may come and ends five minutes after its last use
 * (`ModelRunner`). With no file, a wrong one or a program that fails, `embed` throws and recall goes on by words
 * (rules 39 and 40).
 */
export class EmbedderChild implements Embedder {
  readonly model: number;
  readonly #runner: ModelRunner;
  readonly #report: ChildParts['report'];
  #isOver = false;

  constructor(p: ChildParts) {
    const { pinned, socket } = p;
    this.model = pinned?.model ?? 0;
    this.#report = p.report;
    this.#runner = new ModelRunner({
      ...{ clock: p.clock, log: p.log, name: 'the embedder', event: 'memory.embedder' },
      ...{ pinned, socket, restMs: SLEEP_MS, startMs: START_MS, mostKb: MOST_KB, memory: p.memory },
      start: () => (p.start ?? embedderIn)(pinned!, socket),
      woken: () => {
        p.report(null);
        p.woken();
      },
      slept: p.slept,
    });
    if (pinned === null) this.#ends('this build has no embedding model');
  }

  get pid(): number | undefined {
    return this.#runner.pid;
  }

  wake(): void {
    if (this.#isOver) return;
    const up = this.#runner.start();
    if (up === null) this.#ends('the embedding program does not start');
    else
      up.catch(() => {
        if (this.#runner.fault === 'changed')
          this.#ends('the file of the embedding model is missing or changed');
      });
  }

  async embed(texts: string[], signal: AbortSignal): Promise<Int8Array[]> {
    if (!this.#runner.isUp) throw new XinuError('tool_failed', 'the embedder is not awake');
    this.#runner.touch();
    const body = { input: texts, encoding_format: 'base64' };
    const answer = (await this.#runner.answer('/v1/embeddings', body, ANSWER_MS, signal)) as {
      data: { index: number; embedding: string }[];
    };
    const out: Int8Array[] = [];
    for (const d of answer.data) out[d.index] = wholeNumbers(Buffer.from(d.embedding, 'base64'));
    if (texts.some((_, i) => out[i] === undefined))
      throw new XinuError('tool_failed', 'the embedder left a text out');
    this.#runner.touch();
    return out;
  }

  /** Gives its memory back now. The next question starts it again. */
  rest(): void {
    this.#runner.rest();
  }

  /** At the end of the daemon. */
  stop(): void {
    this.#isOver = true;
    this.#runner.stop();
  }

  /** Recall goes on by words for as long as this daemon runs, and that is said once. */
  #ends(why: string): void {
    if (this.#isOver) return;
    this.stop();
    this.#report(`memory finds by words alone: ${why}`);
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
