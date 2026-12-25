import type { Account, ConnectionDescriptor, ConnectionSource } from '../connections/types.ts';
import type { Helper } from '../helper/client.ts';
import { planDoors } from '../models/plan-door.ts';
import type { Store } from '../store/index.ts';
import { rowOf, rowsOf } from './sign-ins.ts';

/**
 * The sign-ins at the companies of the models, for Connections: with it there is one way in which an account goes,
 * whichever route was asked. It offers nothing, as a new one is made through its door alone (R-563).
 */
export function signInSource(o: {
  store: () => Store;
  helper: () => Pick<Helper, 'call'>;
}): ConnectionSource {
  /** It can be called again after a failure, and after a restart. */
  async function forget({ id, label, state, paused, config }: Account): Promise<void> {
    const row = rowOf({ id, label, state, paused: paused ? 1 : 0, config: JSON.stringify(config) });
    // The program is told whatever it said last: what it says can be old.
    if (row.runtime !== null) return planDoors.get(row.runtime)?.signOut(id);
    if (row.auth !== 'api_key') return;
    const isShared = o.store().readTx((r) => rowsOf(r).some((x) => x.id !== id && x.keyName === row.keyName));
    if (!isShared) await o.helper().call('system.secret_delete', { name: row.keyName });
  }
  return {
    list: () => [],
    get: (a): ConnectionDescriptor => ({
      ...{ id: 'provider', name: a.label, group: 'models', accountKind: 'provider', route: 'built_in' },
      // Its key goes to Xinu Host under a name of its own, so Connections asks for none.
      ...{ signIn: 'key', entries: [], can: { reads: [], asks: [] } },
      proof: () => Promise.resolve({ account: a.label, item: '' }),
      health: () => Promise.resolve(null),
      // `forget` ends it at the vendor too.
      revoke: () => Promise.resolve(),
      forget,
    }),
  };
}
