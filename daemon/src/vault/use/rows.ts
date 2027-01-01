import type { JsonObject, VaultPlace } from '@xinu/proto';
import type { RunOrigin } from '../../engine/origin.ts';
import { OF_ACTIVE, type Reader } from '../../engine/rows.ts';
import type { FlowStep } from '../../credentials/fill.ts';
import type { Tx } from '../../store/index.ts';

/**
 * Where one use stands. `released`: Xinu Host was asked for the value, and may have given it. `sent`: it goes into the
 * page, or went.
 */
export type UsePhase = 'asked' | 'released' | 'sent' | 'over';
/** Nothing left the vault. Any other end may have left something that the run can read. */
export const REFUSED = 'refused';

export interface NewUse {
  id: string;
  item: string;
  version: number;
  bot: string;
  run: string;
  root: string;
  origin: RunOrigin;
  place: VaultPlace;
  /** The connection that it signs in to. */
  account: string | null;
  under: 'once' | 'always';
}

export function insertUse(t: Tx, u: NewUse, at: number): void {
  t.prepare(
    `INSERT INTO vault_uses (id, item_id, version, bot, run_id, root_id, origin, place, account_id, under, phase,
       created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'asked', ?)`,
  ).run([
    ...[u.id, u.item, u.version, u.bot, u.run, u.root, u.origin, JSON.stringify(u.place), u.account, u.under],
    at,
  ]);
}
export function moveUse(t: Tx, id: string, phase: 'released' | 'sent'): void {
  t.prepare("UPDATE vault_uses SET phase = ? WHERE id = ? AND phase <> 'over'").run([phase, id]);
}
/** The first end stands. */
export function endUse(t: Tx, id: string, outcome: string, at: number): boolean {
  const { changes } = t
    .prepare(
      "UPDATE vault_uses SET phase = 'over', outcome = ?, ended_at = ? WHERE id = ? AND phase <> 'over'",
    )
    .run([outcome, at, id]);
  return Number(changes) > 0;
}
/** At the start, of what the last process began: what was sent may have worked, and nobody sends it again by itself. */
export function endLeftUses(t: Tx, at: number, before: number): void {
  t.prepare(
    `UPDATE vault_uses SET outcome = iif(phase = 'asked', '${REFUSED}', 'unconfirmed'), phase = 'over', ended_at = ?
     WHERE phase <> 'over' AND created_at <= ?`,
  ).run([at, before]);
}

/** Something left the vault, or may have. */
const RELEASED = `phase <> 'asked' AND ifnull(outcome, '') <> '${REFUSED}'`;
/** No run of its work is at work or waits. */
const IS_OVER = `NOT EXISTS (SELECT 1 FROM runs WHERE ${OF_ACTIVE} root_id = vault_uses.root_id)`;

/**
 * The uses of items that are no longer in the vault. The work that was given one can still read it somewhere, so its line
 * stays until that work is over and Xinu Host has forgotten the value.
 */
export function dropGoneUses(t: Tx): void {
  t.prepare(
    `DELETE FROM vault_uses WHERE item_id IN (SELECT id FROM vault_items WHERE state = 'removed')
       AND (held = 'ended' OR (NOT (${RELEASED}) AND ${IS_OVER}))`,
  ).run([]);
  // That something was paid stays, so that it is not paid again. Its words go once nobody has to look for it any more.
  t.prepare(
    `UPDATE purchases SET shop = '', cart = '{}', service_ref = NULL
     WHERE shop <> '' AND state IN ('paid', 'failed', 'released')
       AND item_id IN (SELECT id FROM vault_items WHERE state = 'removed')`,
  ).run();
}

/**
 * Whether what this run reads may hold anything of the vault: something was given to its work, and that work goes on. A
 * call that comes back after its run has ended is looked at as well.
 */
export const holdsValues = (r: Reader, run: { id: string; rootId: string }): boolean =>
  r
    .prepare(
      `SELECT 1 FROM vault_uses WHERE root_id = ?1 AND ${RELEASED}
         AND (held IN ('held', 'lost') OR NOT EXISTS (SELECT 1 FROM runs WHERE ${OF_ACTIVE} id = ?2)) LIMIT 1`,
    )
    .get([run.rootId, run.id]) !== undefined;

/** The work is over. True: Xinu Host has to hear of it. */
export function endWork(t: Tx, root: string): boolean {
  t.prepare(
    `UPDATE vault_uses SET held = iif(${RELEASED}, 'ending', 'ended') WHERE root_id = ? AND held IN ('held', 'lost')`,
  ).run([root]);
  return isEnding(t, root);
}
/** The same at the start, for works whose end the last process did not see. */
export function endLeftWorks(t: Tx): void {
  const left = t
    .prepare(`SELECT DISTINCT root_id AS root FROM vault_uses WHERE held IN ('held', 'lost') AND ${IS_OVER}`)
    .all([]);
  for (const { root } of left) endWork(t, String(root));
}
export const isEnding = (r: Reader, root: string): boolean =>
  r.prepare("SELECT 1 FROM vault_uses WHERE root_id = ? AND held = 'ending' LIMIT 1").get([root]) !==
  undefined;
export const endingWorks = (r: Reader): string[] =>
  r
    .prepare("SELECT DISTINCT root_id AS root FROM vault_uses WHERE held = 'ending'")
    .all([])
    .map((row) => String(row['root']));
