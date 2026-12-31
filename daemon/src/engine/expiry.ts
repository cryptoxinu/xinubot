import type { ApprovalCard } from '@xinu/proto';
import type { Engine } from './engine.ts';
import { putNotice } from './health.ts';
import { DEADLINE } from './links.ts';
import { laterEnd } from './registry.ts';
import type { Action } from './types.ts';
import { OF_ACTIVE, actionsWhere, findRun, readAction, readRun, runsWhere } from './rows.ts';
import { endRun } from './run-end.ts';
import type { Tx } from '../store/index.ts';

/** The code of the notice about something that the owner was asked for and that had little time for a yes. */
export const RAN_OUT = 'approval_ran_out';
const hasCard = (t: Tx, actionId: string): boolean =>
  t
    .prepare("SELECT 1 AS n FROM cards WHERE action_id = ? AND kind = 'approval' AND state = 'open'")
    .get([actionId]) !== undefined;
/** Only the release of a kept sign-in has so little time. The notice stays, and one tap has the work done now (R-707). */
function tellRanOut(t: Tx, actionId: string): void {
  const { runId } = readAction(t, actionId);
  const open = t
    .prepare("SELECT 1 AS n FROM cards WHERE run_id = ? AND body ->> '$.code' = ? AND state = 'open'")
    .get([runId, RAN_OUT]);
  const run = findRun(t, runId);
  if (open !== undefined || run === null) return;
  putNotice(t, {
    ...{ code: RAN_OUT, actionId, runId, threadId: run.threadId, actions: ['run_now', 'ack'] },
    text: 'A sign-in needed your yes, and its time is short, so it ran out and that part was not done. Do it now? You are asked again.',
  });
}

/** Ends what nobody has answered or sent in its time. It works while paused too. */
export function expireDue(e: Engine): void {
  const now = e.clock.now();
  const due = e.store.readTx((r) =>
    actionsWhere(r, "state IN ('proposed', 'approved') AND expires_at <= ?", [now]),
  );
  for (const { id } of due) {
    e.store.tx((t) => {
      const a = readAction(t, id);
      if (!['proposed', 'approved'].includes(a.state)) return;
      const later = a.state === 'proposed' ? laterEnd(t, a) : null;
      if (later !== null && later > now) return waitsOn(t, a, later);
      const isAsked = a.state === 'proposed' && hasCard(t, id);
      e.states.expire(t, id);
      if (isAsked) tellRanOut(t, id);
    });
  }
  const next = e.store.readTx((r) =>
    r.prepare("SELECT min(expires_at) AS at FROM actions WHERE state IN ('proposed', 'approved')").get(),
  )?.['at'];
  e.wakes.set('expiry', typeof next === 'number' ? next : null, () => e.queue.pulse());
  endOverdue(e, now);
}

/** The sheet, its card and the run behind it wait on together. The act is the same one, and so is what the owner signs. */
function waitsOn(t: Tx, a: Action, until: number): void {
  t.prepare('UPDATE actions SET expires_at = ? WHERE id = ?').run([until, a.id]);
  t.prepare(
    "UPDATE runs SET wait_until = ? WHERE id = ? AND state = 'needs_owner' AND needs = 'approval' AND wait_ref = ?",
  ).run([until, a.runId, a.stepId]);
  const cards = t
    .prepare("SELECT id, body FROM cards WHERE action_id = ? AND kind = 'approval' AND state = 'open'")
    .all([a.id]);
  for (const card of cards) {
    const body = JSON.parse(String(card['body'])) as ApprovalCard;
    t.updateCard(String(card['id']), { body: { ...body, expiresAt: until } });
  }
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
