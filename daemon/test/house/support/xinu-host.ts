import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createConnection } from 'node:net';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';
import type { TestContext } from 'node:test';
import type { HelperMethod, HelperParams, HelperResults } from '@xinu/proto';
import { XinuError } from '../../../src/errors.ts';
import type { HelperClient } from '../../../src/helper/client.ts';
import { HOUSE } from '../../../src/helper/house-host.ts';
import { serveSecrets } from '../../../src/house/local/secrets.ts';
import { type SaidHome, sayHome } from '../../../src/house/local/home-news.ts';
import { sayWaysOut } from '../../../src/house/local/ways-out.ts';
import type { SecretSide } from '../../../src/house/ports.ts';
import { onEnd } from '../../support/on-end.ts';

export type NetworkMark = NonNullable<HelperResults['system.network_mark']['mark']>;
type Moved = (p: HelperParams['daemon.network_moved']) => unknown;

/**
 * Stands for Xinu Host: it does what `HouseKeeper.swift` does, with the same descriptors, and starts the program that
 * ships. It has no sandbox and no network; the program speaks to the simulated house at `hub`.
 */
export class XinuHost {
  mark: NetworkMark | null = null;
  /** Why a start is refused, while it is. */
  refuses: XinuError | null = null;
  /** The programs that it started, in their order. */
  readonly programs: ChildProcess[] = [];
  readonly calls: string[] = [];
  /** Set: the program is that of a real home, which is this one, or not known. */
  home: SaidHome | null | undefined;
  /** The way on which it says it. */
  own: Duplex | null = null;
  /** The host can finish its last start after the daemon has stopped waiting for it. */
  lastStart: Promise<void> | undefined;
  /** What it does in place of saying the word, when a test wants that. */
  before: (path: string) => Promise<void> = () => Promise.resolve();
  readonly client: Pick<HelperClient, 'call' | 'handle'>;
  readonly #o: { run: string; dir: string; hub: number; secrets: SecretSide };
  #moved: Moved = () => undefined;

  constructor(t: TestContext, o: { run: string; dir: string; hub: number; secrets: SecretSide }) {
    this.#o = o;
    this.client = {
      handle: (m, fn) => {
        if (m === 'daemon.network_moved') this.#moved = fn as unknown as Moved;
      },
      call: async <M extends HelperMethod>(m: M, p: HelperParams[M]) =>
        (await this.#answer(m, p as { word?: string; mark?: string })) as HelperResults[M],
    };
    onEnd(t, () => this.#stop());
  }

  moveTo(mark: NetworkMark | null): void {
    // It says of another network to nobody that the program may speak there, and ends it by itself.
    if (mark?.mark !== this.mark?.mark) this.running?.kill('SIGTERM');
    this.mark = mark;
    this.#moved(mark === null ? {} : { mark });
  }
  get running(): ChildProcess | undefined {
    return this.programs.find((p) => p.exitCode === null && p.signalCode === null);
  }

  async #answer(m: HelperMethod, { word, mark }: { word?: string; mark?: string }): Promise<object> {
    this.calls.push(m);
    if (m === 'system.network_mark') return this.mark === null ? {} : { mark: this.mark };
    if (m === 'house.start') {
      this.lastStart = this.#start(word ?? '', mark);
      await this.lastStart;
    } else if (m === 'house.stop') await this.#stop();
    else throw new XinuError('unsupported', `${m} is not here`);
    return { ok: true };
  }

  async #start(word: string, mark?: string): Promise<void> {
    await this.#stop();
    if (this.refuses !== null) throw this.refuses;
    if (mark === undefined || mark !== this.mark?.mark)
      throw new XinuError('conflict', 'this Mac is in another network');
    const { run, dir, hub, secrets } = this.#o;
    await this.before(join(run, HOUSE));
    const socket = createConnection(join(run, HOUSE));
    await once(socket, 'connect');
    await new Promise<void>((resolve) => socket.write(`${word}\n`, () => resolve()));
    const main = join(import.meta.dirname, '../../../src/house/local/main.ts');
    const child = spawn(
      process.execPath,
      [main, '--dir', dir, ...(this.home === undefined ? ['--hub', String(hub)] : [])],
      {
        ...{ stdio: ['ignore', 'ignore', 'ignore', socket, 'pipe'], env: {} },
      },
    );
    this.programs.push(child);
    // The program has the connection now, and nobody else.
    socket.destroy();
    const own = child.stdio[4] as unknown as Duplex;
    serveSecrets(own, secrets);
    sayWaysOut(own, ['192.0.2.1', 'fe80::1%en0']);
    this.own = own;
    if (this.home !== undefined) sayHome(own, this.home);
  }

  async #stop(): Promise<void> {
    const child = this.running;
    if (child === undefined) return;
    const gone = once(child, 'exit');
    child.kill('SIGTERM');
    await gone;
  }
}
