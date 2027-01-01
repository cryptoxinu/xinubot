import { XinuError } from '../errors.ts';
import type { Tx } from '../store/index.ts';
import { becomesOwners } from '../store/messages.ts';
import type { Engine } from './engine.ts';
import { tellUnheard } from './found.ts';
import { endLegs } from './go-on.ts';
import { putNotice } from './health.ts';
import { ANSWER_NOW, BROKEN, RESTORE, hearsOwner, isNews, isSilent } from './links.ts';
import { dropPlanWait } from './plan-busy.ts';
import { dropPlansAsked } from './plans-asked.ts';
import { writeOrigin } from './origin.ts';
import {
  byOwner,
  endHooks,
  goesByItself,
  isOrdered,
  linkHooks,
  overHooks,
  sentByEngine,
  workHooks,
} from './registry.ts';
import { OF_ACTIVE, actionsWhere, findRun, isActive, readRun, runsWhere } from './rows.ts';
import { type EndState, type StoredInput, moveRun, pushInput, storedInputs } from './run-states.ts';
import { dropWordWaits } from './word-waits.ts';
import { type Action, LeaseLost, type Run } from './types.ts';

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

/** Allowed without the owner, so only the run that asked may send it. What they ordered waits for its undo time. */
const byPolicy = (a: Action): boolean => a.state === 'approved' && !byOwner(a) && !goesByItself(a);

/**
 * Ends the live actions of a run and the steps it was in the middle of; the only place that does. What waits for the owner
 * on a card stays. `ends`: the run is over. `stopped`: it was cancelled, and that takes back what they ordered in it and has
 * not left yet. `winds_down`: the same while its worker still ends its step. `goes_on`: another worker takes it over, and only
 * what the last one was allowed to send is void.
 */
export function endWork(
  e: Engine,
  t: Tx,
  run: Run,
  how: 'ends' | 'stopped' | 'winds_down' | 'goes_on',
): void {
  const isStopped = how === 'stopped' || how === 'winds_down';
  for (const a of actionsWhere(t, "run_id = ? AND state IN ('proposed', 'approved')", [run.id]))
    if (byPolicy(a) || (isStopped && isOrdered(a)) || (how !== 'goes_on' && !sentByEngine(a)))
      e.states.supersede(t, a.id, 'run_ended');
  if (how !== 'winds_down')
    t.prepare(
      "UPDATE steps SET status = 'interrupted', ended_at = ? WHERE run_id = ? AND status = 'started'",
    ).run([...[e.clock.now(), run.id]]);
  if (how !== 'ends' && how !== 'stopped') return;
  for (const hook of endHooks())
    try {
      hook(t, run.id);
    } catch (error) {
      e.log.error('engine.run_end', error, { run: run.id });
    }
}

/**
 * Ends a run with everything that hangs on it, in one transaction. When something in it throws, this run alone is set
 * aside: else it would never end, and every start of the daemon would stop at it.
 */
export const endRun = (e: Engine, t: Tx, run: Run, end: End): Run =>
  orAside(e, t, run, () => endWhole(e, t, run, end), end);

/** The disk, or a worker that is not the run's any more: that says nothing about the run, and is tried again. */
const isElsewhere = (error: unknown): boolean =>
  error instanceof LeaseLost ||
  (error instanceof XinuError && ['disk_low', 'tool_failed'].includes(error.code));

/** Does something with a run and, if that throws, undoes it and sets the run aside. `end`: how it was to end. */
export function orAside<T>(e: Engine, t: Tx, run: Run, fn: () => T, end?: End): T | Run {
  try {
    return t.savepoint(fn);
  } catch (error) {
    if (isElsewhere(error)) throw error;
    e.log.error('engine.set_aside', error, { run: run.id });
    return setAside(e, t, run, end);
  }
}

/**
 * The least with which a run is over. Whatever else belongs to its end is tried, each part by itself. That it was stopped
 * or taken back is kept, and so is an effect in doubt: else what the owner ended would look as if it had only failed. Any
 * other end is not known to be whole, so whoever hears of it begins nothing again by itself.
 */
