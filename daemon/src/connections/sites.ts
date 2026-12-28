import type { Json, JsonObject } from '@xinu/proto';
import { type SiteConnections, type SiteIdentity, listKey, listOf, namedTo } from '../browser/sites.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { isControlSite, isPrivateHost } from '../policy/hard-blocks.ts';
import { siteKey } from '../policy/named-sites.ts';
import { type Tx, openOf } from '../store/index.ts';
import { identityKey, plain } from './identity.ts';
import type { Parts } from './parts.ts';
import { type RowPatch, changeRow, findRow, holderOf, stateOf } from './rows.ts';
import type { Account, Begun, ConnectionDescriptor, ConnectionReason, ConnectionSource } from './types.ts';

/**
 * The one switch of the sites where the owner signs in (L36a, L18a). While it is off nobody provides `siteConnections`, so
 * no site can be claimed, `sign_in` says that this is not there yet, and Connections offers no site. It goes on once the
 * apps have the sheet of L18a and the browser clears away the pages of an account that is removed.
 */
export const SITES: { open: boolean } = { open: false };

const KIND = 'site';
/** The id of the service in every such row. The site itself stands in `origin_url`. */
export const SITE = 'site.address';
const REMOVE_BY = 'sign out there, or change the password of that account';

/**
 * Whose account a site is (rule 10). It keeps no password and no cookie: those are in the browser's own folder. Each
 * account of a site is one row, and each row is one person.
 */
export class SiteAccounts implements SiteConnections {
  readonly #p: Pick<Parts, 'clock' | 'store' | 'signals' | 'grants' | 'holds' | 'audit'>;

  constructor(p: Pick<Parts, 'clock' | 'store' | 'signals' | 'grants' | 'holds' | 'audit'>) {
    this.#p = p;
  }

  owns(account: string, who: SiteIdentity): boolean | null {
    return this.#p.store().readTx((r) => {
      const a = siteRow(r, account);
      return a === null ? false : belongs(r, a, siteIdentityKey(r, who));
    });
  }

  signedIn(
    t: Tx,
    account: string,
    who: SiteIdentity | null,
    from: number,
    isSame = false,
  ): number | null {
    const a = siteRow(t, account);
    if (a === null || a.binding !== from) return null;
    const key = who === null ? null : siteIdentityKey(t, who);
    if (key !== null && belongs(t, a, key) === false) return null;
    const { inForce } = stateOf(a);
    // Where the site shows no name, only the owner can say whether it is the person who was signed in before.
    const isTheirWord = isSame && key === null && inForce > 0;
    const isUnsure = inForce > 0 && !isTheirWord && (key === null || a.identityKey !== key);
    const { binding } = this.#change(t, a, {
      ...{ state: 'ok', identityKey: isTheirWord ? a.identityKey : key, ends: true },
      binding: !isTheirWord && (key === null || isUnsure) ? from + 1 : from,
      // The login that was kept for the one before is not that of whoever comes now.
      ...(isUnsure ? { config: withoutLogin(a) } : {}),
      connection: {
        ...{ inForce: inForce + 1, reason: undefined, lastCheck: this.#p.clock.now() },
        ...(isTheirWord ? {} : { shown: who === null ? undefined : plain(who.shown) }),
      },
    });
    if (isUnsure) {
      this.#p.signals()?.bindingChanged(t, a.id);
      this.#p.grants()?.suspendAccount(t, a.id);
    }
    if (!a.paused) this.#p.holds()?.release(t, a.id);
    this.#p.audit()?.append(t, { kind: 'sign_in', body: { account: a.id, service: SITE } });
    // Runs that waited for this account are looked at.
    openOf(t).afterCommit.push(() => this.#p.signals()?.limitChanged());
    return binding;
  }

  /** What the browser says beside the reason can be the name of somebody else, so it is neither kept nor logged. */
  reportFailure(t: Tx, account: string, reason: 'expired' | 'rejected'): void {
    const a = siteRow(t, account);
    if (a === null) return;
    const why: ConnectionReason = reason === 'rejected' ? 'key_rejected' : 'expired';
    // Where nobody has signed in yet nothing is lost, and the card of the run says how its try went.
    if (a.state === 'needs_sign_in' && (a.connection === null || stateOf(a).reason === why)) return;
    this.#change(t, a, { state: 'needs_sign_in', connection: { reason: why } });
    this.#p.holds()?.hold(t, a.id);
  }

  #change(t: Tx, a: Account, p: RowPatch): Account {
    return changeRow(t, this.#p.clock, a.id, { ...p, connection: { ...p.connection, service: SITE } });
  }
}

/** Where the site shows a name. The two spellings of a site are one, so one person there has one key in all spaces. */
export const siteIdentityKey = (r: Reader, { service, principal }: SiteIdentity): string =>
  identityKey(r, { service: siteKey(service), principal });

