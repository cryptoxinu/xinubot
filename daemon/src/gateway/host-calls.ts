import type { Host } from '../host.ts';
import type { Owners } from './owners.ts';
import type { Tx } from '../store/index.ts';
import { readMeta, writeMeta } from './meta.ts';

/** What the helper must hear of trust that ended. It learns of it from the daemon alone. */
export type HostCall =
  { op: 'forget'; deviceId: string; keyIds: string[] } | { op: 'retire'; keyId: string; activates?: string };
type Stored = HostCall & { n: number };

const RETRY_MS = 30_000;

/**
 * Calls to the helper that are written with the change they belong to and sent after its commit, in order, again at
 * each start and every 30 seconds until the helper has answered. The helper answers a repeat like the first.
 */
export class HostCalls {
  readonly #h: () => Host;
  #running = false;
  #timer: { cancel(): void } | null = null;
  #closed = false;

  readonly #owners: Owners;

  constructor(host: () => Host, owners: Owners) {
    this.#h = host;
    this.#owners = owners;
  }

  add(t: Tx, call: HostCall): void {
    // Without a helper there is nobody whose trust could be out of date.
    if (this.#h().optional('pairingHost') === null) return;
    const list = readMeta<Stored[]>(t, 'host_calls', []);
    const n = (list.at(-1)?.n ?? 0) + 1;
    writeMeta(t, 'host_calls', [...list, { ...call, n }], this.#h().clock.now());
  }

  /** Sends what waits. It never throws: the caller's change is already committed. */
  async send(): Promise<void> {
    const { store, log, clock } = this.#h();
    if (this.#h().optional('pairingHost') === null || this.#running || this.#closed) return;
    this.#running = true;
    this.#timer?.cancel();
    try {
      for (;;) {
        const next = store.readTx((r) => readMeta<Stored[]>(r, 'host_calls', []))[0];
        if (next === undefined || this.#closed) return;
        const host = await this.#owners.port('pairingHost');
        if (host === null) return;
        if (next.op === 'forget') await host.forget(next.deviceId, next.keyIds);
        else await host.retire(next.keyId, ...(next.activates === undefined ? [] : [next.activates]));
        if (this.#closed) return;
        store.tx((t) => {
          const left = readMeta<Stored[]>(t, 'host_calls', []).filter((c) => c.n !== next.n);
          writeMeta(t, 'host_calls', left, clock.now());
        });
      }
    } catch (e) {
      log.error('gateway.host_call', e);
      if (!this.#closed) this.#timer = clock.setTimer(RETRY_MS, () => void this.send());
    } finally {
      this.#running = false;
    }
  }

  close(): void {
    this.#closed = true;
    this.#timer?.cancel();
  }
}
