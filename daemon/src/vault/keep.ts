import type { JsonObject, VaultEnvelope, VaultKnown, VaultSealed, VaultWrap } from '@xinu/proto';
import { isHeld } from '../gateway/held.ts';
import type { Helper } from '../helper/client.ts';
import { idMaker } from '../ids.ts';
import type { AuditSink, Clock } from '../ports.ts';
import type { SqlDriver, Store, Tx } from '../store/index.ts';
import { checkPaper } from './asks.ts';
import { type SealedItem, moved, writeItems } from './items.ts';
import { sealsFor } from './rekey.ts';
import { vaultChanged } from './visibility.ts';

type Reader = Pick<SqlDriver, 'prepare'>;

/** The login of a site that its owner types at the sheet, and wants to have kept. */
export interface TypedLogin {
  account: string;
  /** The device on which they type it. */
  device: string;
  /** What the page asks for: `username`, `password`. */
  fields: readonly string[];
}
export interface LoginToKeep extends TypedLogin {
  /** That of the account by this very sign-in. */
  binding: number;
  /** Xinu Host closes what it still holds of this sign-in. Nothing of it comes here. */
  seal(o: { item: string; known?: VaultKnown; ownerPub?: string }): Promise<VaultSealed>;
  /** In the transaction that keeps it. */
  written(t: Tx): void;
}
export interface KeepParts {
  store: Store;
  helper: Helper | null;
  clock: Clock;
  audit: AuditSink;
}

interface Its {
  id: string;
  newest: number;
  envelope: VaultEnvelope;
  hostWrap?: VaultWrap;
}
interface Place {
  binding: number;
  space: string;
  label: string;
  origin: string;
  loginUrl: string | null;
  flow: JsonObject[string];
  /** The login that this account has already. */
  item: Its | null;
}
const parsed = <T>(v: unknown): T => JSON.parse(String(v)) as T;
const has = (fields: readonly { name: string }[], name: string): boolean =>
  fields.some((f) => f.name === name);

function itemOf(r: Reader, id: unknown, at: { space: string; origin: string }): Its | null {
  if (typeof id !== 'string') return null;
  const row = r
    .prepare(
      `SELECT v.envelope, v.host_wrap, (SELECT max(version) FROM vault_versions WHERE item_id = i.id) AS newest
       FROM vault_items i JOIN vault_versions v ON v.item_id = i.id AND v.version = i.version
       WHERE i.id = ? AND i.space = ? AND i.kind = 'login' AND i.state <> 'removed'
         AND EXISTS (SELECT 1 FROM json_each(i.places) p WHERE p.value ->> 'origin' = ?)`,
    )
    .get([id, at.space, at.origin]);
  if (row === undefined) return null;
  const wrap = row['host_wrap'];
  return {
    ...{ id, newest: Number(row['newest']), envelope: parsed<VaultEnvelope>(row['envelope']) },
    ...(wrap === null ? {} : { hostWrap: parsed<VaultWrap>(wrap) }),
  };
}

/** Where a login that is typed now would go. Null: it cannot be kept, so the sheet offers it to nobody. */
function placeFor(r: Reader, { account, device, fields }: TypedLogin): Place | null {
  // Until the owner has said whose this device is, nothing that it gives takes the place of their own (R-541).
  if (!fields.includes('password') || isHeld(r, device)) return null;
  const row = r
    .prepare(
      `SELECT space, label, origin_url, binding, config FROM accounts
       WHERE id = ? AND kind = 'site' AND state <> 'removing'`,
    )
    .get([account]);
  if (row === undefined) return null;
  const [space, origin] = [String(row['space']), String(row['origin_url'])];
  const config = parsed<Record<'item' | 'kept' | 'loginUrl' | 'flow', JsonObject[string]>>(row['config']);
  const { item, kept, loginUrl, flow = [] } = config;
  const ofUse = typeof kept === 'object' && kept !== null && !Array.isArray(kept) ? kept['item'] : null;
  const its = itemOf(r, item ?? ofUse, { space, origin });
  // A new version of it would have no user name any more.
  if (its !== null && has(its.envelope.fields, 'user') && !fields.includes('username')) return null;
  return {
    ...{ binding: Number(row['binding']), space, label: String(row['label']), origin, flow },
    ...{ loginUrl: typeof loginUrl === 'string' ? loginUrl : null, item: its },
  };
}
export const mayKeep = (r: Reader, w: TypedLogin): boolean => placeFor(r, w) !== null;

