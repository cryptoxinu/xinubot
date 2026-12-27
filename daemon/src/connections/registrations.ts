import { LOOPBACK_PORTS, redirectAddress } from './oauth.ts';
import type { Parts } from './parts.ts';
import { descriptorOf, suiteOf } from './registry.ts';
import { serviceOf } from './renewal.ts';
import { allRows, isRoot, stateOf } from './rows.ts';
import type { Account, OAuthRequest, Redirect } from './types.ts';

type Registration = Record<string, string>;

/** Whether this program enters itself there when it has to, so that what it is known as is of no single account. */
export const entersItself = ({ client }: OAuthRequest): boolean =>
  client?.kind === 'dynamic' || (client?.kind === 'metadata_document' && client.isOurs === true);

/** Every address to which this service may lead back. A program is entered with all of them. */
export const waysBack = (q: OAuthRequest, kind: Redirect['kind']): string[] =>
  kind === 'app_scheme'
    ? [redirectAddress(q, { kind })]
    : LOOPBACK_PORTS.map((port) => redirectAddress(q, { kind, port }));

/**
 * As what this program has entered itself: once for each issuer, however many servers have their people sign in there and
 * however often somebody begins (L36 rule 36). It is kept with each connection that works. Until there is one it is known
 * to this process alone, for nothing of a sign-in that nobody finished may stay.
 */
export class Registrations {
  readonly #p: Parts;
  readonly #made = new Map<string, Promise<Registration>>();

  constructor(p: Parts) {
    this.#p = p;
  }

  /** `isRefused`: the service did not take this program for the account that signs in now. */
  async of(
    q: OAuthRequest,
    kind: Redirect['kind'],
    o: { enter: () => Promise<Registration>; isRefused: (client: string) => boolean },
  ): Promise<Registration> {
    const place = placeOf(q, waysBack(q, kind));
    const known = this.#made.get(place);
    if (known !== undefined) {
      const registration = await known;
      if (!o.isRefused(registration['client_id'] ?? '')) return registration;
      if (this.#made.get(place) === known) this.#made.delete(place);
      return this.of(q, kind, o);
    }
    const made = this.#ofOthers(place, o.isRefused).then((found) => found ?? o.enter());
    this.#made.set(place, made);
    try {
      return await made;
    } catch (e) {
      if (this.#made.get(place) === made) this.#made.delete(place);
      throw e;
    }
  }

  /** That of a connection which works with it. */
  async #ofOthers(place: string, isRefused: (client: string) => boolean): Promise<Registration | undefined> {
    const works = (a: Account): boolean =>
      a.connection !== null && isRoot(a) && a.state !== 'removing' && stateOf(a).inForce > 0;
    for (const a of this.#p.store().readTx(allRows).filter(works).toReversed()) {
      const { q } = await serviceOf(a);
      const kind = suiteOf(stateOf(a).service)?.redirect ?? (await descriptorOf(a))?.redirect;
      if (kind === undefined || !entersItself(q)) continue;
      if (kind === 'app_scheme' && q.appCallback === undefined) continue;
      if (placeOf(q, waysBack(q, kind)) !== place) continue;
      const { registration } = await this.#p.bundles.read(a.id);
      const id = registration?.['client_id'];
      if (id !== undefined && !isRefused(id)) return registration;
    }
    return undefined;
  }
}
const placeOf = (q: OAuthRequest, ways: readonly string[]): string =>
  JSON.stringify([q.issuer ?? q.endpoints?.register ?? null, ways]);
