import { findRow, rootOf, signInOf, stateOf } from '../../connections/rows.ts';
import type { Connections } from '../../connections/service.ts';
import type { Store } from '../../store/index.ts';
import { reasonIn } from '../shared/account-work.ts';

/** A delayed refusal must never invalidate the replacement sign-in. */
export function reportRefusal(
  store: Store,
  connections: Pick<Connections, 'reportFailure'>,
  account: string,
  signIn: string,
  error: unknown,
): never {
  const reason = reasonIn(error) ?? (error instanceof Error ? reasonIn(error.cause) : null);
  if (reason !== null && ['key_rejected', 'expired', 'more_access_needed', 'key_missing'].includes(reason)) {
    const slot = store.readTx((r) => {
      const a = findRow(r, account);
      if (!a || a.paused || a.state !== 'ok' || signInOf(r, a) !== signIn) return undefined;
      return stateOf(rootOf(r, a)).inForce;
    });
    if (slot !== undefined) connections.reportFailure(account, reason, undefined, slot);
  }
  throw error;
}
