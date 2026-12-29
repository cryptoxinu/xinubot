import { rowOf, signInOf } from '../../connections/rows.ts';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';

export function connected(r: Reader, service: string, account: string, space: string) {
  const a = rowOf(r, account);
  if (
    a.space !== space ||
    a.kind !== service ||
    a.connection?.service !== service ||
    a.connection.suite !== undefined ||
    a.connection.inForce < 1 ||
    !a.identityKey ||
    a.state !== 'ok' ||
    a.paused
  )
    throw new XinuError('needs_sign_in', 'Choose a connected account in this space.');
  return { identity: a.identityKey, signIn: signInOf(r, a), label: a.connection.shown ?? a.label };
}
