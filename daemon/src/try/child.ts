import type { ChildProcess } from 'node:child_process';
import { realpathSync, rmSync } from 'node:fs';
import { connect } from 'node:net';
import { basename, dirname, join } from 'node:path';
import { BUILD_KIND } from '../build-info.ts';
import { pause, systemClock } from '../clock.ts';
import { XinuError } from '../errors.ts';
import { tied } from '../local-model/sandbox.ts';
import type { Clock } from '../ports.ts';
import { RUNTIME_OPTIONS } from '../runtime-check.ts';
import { ownRuntime } from '../tools/shell/runtime.ts';
import { tryProfile } from './profile.ts';

/** The word after which `main.ts` starts a try-out and nothing else. */
export const TRY_WORD = '--try';
const LOOK_MS = 250;
/** A new build may have to change a large database first. */
const START_MS = 5 * 60_000;
/** After a SIGKILL what is left of a group is gone in a moment. */
const GONE_MS = 10_000;
const GONE_LOOK_MS = 10;

export interface TryProgram {
  /** The file that the runtime starts: the one of this daemon. */
  main: string;
  /** The folder of all that it reads. */
  folder: string;
  runtime?: readonly string[];
  /** The runtime itself, where it is not that of this daemon. It needs no library beside itself, as each one that ships. */
  starts?: string;
  /** Only a test on a system without this sandbox gives it. */
  bare?: true;
}

/**
 * Where a try-out is spoken to: beside its door, and never in its copy. There the path would be longer than that of the
 * real daemon, and too long for a socket on some Macs; and what runs there could put something else in this place.
 */
export const wayIn = (door: string): string => join(dirname(door), 'gateway.sock');

const own = (): TryProgram => {
  const main = realpathSync(process.argv[1] ?? '');
  return { main, folder: dirname(main) };
};

/** The program of a newer build, in the folder of its daemon. */
export const programOf = (folder: string): TryProgram => ({
  ...{ folder, main: join(folder, 'xinud.mjs'), starts: join(folder, 'xinud') },
  runtime: RUNTIME_OPTIONS,
});

const opens = (socket: string): Promise<boolean> =>
  new Promise((resolve) => {
    const line = connect(socket);
    line.once('connect', () => {
      line.destroy();
      resolve(true);
    });
    line.once('error', () => resolve(false));
  });
const codeOf = (e: unknown): string | undefined => (e as NodeJS.ErrnoException).code;

/** The second daemon, on the copy (R-569). It ends with this one, whatever ends it, and so does all that it started. */
export class TryChild {
  readonly #child: ChildProcess;
  readonly #socket: string;
  readonly #clock: Clock;
  #hasEnded = false;
  #isGone = false;
  /** Settles when it has ended, for whatever reason. */
  readonly ended: Promise<void>;

  /** `data`: the folder of the copy by its real name, looked at just now. `key`: by which the real daemon speaks to it. */
  constructor(o: {
    data: string;
    door: string;
    key: string;
    version: string;
    clock: Clock;
    program?: TryProgram;
  }) {
    const p = o.program ?? own();
    const { data } = o;
    this.#clock = o.clock;
    const door = join(realpathSync(dirname(o.door)), basename(o.door));
    this.#socket = wayIn(door);
    // That of the last one, which nothing in the walls could take away.
    rmSync(this.#socket, { force: true });
    const runtime = p.starts === undefined ? ownRuntime() : { program: p.starts, libraries: [] };
    const program = realpathSync(runtime.program);
    const options = p.runtime ?? (BUILD_KIND === 'release' ? RUNTIME_OPTIONS : []);
    const args = [
      ...options,
      realpathSync(p.main),
      ...['--data', data, '--door', door, '--key', o.key, '--as', o.version, TRY_WORD],
    ];
    if (p.bare === true) this.#child = tied(program, args, { group: true });
    else {
      if (process.platform !== 'darwin')
        throw new XinuError('unsupported', 'a try-out runs in the sandbox of macOS alone');
      const profile = tryProfile({
        runtime: { ...runtime, program },
        program: realpathSync(p.folder),
        ...{ data, door, way: this.#socket },
      });
      this.#child = tied('/usr/bin/sandbox-exec', ['-p', profile, program, ...args], { group: true });
    }
    this.ended = new Promise((resolve) => {
      const over = (): void => {
        this.#hasEnded = true;
        // Also when it fell: what it had started goes with it.
        this.#kill();
        resolve();
      };
      this.#child.once('exit', over);
      this.#child.once('error', over);
    });
  }

  /** Waits until it answers. It throws when it ends before that, or takes too long. */
  async isUp(): Promise<void> {
    const until = this.#clock.elapsed() + START_MS;
    while (!(await opens(this.#socket))) {
      if (this.#hasEnded || this.#clock.elapsed() > until)
        throw new XinuError('tool_failed', 'the try-out did not start', { reason: 'not_up' });
      await this.#rest(LOOK_MS);
    }
  }

  /** `set`: the system's own call. A process that is gone already needs none. */
  isLast(set: (pid: number, priority: number) => void, priority: number): void {
    try {
      if (this.#child.pid !== undefined) set(this.#child.pid, priority);
    } catch {
      // It has ended, which `ended` tells.
    }
  }

  /** Nothing of it runs any more when this resolves: not the program, and nothing that it has started. */
  async end(): Promise<void> {
    // Nothing in the copy is worth a slow end: it goes with it.
    this.#kill();
    await this.ended;
    // In real time: the system needs it, whatever the clock of the daemon says.
    const until = systemClock.elapsed() + GONE_MS;
    while (this.#kill()) {
      if (systemClock.elapsed() > until)
        throw new XinuError('tool_failed', 'a program of the try-out does not end');
      await pause(systemClock, GONE_LOOK_MS);
    }
  }

  /** Ends its whole group. False: nobody is in it any more. */
  #kill(): boolean {
    const { pid } = this.#child;
    // The number of a group that is empty can belong to somebody else later.
    if (this.#isGone || pid === undefined) return false;
    try {
      process.kill(-pid, 'SIGKILL');
    } catch (e) {
      // While its last ones are only waiting to be cleared away macOS refuses; then it is looked again.
      if (codeOf(e) !== 'ESRCH') return true;
      this.#isGone = this.#hasEnded;
      return !this.#hasEnded;
    }
    return true;
  }
  #rest(ms: number): Promise<void> {
    return new Promise<void>((resolve) => void this.#clock.setTimer(ms, resolve));
  }
}
