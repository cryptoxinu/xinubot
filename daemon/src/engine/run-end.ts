import type { Tx } from '../store/index.ts';
import type { Engine } from './engine.ts';
import { sentByEngine } from './registry.ts';
import { actionsWhere, findRun } from './rows.ts';
import { type EndState, moveRun, pushInput } from './run-states.ts';
import type { Action, Run } from './types.ts';

export interface End {
  state: EndState;
  reason?: string;
  /** Also what the owner wrote and the run has not read counts as read: the owner has stopped it. */
  readAll?: true;
}

/** Allowed without the owner, so only the run that asked may send it. */
export const byPolicy = (a: Action): boolean =>
  a.state === 'approved' && a.authorisedBy?.startsWith('approval:') !== true;

/** Ends a run with everything that hangs on it, in one transaction. */
export function endRun(e: Engine, t: Tx, run: Run, end: End): Run {
  const now = e.clock.now();
  const unknown = actionsWhere(t, "run_id = ? AND state = 'unconfirmed'", [run.id]).length > 0;
  // First, so that no hook and no parent sees an ended run with a live action.
  for (const a of actionsWhere(t, "run_id = ? AND state IN ('proposed', 'approved')", [run.id]))
    if (!sentByEngine(a) || byPolicy(a)) e.states.supersede(t, a.id, 'run_ended');
  t.prepare(
    "UPDATE steps SET status = 'interrupted', ended_at = ? WHERE run_id = ? AND status = 'started'",
  ).run([...[now, run.id]]);
  e.budget.settleLeft(t, run.id);
  e.leases.endOf(t, run.id);
  const unread = readBefore(t, run, end.readAll === true || run.state === 'queued');
  const ended = moveRun(t, run, unknown ? 'outcome_unknown' : end.state, {
    ...(end.reason === undefined ? {} : { reason: end.reason }),
    set: {
      ...{ lease_owner: null, lease_until: null, wait_ref: null, wait_until: null, waiting_since: null },
      ...{ inputs: '[]', ended_at: now },
    },
  });
  if (run.parentId !== undefined)
    pushInput(t, findRun(t, run.parentId), { kind: 'child', runId: run.id, state: ended.state });
  if (unread) queueNext(e, t, run);
  return ended;
}

/**
 * Marks as read what was there when the run last looked. What came later stays for the next run; true when there is
 * some. So a run that fails before it reads anything does not start again for ever.
 */
function readBefore(t: Tx, run: Run, all: boolean): boolean {
  const later = all
    ? []
    : t
        .prepare(
          `SELECT json_extract(payload, '$.message.id') AS id FROM events
           WHERE thread_id = ? AND seq > ? AND type = 'message.created'
             AND json_extract(payload, '$.message.role') = 'owner'`,
        )
        .all([run.threadId, run.inputSeq])
        .map((r) => r['id']);
  t.prepare(
    `UPDATE messages SET run_id = ? WHERE thread_id = ? AND role = 'owner' AND run_id IS NULL
       AND id NOT IN (SELECT value FROM json_each(?))`,
  ).run([run.id, run.threadId, JSON.stringify(later)]);
  return (
    t
      .prepare(
        "SELECT 1 AS n FROM messages WHERE thread_id = ? AND role = 'owner' AND run_id IS NULL LIMIT 1",
      )
      .get([run.threadId]) !== undefined
  );
}

function queueNext(e: Engine, t: Tx, run: Run): void {
  const there = t
    .prepare("SELECT 1 AS n FROM runs WHERE thread_id = ? AND state = 'queued'")
    .get([run.threadId]);
  if (there !== undefined) return;
  const id = e.newId('run');
  t.prepare(
    `INSERT INTO runs (id, root_id, thread_id, bot, space, source, mode, attended, state, model, lane, budget_micro,
       spent_micro, generation, created_at)
     SELECT ?, ?, id, bot, space, 'owner', 'ask', 1, 'queued', '', 'native', 0, 0, 0, ? FROM threads WHERE id = ?`,
  ).run([id, id, e.clock.now(), run.threadId]);
  t.append({ type: 'run.state', threadId: run.threadId, payload: { runId: id, state: 'queued' } });
}
