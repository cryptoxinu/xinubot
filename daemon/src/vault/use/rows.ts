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

/**
 * The uses of items that are no longer in the vault. The work that was given one can still read it somewhere, so its line
 * stays until no run of that work goes on. `ended`: a run that is ending now.
 */
export function dropGoneUses(t: Tx, ended = ''): void {
  t.prepare(
    `DELETE FROM vault_uses WHERE item_id IN (SELECT id FROM vault_items WHERE state = 'removed')
       AND NOT EXISTS (SELECT 1 FROM runs WHERE ${OF_ACTIVE} root_id = vault_uses.root_id AND id <> ?)`,
  ).run([ended]);
  // That something was paid stays, so that it is not paid again. Its words go once nobody has to look for it any more.
  t.prepare(
    `UPDATE purchases SET shop = '', cart = '{}', service_ref = NULL
     WHERE shop <> '' AND state IN ('paid', 'failed', 'released')
       AND item_id IN (SELECT id FROM vault_items WHERE state = 'removed')`,
  ).run();
}

/** Whether anything of the vault may have come into the work that this run belongs to. */
export const holdsValues = (r: Reader, root: string): boolean =>
  r
    .prepare(
      `SELECT 1 FROM vault_uses WHERE root_id = ? AND phase <> 'asked' AND ifnull(outcome, '') <> '${REFUSED}' LIMIT 1`,
    )
    .get([root]) !== undefined;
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
interface Tried extends KnownWay {
  binding: number;
}
const record = (v: unknown): JsonObject => JSON.parse(typeof v === 'string' ? v : '{}') as JsonObject;

/**
 * The way that worked the last time. Where the site shows no name the owner says that it is them, on a card that ends
 * later: the account has a higher `binding` from then on, and so what was tried right before it is known to work.
 */
export function wayOf(config: unknown, binding: number): KnownWay | null {
  const { kept, tried } = record(config) as { kept?: unknown; tried?: unknown };
  const last = tried as Tried | undefined;
  if (last !== undefined && last.binding < binding) return last;
  return (kept as KnownWay | undefined) ?? null;
}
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
/** The site signs in otherwise than the last time, so the owner is asked again. */
export function forgetWay(t: Tx, account: string): void {
  t.prepare(
    "UPDATE accounts SET config = json_remove(config, '$.kept', '$.tried') WHERE id = ? AND kind = 'site'",
  ).run([account]);
}
