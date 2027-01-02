import type { Json } from '@xinu/proto';
import { type SiteConnections, type SiteIdentity, listKey, listOf, namedTo } from '../browser/sites.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { isControlSite, isPrivateHost } from '../policy/hard-blocks.ts';
import { siteKey } from '../policy/named-sites.ts';
import { type Tx, openOf } from '../store/index.ts';
import { identityKey, plain } from './identity.ts';
import { ConnectionError } from './oauth.ts';
import type { Parts } from './parts.ts';
import { type RowPatch, allRows, changeRow, findRow, holderOf, insertRow, stateOf } from './rows.ts';
import { heldBack } from './take.ts';
import type {
  Account,
  Begun,
  ConnectionDescriptor,
  ConnectionReason,
  ConnectionSource,
  PageOpened,
} from './types.ts';

/**
 * The one switch of the sites where the owner signs in (L36a, L18a). While it is off nobody provides `siteConnections`,
 * so no site can be claimed, `sign_in` says that this is not there yet, and Connections offers no site. The apps have
 * the sheet of L18a, and it is on since 2027-01-01 by the owner's decision.
 */
export const SITES: { open: boolean } = { open: true };

const KIND = 'site';
/** The id of the service in every such row. The site itself stands in `origin_url`. */
export const SITE = 'site.address';
const REMOVE_BY = 'sign out there, or change the password of that account';

type SitesParts = Pick<Parts, 'clock' | 'store' | 'signals' | 'grants' | 'holds' | 'audit' | 'newId'>;

/**
 * Whose account a site is (rule 10). It keeps no password and no cookie: those are in the browser's own folder. Each
 * account of a site is one row, and each row is one person.
 */
export class SiteAccounts implements SiteConnections {
  readonly #p: SitesParts;

  constructor(p: SitesParts) {
    this.#p = p;
  }

  owns(account: string, who: SiteIdentity): boolean | null {
    return this.#p.store().readTx((r) => {
      const a = siteRow(r, account);
      return a === null ? false : belongs(r, a, siteIdentityKey(r, who));
    });
  }

  add(
    t: Tx,
    { space, origin, namedTo: bots }: { space: string; origin: string; namedTo: readonly string[] },
  ): string {
    guard(space);
    const { clock, newId } = this.#p;
    const isMine = (a: Account): boolean =>
      (listOf(t, a.id) ?? namedTo(t, a.id)).some((b) => bots.includes(b));
    const last = t.prepare('SELECT max(n) AS n FROM messages').get();
    const a = insertRow(t, clock, {
      ...{ id: newId('acc'), space, kind: KIND, label: freeLabel(t, space, origin, isMine) },
      // For which message of the owner it was made says this number (`browser/new-site.ts`).
      config: { namedTo: [...bots], afterMessage: Number(last?.['n'] ?? 0) },
      connection: { service: SITE, inForce: 0, since: clock.now(), deadlines: [] },
    });
    placeAt(t, a, origin);
    return a.id;
  }

  begins(t: Tx, account: string): void {
    const a = siteRow(t, account);
    if (a === null) throw new XinuError('not_found', 'there is no such site');
    if (a.paused) throw new XinuError('paused', 'the owner has paused this site');
    if (a.state === 'ok' || stateOf(a).inForce > 0) return this.reportFailure(t, account, 'expired');
    guard(a.space);
    // Somebody goes on with it, so it is not cleared away as one that nobody finished.
    this.#change(t, a, {});
  }

  signedIn(
    t: Tx,
    account: string,
    who: SiteIdentity | null,
    from: number,
    { same = false, attempt }: { same?: boolean; attempt?: string | undefined } = {},
  ): number | null {
    const a = siteRow(t, account);
    if (a === null || a.paused || a.binding !== from) return null;
    const key = who === null ? null : siteIdentityKey(t, who);
    if (key !== null && belongs(t, a, key) === false) return null;
    const { inForce } = stateOf(a);
    if (inForce === 0 && heldBack(a.space, SITE) !== null) return null;
    // Where the site names nobody the owner has the word, and without it nobody can tell whether it is the same person.
    const isTheirWord = key === null && a.identityKey === null && inForce > 0 && same;
    const isUnsure = inForce > 0 && !isTheirWord && (key === null || a.identityKey !== key);
    const { binding } = this.#change(t, a, {
      ...{ state: 'ok', identityKey: key, ends: true },
      binding: isUnsure || (key === null && !isTheirWord) ? from + 1 : from,
      connection: {
        ...{ inForce: inForce + 1, reason: undefined, lastCheck: this.#p.clock.now() },
        shown: who === null ? undefined : plain(who.shown),
      },
    });
    if (isUnsure) {
      this.#p.signals()?.bindingChanged(t, a.id);
      this.#p.grants()?.suspendAccount(t, a.id);
      // The login that is noted for it may be of the person before. Who signs in with a kept one notes it anew after this.
      t.prepare("UPDATE accounts SET config = json_remove(config, '$.kept', '$.tried') WHERE id = ?").run([
        a.id,
      ]);
    } else takeTried(t, a.id, { attempt: attempt ?? null, binding: from });
    this.#p.holds()?.release(t, a.id);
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
    if (a.state === 'needs_sign_in' && (stateOf(a).inForce === 0 || stateOf(a).reason === why)) return;
    this.#change(t, a, { state: 'needs_sign_in', connection: { reason: why } });
    this.#p.holds()?.hold(t, a.id);
  }

  #change(t: Tx, a: Account, p: RowPatch): Account {
    return changeRow(t, this.#p.clock, a.id, { ...p, connection: { ...p.connection, service: SITE } });
  }
}

