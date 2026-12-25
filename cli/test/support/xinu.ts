import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { GONE, killOnEnd, onEnd } from '../../../daemon/test/support/on-end.ts';

const MAIN = join(import.meta.dirname, '../../src/main.ts');

export interface Ended {
  exit: number | null;
  out: string;
  err: string;
  /** The lines of `--json`. */
  json: Record<string, unknown>[];
}
export interface Running {
  process: ChildProcess;
  out(): string;
  write(text: string): void;
  ended: Promise<Ended>;
}

/** The program with a home folder of its own, as somebody runs it in a terminal. */
export class Xinu {
  readonly home: string;
  readonly #t: TestContext;
  readonly #main: string;
  readonly #now: number | undefined;
  readonly #data: string | undefined;

  /**
   * `now`: what its clock shows, when the daemon has a clock of the test. `data`: the folder of the daemon that it
   * reaches over the socket.
   */
  constructor(t: TestContext, o: { now?: number; main?: string; data?: string } = {}) {
    this.home = mkdtempSync(join(tmpdir(), 'xinu-home-'));
    this.#t = t;
    this.#main = o.main ?? MAIN;
    this.#now = o.now;
    this.#data = o.data;
    onEnd(t, () => rmSync(this.home, GONE));
  }

  get folder(): string {
    return process.platform === 'darwin'
      ? join(this.home, 'Library', 'Application Support', 'XinuBotCLI')
      : join(this.home, '.config', 'xinubot-cli');
  }

  start(...args: string[]): Running {
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: this.home };
    delete env['NODE_TEST_CONTEXT'];
    delete env['XDG_CONFIG_HOME'];
    if (this.#data !== undefined) env['XINU_DATA'] = this.#data;
    const clock = `Date.now = () => Math.floor(${this.#now} + performance.now())`;
    const flags =
      this.#now === undefined ? [] : ['--import', `data:text/javascript,${encodeURIComponent(clock)}`];
    // A session of its own has no terminal, wherever the tests run.
    const p = spawn(process.execPath, [...flags, this.#main, ...args], { env, detached: true });
    killOnEnd(this.#t, p);
    let out = '';
    let err = '';
    p.stdout.on('data', (part: Buffer) => (out += part.toString()));
    p.stderr.on('data', (part: Buffer) => (err += part.toString()));
    p.stdin.on('error', () => undefined);
    const ended = once(p, 'close').then(() => ({
      ...{ exit: p.exitCode, out, err },
      get json() {
        return out
          .split('\n')
          .filter((l) => l !== '')
          .map((l) => JSON.parse(l) as Record<string, unknown>);
      },
    }));
    return { process: p, out: () => out, write: (text) => void p.stdin.write(text), ended };
  }

  /** Runs a command to its end, with this on stdin. */
  run(args: string[], input = ''): Promise<Ended> {
    const r = this.start(...args);
    r.process.stdin?.end(input);
    return r.ended;
  }

  async pair(qr: string): Promise<string> {
    const { exit, err, json } = await this.run(['pair', '--json'], `${qr}\nyes\n`);
    if (exit !== 0) throw new Error(`not paired: ${err}${JSON.stringify(json)}`);
    return String(json.at(-1)?.['paired']);
  }
}
