import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import type { Clock } from '../../ports.ts';
import type { Answer } from './members.ts';

/** The bundler puts it beside the daemon. */
const BUNDLED = join(import.meta.dirname, 'keeper.mjs');
const PROGRAM = existsSync(BUNDLED) ? BUNDLED : join(import.meta.dirname, 'keeper.ts');
/** One that is silent for longer is taken for dead. Its own work has a limit of two seconds. */
const ANSWER_MS = 5000;

export interface KeeperParts {
  clock: Clock;
  /** The folder of the records that Stop reads. */
  records: string | null;
  /** For tests: the program and its further arguments, in the place of the real one. */
  keeper?: readonly [program: string, ...more: string[]];
}

/** `look`: who belongs to the job. `peek`: what those of the last look use now. `term`: asks each of them to end. `end`: ends them, and answers who is left. */
export type Order = 'look' | 'peek' | 'term' | 'end';

/** The daemon's side of the keeper of one job (`keeper.ts`). */
export class KeeperLink {
  readonly #child: ChildProcess;
  readonly #clock: Clock;
  readonly #records: string | null;
  readonly #waiting: ((line: string | null) => void)[] = [];
  #isDead = false;

  private constructor(mark: string, { clock, records, keeper: [program, ...more] = [PROGRAM] }: KeeperParts) {
    this.#clock = clock;
    this.#records = records;
    this.#child = spawn(
      process.execPath,
      ['--experimental-ffi', '--disable-warning=ExperimentalWarning', program, mark, records ?? '', ...more],
      // Whatever ends the daemon and its group must not end this one before it has done its work.
      { stdio: ['pipe', 'pipe', 'ignore'], detached: true, env: {} },
    );
    this.#child.unref();
    this.#child.on('error', () => this.#gone());
    this.#child.on('exit', () => this.#gone());
    (this.#child.stdin as Writable).on('error', () => undefined);
    createInterface({ input: this.#child.stdout as Readable }).on('line', (l) => this.#waiting.shift()?.(l));
  }

  /** Null when it does not work; then no job may run. `all`: the processes that the account has now. */
  static async start(mark: string, o: KeeperParts): Promise<{ keeper: KeeperLink; all: number } | null> {
    const keeper = new KeeperLink(mark, o);
    const first = await keeper.#answer();
    return first === null ? null : { keeper, all: first.all };
  }

  /** Null when it is dead, or silent, which makes it dead. */
  async ask(order: Order): Promise<Answer | null> {
    if (this.#isDead) return null;
    this.#child.stdin?.write(`${order}\n`);
    return this.#answer();
  }

  /** Lets it go. It looks once more by itself. */
  close(): void {
    this.#child.stdin?.end();
  }

  async #answer(): Promise<Answer | null> {
    const { promise, resolve } = Promise.withResolvers<string | null>();
    this.#waiting.push(resolve);
    const late = this.#clock.setTimer(ANSWER_MS, () => this.#gone());
    const line = await promise;
    late.cancel();
    return line === null ? null : (JSON.parse(line) as Answer);
  }

  #gone(): void {
    this.#isDead = true;
    // Our own child, which nobody else has collected, so its id is still its own. Ended already, it gets nothing.
    this.#child.kill('SIGKILL');
    if (this.#records !== null) rmSync(join(this.#records, `${this.#child.pid ?? 0}.json`), { force: true });
    for (const answer of this.#waiting.splice(0)) answer(null);
  }
}