/**
 * The login of the vault that waited for the owner's word (`vault/use/rows.ts`): known from now on when they said it of the
 * very use that typed it, and gone when they signed in otherwise or nobody can tell.
 */
function takeTried(
  t: Tx,
  account: string,
  { attempt, binding }: { attempt: string | null; binding: number },
): void {
  t.prepare(
    `UPDATE accounts SET config = json_remove(
       iif(json_extract(config, '$.tried.attempt') = ?1 AND json_extract(config, '$.tried.binding') = ?2,
         json_set(config, '$.kept', json(json_remove(json_extract(config, '$.tried'), '$.attempt', '$.binding'))),
         config),
       '$.tried') WHERE id = ?3`,
  ).run([attempt, binding, account]);
}

/** Asked where a row is made and where the first one signs in: after a restore none is let in before the backup is proven. */
function guard(space: string): void {
  const reason = heldBack(space, SITE);
  if (reason !== null) throw new ConnectionError(reason);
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
/** Null: this row has nobody yet, and no other row has this person. */
function belongs(r: Reader, a: Account, key: string): boolean | null {
  if (a.identityKey !== null) return a.identityKey === key;
  return holderOf(r, key) === null ? null : false;
}

/** What the browser does for a site. Without it nothing of an account can be cleared away, and its removal waits. */
export interface SitePages {
  endAccount(account: string): Promise<void>;
  forgetAccount(account: string, space: string): Promise<void>;
  openDoor(account: string, space: string): Promise<PageOpened>;
  /** The page that waits, or the one that opens just now. */
  doorNow(account: string): Promise<PageOpened | null>;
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
  keepsApart: true,
};

/** The way to any site, and to a second account of one (R-377, point 6). */
const BY_ADDRESS: ConnectionDescriptor = {
  ...{ ...common, id: SITE, name: 'A site you sign in to', byAddress: true },
  aliases: ['website', 'site', 'login'],
};

/** How Connections lists these rows, and how the owner adds one there with `{ address }`. */
export const siteSource = (pages: () => SitePages | null): ConnectionSource => ({
  list: () => [BY_ADDRESS],
  get: (a) => (isOfSite(a) ? { ...common, ...onPages(pages), id: SITE, name: a.label } : null),
  begin(definition, { service, space, label }) {
    if (service !== SITE)
      throw new XinuError('invalid_argument', 'this service is not described by hand', {
        field: 'definition',
      });
    const origin = originIn(definition);
    return Promise.resolve({
      ...{ service: SITE, label: label ?? hostOf(origin), config: {} },
      made: (t, a) => {
        const name = label ?? freeLabel(t, space, origin, (x) => x.id !== a.id);
        t.prepare('UPDATE accounts SET label = ? WHERE id = ?').run([t.clean(name, null), a.id]);
        placeAt(t, a, origin);
      },
      undo: () => Promise.resolve(),
    } satisfies Begun);
  },
});
function onPages(pages: () => SitePages | null): Partial<ConnectionDescriptor> {
  const need = (): SitePages => {
    const there = pages();
    if (there === null) throw new XinuError('tool_failed', 'the browser is not there now');
    return there;
  };
  return {
    stop: async (a) => pages()?.endAccount(a.id),
    forget: async (a) => need().forgetAccount(a.id, a.space),
    page: {
      open: async (a) => need().openDoor(a.id, a.space),
      now: async (a) => (await pages()?.doorNow(a.id)) ?? null,
    },
  };
}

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
const hostOf = (origin: string): string => new URL(siteKey(origin)).host;
/** An account keeps the address as it was asked for. The other spelling is the same site, and no password goes there by code. */
function placeAt(t: Tx, a: Account, origin: string): void {
  const host = hostOf(origin);
  const others = [`https://${host}`, `https://www.${host}`].filter((o) => o !== origin);
  t.prepare(
    "UPDATE accounts SET origin_url = ?, config = json_set(config, '$.origins', json(?)) WHERE id = ?",
  ).run([origin, JSON.stringify(others), a.id]);
}
/** The name of the site, with a number where one of `those` is called so already, so that the owner can say which one. */
function freeLabel(t: Tx, space: string, origin: string, those: (a: Account) => boolean): string {
  const host = hostOf(origin);
  const taken = new Set(
    allRows(t)
      .filter((a) => a.kind === KIND && a.space === space && a.state !== 'removing' && those(a))
      .map((a) => a.label),
  );
  for (let n = 1; ; n++) {
    const label = n === 1 ? host : `${host} ${String(n)}`;
    if (!taken.has(label)) return label;
  }
}
