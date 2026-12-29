import { XinuError } from '../errors.ts';
import type { Helper } from '../helper/client.ts';
import type { MacCredential, MacMachine, MachineStatus } from './ports.ts';
import type { MacFacts } from './precheck.ts';
import type { MacWord } from './settings.ts';
import type { MacSize } from './types.ts';

/** A Xinu Host without `xinu-vm` says one of these: it does not know the operation, or has no switch of that name. */
const NOT_HERE: ReadonlySet<string> = new Set(['unsupported', 'permission_missing']);
const isNotHere = (e: unknown): boolean => e instanceof XinuError && NOT_HERE.has(e.code);

/** The namespace `vm` of Xinu Host, and what the owner has signed. */
export class HostMac implements MacMachine {
  readonly #helper: Helper;
  readonly #word: (space: string) => MacWord;
  readonly #isMakingOpen: boolean;

  constructor(p: { helper: Helper; word: (space: string) => MacWord; isMakingOpen: boolean }) {
    this.#helper = p.helper;
    this.#word = p.word;
    this.#isMakingOpen = p.isMakingOpen;
  }

  async facts(space: string): Promise<MacFacts> {
    const said = await this.#ask(() => this.#helper.call('vm.precheck', { space }));
    return {
      ...this.#word(space),
      isMakingOpen: this.#isMakingOpen,
      ...{ role: said.role, space, guestSpace: said.guestSpace ?? null, isAwake: said.attempt !== undefined },
      ...{ hostMemoryMb: said.memoryMb, place: said.place, shares: said.shares },
      disk: {
        ...{ startDiskFree: said.startDiskFree, volume: said.volume ?? null },
        ...{ liveHeld: said.liveHeld, copies: said.copies },
        ...(said.diskBytes === undefined ? {} : { length: said.diskBytes }),
      },
      ...{ hostOs: said.hostOs, imageOs: said.imageOs ?? null, guestOs: said.guestOs ?? null },
      ...{ guestFits: said.guestFits ?? false, hostInUse: said.hostInUse ?? false },
    };
  }

  async start(o: { space: string; attempt: number; size: MacSize; proxy: MacCredential }): Promise<void> {
    const { username, password } = o.proxy;
    await this.#ask(() =>
      this.#helper.call('vm.start', {
        ...{ space: o.space, attempt: o.attempt, size: o.size },
        proxy: { username, password },
      }),
    );
  }

  async stop(attempt: number, force: boolean): Promise<void> {
    await this.#helper.call('vm.stop', { attempt, force });
  }

  async pause(attempt: number): Promise<void> {
    await this.#helper.call('vm.pause', { attempt });
  }

  async rest(attempt: number): Promise<void> {
    await this.#helper.call('vm.rest', { attempt });
  }

  async wake(attempt: number, proxy: MacCredential | null): Promise<void> {
    const way = proxy === null ? {} : { proxy: { username: proxy.username, password: proxy.password } };
    await this.#helper.call('vm.wake', { attempt, ...way });
  }

  async status(): Promise<MachineStatus> {
    try {
      const { attempt, stage, volumeFree, resting, inside, hostInUse } = await this.#helper.call(
        'vm.status',
        {},
      );
      return {
        ...{ attempt: attempt ?? null, stage },
        ...(volumeFree === undefined ? {} : { volumeFree }),
        ...(resting === undefined ? {} : { isResting: resting }),
        ...(inside === undefined ? {} : { inside }),
        ...(hostInUse === true ? { hostInUse } : {}),
      };
    } catch (error) {
      if (isNotHere(error)) return { attempt: null, stage: 'off' };
      throw error;
    }
  }

  async #ask<T>(call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (error) {
      if (isNotHere(error)) throw new XinuError('unsupported', 'this Xinu Host cannot run a Mac for a bot');
      throw error;
    }
  }
}