/**
 * The row of a site where one signs in. A public service without an account has the same kind and a name of its own. One
 * that was made by naming the site and then paused has the name of its kind.
 */
const isOfSite = (a: Account): boolean => [KIND, SITE].includes(stateOf(a).service);
function siteRow(r: Reader, id: string): Account | null {
  const a = findRow(r, id);
  return a !== null && a.kind === KIND && isOfSite(a) && a.state !== 'removing' ? a : null;
}
/** Whether this row is one of a site where the owner signs in, and how it stands. Null: it is something else, or it goes. */
export function siteStands(r: Reader, id: string): { isSignedIn: boolean } | null {
  const a = siteRow(r, id);
  return a === null ? null : { isSignedIn: a.state === 'ok' };
}
/** What the row says of the login in the vault that signs in here. A row that has none is left as it is. */
const withoutLogin = (a: Account): JsonObject =>
  Object.fromEntries(['item', 'kept'].filter((k) => k in a.config).map((k) => [k, null]));
/** Null: this row has nobody yet, and no other row has this person. */
function belongs(r: Reader, a: Account, key: string): boolean | null {
  if (a.identityKey !== null) return a.identityKey === key;
  return holderOf(r, key) === null ? null : false;
}

const common: Omit<ConnectionDescriptor, 'id' | 'name'> = {
  ...{ group: 'other', accountKind: KIND, route: 'browser', signIn: 'live_view', removeBy: REMOVE_BY },
  can: { reads: ['what you see there when you are signed in'], asks: ['sends, orders or changes something'] },
  identity: () => Promise.resolve(null),
  proof: (a) => Promise.resolve({ account: stateOf(a).shown ?? a.label, item: a.label }),
  // Only a page can tell, and the browser says it when it opens one. To ask here must not make a lost sign-in good again.
  health: (a) => Promise.resolve(a.state === 'ok' ? null : (stateOf(a).reason ?? 'expired')),
  // A helper that is silent for an hour says nothing of the site.
  isOftenOff: true,
  settings: (a) => listKey(a.id),
  botsKey: (a) => listKey(a.id),
  mayUse: (r, a, bot) => (listOf(r, a.id) ?? namedTo(r, a.id)).includes(bot),
};

/** The way to any site, and to a second account of one (R-377, point 6). */
const BY_ADDRESS: ConnectionDescriptor = {
  ...{ ...common, id: SITE, name: 'A site you sign in to', byAddress: true },
  aliases: ['website', 'site', 'login'],
};

/** How Connections lists these rows, and how the owner adds one there with `{ address }`. */
export const siteSource: ConnectionSource = {
  list: () => [BY_ADDRESS],
  get: (a) => (isOfSite(a) ? { ...common, id: SITE, name: a.label } : null),
  begin(definition, { service, space, label }) {
    if (service !== SITE)
      throw new XinuError('invalid_argument', 'this service is not described by hand', {
        field: 'definition',
      });
    const origin = originIn(definition);
    return Promise.resolve({
      ...{ service: SITE, label: label ?? new URL(siteKey(origin)).host, config: {} },
      made: (t, a) => {
        placeAt(t, a, space, origin);
      },
      undo: () => Promise.resolve(),
    } satisfies Begun);
  },
};

/** The address that the owner gave. Only its site counts. */
function originIn(definition: Json | null): string {
  const bad = (why: string): never => {
    throw new XinuError('invalid_argument', why, { field: 'definition' });
  };
  const given =
    typeof definition === 'object' && definition !== null && !Array.isArray(definition)
      ? definition['address']
      : null;
  const url = typeof given === 'string' ? URL.parse(given) : null;
  if (url?.protocol !== 'https:' || url.username !== '' || url.password !== '')
    return bad('a site is given by its address, which begins with https://');
  if (isPrivateHost(url.hostname)) return bad('this address is inside a private network');
  if (isControlSite(url)) return bad('what controls Xinu Bot or this Mac is for the owner alone');
  return url.origin;
}
/**
 * All accounts of a site in a space stand under the address of the first, however the owner wrote it this time: by that
 * the browser knows them for one site and keeps a folder for each.
 */
function placeAt(t: Tx, a: Account, space: string, given: string): void {
  const first = t
    .prepare(
      "SELECT origin_url FROM accounts WHERE space = ? AND kind = 'site' AND origin_url IS NOT NULL ORDER BY id",
    )
    .all([space])
    .map((row) => String(row['origin_url']))
    .find((o) => siteKey(o) === siteKey(given));
  const origin = first ?? given;
  const { host } = new URL(siteKey(origin));
  const others = [`https://${host}`, `https://www.${host}`].filter((o) => o !== origin);
  t.prepare(
    "UPDATE accounts SET origin_url = ?, config = json_set(config, '$.origins', json(?)) WHERE id = ?",
  ).run([origin, JSON.stringify(others), a.id]);
}
