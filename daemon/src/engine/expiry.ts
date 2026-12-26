import type { Engine } from './engine.ts';
import { DEADLINE } from './links.ts';
import { OF_ACTIVE, actionsWhere, readAction, readRun, runsWhere } from './rows.ts';
import { endRun } from './run-end.ts';

/** Ends what nobody has answered or sent in its time. It works while paused too. */
export function expireDue(e: Engine): void {
  const now = e.clock.now();
  const due = e.store.readTx((r) =>
    actionsWhere(r, "state IN ('proposed', 'approved') AND expires_at <= ?", [now]),
  );
  for (const { id } of due) {
    e.store.tx((t) => {
      if (['proposed', 'approved'].includes(readAction(t, id).state)) e.states.expire(t, id);
    });
  }
  const next = e.store.readTx((r) =>
    r.prepare("SELECT min(expires_at) AS at FROM actions WHERE state IN ('proposed', 'approved')").get(),
  )?.['at'];
  e.wakes.set('expiry', typeof next === 'number' ? next : null, () => e.queue.pulse());
  endOverdue(e, now);
}

/**
 * What a run was given to begin and to wait in ends while it does not work, too: the one above it goes on without it. Once
 * that one has ended nobody counts on it, and it waits for an approval as long as the card says (R-525).
 */
function endOverdue(e: Engine, now: number): void {
  const still = `${OF_ACTIVE} link IN ('consult', 'spawn') AND (state = 'queued' OR state = 'needs_owner' AND NOT (needs = 'approval'
    AND EXISTS (SELECT 1 FROM runs p WHERE p.id = runs.parent_id AND p.ended_at IS NOT NULL)))`;
  for (const { id } of e.store.readTx((r) => runsWhere(r, `${still} AND deadline_at <= ?`, [now])))
    e.store.tx((t) => {
      const run = readRun(t, id);
      if (run.state !== 'queued' && run.state !== 'needs_owner') return;
      e.queue.forget(id);
      endRun(e, t, run, { state: 'cancelled', reason: DEADLINE });
    });
  const next = e.store.readTx((r) =>
    r.prepare(`SELECT min(deadline_at) AS at FROM runs WHERE ${still}`).get(),
  )?.['at'];
  e.wakes.set('overdue', typeof next === 'number' ? next : null, () => e.queue.pulse());
}
