import type { HealthComponent } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { allRows, isRoot, isUnfinished, stateOf } from './rows.ts';
import { nameOf, troubleOf } from './words.ts';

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
      const state = a.state === 'ok' ? 'degraded' : a.state;
      return [{ component: `connection:${a.id}`, title: name, state, detail: troubleOf(name, reason) }];
    });
}
