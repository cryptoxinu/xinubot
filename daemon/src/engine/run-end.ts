import type { Tx } from '../store/index.ts';
import { becomesOwners } from '../store/messages.ts';
import type { Engine } from './engine.ts';
import { hearsOwner, isNews, isSilent } from './links.ts';
import { byOwner, linkHooks, sentByEngine } from './registry.ts';
import { actionsWhere, findRun, isActive, runsWhere } from './rows.ts';
import { type EndState, type StoredInput, moveRun, pushInput, storedInputs } from './run-states.ts';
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
  const news = storedInputs(t, run.id).filter((i) => isNewsOf(t, i));
  const ended = moveRun(t, run, unknown ? 'outcome_unknown' : end.state, {
    ...(end.reason === undefined ? {} : { reason: end.reason }),
    set: {
      ...{ lease_owner: null, lease_until: null, wait_ref: null, wait_until: null, waiting_since: null },
      ...{ inputs: '[]', ended_at: now },
      ...(end.handledBy === undefined ? {} : { handled_by: end.handledBy }),
    },
  });
  if (unread) queueNext(e, t, run.threadId);
  tellAbove(e, t, ended);
  linkHooks()?.ended(t, ended);
  // Read by nobody: what ended a moment before this run still has to reach the owner. A run that began only to tell of it
  // and could not does not begin again for ever.
  if (!isSilent(ended) && (!isNews(ended) || isWell(ended))) for (const i of news) tellThread(e, t, ended, i);
  return ended;
}

/**
 * Marks as read what the owner had written up to that event. What came later stays for the next run; true when there is
 * some. So a run that fails before it reads anything does not start again for ever. A run that does not hear the owner
 * leaves everything.
 */
function readUpTo(t: Tx, run: Run, seq: number): boolean {
  if (hearsOwner(run)) markRead(t, run, seq);
  return (
    t
      .prepare(
        "SELECT 1 AS n FROM messages WHERE thread_id = ? AND role = 'owner' AND run_id IS NULL LIMIT 1",
      )
      .get([run.threadId]) !== undefined
  );
}
function markRead(t: Tx, run: Run, seq: number): void {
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
}

export function queueNext(e: Engine, t: Tx, threadId: string): void {
  const there = runsWhere(t, "thread_id = ? AND state = 'queued'", [threadId])[0];
  if (there !== undefined) {
    if (isNews(there)) becomesOwners(t, there.id);
    return;
  }
  const id = e.newId('run');
  t.prepare(
    `INSERT INTO runs (id, root_id, thread_id, bot, space, source, mode, attended, state, model, lane, budget_micro,
       spent_micro, generation, created_at)
     SELECT ?, ?, id, bot, space, 'owner', 'ask', 1, 'queued', '', 'native', 0, 0, 0, ? FROM threads WHERE id = ?`,
  ).run([id, id, e.clock.now(), threadId]);
  t.append({ type: 'run.state', threadId, payload: { runId: id, state: 'queued' } });
}

const isWell = (run: Run): boolean => run.state === 'succeeded' || run.state === 'nothing_to_do';
const isNewsOf = (t: Tx, i: StoredInput): boolean =>
  i.kind === 'task' || (i.kind === 'child' && findRun(t, i.runId)?.link !== undefined);

/** The run above hears of the end, unless a call of its own waits for it. */
function tellAbove(e: Engine, t: Tx, run: Run): void {
  const above = run.parentId === undefined ? null : findRun(t, run.parentId);
  if (above === null || above.rootId !== run.rootId || run.answers === 'call') return;
  const input: StoredInput = { kind: 'child', runId: run.id, state: run.state };
  if (run.link !== 'spawn' && run.link !== 'consult') return pushInput(t, above, input);
  if (run.stateReason === 'parent') return;
  // The owner who stopped it knows, so nobody is woken to say so.
  if (isActive(above.state) || !isSilent(run)) tellThread(e, t, above, input);
}

/**
 * News for whoever works in the thread of this run: the run itself while it is not over, else one that waits there, else
 * a run of its own, which goes on with the same work and the same money.
 */
export function tellThread(e: Engine, t: Tx, about: Run, input: StoredInput): void {
  const now = findRun(t, about.id);
  if (now === null || isActive(now.state)) return pushInput(t, now, input);
  const link = input.kind === 'task' ? 'report' : 'result';
  const waiting = runsWhere(t, "thread_id = ? AND state = 'queued'", [now.threadId])[0];
  if (waiting !== undefined) {
    if (isNews(waiting) && link === 'report')
      t.prepare("UPDATE runs SET link = 'report' WHERE id = ?").run([waiting.id]);
    return pushInput(t, waiting, input);
  }
  const thread = t.prepare('SELECT archived_at FROM threads WHERE id = ?').get([now.threadId]);
  if (thread?.['archived_at'] !== null) return;
  // A bot that was put away, or has left the space, is not woken by what it had begun there.
  if (linkHooks()?.works(t, now) === false) return;
  const id = e.newId('run');
  t.prepare(
    `INSERT INTO runs (id, root_id, parent_id, thread_id, bot, space, source, mode, attended, state, model, lane,
       budget_micro, spent_micro, generation, inputs, link, request_ref, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'bot', ?, ?, 'queued', '', 'native', 0, 0, 0, ?, ?, ?, ?)`,
  ).run([
    ...[id, now.rootId, now.id, now.threadId, now.bot, now.space, now.mode, now.attended ? 1 : 0],
    ...[JSON.stringify([input]), link, now.requestRef ?? null, e.clock.now()],
  ]);
  t.append({ type: 'run.state', threadId: now.threadId, payload: { runId: id, state: 'queued' } });
}
