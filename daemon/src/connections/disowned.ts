import { named } from '../gateway/card-lines.ts';
import type { Disowned } from '../gateway/ports.ts';
import { connectionOf } from '../gateway/under-question.ts';
import type { Tx } from '../store/index.ts';
import { findRow } from './rows.ts';
import { calledOf, serviceName } from './words.ts';

/** A row that is gone took its name along. Which service it was still stands in the log of its sign-ins. */
function serviceOnce(t: Tx, id: string): string {
  const row = t
    .prepare(
      `SELECT body ->> 'service' AS service FROM audit_log
       WHERE kind = 'sign_in' AND body ->> 'account' = ? ORDER BY n DESC LIMIT 1`,
    )
    .get([id]);
  return serviceName(String(row?.['service'] ?? '')) ?? 'a connection';
}

/** The connections into which devices that were never the owner's have entered a key, as the owner knows them. */
export function namedOfConnections(t: Tx, { deeds }: Pick<Disowned, 'deeds'>): string[] {
  const ids = deeds.flatMap(({ route, what }) =>
    route === 'POST /secrets/{name}' ? (connectionOf(what) ?? []) : [],
  );
  const [there, gone] = [new Set<string>(), new Set<string>()];
  for (const id of ids) {
    const a = findRow(t, id);
    if (a === null || a.state === 'removing') gone.add(serviceOnce(t, id));
    else there.add(calledOf(a));
  }
  // An account stands behind a comma of its own.
  const all = (names: Set<string>): string => named([...names], '; ');
  return [
    ...(there.size === 0 ? [] : [`It gave another key for ${all(there)}. Put yours in again.`]),
    ...(gone.size === 0
      ? []
      : [`It gave a key for ${all(gone)}, which ${gone.size === 1 ? 'is' : 'are'} not connected any more.`]),
  ];
}
