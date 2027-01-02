import type { StageKeepParams, VaultEnvelope, VaultSealed, VaultWrap } from '@xinu/proto';
import type { FlowStep } from '../credentials/fill.ts';
import { idMaker } from '../ids.ts';
import type { AuditSink, Clock } from '../ports.ts';
import type { Row, SqlDriver, Tx } from '../store/index.ts';
import { chip } from './chip.ts';
import { type SealedItem, moved, writeItems } from './items.ts';
import { sealsFor } from './rekey.ts';
import { atMost, isAddress, isStrong } from './text.ts';
import { noteWay, wayOf } from './use/rows.ts';
import { vaultChanged } from './visibility.ts';

/**
 * Whether a login that the owner typed or picked on the sheet of a site can be kept for the next time (L52a). On since
 * 2027-01-01 by the owner's decision. Still owed: a made-up login picked from Apple Passwords on a real iPhone and a
 * real Mac, kept, found nowhere but in the vault, and used once more there after one yes.
 */
export const VAULT_KEEP = { open: true };

type Reader = Pick<SqlDriver, 'prepare'>;
const parsed = <T>(v: unknown): T => JSON.parse(String(v)) as T;

/** The login of the sheet, by what the owner reads of it. `user`: what they typed as their name there, if the page asks. */
export interface FromSheet {
  account: string;
  user: string | null;
}
export type KnownLogin = Pick<StageKeepParams, 'known' | 'ownerPub'>;

const siteOf = (r: Reader, account: string): Row | undefined =>
  r
    .prepare(
      `SELECT space, label, origin_url, binding, config FROM accounts
       WHERE id = ? AND kind = 'site' AND state <> 'removing'`,
    )
    .get([account]);

/** A name that looks like a password is shown nowhere: it may be one that went into the wrong field. */
const shown = (user: string | null): string | undefined =>
  user === null || (isStrong(user) && !isAddress(user)) ? undefined : atMost(user, 320);

/**
 * The one item that this login is a new version of. The one that was used for this connection, or else the only one of the
 * site with the same name; with another name it is another login (L18, rule 32). When somebody signs in who may be another
 * person, the connection knows no login any more (`SiteAccounts.signedIn`). What was typed without a name is then a login of
 * its own: that only one lies there says nothing of whose it is, and its name and the seed of its codes would go along.
 */
function itemFor(r: Reader, site: Row, user: string | undefined): Row | undefined {
  const origin = String(site['origin_url']);
  const way = wayOf(site['config']);
  const there = r
    .prepare(
      `SELECT i.id, i.plain, i.version, v.envelope, v.host_wrap,
         (SELECT max(version) FROM vault_versions WHERE item_id = i.id) AS newest
       FROM vault_items i JOIN vault_versions v ON v.item_id = i.id AND v.version = i.version
       WHERE i.space = ? AND i.kind = 'login' AND i.state <> 'removed'
         AND json_extract(v.envelope, '$.held') IS NULL
         AND EXISTS (SELECT 1 FROM json_each(i.places) p WHERE json_extract(p.value, '$.origin') = ?)
       ORDER BY i.id`,
    )
    .all([String(site['space']), origin]);
  const nameOf = (x: Row): string | undefined => parsed<{ user?: string }>(x['plain']).user?.toLowerCase();
  const typed = user?.toLowerCase();
  const isOther = (x: Row): boolean => typed !== undefined && nameOf(x) !== undefined && nameOf(x) !== typed;
  const used = there.find((x) => x['id'] === way?.item);
  if (used !== undefined && !isOther(used)) return used;
  const same = there.filter((x) => typed !== undefined && nameOf(x) === typed);
  return same.length === 1 ? same[0] : undefined;
}

/** What Xinu Host needs to seal it: the item that is there, if there is one, and for whom. */
function knownLogin(r: Reader, { account, user }: FromSheet): KnownLogin | null {
  const site = siteOf(r, account);
  if (site === undefined) return null;
  const its = itemFor(r, site, shown(user));
  const ownerPub = sealsFor(r);
  const wrap = its?.['host_wrap'];
  return {
    ...(ownerPub === undefined ? {} : { ownerPub }),
    ...(its === undefined
      ? {}
      : {
          known: {
            ...{ envelope: parsed<VaultEnvelope>(its['envelope']), newest: Number(its['newest']) },
            ...{ named: true, ...(typeof wrap === 'string' ? { hostWrap: parsed<VaultWrap>(wrap) } : {}) },
          },
        }),
  };
}