function setAside(e: Engine, t: Tx, was: Run, end?: End): Run {
  const run = readRun(t, was.id);
  if (!isActive(run.state)) return run;
  const tried = (fn: () => void): void => {
    try {
      t.savepoint(fn);
    } catch (error) {
      if (isElsewhere(error)) throw error;
      e.log.error('engine.set_aside', error, { run: run.id });
    }
  };
  const inDoubt = isInDoubt(t, run) || end?.state === 'outcome_unknown';
  const inputs = storedInputs(t, run.id);
  const news = inputs.filter((i) => isNewsOf(t, i));
  tried(() => {
    endWork(e, t, run, 'ends');
  });
  tried(() => {
    e.budget.settleLeft(t, run.id);
  });
  tried(() => {
    settlePlanTurns(t, run.id);
  });
  tried(() => {
    e.leases.endOf(t, run.id);
  });
  const wasMeant = end !== undefined && (end.state === 'cancelled' || end.reason === RESTORE);
  const state = inDoubt ? 'outcome_unknown' : wasMeant ? end.state : 'failed';
  lastWords(e, t, run, 'before', { state, reason: wasMeant ? end.reason : BROKEN });
  const ended = moveRun(t, run, state, {
    ...(wasMeant ? (end.reason === undefined ? {} : { reason: end.reason }) : { reason: BROKEN }),
    set: { ...OVER, ended_at: e.clock.now() },
  });
  lastWords(e, t, run, 'after', { state, reason: ended.stateReason });
  tried(() => {
    if (readUpTo(t, run, end?.readTo ?? (run.state === 'queued' ? ALL_READ : run.inputSeq)))
      queueNext(e, t, run.threadId);
  });
  tried(() => {
    dropWordWaits(t, run.id);
  });
  tried(() => {
    dropPlanWait(t, run.id);
  });
  tried(() => {
    dropPlansAsked(t, run.id);
  });
  tried(() => {
    endLegs(e, t, run, ended);
  });
  tried(() => {
    tellAbove(e, t, ended);
  });
  tried(() => {
    linkHooks()?.ended(t, ended);
  });
  for (const i of leftOver(ended, news))
    tried(() => {
      tellThread(e, t, ended, i);
    });
  if (ended.stateReason !== RESTORE)
    tried(() => {
      tellUnheard(t, ended, inputs);
    });
  if (!wasMeant)
    tried(() => {
      putNotice(t, { code: 'run_broken', text: SET_ASIDE, threadId: run.threadId, runId: run.id });
    });
  closeWork(e, t, ended);
  return ended;
}
/** Last of all, when the run that tells of this one is there: whether anything of the whole work goes on. */
function closeWork(e: Engine, t: Tx, { id, rootId }: Run): void {
  if (runsWhere(t, `${OF_ACTIVE} root_id = ?`, [rootId]).length > 0) return;
  for (const hook of workHooks())
    try {
      t.savepoint(() => {
        hook(t, rootId);
      });
    } catch (error) {
      if (isElsewhere(error)) throw error;
      e.log.error('engine.work_over', error, { run: id });
    }
}
/** What is said at the end of a run, whatever ended it. No fault in it keeps the run from ending. */
function lastWords(
  e: Engine,
  t: Tx,
  run: Run,
  when: 'before' | 'after',
  { state, reason }: { state: EndState; reason?: string | undefined },
): void {
  for (const hook of overHooks(when))
    try {
      t.savepoint(() => {
        hook(t, run.id, {
          state,
          ...(reason === undefined ? {} : { reason }),
          ...(when === 'after' && run.waitRef !== undefined ? { waitRef: run.waitRef } : {}),
        });
      });
    } catch (error) {
      if (isElsewhere(error)) throw error;
      e.log.error('engine.last_words', error, { run: run.id });
    }
}
const SET_ASIDE =
  'This work could not be ended as it should, so it was set aside. What it had done by then stands. Write here to go on.';
const OVER = {
  ...{ lease_owner: null, lease_until: null, wait_ref: null, wait_until: null, waiting_since: null },
  inputs: '[]',
};
const isInDoubt = (t: Tx, run: Run): boolean =>
  actionsWhere(t, "run_id = ? AND state = 'unconfirmed'", [run.id]).length > 0;