/**
 * Keeps the login of a sign-in that worked (L18a, rules 29 to 32), as the one login of its account: the first is a new entry
 * at "Ask me", and each later one a new version of that entry and of no other. False: it is not kept, and nothing is.
 */
export async function keepLogin({ store, helper, clock, audit }: KeepParts, w: LoginToKeep): Promise<boolean> {
  await checkPaper(store, helper, clock);
  const read = (r: Reader): Place | null => {
    const at = placeFor(r, w);
    return at?.binding === w.binding ? at : null;
  };
  const [before, ownerPub] = store.readTx((r) => [read(r), sealsFor(r)] as const);
  if (before === null) return false;
  const { item } = before;
  const sealed = await w.seal({
    item: idMaker(clock)('itm'),
    ...(ownerPub === undefined ? {} : { ownerPub }),
    ...(item === null
      ? {}
      : {
          known: {
            ...{ envelope: item.envelope, newest: item.newest, named: true },
            ...(item.hostWrap === undefined ? {} : { hostWrap: item.hostWrap }),
          },
        }),
  });
  store.tx((t) => {
    const at = read(t);
    if (at === null || at.item?.id !== item?.id || at.item?.newest !== item?.newest) return moved();
    const its = sealedItem(at, sealed);
    const [chip] = writeItems(t, { space: at.space, items: [its], stamp: null, threadId: '', clock, audit });
    if (chip === undefined) return moved();
    if (its.how === 'new') placeNew(t, its.item, at);
    if (its.how === 'version') withoutName(t, its);
    noteAt(t, w.account, { ...at, item: its.item, version: its.version });
    w.written(t);
    vaultChanged(t, chip, its.version);
  });
  return true;
}

const sealedItem = (at: Place, { item, version, how, said, envelope, hostWrap }: VaultSealed): SealedItem => ({
  ...{ item, version, said, kind: 'login', title: at.label, site: at.origin, hint: {}, plain: {}, by: 'owner' },
  // This Mac could not compare it with the one before. The site has just taken it, so it is the one that counts.
  how: how === 'pending' ? 'version' : how,
  fields: envelope?.fields.map(({ name, secret }) => ({ name, secret })) ?? [],
  ...(envelope === undefined ? {} : { envelope }),
  ...(hostWrap === undefined ? {} : { hostWrap }),
  at: { blockIndex: 0, range: { start: 0, end: 0, kind: 'vault', item } },
});

function placeNew(t: Tx, item: string, { origin, loginUrl }: Place): void {
  const place = { kind: 'site', origin, ...(loginUrl === null ? {} : { loginUrl }) };
  t.prepare("UPDATE vault_items SET places = ?, origin = 'sheet' WHERE id = ?").run([
    JSON.stringify([place]),
    item,
  ]);
}
/** The name that it shows is of the version before. Nobody here knows the one that was typed. */
function withoutName(t: Tx, { item, version }: SealedItem): void {
  const without = "hint = json_remove(hint, '$.user'), plain = json_remove(plain, '$.user')";
  t.prepare(`UPDATE vault_items SET ${without} WHERE id = ?`).run([item]);
  t.prepare(`UPDATE vault_versions SET ${without} WHERE item_id = ? AND version = ?`).run([item, version]);
}
/** The account knows its login, and how the site was signed in to with it (R-671). */
function noteAt(
  t: Tx,
  account: string,
  { item, version, loginUrl, flow }: Omit<Place, 'item'> & { item: string; version: number },
): void {
  t.prepare(
    `UPDATE accounts SET config = json_set(json_remove(config, '$.refused', '$.tried'), '$.item', ?, '$.kept', json(?))
     WHERE id = ?`,
  ).run([item, JSON.stringify({ item, version, loginUrl, flow }), account]);
}
