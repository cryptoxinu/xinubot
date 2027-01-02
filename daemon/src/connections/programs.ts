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
 * nothing says that it is of another person, its access could end with this one. A program that entered itself did so once
 * for all that sign in there; one that the owner made for a single connection is of that one alone. `of`: only this one is
 * looked at, which may be going already.
 */
export async function endWithOthers(
  bundles: Pick<Bundles, 'read'>,
  rows: readonly Account[],
  of?: string,
): Promise<Set<string>> {
  const all = await accessesOf(rows);
  const programOf = ({ a, q }: Access): Promise<string | undefined> =>
    programIn(q, async () => (await bundles.read(a.id)).registration);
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
async function accessesOf(rows: readonly Account[]): Promise<Access[]> {
  const all: Access[] = [];
  for (const a of rows) {
    if (a.connection === null || !isRoot(a) || stateOf(a).inForce === 0) continue;
    const { q } = await serviceOf(a);
    const place = placeOf(q);
    if (place !== undefined) all.push({ a, q, place });
  }
  return all;
}
const placeOf = (q: OAuthRequest): string | undefined => q.issuer ?? q.endpoints?.token;
/** As whom a sign-in is known, and where. Null: no program signs in, as with a key. */
export function programOf(q: OAuthRequest, client: string | undefined): string | null {
  const place = placeOf(q);
  return place === undefined || client === undefined ? null : JSON.stringify([place, client]);
}
/** The same of access that is in a bundle or in the memory of this process. */
export async function programWith(
  root: Account,
  registration: Record<string, string> | undefined,
): Promise<string | null> {
  const { q } = await serviceOf(root);
  return programOf(q, await programIn(q, () => Promise.resolve(registration)));
}
/** Whoever was registered in the place of the document is known there under that name alone. */
async function programIn(
  q: OAuthRequest,
  registration: () => Promise<Record<string, string> | undefined>,
): Promise<string | undefined> {
  const known = (await registration())?.['client_id'];
  return known ?? (q.client?.kind === 'metadata_document' ? q.client.url : undefined);
}

/**
 * The connections that could end with access that nobody has put in force: they work with the same program at the same
 * place, and nothing says that they are of another person. `isNamed`: the service has said whose this access is.
 */
export async function besideDraft(
  bundles: Pick<Bundles, 'read'>,
  rows: readonly Account[],
  draft: { root: Account; registration: Record<string, string> | undefined; isNamed: boolean },
): Promise<Account[]> {
  const { q } = await serviceOf(draft.root);
  const place = placeOf(q);
  const mine = await programIn(q, () => Promise.resolve(draft.registration));
  if (place === undefined || mine === undefined) return [];
  const beside = (await accessesOf(rows)).filter(
    (x) =>
      x.place === place &&
      x.a.state !== 'removing' &&
      !(draft.isNamed && x.a.identityKey !== null && x.q.resource === q.resource),
  );
  const found: Account[] = [];
  for (const { a, q: its } of beside)
    if ((await programIn(its, async () => (await bundles.read(a.id)).registration)) === mine) found.push(a);
  return found;
}
/** Two rows never hold one identity. At two servers one person has two, so there it says nothing. */
function areTwoPeople(x: Access, y: Access): boolean {
  const isNamed = ({ a }: Access): boolean => (a.identityKey ?? stateOf(a).held) !== undefined;
  return isNamed(x) && isNamed(y) && x.q.resource === y.q.resource;
}
