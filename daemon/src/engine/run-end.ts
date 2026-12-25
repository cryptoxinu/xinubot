import type { Tx } from '../store/index.ts';
import type { Engine } from './engine.ts';
import { byOwner, endHooks, sentByEngine } from './registry.ts';
import { actionsWhere, findRun } from './rows.ts';
import { type EndState, moveRun, pushInput } from './run-states.ts';
import type { Action, Run } from './types.ts';

export interface End {
  state: EndState;
  reason?: string;
  /** Up to this event all that the owner wrote counts as read, instead of up to where the run last looked. */
  readTo?: number;
  /** The code that answered in the place of a model. */
  handledBy?: string;
}
/** For `readTo`: whatever there is. */
export const ALL_READ = Number.MAX_SAFE_INTEGER;

/** Allowed without the owner, so only the run that asked may send it. */
const byPolicy = (a: Action): boolean => a.state === 'approved' && !byOwner(a);

/**
 * Ends the live actions of a run and the steps it was in the middle of; the only place that does. What waits for the owner
 * on a card stays. `ends`: the run is over. `winds_down`: it was cancelled and its worker still ends its step. `goes_on`:
 * another worker takes it over, and only what the last one was allowed to send is void.
 */
export function endWork(e: Engine, t: Tx, run: Run, how: 'ends' | 'winds_down' | 'goes_on'): void {
  for (const a of actionsWhere(t, "run_id = ? AND state IN ('proposed', 'approved')", [run.id]))
    if (byPolicy(a) || (how !== 'goes_on' && !sentByEngine(a))) e.states.supersede(t, a.id, 'run_ended');
  if (how !== 'winds_down')
    t.prepare(
      "UPDATE steps SET status = 'interrupted', ended_at = ? WHERE run_id = ? AND status = 'started'",
    ).run([...[e.clock.now(), run.id]]);
  if (how !== 'ends') return;
  for (const hook of endHooks())
    try {
      hook(t, run.id);
    } catch (error) {
      e.log.error('engine.run_end', error, { run: run.id });
    }
}

/** Ends a run with everything that hangs on it, in one transaction. */
export function endRun(e: Engine, t: Tx, run: Run, end: End): Run {
  const now = e.clock.now();
  const unknown = actionsWhere(t, "run_id = ? AND state = 'unconfirmed'", [run.id]).length > 0;
  // First, so that no hook and no parent sees an ended run with a live action.
  endWork(e, t, run, 'ends');
  e.budget.settleLeft(t, run.id);
  e.leases.endOf(t, run.id);
  const unread = readUpTo(t, run, end.readTo ?? (run.state === 'queued' ? ALL_READ : run.inputSeq));
  const ended = moveRun(t, run, unknown ? 'outcome_unknown' : end.state, {
    ...(end.reason === undefined ? {} : { reason: end.reason }),
    set: {
      ...{ lease_owner: null, lease_until: null, wait_ref: null, wait_until: null, waiting_since: null },
      ...{ inputs: '[]', ended_at: now },
      ...(end.handledBy === undefined ? {} : { handled_by: end.handledBy }),
    },
  });
  if (run.parentId !== undefined)
    pushInput(t, findRun(t, run.parentId), { kind: 'child', runId: run.id, state: ended.state });
  if (unread) queueNext(e, t, run.threadId);
  return ended;
}

/**
 * Marks as read what the owner had written up to that event. What came later stays for the next run; true when there is
 * some. So a run that fails before it reads anything does not start again for ever.
 */
function readUpTo(t: Tx, run: Run, seq: number): boolean {
  const later = t
    .prepare(
      `SELECT json_extract(payload, '$.message.id') AS id FROM events
       WHERE thread_id = ? AND seq > ? AND type = 'message.created'
         AND json_extract(payload, '$.message.role') = 'owner'`,
    )
    .all([run.threadId, seq])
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

/** Null: one waits there already. `rootId`: of the run whose order it takes up; else it begins with what is unread. */
export function queueNext(e: Engine, t: Tx, threadId: string, rootId?: string): string | null {
  const there = t.prepare("SELECT 1 AS n FROM runs WHERE thread_id = ? AND state = 'queued'").get([threadId]);
  if (there !== undefined) return null;
  const id = e.newId('run');
  t.prepare(
    `INSERT INTO runs (id, root_id, thread_id, bot, space, source, mode, attended, state, model, lane, budget_micro,
       spent_micro, generation, created_at)
     SELECT ?, ?, id, bot, space, 'owner', 'ask', 1, 'queued', '', 'native', 0, 0, 0, ? FROM threads WHERE id = ?`,
  ).run([id, rootId ?? id, e.clock.now(), threadId]);
  t.append({ type: 'run.state', threadId, payload: { runId: id, state: 'queued' } });
  return id;
}