export interface SheetLogin extends FromSheet {
  /** The connection as it was when the sign-in had worked. */
  binding: number;
  attempt: string;
  known: KnownLogin;
  sealed: VaultSealed;
  device: string;
}
/** What the sign-in asks of the vault. */
export interface SheetLogins {
  newItem(): string;
  known(r: Reader, from: FromSheet): KnownLogin | null;
  keep(t: Tx, login: SheetLogin): void;
  isKept(r: Reader, of: { account: string; attempt: string }): boolean;
}

/**
 * Writes the login of a sign-in that worked, at "Ask me", and with it the way in that worked (L52a, rules 12 and 13). In one
 * transaction: there is the whole item or none. Throws when the vault or the connection is another one since.
 */
function keepLogin(t: Tx, o: SheetLogin, { clock, audit, isHeld }: KeepParts): void {
  const { account, sealed, known, device } = o;
  const site = siteOf(t, account);
  if (site === undefined || Number(site['binding']) !== o.binding) return moved();
  const user = shown(o.user);
  const its = itemFor(t, site, user);
  const was = known.known?.envelope;
  const isAsItWas =
    was === undefined
      ? its === undefined
      : its?.['id'] === was.item &&
        Number(its['version']) === was.version &&
        Number(its['newest']) === known.known?.newest;
  if (!isAsItWas) return moved();
  const hint = user === undefined ? {} : { user };
  const item: SealedItem = {
    ...{ item: sealed.item, version: sealed.version, how: sealed.how, said: sealed.said, by: 'owner' },
    ...{ kind: 'login', title: String(site['label']), site: String(site['origin_url']), hint, plain: hint },
    fields: sealed.envelope?.fields ?? [],
    ...(sealed.envelope === undefined ? {} : { envelope: sealed.envelope }),
    ...(sealed.hostWrap === undefined ? {} : { hostWrap: sealed.hostWrap }),
    at: { blockIndex: 0, range: { start: 0, end: 0, kind: 'vault' } },
  };
  writeItems(t, {
    ...{
      space: String(site['space']),
      items: [item],
      stamp: null,
      heldBy: isHeld(t, device) ? device : undefined,
      threadId: '',
    },
    ...{ clock, audit },
  });
  const now = t.prepare('SELECT version FROM vault_items WHERE id = ?').get([sealed.item]);
  // One that waits for the owner's word beside the one in force is not used yet.
  if (Number(now?.['version']) === sealed.version) {
    // As the sign-in has just written them.
    const { loginUrl, flow = [] } = parsed<{ loginUrl?: string; flow?: FlowStep[] }>(site['config']);
    const way = { item: sealed.item, version: sealed.version, loginUrl: loginUrl ?? null, flow };
    noteWay(t, account, 'kept', way);
  }
  t.prepare("UPDATE accounts SET config = json_set(config, '$.keptFrom', ?) WHERE id = ?").run([
    ...[o.attempt, account],
  ]);
  vaultChanged(t, chip(t, sealed.item) ?? moved(), sealed.version);
}

/** Whether the login of this sign-in is in the vault, also for whoever asks once more. */
const isKept = (r: Reader, { account, attempt }: { account: string; attempt: string }): boolean =>
  r
    .prepare("SELECT 1 FROM accounts WHERE id = ? AND json_extract(config, '$.keptFrom') = ?")
    .get([account, attempt]) !== undefined;

export interface KeepParts {
  clock: Clock;
  audit: AuditSink;
  /** Whether the owner is still asked if this device is theirs (R-541). */
  isHeld: (t: Tx, device: string) => boolean;
}
export const sheetLogins = (o: () => KeepParts): SheetLogins => ({
  newItem: () => idMaker(o().clock)('itm'),
  known: knownLogin,
  keep: (t, login) => {
    keepLogin(t, login, o());
  },
  isKept,
});
