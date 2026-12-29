import { type Reader, readRun } from '../engine/rows.ts';
import type { Action } from '../engine/types.ts';
import type { Tx } from '../store/index.ts';
import { LOCK } from '../unlock/open.ts';
import { type Case, handleOf } from './case.ts';
import { sessionKeyOf } from './session-key.ts';
import { type Asking, deletes, peopleOf } from './owner-order.ts';
import type { OwnOrder, StandingAct } from './types.ts';

// R-703, R-707: "Every Friday mail Mira the report", said in the open app, is the order for each Friday. The routine gets a
// right to exactly that: this act, by this account, to these people, under the very plan that was made then. It ends
// with the routine, with another plan, when the owner takes it back, and with a device that was never theirs. A phone that is
// replaced or lost ends none: what they ordered on it goes on. Whatever else the routine does is judged as always.

export interface Routine {
  bot: string;
  /** The slug of the automation. */
  automation: string;
}

const IN_FORCE = `standing_orders s
  JOIN automations a ON a.bot = s.bot AND a.slug = s.automation AND a.own_id = s.own_id AND a.approved_digest = s.digest
  JOIN approval_keys k ON k.key_id = s.key_id JOIN devices d ON d.id = k.device_id
  WHERE s.revoked_at IS NULL AND d.disowned_at IS NULL`;

/** The routines that were ordered on this device and do something by such a right. */
export const orderedOn = (r: Reader, deviceId: string): Routine[] =>
  r
    .prepare(`SELECT DISTINCT s.bot, s.automation FROM ${IN_FORCE} AND d.id = ?`)
    .all([deviceId])
    .map((x) => ({ bot: String(x['bot']), automation: String(x['automation']) }));

const peopleIn = (people: readonly string[]): string =>
  JSON.stringify([...new Set(people.map(handleOf))].sort());

/**
 * Called in the transaction that puts the version in force, after `approved_digest` was written. `made`: the action by which
 * the owner had the routine made or changed; its facts named these acts, so their people stood in the owner's words. The
 * rights of an earlier version end. False: no order in an open app made it, so its acts ask as before.
 */
export function giveStanding(t: Tx, routine: Routine, made: Action, now: number): boolean {
  endStanding(t, routine, now);
  const key = sessionKeyOf(t, made);
  const acts = made.facts.standing ?? [];
  if (key === null || acts.length === 0) return false;
  for (const { tool, operation, account, people } of acts)
    t.prepare(
      `INSERT INTO standing_orders (bot, automation, own_id, digest, tool, operation, account, people, key_id, message_id,
         created_at)
       SELECT bot, slug, own_id, approved_digest, ?3, ?4, ?5, ?6, ?7, ?8, ?9 FROM automations
       WHERE bot = ?1 AND slug = ?2 AND approved_digest IS NOT NULL`,
    ).run([
      ...[routine.bot, routine.automation, tool, operation, account, peopleIn(people), key],
      ...[made.facts.own?.message ?? '', now],
    ]);
  return true;
}

/** The owner takes it back, or the routine is another one now. */
export function endStanding(t: Tx, { bot, automation }: Routine, now: number): void {
  t.prepare(
    'UPDATE standing_orders SET revoked_at = ? WHERE bot = ? AND automation = ? AND revoked_at IS NULL',
  ).run([now, bot, automation]);
}

/** What this routine may do without a question, for the page that shows it. */
export const standingOf = (r: Reader, { bot, automation }: Routine): StandingAct[] =>
  r
    .prepare(`SELECT s.* FROM ${IN_FORCE} AND s.bot = ? AND s.automation = ? ORDER BY s.rowid`)
    .all([bot, automation])
    .map((row) => ({
      ...{ tool: String(row['tool']), operation: String(row['operation']) },
      account: row['account'] === null ? null : String(row['account']),
      people: JSON.parse(String(row['people'])) as string[],
    }));

/** The order behind this very act of a routine, given when the routine was made. Null: there is none. */
export function standingOrderOf(c: Case, asking: readonly Asking[]): OwnOrder | null {
  const { t, run, a } = c;
  if (!LOCK.open || run.attended || run.mandate !== undefined || c.isLeftBehind || deletes(asking))
    return null;
  const root = readRun(t, run.rootId);
  if (root.automation === undefined) return null;
  const people = peopleIn(peopleOf(c));
  const row = t
    .prepare(
      `SELECT s.message_id FROM ${IN_FORCE} AND s.bot = ? AND s.automation = ? AND s.tool = ? AND s.operation = ?
         AND s.account IS ? AND s.people = ? LIMIT 1`,
    )
    .get([root.bot, root.automation, a.tool, a.operation, a.account, people]);
  if (row === undefined || (c.sends && isSentHere(c, String(row['message_id']), people))) return null;
  return { message: String(row['message_id']), receivers: [] };
}

/** By this right once in each run, so that a page which the routine reads cannot make it write ten times. One that they can still take back counts. */
const isSentHere = (c: Case, message: string, people: string): boolean =>
  c.t
    .prepare(
      `SELECT 1 AS n FROM actions WHERE run_id IN (SELECT id FROM runs WHERE root_id = ?) AND id <> ? AND tool = ?
         AND operation = ? AND state IN ('approved', 'dispatched', 'confirmed', 'unconfirmed')
         AND facts ->> '$.own.message' = ? AND json(facts -> '$.own.sentTo') = json(?) LIMIT 1`,
    )
    .get([c.run.rootId, c.a.actionId ?? '', c.a.tool, c.a.operation, message, people]) !== undefined;
