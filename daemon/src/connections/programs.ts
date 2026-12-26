import type { Bundles } from './bundle.ts';
import { serviceOf } from './renewal.ts';
import { isRoot, stateOf } from './rows.ts';
import type { Account, OAuthRequest } from './types.ts';

interface Access {
  a: Account;
  q: OAuthRequest;
  /** Where it was given. */
  place: string;
}

/**
 * The connections whose access cannot be ended at the service by itself (CO-29). Many services end everything that a
 * person gave to a program when one access of it is ended. So where another connection signs in as the same program, and
 * nothing says that it is of another person, its access could end with this one. A program that was registered for one
 * connection is of that one alone. `of`: only this one is looked at, which may be going already.
 */
export async function endWithOthers(
  bundles: Pick<Bundles, 'read'>,
  rows: readonly Account[],
  of?: string,
): Promise<Set<string>> {
  const all: Access[] = [];
  for (const a of rows) {
    if (a.connection === null || !isRoot(a) || stateOf(a).inForce === 0) continue;
    const { q } = await serviceOf(a);
    const place = q.issuer ?? q.endpoints?.token;
    if (place !== undefined) all.push({ a, q, place });
  }
  const programOf = async ({ a, q }: Access): Promise<string | undefined> =>
    q.client?.kind === 'metadata_document'
      ? q.client.url
      : (await bundles.read(a.id)).registration?.['client_id'];
  const found = new Set<string>();
  for (const mine of all) {
    if (of !== undefined && mine.a.id !== of) continue;
    const beside = all.filter(
      (x) =>
        x.a.id !== mine.a.id && x.a.state !== 'removing' && x.place === mine.place && !areTwoPeople(mine, x),
    );
    // Only now is the key store asked, which is seldom.
    const program = beside.length === 0 ? undefined : await programOf(mine);
    if (program === undefined) continue;
    for (const x of beside) if ((await programOf(x)) === program) found.add(mine.a.id);
  }
  return found;
}
/** Two rows never hold one identity. At two servers one person has two, so there it says nothing. */
function areTwoPeople(x: Access, y: Access): boolean {
  const isNamed = ({ a }: Access): boolean => (a.identityKey ?? stateOf(a).held) !== undefined;
  return isNamed(x) && isNamed(y) && x.q.resource === y.q.resource;
}
