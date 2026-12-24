import type { ChildProcess } from 'node:child_process';
import { XinuError } from '../../errors.ts';
import { type ModelFault, ModelRunner } from '../../local-model/runner.ts';
import { type ModelFiles, memoryPressure, sandboxed } from '../../local-model/sandbox.ts';
import type { Logger } from '../../log.ts';
import type { Clock } from '../../ports.ts';
import { HOW, type Said, question } from './ask.ts';

/** It ends so long after its last use (R-312, step 4). */
export const REST_MS = 10 * 60_000;
const START_MS = 30_000;
const ANSWER_MS = 20_000;
const MOST_KB = 4 * 1024 * 1024;
const NORMAL = 1;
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
export type ReaderFault = ModelFault;

export interface ReaderParts {
  clock: Clock;
  log: () => Logger;
  /** Null: this build came without them. */
  pinned: ModelFiles | null;
  socket: string;
  /** Starts the program. A test starts another one in its place. */
  start?: (p: ModelFiles, socket: string) => ChildProcess;
  memory?: (pid: number) => Promise<number>;
  pressure?: () => Promise<number>;
}

/** Two threads (R-168), on the graphics part, one message at a time and no thinking. */
const FLAGS = [
  ...['-ngl', '99', '-c', '4096', '-np', '1', '-t', '2'],
  ...['--jinja', '--reasoning-budget', '0', '--no-slots'],
];
const readerIn = (p: ModelFiles, socket: string): ChildProcess => sandboxed(p, socket, FLAGS, true);

/** The reader: a program of its own that ends ten minutes after its last use (`ModelRunner`). */
export class ReaderChild implements VaultReader {
  readonly #runner: ModelRunner;
  /** One message at a time: the program has one place. */
  #line: Promise<unknown> = Promise.resolve();
  /** The start whose program was told what it is for. */
  #told: Promise<void> | null = null;

  constructor(p: ReaderParts) {
    const { pinned, socket } = p;
    const hasRoom = async (): Promise<boolean> =>
      (await (p.pressure ?? memoryPressure)().catch(() => NORMAL)) <= NORMAL;
    this.#runner = new ModelRunner({
      ...{ clock: p.clock, log: p.log, name: 'the reader', event: 'vault.reader' },
      ...{ pinned, socket, restMs: REST_MS, startMs: START_MS, mostKb: MOST_KB, memory: p.memory, hasRoom },
      start: () => (p.start ?? readerIn)(pinned!, socket),
    });
  }

  get why(): ReaderFault | null {
    return this.#runner.fault;
  }
  get pid(): number | undefined {
    return this.#runner.pid;
  }

  wake(): void {
    void this.#start();
  }

  async read(said: Said): Promise<string> {
    const up = this.#start();
    if (up === null) throw failed('there is no reader');
    const answer = this.#line.then(async () => {
      await up;
      this.#runner.touch();
      const out = await this.#ask(said);
      this.#runner.touch();
      return out;
    });
    this.#line = answer.catch(() => undefined);
    return answer;
  }

  /** At the end of the daemon. */
  stop(): void {
    this.#runner.stop();
  }

  #start(): Promise<void> | null {
    const up = this.#runner.start();
    if (up === null || up === this.#told) return up;
    this.#told = up;
    // The words of the question are the same each time, so they are read before the first message comes.
    this.#line = this.#line.then(() => up.then(() => this.#ask({ text: '.' }))).catch(() => undefined);
    return up;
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
    const answer = (await this.#runner.within(ANSWER_MS, (signal) =>
      this.#runner.ask('/v1/chat/completions', body, signal),
    )) as { choices?: { message?: { content?: unknown } }[] };
    const words = answer.choices?.[0]?.message?.content;
    if (typeof words !== 'string') throw failed('the reader gave no text');
    return words;
  }
}

const failed = (what: string): XinuError => new XinuError('tool_failed', what);
