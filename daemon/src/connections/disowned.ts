import { named } from '../gateway/card-lines.ts';
import type { Disowned } from '../gateway/ports.ts';
import { connectionOf } from '../gateway/under-question.ts';
import type { Tx } from '../store/index.ts';
import { allRows, findRow } from './rows.ts';
import type { Account } from './types.ts';
import { calledOf, nameOf, serviceName } from './words.ts';

const [GAVE, AGAIN, BETWEEN] = ['It gave another key for ', '. Put yours in again.', '; '];
/** An account stands behind a comma of its own, so what stands between two connections is in the name of none. */
const listed = (a: Account): string => calledOf(a).replaceAll(';', ',');

/** A row that is gone took its name along. Which service it was still stands in the log of its sign-ins. */
function serviceOnce(t: Tx, id: string): string | undefined {
  const row = t
    .prepare(
      `SELECT body ->> 'service' AS service FROM audit_log
       WHERE kind = 'sign_in' AND body ->> 'account' = ? ORDER BY n DESC LIMIT 1`,
    )
    .get([id]);
  return serviceName(String(row?.['service'] ?? ''));
}

/** The connections into which devices that were never the owner's have entered a key, as the owner knows them. */
export function namedOfConnections(t: Tx, { deeds }: Pick<Disowned, 'deeds'>): string[] {
  const ids = deeds.flatMap(({ route, what }) =>
    route === 'POST /secrets/{name}' ? (connectionOf(what) ?? []) : [],
  );
  const [there, gone] = [new Set<string>(), new Set<string>()];
  for (const id of ids) {
    const a = findRow(t, id);
    if (a === null || a.state === 'removing') gone.add(serviceOnce(t, id) ?? 'a connection');
    else there.add(listed(a));
  }
  const all = (names: Set<string>): string => named([...names], BETWEEN);
  return [
    ...(there.size === 0 ? [] : [`${GAVE}${all(there)}${AGAIN}`]),
    ...(gone.size === 0
      ? []
      : [`It gave a key for ${all(gone)}, which ${gone.size === 1 ? 'is' : 'are'} not connected any more.`]),
  ];
}

/**
 * A line of such a card when these accounts are forgotten: it says the service alone, and no longer whose account it
 * was. Their rows are gone by now, so it is every account of that service that is not connected.
 */
export function withoutNames(t: Tx, accounts: readonly string[]): (line: string) => string {
  const services = accounts.flatMap((id) => {
    const a = findRow(t, id);
    return (a === null ? serviceOnce(t, id) : nameOf(a)) ?? [];
  });
  const stays = new Set(
    allRows(t).flatMap((a) => (accounts.includes(a.id) || a.state === 'removing' ? [] : [listed(a)])),
  );
  const short = (one: string): string => {
    if (stays.has(one)) return one;
    // Of a service that is in no list, such as a server of the owner's own, nobody can say any more what it was called.
    const name =
      services.length === 0 ? one.split(', ', 1)[0] : services.find((s) => one.startsWith(`${s}, `));
    return name ?? one;
  };
  return (line) => {
    if (!line.startsWith(GAVE) || !line.endsWith(AGAIN)) return line;
    const [, all = '', more = ''] =
      /^(.*?)( and \d+ more)?$/u.exec(line.slice(GAVE.length, -AGAIN.length)) ?? [];
    return `${GAVE}${[...new Set(all.split(BETWEEN).map(short))].join(BETWEEN)}${more}${AGAIN}`;
  };
}
