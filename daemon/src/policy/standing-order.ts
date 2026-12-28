import { type Reader, readRun } from '../engine/rows.ts';
import type { Run } from '../engine/types.ts';
import type { Tx } from '../store/index.ts';
import { LOCK } from '../unlock/open.ts';
import { type Case, handleOf } from './case.ts';
import { type Asking, deletes, peopleOf } from './owner-order.ts';
import type { OwnOrder, StandingAct } from './types.ts';

// R-703, R-707: "Every Friday mail Mira the report", said in the open app, is the order for each Friday. The routine gets a
// right to exactly that: this act, by this account, to these people, under the very plan that was made then. It hangs on
// the key of the device as a signature does, so it ends with a lost device, with the routine, with another plan, and when
// the owner takes it back. Whatever else the routine does is judged as always.

export interface Routine {
  bot: string;
  /** The slug of the automation. */
  automation: string;
}

/**
 * "Decline whatever clashes with my gym" names nobody, so its right has no people and covers the bare answer to whoever
 * invites. An answer with words in it tells them something, and asks.
 */
export const INVITED = { tool: 'calendar', operation: 'respond' } as const;
const isAnswer = ({ tool, operation }: Pick<StandingAct, 'tool' | 'operation'>): boolean =>
  tool === INVITED.tool && operation === INVITED.operation;

const IN_FORCE = `standing_orders s
  JOIN automations a ON a.bot = s.bot AND a.slug = s.automation AND a.own_id = s.own_id AND a.approved_digest = s.digest
  JOIN approval_keys k ON k.key_id = s.key_id JOIN devices d ON d.id = k.device_id
  WHERE s.revoked_at IS NULL AND k.state = 'active' AND d.state = 'enrolled'`;

const peopleIn = (people: readonly string[]): string =>
  JSON.stringify([...new Set(people.map(handleOf))].sort());

/** Whether a routine can have such a right in this build. */
export const givesStanding = (): boolean => LOCK.open;

/**
 * Called in the transaction that puts a version in force, after `approved_digest` was written. `acts`: those that the version
 * names, which the owner has ordered in an open app or read on the sheet that they signed. `key`: by which they did.
 * `message`: the one that ordered it. The rights of an earlier version end. Without a key its acts ask as before.
 */
export function giveStanding(
  t: Tx,
  routine: Routine,
  { acts, key, message = '' }: { acts: readonly StandingAct[]; key: string | undefined; message?: string },
  now: number,
): void {
  endStanding(t, routine, now);
  if (key === undefined) return;
  for (const { tool, operation, account, people } of acts)
    t.prepare(
      `INSERT INTO standing_orders (bot, automation, own_id, digest, tool, operation, account, people, key_id, message_id,
         created_at)
       SELECT bot, slug, own_id, approved_digest, ?3, ?4, ?5, ?6, ?7, ?8, ?9 FROM automations
       WHERE bot = ?1 AND slug = ?2 AND approved_digest IS NOT NULL`,
    ).run([
      ...[routine.bot, routine.automation, tool, operation, account, peopleIn(people), key],
      ...[message, now],
    ]);
}

/** The owner has signed a change of its bot, and with it this very plan under another digest. */
export function moveStanding(t: Tx, { bot, automation }: Routine, from: string, to: string): void {
  t.prepare(
    'UPDATE standing_orders SET digest = ? WHERE bot = ? AND automation = ? AND digest = ? AND revoked_at IS NULL',
  ).run([to, bot, automation, from]);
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
  if (run.attended || run.mandate !== undefined || c.isLeftBehind || deletes(asking)) return null;
  // The routine names no sum, nothing to install and no login, so each of these is another question.
  if (a.pays !== undefined || a.installs !== undefined || a.kept !== undefined) return null;
  const { tool, operation, account } = a;
  const answers = isAnswer(a);
  if (answers && a.target['comment'] !== undefined) return null;
  const people = answers ? [] : peopleOf(c);
  const message = standingMessage(t, run, { tool, operation, account, people });
  if (message === null || (c.sends && !answers && isSentHere(c, peopleIn(people)))) return null;
  return { message, receivers: [] };
}

/** Whether the routine of this run may do exactly this without a question. */
export const isStanding = (r: Reader, runId: string, act: StandingAct): boolean =>
  standingMessage(r, readRun(r, runId), act) !== null;

/** The message with which the owner ordered it. Null: they have not. */
function standingMessage(r: Reader, run: Pick<Run, 'rootId'>, act: StandingAct): string | null {
  if (!LOCK.open) return null;
  const { bot, automation } = readRun(r, run.rootId);
  if (automation === undefined) return null;
  const row = r
    .prepare(
      `SELECT s.message_id FROM ${IN_FORCE} AND s.bot = ? AND s.automation = ? AND s.tool = ? AND s.operation = ?
         AND s.account IS ? AND s.people = ? LIMIT 1`,
    )
    .get([bot, automation, act.tool, act.operation, act.account, peopleIn(act.people)]);
  return row === undefined ? null : String(row['message_id']);
}

/** Once in each run, so that a page which the routine reads cannot make it write ten times. */
const isSentHere = (c: Case, people: string): boolean =>
  c.t
    .prepare(
      `SELECT 1 AS n FROM actions WHERE run_id IN (SELECT id FROM runs WHERE root_id = ?) AND id <> ? AND tool = ?
         AND operation = ? AND state IN ('dispatched', 'confirmed', 'unconfirmed')
         AND json(facts -> '$.own.sentTo') = json(?) LIMIT 1`,
    )
    .get([c.run.rootId, c.a.actionId ?? '', c.a.tool, c.a.operation, people]) !== undefined;
