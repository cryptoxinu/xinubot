import type { ChildProcess } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { connect } from 'node:net';
import { basename, dirname, join } from 'node:path';
import { BUILD_KIND } from '../build-info.ts';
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

const own = (): TryProgram => {
  const main = realpathSync(process.argv[1] ?? '');
  return { main, folder: dirname(main) };
};

/** The program in an app of Xinu Host, as `scripts/build-host.sh` lays it. */
export const programOf = (app: string): TryProgram => {
  const folder = join(app, 'Contents', 'Resources', 'daemon');
  return {
    ...{ folder, main: join(folder, 'xinud.mjs'), starts: join(folder, 'xinud') },
    runtime: RUNTIME_OPTIONS,
  };
};

const opens = (socket: string): Promise<boolean> =>
  new Promise((resolve) => {
    const line = connect(socket);
    line.once('connect', () => {
      line.destroy();
      resolve(true);
    });
    line.once('error', () => resolve(false));
  });

/** The second daemon, on the copy (R-569). It ends with this one, whatever ends it. */
export class TryChild {
  readonly #child: ChildProcess;
  readonly #socket: string;
  #hasEnded = false;
  /** Settles when it is gone, for whatever reason. */
  readonly ended: Promise<void>;

  constructor(o: { data: string; door: string; version: string; program?: TryProgram }) {
    const p = o.program ?? own();
    const data = realpathSync(o.data);
    const door = join(realpathSync(dirname(o.door)), basename(o.door));
    this.#socket = join(data, 'run', 'gateway.sock');
    const runtime = p.starts === undefined ? ownRuntime() : { program: p.starts, libraries: [] };
    const program = realpathSync(runtime.program);
    const options = p.runtime ?? (BUILD_KIND === 'release' ? RUNTIME_OPTIONS : []);
    const args = [
      ...options,
      realpathSync(p.main),
      '--data',
      data,
      '--door',
      door,
      '--as',
      o.version,
      TRY_WORD,
    ];
    if (p.bare === true) this.#child = tied(program, args);
    else {
      if (process.platform !== 'darwin')
        throw new XinuError('unsupported', 'a try-out runs in the sandbox of macOS alone');
      const profile = tryProfile({
        runtime: { ...runtime, program },
        program: realpathSync(p.folder),
        data,
        door,
      });
      this.#child = tied('/usr/bin/sandbox-exec', ['-p', profile, program, ...args]);
    }
    this.ended = new Promise((resolve) => {
      const over = (): void => {
        this.#hasEnded = true;
        resolve();
      };
      this.#child.once('exit', over);
      this.#child.once('error', over);
    });
  }

  /** Waits until it answers. It throws when it ends before that, or takes too long. */
  async isUp(clock: Clock): Promise<void> {
    const until = clock.elapsed() + START_MS;
    while (!(await opens(this.#socket))) {
      if (this.#hasEnded || clock.elapsed() > until)
        throw new XinuError('tool_failed', 'the try-out did not start', { reason: 'not_up' });
      await new Promise<void>((resolve) => void clock.setTimer(LOOK_MS, resolve));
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

  async end(): Promise<void> {
    // Nothing in the copy is worth a slow end: it goes with it.
    if (!this.#hasEnded) this.#child.kill('SIGKILL');
    await this.ended;
  }
}
