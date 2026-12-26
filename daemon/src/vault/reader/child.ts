import type { ChildProcess } from 'node:child_process';
import { XinuError } from '../../errors.ts';
import { type ModelFault, ModelRunner } from '../../local-model/runner.ts';
import { type ModelFiles, memoryPressure, sandboxed } from '../../local-model/sandbox.ts';
import type { Logger } from '../../log.ts';
import type { Clock } from '../../ports.ts';
import { HOW, HOW_TO_CHECK, type Said, checkOf, question } from './ask.ts';

/** It ends so long after its last use (R-312, step 4). */
export const REST_MS = 10 * 60_000;
/** Its file has gigabytes, and a busy Mac reads them slowly. No message waits for a start longer than `WAIT_MS`. */
const START_MS = 90_000;
const ANSWER_MS = 15_000;
/** All questions about one message, once the program is up. What is behind them in the line is a message as well. */
const MESSAGE_MS = 20_000;
const MOST_KB = 4 * 1024 * 1024;
const NORMAL = 1;
const MOST_TOKENS = 300;

/** What the small model is asked about one message. Its answers are text of a stranger: only `look` makes use of them. */
export interface Asks {
  /** The secret values in a part of the message, one in a line. */
  find(said: Said): Promise<string>;
  /** How sure it is, from 0 to 1, that these words of the message are a secret value. */
  check(said: Said, piece: string): Promise<number>;
}
/** Who reads what code could not decide. */
export interface VaultReader {
  /** The owner begins to type or speak, so a message may come. */
  wake(): void;
  /** Everything about one message, which has the program for itself and one limit for all of it. */
  read<T>(work: (asks: Asks) => Promise<T>): Promise<T>;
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

/**
 * Two threads (R-168), on the graphics part, and no thinking. Two places, one for each question: the words of a question
 * are read once and stay in its place, and a program with one place would read them anew at every change. Without
 * `--cache-ram 0` it keeps every message it has read as well: 12 GB after fifty questions.
 */
const FLAGS = [
  ...['-ngl', '99', '-c', '8192', '-np', '2', '-t', '2', '--cache-ram', '0', '--ctx-checkpoints', '2'],
  ...['--jinja', '--reasoning-budget', '0', '--no-slots'],
];
const [FIND, CHECK] = [0, 1];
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

  async read<T>(work: (asks: Asks) => Promise<T>): Promise<T> {
    const up = this.#start();
    if (up === null) throw failed('there is no reader');
    const answer = this.#line.then(async () => {
      await up;
      return this.#runner.within(MESSAGE_MS, async (late) => {
        this.#runner.touch();
        const out = await work(this.#asks(late));
        this.#runner.touch();
        return out;
      });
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
    // The words of the questions are the same each time, so they are read before the first message comes.
    const begin = async (): Promise<void> => {
      await up;
      const asks = this.#asks();
      await Promise.all([asks.find({ text: '.' }), asks.check({ text: '.' }, '.')]);
    };
    this.#line = this.#line.then(begin).catch(() => undefined);
    return up;
  }

  #asks(late?: AbortSignal): Asks {
    const ask = async (slot: number, how: string, user: string, more: object): Promise<Choice> => {
      const body = {
        messages: [
          { role: 'system', content: how },
          { role: 'user', content: user },
        ],
        ...{ id_slot: slot, temperature: 0, cache_prompt: true, ...more },
        chat_template_kwargs: { enable_thinking: false },
      };
      const got = (await this.#runner.answer('/v1/chat/completions', body, ANSWER_MS, late)) as {
        choices?: Choice[];
      };
      return got.choices?.[0] ?? {};
    };
    return {
      async find(said) {
        const { message } = await ask(FIND, HOW, question(said), { max_tokens: MOST_TOKENS });
        if (typeof message?.content !== 'string') throw failed('the reader gave no text');
        return message.content;
      },
      async check(said, piece) {
        const { logprobs } = await ask(CHECK, HOW_TO_CHECK, checkOf(said, piece), {
          ...{ max_tokens: 1, logprobs: true, top_logprobs: 10 },
        });
        return sureOf(logprobs?.content?.[0]?.top_logprobs ?? []);
      },
    };
  }
}

interface Choice {
  message?: { content?: unknown };
  logprobs?: { content?: { top_logprobs?: Likely[] }[] };
}
interface Likely {
  token?: unknown;
  logprob?: unknown;
}
/** How likely "yes" is as the first word of the answer, beside "no". */
function sureOf(list: readonly Likely[]): number {
  const of = (word: string): number =>
    list
      .filter(({ token }) => typeof token === 'string' && token.trim().toLowerCase() === word)
      .reduce((sum, { logprob }) => sum + (typeof logprob === 'number' ? Math.exp(logprob) : 0), 0);
  const [yes, no] = [of('yes'), of('no')];
  return yes + no === 0 ? 0.5 : yes / (yes + no);
}

const failed = (what: string): XinuError => new XinuError('tool_failed', what);
