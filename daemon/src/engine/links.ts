import { ACTIVE, type Reader, findRun, readRun, runsWhere } from './rows.ts';
import type { Run } from './types.ts';

// How runs hang together (L14). `parentId` says whose words a run began with, and so whose labels, rights and mode hold
// for it. `rootId` says whose work it is: whose money it spends, and with whom it ends. A hand-off has the first of
// another bot and the second of its own, and so has a question that the owner asks beside the work.

export const ACTIVE_STATES = ACTIVE.map((s) => `'${s}'`).join(', ');

/** Follow hand-offs for the automation's daily limit and priority (R-597). An owner's separate question stops here. */
export function beganAll(r: Reader, run: Pick<Run, 'rootId'>): Run {
  let root = readRun(r, run.rootId);
  while (root.link === 'handoff' && root.parentId !== undefined)
    root = readRun(r, readRun(r, root.parentId).rootId);
  return root;
}

/** Helpers of one order or firing may share an ordinary question within the same space, including across a hand-off. */
export function sharesWork(r: Reader, run: Run, otherId: string): boolean {
  const other = findRun(r, otherId);
  return other !== null && other.space === run.space && beganAll(r, other).id === beganAll(r, run).id;
}

/** Why a run below another one ends when its time is over: it was given a part of the time and used it up. */
export const DEADLINE = 'deadline';
/** How a run ends whose time is over. */
export const timeUp = (run: Pick<Run, 'link'>): { state: 'cancelled' | 'failed'; reason: string } =>
  isBelow(run) ? { state: 'cancelled', reason: DEADLINE } : { state: 'failed', reason: 'timeout' };

/** Why the news of a task ended: the owner wanted the answer to their next word first. Nothing was stopped by it. */
export const ANSWER_NOW = 'answer_now';
/**
 * Why a run ended that was to end: the owner said so, on that device or with a word, or it lost its right or its place.
 */
const STOPS =
  /^(owner|pause|parent|held|sender|stop_word|purge|archived|left_space|bot_invalid|bot_removed|dev_.*)$/;
/**
 * The one rule for "this was stopped": by the owner, by a pause or with the work that it belongs to, also when an effect
 * of it is still in doubt. One whose own time was over was not stopped by anybody, nor one that only made room.
 */
export const wasStopped = (r: { state: unknown; reason: unknown }): boolean =>
  (r.state === 'cancelled' && r.reason !== DEADLINE && r.reason !== ANSWER_NOW) ||
  (r.state === 'outcome_unknown' && STOPS.test(String(r.reason)));
/** Why it was stopped, when that was the owner's own word for it or for the work above it. */
const OWNERS = /^(owner|parent|stop_word|dev_.*)$/;
export const ownerStopped = (r: { state: unknown; reason: unknown }): boolean =>
  wasStopped(r) && OWNERS.test(String(r.reason));
/**
 * Why a run is over that could not be ended as it should. How far it came is not known, so nothing of it begins again by
 * itself: it might be done twice.
 */
export const BROKEN = 'broken';
/** What a restore has taken back: it is over, and nothing of it begins again by itself. */
export const RESTORE = 'restore';
/** Stopped, or taken back by a restore: there is nothing to go on with, so nobody is woken for it. */
export const isSilent = ({ state, stateReason }: Pick<Run, 'state' | 'stateReason'>): boolean =>
  stateReason === RESTORE || wasStopped({ state, reason: stateReason });

/** A question to a bot or a child: it answers the run above it, and nobody asks the owner on its behalf. */
export const isBelow = (run: Pick<Run, 'link'>): boolean => run.link === 'consult' || run.link === 'spawn';
/** The news of something that ended after the run that began it. */
export const isNews = (run: Pick<Run, 'link'>): boolean => run.link === 'result' || run.link === 'report';

/**
 * 1 for whatever another run began: it begins nothing more, whichever way it came. The news of a child goes on with the
 * work of its root, whose children are counted, so it is 0. The news of a task is 1: else two bots could hand one thing
 * to and fro for ever.
 */
export const depthOf = (run: Pick<Run, 'link' | 'parentId'>): 0 | 1 =>
  run.parentId === undefined || run.link === 'result' ? 0 : 1;
/**
 * Whether what the owner writes in its thread is for this run. The news of a task has the depth of that work, so it leaves
 * their words to the next run, which is theirs. One that waits takes them in and goes on as the owner's (`takesOwner`).
 */
export const hearsOwner = (run: Pick<Run, 'link'>): boolean => run.link !== 'report';

/**
 * The runs that end with this one and have not ended yet. With a run that began the work, or tells of it, ends all of its
 * root; with one below it, only what it began itself. A task that was handed on has a root of its own and goes on.
 */
export function endsWith(r: Reader, run: Run): Run[] {
  if (run.id === run.rootId || isNews(run))
    return runsWhere(r, `root_id = ? AND id <> ? AND state IN (${ACTIVE_STATES})`, [run.rootId, run.id]);
  const found: Run[] = [];
  for (const child of runsWhere(r, 'parent_id = ? AND root_id = ?', [run.id, run.rootId]))
    found.push(...endsWith(r, child), ...(ACTIVE.includes(child.state) ? [child] : []));
  return found;
}
/** Whether there is anything of it left to stop: also of a run that is over, when what it began is still at work. */
export function isUnderWay(r: Reader, runId: string): boolean {
  const run = findRun(r, runId);
  return (
    run !== null &&
    (ACTIVE.includes(run.state) || endsWith(r, run).length > 0 || macJobsOf(r, run).length > 0)
  );
}
/** A finished turn can still own work in the guest. Keep it out of the list of runs to end. */
export function macJobsOf(r: Reader, run: Run): string[] {
  const whole = run.id === run.rootId || isNews(run);
  return r
    .prepare(
      `SELECT j.id FROM desk_jobs j JOIN runs a ON a.id=j.run_id
     WHERE j.ended_at IS NULL AND a.${whole ? 'root_id' : 'id'} = ?`,
    )
    .all([whole ? run.rootId : run.id])
    .map((row) => String(row['id']));
}
/** The runs of this thread that have a child at work, the newest last (R-524). */
export function leftAtWork(r: Reader, threadId: string): Run[] {
  return runsWhere(
    r,
    `thread_id = ? AND id IN (SELECT parent_id FROM runs WHERE link IN ('consult', 'spawn') AND state IN (${ACTIVE_STATES})
      UNION SELECT run_id FROM desk_jobs WHERE ended_at IS NULL)`,
    [threadId],
  );
}

/** What the owner has asked beside the work of this run and nobody has answered yet. It ends with no other run. */
export const besideWork = (r: Reader, runId: string): Run[] =>
  runsWhere(r, `parent_id = ? AND link = 'consult' AND root_id = id AND state IN (${ACTIVE_STATES})`, [
    runId,
  ]);

/** The number of the event with which a run began. Times do not say what came first: the clock may be put back. */
export function begunAt(r: Reader, run: Pick<Run, 'id' | 'threadId'>): number {
  const row = r
    .prepare(
      `SELECT seq FROM events WHERE thread_id = ? AND type = 'run.state' AND json_extract(payload, '$.runId') = ?
         AND json_extract(payload, '$.state') = 'queued' ORDER BY tseq DESC LIMIT 1`,
    )
    .get([run.threadId, run.id]);
  return Number(row?.['seq'] ?? 0);
}

/** The run that this step began, if it did. */
export function begunBy(r: Reader, stepId: string): Run | null {
  return runsWhere(r, 'link_step = ?', [stepId])[0] ?? null;
}