/**
 * What ended a moment before this run and nobody has read still has to reach the owner. A run that began only to tell of
 * it and could not does not begin again for ever.
 */
function leftOver(ended: Run, news: StoredInput[]): StoredInput[] {
  const goesOn = !isNews(ended) || isWell(ended) || ended.stateReason === ANSWER_NOW;
  return !isSilent(ended) && goesOn ? news : [];
}

/** A failed answer write can leave the turn held even though its worker has finished.
 * A marked prompt went to the vendor. Only an unsent one can give its turn back. */
function settlePlanTurns(t: Tx, runId: string): void {
  t.prepare(
    `UPDATE plan_turns SET state = CASE WHEN marked_at IS NULL THEN 'released' ELSE 'used' END
             WHERE run_id = ? AND state = 'held'`,
  ).run([runId]);
}

function endWhole(e: Engine, t: Tx, run: Run, end: End): Run {
  const now = e.clock.now();
  const inDoubt = isInDoubt(t, run);
  // First, so that no hook and no parent sees an ended run with a live action.
  endWork(e, t, run, end.state === 'cancelled' ? 'stopped' : 'ends');
  e.budget.settleLeft(t, run.id);
  settlePlanTurns(t, run.id);
  e.leases.endOf(t, run.id);
  const unread = readUpTo(t, run, end.readTo ?? (run.state === 'queued' ? ALL_READ : run.inputSeq));
  const inputs = storedInputs(t, run.id);
  const news = inputs.filter((i) => isNewsOf(t, i));
  lastWords(e, t, run, 'before', { ...end, state: inDoubt ? 'outcome_unknown' : end.state });
  const ended = moveRun(t, run, inDoubt ? 'outcome_unknown' : end.state, {
    ...(end.reason === undefined ? {} : { reason: end.reason }),
    set: {
      ...{ ...OVER, ended_at: now },
      ...(end.handledBy === undefined ? {} : { handled_by: end.handledBy }),
    },
  });
  lastWords(e, t, run, 'after', { ...end, state: inDoubt ? 'outcome_unknown' : end.state });
  if (unread) queueNext(e, t, run.threadId);
  dropWordWaits(t, ended.id);
  dropPlanWait(t, ended.id);
  dropPlansAsked(t, ended.id);
  endLegs(e, t, run, ended);
  tellAbove(e, t, ended);
  linkHooks()?.ended(t, ended);
  for (const i of leftOver(ended, news)) tellThread(e, t, ended, i);
  if (ended.stateReason !== RESTORE) tellUnheard(t, ended, inputs);
  closeWork(e, t, ended);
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

/** Null: one waits there already. `rootId`: of the run whose order it takes up; else it begins with what is unread. */
export function queueNext(e: Engine, t: Tx, threadId: string, rootId?: string): string | null {
  const there = runsWhere(t, "thread_id = ? AND state = 'queued'", [threadId])[0];
  if (there !== undefined) {
    if (rootId === undefined && isNews(there)) becomesOwners(t, there.id);
    return null;
  }
  const id = e.newId('run');
  t.prepare(
    `INSERT INTO runs (id, root_id, thread_id, bot, space, source, mode, attended, state, model, lane, budget_micro,
       spent_micro, generation, created_at)
     SELECT ?, ?, id, bot, space, 'owner', 'ask', 1, 'queued', '', 'native', 0, 0, 0, ? FROM threads WHERE id = ?`,
  ).run([id, rootId ?? id, e.clock.now(), threadId]);
  writeOrigin(t, id, 'owner_message');
  t.append({ type: 'run.state', threadId, payload: { runId: id, state: 'queued' } });
  return id;
}

const isWell = (run: Run): boolean => run.state === 'succeeded' || run.state === 'nothing_to_do';
const isNewsOf = (t: Tx, i: StoredInput): boolean =>
  i.kind === 'task' ||
  i.kind === 'mac_job' ||
  (i.kind === 'child' && findRun(t, i.runId)?.link !== undefined);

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
  writeOrigin(t, id);
  t.append({ type: 'run.state', threadId: now.threadId, payload: { runId: id, state: 'queued' } });
}
