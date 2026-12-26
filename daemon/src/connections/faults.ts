import type { HealthComponent } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { allRows, isRoot, isUnfinished, stateOf } from './rows.ts';
import { mayPass } from './types.ts';
import { nameOf } from './words.ts';

/** For `GET /health`: the connections that do not work. One that the owner has paused or not finished is no fault. */
export function connectionFaults(r: Reader): HealthComponent[] {
  return allRows(r)
    .filter(
      (a) => a.connection !== null && isRoot(a) && !a.paused && !isUnfinished(a) && a.state !== 'removing',
    )
    .flatMap((a) => {
      const { reason = null } = stateOf(a);
      if (a.state === 'ok' && reason === null) return [];
      const name = nameOf(a);
      const detail =
        a.state === 'needs_sign_in'
          ? `${name} needs you to sign in again. Open Connections.`
          : mayPass(reason)
            ? `${name} does not answer now. Xinu Bot tries again by itself.`
            : `${name} needs a look. Open Connections.`;
      const state = a.state === 'ok' ? 'degraded' : a.state;
      return [{ component: `connection:${a.id}`, title: name, state, detail }];
    });
}
