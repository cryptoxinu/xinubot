import type { Tx } from '../store/index.ts';
import { retireBreakQuestions } from './after-break.ts';
import { BROKE, offerAgain } from './again.ts';
import type { Engine } from './engine.ts';
import { claimsAgain, signedAnew } from './go-on.ts';
import { cancelAll, cancelTree } from './cancel.ts';
import { cancelledBy } from './fence.ts';
import { noteUnchecked } from './health.ts';
import { LEASE_MS } from './lease.ts';
import { RESTORE, begunAt, isBelow, timeUp } from './links.ts';
import { holdAll } from './owner-dispatch.ts';
import { sweepPlanWaits } from './plan-busy.ts';
import { sweepPlansAsked } from './plans-asked.ts';
import { sentByEngine } from './registry.ts';
import {
  PARKED,
  PARKING,
  actionsWhere,
  isActive,
  isHeldBy,
  isParking,
  isPaused,
  readRun,
  runsWhere,
} from './rows.ts';
import { ALL_READ, endRun, endWork, orAside, queueNext } from './run-end.ts';
import { moveRun } from './run-states.ts';
import type { Action, Run } from './types.ts';
import { stopMessage, stoppedAllSince } from './stop-words.ts';

/** Found at work this often, a run is what brings the daemon down. */
const MAX_RECOVERIES = 3;

export interface Recovered {
  /** Runs that go on, each already under a new generation of this process. */
  runs: Run[];
  unconfirmed: number;
}

/**
 * Puts right what the last process left, from local rows alone and in one transaction (rule 19): it calls nobody,
 * starts nothing and sends nothing. What was in flight is fenced off, and `work` does the rest.
 */
export function recover(e: Engine, t: Tx): Recovered {
  // The process that held these is gone.
  t.prepare("DELETE FROM leases WHERE kind = 'action'").run();
  const inFlight = actionsWhere(t, "state = 'dispatched'");
  for (const a of inFlight) e.states.unconfirm(t, a.id, 'crash', null);
  e.budget.settleLeft(t);
  holdAll(e, t, isPaused(t) && !(isParking(t) && isHeldBy(t, 'update')) ? 'pause' : 'restart');
  // The ONE plan-leave sweep, here at the core start and for every run that was at work, before any worker or lane takes
  // one up (R-637 points 2, 7, 8, 9). It reads the stored mark alone. A run whose prompt went out with no answer is
  // never run again by itself below.
  const crashedOnPlan = new Set(reconcilePlanTurns(t));
  // An owner-first wait mark whose run has ended or is gone will never wake again, so it goes here too (R-637 point 5).
  sweepPlanWaits(t);
  sweepPlansAsked(t);

  // First whatever was stopped, each with all below it: one that is over must not go on because it was read before.
  for (const run of stillActive(e, t)) {
    const by = cancelledBy(run) ?? stoppedBy(t, run);
    if (by !== null)
      orAside(e, t, run, () => void cancelTree(e, t, run, by), { state: 'cancelled', reason: by });
  }
  retireBreakQuestions(t);
  signedAnew(e, t);
  // The Mac was not restarted yet, or has no power: the runs stay where they were put down.
  const parks = isParking(t);
  if (isPaused(t)) {
    if (!parks) cancelAll(e, t, 'pause');
    noteUnchecked(t);
  }
  // A run whose plan prompt was marked as sent but got no stored answer is ended here by the engine — one card, "Try
  // again" — and no lane (plan, native, another model) takes it up to send or pay twice (R-637 points 2, 7, 8). This is
  // the core start alone; a module restart calls `takeOverAll` without it, by which time these runs are already ended.
  for (const run of stillActive(e, t))
    if (run.state === 'running' && crashedOnPlan.has(run.id))
      orAside(e, t, run, () => {
        offerAgain(t, run, BROKE);
        endRun(e, t, run, { state: 'failed', reason: BROKE });
      });
  const runs = parks ? [] : takeOverAll(e, t, (run) => !crashedOnPlan.has(run.id));
  dropOrphans(e, t);
  return { runs, unconfirmed: inFlight.length };
}

/**
 * Those at work that nobody in this process works on, each under a new generation. What their legs keep is given out anew,
 * in the one order for that and not in the order of the runs, and whoever gets nothing waits for money.
 */
export function takeOverAll(e: Engine, t: Tx, isLeft: (run: Run) => boolean): Run[] {
  const runs: Run[] = [];
  for (const run of stillActive(e, t)) {
    if (run.state !== 'running' || !isLeft(run)) continue;
    const next = orAside(e, t, run, () => takeOver(e, t, run));
    if (next?.state === 'running') runs.push(next);
  }
  e.budget.renew(t, { all: true });
  return runs.filter((run) => orAside(e, t, run, () => claimsAgain(e, t, run)) === true);
}

/**
 * Settle the plan-leave turns the last process left (R-637 points 2, 7, 8, 9), the one sweep the core start runs. A turn
 * whose prompt was marked as sent counts as used (it reached the vendor); one reserved but never marked is given back.
 * A turn still held AND marked is a prompt that went out with no answer — a clean close would have settled it first — so
 * its run crashed mid-send; its id is returned for the caller to end with "Try again" and never run again by itself.
 */
export function reconcilePlanTurns(t: Tx): string[] {
  const crashed = t
    // Older daemons could commit the used turn while its answer was still missing.
    .prepare(
      `SELECT DISTINCT p.run_id AS run FROM plan_turns p
      WHERE p.marked_at IS NOT NULL AND (p.state = 'held' OR
        (p.state = 'used' AND EXISTS (SELECT 1 FROM steps s JOIN runs r ON r.id=s.run_id
          WHERE s.id=p.step_id AND s.run_id=p.run_id AND s.status='started' AND r.state='running')))`,
    )
    .all([])
    .map((r) => String(r['run']));
  t.prepare("UPDATE plan_turns SET state = 'used' WHERE state = 'held' AND marked_at IS NOT NULL").run([]);
  t.prepare("UPDATE plan_turns SET state = 'released' WHERE state = 'held' AND marked_at IS NULL").run([]);
  return crashed;
}