/** Xinu Host has forgotten what that work was given. */
export function noteEnded(t: Tx, root: string): void {
  t.prepare("UPDATE vault_uses SET held = 'ended' WHERE root_id = ? AND held = 'ending'").run([root]);
}

/** Xinu Host knows nothing of what this work was given before now. One that is on its way at this moment is not meant. */
export function noteLost(t: Tx, root: string): void {
  t.prepare(
    `UPDATE vault_uses SET held = 'lost' WHERE root_id = ? AND held = 'held' AND phase IN ('sent', 'over')`,
  ).run([root]);
}
/** What one use has given, as far as the row says it. */
export interface LostUse {
  item: string;
  version: number;
  bot: string;
  run: string;
  origin: string;
  place: VaultPlace;
}
/** Of what this work was given, what Xinu Host does not look for any more. */
export const lostUses = (r: Reader, root: string): LostUse[] =>
  r
    .prepare(
      `SELECT item_id, version, bot, run_id, origin, place FROM vault_uses
       WHERE root_id = ? AND held = 'lost' AND ${RELEASED} ORDER BY rowid`,
    )
    .all([root])
    .map((row) => ({
      ...{ item: String(row['item_id']), version: Number(row['version']), bot: String(row['bot']) },
      ...{ run: String(row['run_id']), origin: String(row['origin']) },
      place: JSON.parse(String(row['place'])) as VaultPlace,
    }));
/** Xinu Host has it again. `place`: only what went there; without it the whole item. */
export function noteFound(
  t: Tx,
  root: string,
  { item, version, place }: Pick<LostUse, 'item' | 'version'> & { place?: VaultPlace },
): void {
  t.prepare(
    `UPDATE vault_uses SET held = 'held'
     WHERE root_id = ? AND item_id = ? AND version = ? AND held = 'lost' AND ifnull(?, place) = place`,
  ).run([root, item, version, place === undefined ? null : JSON.stringify(place)]);
}
export const isWorkOver = (r: Reader, root: string): boolean =>
  r.prepare(`SELECT 1 FROM runs WHERE ${OF_ACTIVE} root_id = ? LIMIT 1`).get([root]) === undefined;

/** Whether a login was sent for this account in this work. It goes out once (L18, rule 27). */
export const wasSent = (r: Reader, root: string, account: string): boolean =>
  r
    .prepare(
      `SELECT 1 FROM vault_uses WHERE root_id = ? AND account_id = ? AND outcome IS NOT 'ok'
         AND (phase = 'sent' OR outcome IN ('rejected', 'unconfirmed', 'to_confirm', 'needs_code')) LIMIT 1`,
    )
    .get([root, account]) !== undefined;
export const usesSince = (r: Reader, item: string, since: number): number =>
  Number(
    r
      .prepare('SELECT count(*) AS n FROM vault_uses WHERE item_id = ? AND created_at > ?')
      .get([item, since])?.['n'],
  );

/** What the connection of a site knows of the login that is kept for it. */
export interface KnownWay {
  item: string;
  version: number;
  loginUrl: string | null;
  flow: FlowStep[];
}
/**
 * One that code typed where the site shows no name. It is used for nothing until the owner has said of this very use that it
 * is them, on a page that nobody has touched since: then `SiteAccounts.signedIn` makes it the known one. Any other sign-in at
 * the account takes it away.
 */
interface Tried extends KnownWay {
  binding: number;
  /** The use that typed it. */
  attempt: string;
}
const record = (v: unknown): JsonObject => JSON.parse(typeof v === 'string' ? v : '{}') as JsonObject;

/** The way that worked the last time, by what the site or the owner said of it. */
export const wayOf = (config: unknown): KnownWay | null =>
  ((record(config) as { kept?: unknown }).kept as KnownWay | undefined) ?? null;
/** A login that the site refused. The same version is not typed again. */
export function isRefused(config: unknown, item: string, version: number): boolean {
  const { refused } = record(config) as { refused?: { item: string; version: number } };
  return refused?.item === item && refused.version === version;
}
export function noteWay(t: Tx, account: string, key: 'kept' | 'tried', way: KnownWay | Tried): void {
  t.prepare(
    `UPDATE accounts SET config = json_set(json_remove(config, '$.refused', '$.tried'), '$.${key}', json(?))
     WHERE id = ? AND kind = 'site'`,
  ).run([JSON.stringify(way), account]);
}
export function noteRefused(t: Tx, account: string, of: { item: string; version: number }): void {
  t.prepare(
    `UPDATE accounts SET config = json_set(json_remove(config, '$.kept', '$.tried'), '$.refused', json(?))
     WHERE id = ? AND kind = 'site'`,
  ).run([JSON.stringify(of), account]);
}
/** Another login goes into the page: what the owner says of it afterwards is not said of the one before. */
export function forgetTried(t: Tx, account: string): void {
  t.prepare("UPDATE accounts SET config = json_remove(config, '$.tried') WHERE id = ? AND kind = 'site'").run(
    [account],
  );
}
/** The site signs in otherwise than the last time, so the owner is asked again. */
export function forgetWay(t: Tx, account: string): void {
  t.prepare(
    "UPDATE accounts SET config = json_remove(config, '$.kept', '$.tried') WHERE id = ? AND kind = 'site'",
  ).run([account]);
}
