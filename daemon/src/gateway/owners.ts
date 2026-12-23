import { XinuError } from '../errors.ts';
import type { Host, PortMap } from '../host.ts';
import { started, switchedOff } from '../routes.ts';

type Port = keyof PortMap;

/**
 * Nothing of a module that is off is called (R-101): whatever belongs to another module is reached through here. A port
 * that is asked inside a transaction whom to trust (`hostApproval`, `ledgerPort`) is the exception: it answers from the
 * store, whatever has become of its module.
 */
export class Owners {
  readonly #h: () => Host;

  constructor(host: () => Host) {
    this.#h = host;
  }

  /** Waits for the first try of the module. Null is nobody, and so nobody to wait for. */
  async need(module: string | null): Promise<void> {
    if (module !== null) await started((m) => this.#h().need(m), module);
  }

  /** As `need`, for what only reads: a pause that kept the module from starting does not stand in its way. */
  async forRead(module: string | null): Promise<void> {
    try {
      await this.need(module);
    } catch (e) {
      if (!(e instanceof XinuError) || e.code !== 'paused') throw e;
    }
  }

  /** The port once its module has started; null when nobody provides it. */
  async port<K extends Port>(k: K): Promise<PortMap[K] | null> {
    await this.need(this.#h().moduleOf('port', k));
    return this.#h().optional(k);
  }

  /** The port to read from, or null when nobody provides it or its module is off. */
  async toRead<K extends Port>(k: K): Promise<PortMap[K] | null> {
    try {
      await this.forRead(this.#h().moduleOf('port', k));
    } catch {
      // Its state and the reason are in `GET /health`.
      return null;
    }
    return this.#h().optional(k);
  }

  /** The port as far as it can be used now, without a wait. */
  now<K extends Port>(k: K): PortMap[K] | null {
    const module = this.#h().moduleOf('port', k);
    return module !== null && this.#h().ready(module) ? this.#h().optional(k) : null;
  }

  /** For a call inside a transaction, where nothing can wait. */
  mustBeReady(module: string | null): void {
    if (module !== null && !this.#h().ready(module)) throw switchedOff(module);
  }
}