/**
 * A word of the owner that stops a run stops what it has left at work as well. What they asked beside it only a hard one
 * stops.
 */
function stoppedBy(t: Tx, run: Run): string | null {
  if (stopMessage(t, run.id, run.threadId) !== null) return 'stop_word';
  const above = isBelow(run) && run.parentId !== undefined ? readRun(t, run.parentId) : null;
  if (above === null) return null;
  const isStopped =
    (run.rootId !== run.id && stopMessage(t, above.id, above.threadId) !== null) ||
    stoppedAllSince(t, above.threadId, begunAt(t, run));
  return isStopped ? 'parent' : null;
}

/** The active runs one after the other, each as it is when its turn comes: what was done to another may have ended it. */
function* stillActive(e: Engine, t: Tx): Generator<Run> {
  for (const { id } of e.activeRuns(t)) {
    const run = readRun(t, id);
    if (isActive(run.state)) yield run;
  }
}

function takeOver(e: Engine, t: Tx, run: Run): Run | null {
  const now = e.clock.now();
  const row = t.prepare('SELECT lease_until, lease_owner FROM runs WHERE id = ?').get([run.id]);
  const crashes = [PARKED, PARKING].includes(String(row?.['lease_owner'])) ? 0 : 1;
  if (crashes > 0 && run.recoveries >= MAX_RECOVERIES) {
    endRun(e, t, run, { state: 'failed', reason: 'crash_loop' });
    return null;
  }
  // The time the daemon was down does not count: the lease was renewed until shortly before.
  const until = row?.['lease_until'];
  const worked = typeof until === 'number' ? until - LEASE_MS : null;
  const down = worked === null ? 0 : Math.max(0, now - worked);
  const deadline = run.deadlineAt === undefined ? null : run.deadlineAt + down;
  // One in legs closes its leg at its next step, and so writes down how far it came.
  if (deadline !== null && deadline <= now && run.leg === undefined) {
    endRun(e, t, run, timeUp(run));
    return null;
  }
  endWork(e, t, run, 'goes_on');
  return moveRun(t, run, 'running', {
    set: {
      ...{ generation: run.generation + 1, lease_owner: e.self, lease_until: now + LEASE_MS },
      ...{ recoveries: run.recoveries + crashes, deadline_at: deadline },
    },
  });
}

/** Actions that nobody can answer: the process died between the row and its card. Their run may be over. */
function dropOrphans(e: Engine, t: Tx): void {
  for (const a of actionsWhere(t, "state = 'proposed'"))
    if (!hasSurface(t, a)) e.states.supersede(t, a.id, 'no_card');
}
function hasSurface(t: Tx, a: Action): boolean {
  const card = t.prepare("SELECT 1 AS n FROM cards WHERE action_id = ? AND state = 'open'").get([a.id]);
  if (card !== undefined) return true;
  // One of a series waits behind the draft, which names the one that goes now.
  const draft = t
    .prepare(
      `SELECT 1 AS n FROM drafts WHERE action_id = ?1 UNION ALL SELECT 1 FROM send_series s
         JOIN drafts d ON d.id = s.draft_id JOIN send_series now ON now.action_id = d.action_id
       WHERE s.action_id = ?1 AND now.series_id = s.series_id`,
    )
    .get([a.id]);
  return draft !== undefined || (a.decision.answer !== 'allow' && isHeldBack(t, a) && !sentByEngine(a));
}
/** One of those that L06 lets wait behind its summary: the notice of that run or of this hour is open. */
function isHeldBack(t: Tx, a: Action): boolean {
  const notice = t
    .prepare(
      `SELECT 1 AS n FROM cards WHERE kind = 'notice' AND state = 'open'
         AND json_extract(body, '$.code') = 'approval_flood' AND (run_id = ? OR run_id IS NULL)`,
    )
    .get([a.runId]);
  return notice !== undefined;
}

const active = (t: Tx): Run[] => runsWhere(t, "state IN ('queued', 'running', 'needs_owner')");

/** What a restore does to runs and actions, inside its own transaction (R-044). */
export function epochChange(e: Engine, t: Tx): { expired: number; unconfirmed: string[] } {
  const waiting = actionsWhere(t, "state IN ('proposed', 'approved')");
  for (const a of waiting) e.states.expire(t, a.id, 'restore');
  const inFlight = actionsWhere(t, "state = 'dispatched'");
  for (const a of inFlight) e.states.unconfirm(t, a.id, 'restore', null);
  e.budget.settleLeft(t);
  t.prepare('DELETE FROM leases').run();
  // What nobody has read yet gets a run too, which ends with the others: the owner sees that it was not answered.
  const unread = t.prepare(
    `SELECT DISTINCT thread_id FROM messages WHERE role = 'owner' AND run_id IS NULL AND thread_id NOT IN
       (SELECT thread_id FROM runs WHERE state IN ('queued', 'running', 'needs_owner'))`,
  );
  for (const { thread_id: threadId } of unread.all()) queueNext(e, t, String(threadId));
  // The news of a task leaves the words of the owner to a run that its end begins. That one reads them, and ends as well.
  for (let left = active(t); left.length > 0; left = active(t))
    for (const run of left) endRun(e, t, run, { state: 'failed', reason: RESTORE, readTo: ALL_READ });
  return { expired: waiting.length, unconfirmed: inFlight.map((a) => a.id) };
}
