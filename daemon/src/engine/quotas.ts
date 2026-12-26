import { XinuError } from '../errors.ts';
import type { Engine } from './engine.ts';
import { putNotice } from './health.ts';
import type { Quotas, RoomKind } from './types.ts';

const GB = 1024 ** 3;
/** A browser profile has its own limit each, so its lane reports the largest one. */
const QUOTA: Readonly<Partial<Record<RoomKind, number>>> = { files: 20 * GB, browser: 6 * GB, logs: 2 * GB };
const NAMES: Readonly<Record<RoomKind, string>> = {
  engine: 'its working files',
  files: 'files',
  browser: 'the browser',
  logs: 'its logs',
};

/** Room on the disk by kind (SEC-085). A full kind stops alone; what the engine must keep is never refused. */
export class StorageQuotas implements Quotas {
  readonly #e: Engine;
  readonly #full = new Set<RoomKind>();

  constructor(e: Engine) {
    this.#e = e;
  }

  assertRoom(kind: RoomKind): void {
    if (kind === 'engine') return;
    if (this.#full.has(kind)) throw new XinuError('disk_low', `there is no more room for ${NAMES[kind]}`);
    if (kind !== 'logs' && this.#e.host.room !== 'enough')
      throw new XinuError('disk_low', 'the disk is nearly full');
  }

  report(kind: RoomKind, bytes: number): void {
    const quota = QUOTA[kind];
    const full = quota !== undefined && bytes >= quota;
    if (full === this.#full.has(kind)) return;
    if (full) this.#full.add(kind);
    else this.#full.delete(kind);
    const text = `The room for ${NAMES[kind]} is used up. Remove some to go on.`;
    this.#e.store.tx((t) => {
      this.#e.health.report(t, `quota.${kind}`, full ? 'degraded' : 'ok', full ? text : undefined);
      if (full) putNotice(t, { code: 'quota_full', text });
    });
  }
}
