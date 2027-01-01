import type { Account, ConnectionDescriptor, ConnectionSource } from '../connections/types.ts';
import { XinuError } from '../errors.ts';
import type { Helper } from '../helper/client.ts';
import { type PlanDoor, planCleanup, planDoors } from '../models/plan-door.ts';
import type { Store } from '../store/index.ts';
import { given, rowOf, rowsOf } from './sign-ins.ts';

/**
 * The sign-ins at the companies of the models, for Connections: with it there is one way in which an account goes,
 * whichever route was asked. It offers nothing, as a new one is made through its door alone (R-563).
 */
export function signInSource(o: {
  store: () => Store;
  helper: () => Pick<Helper, 'call'>;
}): ConnectionSource {
  const rowIn = ({ id, label, state, paused, config }: Account) =>
    rowOf({ id, label, state, paused: paused ? 1 : 0, config: JSON.stringify(config) });
  const doorOf = (a: Account): PlanDoor | undefined => {
    const { runtime } = rowIn(a);
    return runtime === null ? undefined : planDoors.get(runtime);
  };
  /** At the vendor. The key of an API has no such end. The program of a plan is told whatever it said last. */
  async function revoke(a: Account): Promise<void> {
    if (rowIn(a).runtime === null) return;
    const door = doorOf(a);
    if (door === undefined) throw new XinuError('unsupported', 'nothing here can use this plan');
    await door.signOut(a.id);
  }
  /** It can be called again after a failure, and after a restart. */
  async function forget(a: Account): Promise<void> {
    const { id } = a;
    const row = rowIn(a);
    if (row.runtime !== null) {
      const door = doorOf(a);
      if (door !== undefined) return door.forget(id);
      const cleanup = planCleanup.get(row.runtime);
      if (cleanup === undefined)
        throw new XinuError('unsupported', 'the local sign-in cannot be removed yet');
      return cleanup(id);
    }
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
      ...{ stop: async (x) => doorOf(x)?.stop(x.id), revoke, forget },
      ...given(doorOf(a), 'removeBy'),
    }),
  };
}
