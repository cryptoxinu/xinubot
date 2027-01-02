import { named } from '../gateway/card-lines.ts';
import type { Disowned } from '../gateway/ports.ts';
import { type Tx, openOf } from '../store/index.ts';
import { type Stopped, cancelTree, finishStops } from './cancel.ts';
import type { Engine } from './engine.ts';
import { actionsWhere, findRun, isActive, runsWhere } from './rows.ts';
import type { Action } from './types.ts';

const count = (n: number, one: string, more: string): string => (n === 1 ? `one ${one}` : `${n} ${more}`);

/**
 * Ends what a device began that was never the owner's: its runs with all below them, what it wrote and nobody has read,
 * and every action that its runs ask for or may still do. All of it is marked in the caller's transaction, so a crash
 * brings none of it back.
 */
export function takeBackRuns(e: Engine, t: Tx, { devices, runs, by }: Disowned): string[] {
  // Those that a run has read. The runtime takes them out of what the next run is given.
  const talks = Number(
    t
      .prepare(
        `SELECT count(DISTINCT thread_id) AS n FROM messages WHERE role = 'owner' AND run_id IS NOT NULL
           AND device_id IN (SELECT value FROM json_each(?))`,
      )
      .get([JSON.stringify(devices)])?.['n'],
  );
  const { stopped, hadOwner, unread, asked } = stopRunsOf(e, t, { devices, runs, by });
  const done = doneFor(t, devices, JSON.stringify(runs));

  return [
    ...(stopped.length === 0
      ? []
      : [`Stopped: ${count(stopped.length, 'piece of work', 'pieces of work')} that it had a part in.`]),
    ...(!hadOwner
      ? []
      : ['Your own words were in the same work, so ask again for what you still want of it.']),
    ...(unread === 0 ? [] : [`Put aside: ${count(unread, 'message', 'messages')} that it had just written.`]),
    ...(talks === 0
      ? []
      : [
          `Left out from now on, in ${count(talks, 'talk', 'talks')}: what this device wrote, and every answer of the bot after that.`,
        ]),
    ...(asked === 0
      ? []
      : [
          `Not asked any more: ${count(asked, 'action', 'actions')} that waited for a yes or was about to happen.`,
        ]),
    ...(done.length === 0
      ? []
      : [`Done already, and not taken back: ${named(done)}. Look at it in the talk.`]),
  ];
}

interface StoppedRuns {
  stopped: string[];
  /** Whether the owner had a word in one of them, from a device that is theirs. */
  hadOwner: boolean;
  /** Messages that no run had read. */
  unread: number;
  /** Actions that waited for a yes or were about to happen. */
  asked: number;
}

/** Stops these runs with all below them, and what the devices wrote that nobody has read, in the caller's transaction. */
export function stopRunsOf(
  e: Engine,
  t: Tx,
  { devices, runs, by }: { devices: readonly string[]; runs: readonly string[]; by: string },
): StoppedRuns {
  // Before anything ends: with its end a run takes what was written to it.
  const mixed = new Set(runs.filter((id) => heardOwner(t, id, devices)));
  const ofRuns = JSON.stringify(runs);
  const waiting = (): Action[] =>
    actionsWhere(t, "run_id IN (SELECT value FROM json_each(?)) AND state IN ('proposed', 'approved')", [
      ofRuns,
    ]);
  const asked = waiting().length;
  const stopped = new Map<string, Stopped>();
  const stop = (runId: string): void => {
    const run = findRun(t, runId);
    if (run === null || !isActive(run.state) || stopped.has(runId)) return;
    for (const s of cancelTree(e, t, run, by)) if (!stopped.has(s.runId)) stopped.set(s.runId, s);
  };
  runs.forEach(stop);
  const unread = putAway(e, t, devices, by, (runId, isMixed) => {
    if (isMixed) mixed.add(runId);
    stop(runId);
  });
  // Most ended with their run; one that an ended run had asked for is still there.
  for (const a of waiting()) e.states.supersede(t, a.id, 'device_revoked');
  // A question or a draft of a run that is over has nobody who would hear the answer.
  const open = t
    .prepare(
      `SELECT id FROM cards WHERE state = 'open' AND kind IN ('question', 'screen_help', 'secret_form', 'redact_review',
           'file_handoff', 'draft', 'challenge', 'sign_in', 'files')
         AND run_id IN (SELECT value FROM json_each(?))`,
    )
    .all([ofRuns]);
  for (const c of open) t.updateCard(String(c['id']), { state: 'superseded' });
  if (stopped.size > 0) openOf(t).afterCommit.push(() => void finishStops(e, [...stopped.values()]));
  const ids = [...stopped.keys()];
  return { stopped: ids, hadOwner: ids.some((id) => mixed.has(id)), unread, asked };
}

/** What has happened outside, or may have, for one of its runs or on its word. */
function doneFor(t: Tx, devices: readonly string[], runs: string): string[] {
  const rows = t
    .prepare(
      `SELECT a.tool, a.operation, count(*) AS n FROM actions a
       WHERE a.state IN ('dispatched', 'confirmed', 'unconfirmed') AND (a.run_id IN (SELECT value FROM json_each(?1))
         OR EXISTS (SELECT 1 FROM approvals p WHERE a.authorised_by = 'approval:' || p.id
           AND p.device_id IN (SELECT value FROM json_each(?2)))
         OR EXISTS (SELECT 1 FROM cards k WHERE a.authorised_by = 'answer:' || k.id
           AND k.resolved_by IN (SELECT value FROM json_each(?2)))
         OR EXISTS (SELECT 1 FROM grants g WHERE a.authorised_by = 'grant:' || g.id
           AND g.device_id IN (SELECT value FROM json_each(?2))))
       GROUP BY a.tool, a.operation ORDER BY min(a.created_at)`,
    )
    .all([runs, JSON.stringify(devices)]);
  return rows.map(({ tool, operation, n }) => {
    const what = `${String(tool)}.${String(operation)}`;
    return n === 1 ? what : `${what} (${String(n)} times)`;
  });
}

/** Whether the owner has written to this run as well, from a device that is theirs. */
const heardOwner = (t: Tx, runId: string, devices: readonly string[]): boolean =>
  t
    .prepare(
      `SELECT 1 AS n FROM messages WHERE run_id = ? AND role = 'owner'
         AND (device_id IS NULL OR device_id NOT IN (SELECT value FROM json_each(?))) LIMIT 1`,
    )
    .get([runId, JSON.stringify(devices)]) !== undefined;

/**
 * What these devices wrote and no run is known to have read. It counts as read by a run that never worked. A run that was
 * queued for it alone is stopped, and so is one at work in that thread: its model may have the words already, for they
 * count as read only with the step that they led to. One that waits for the owner goes on without them.
 */
function putAway(
  e: Engine,
  t: Tx,
  devices: readonly string[],
  by: string,
  stop: (runId: string, isMixed: boolean) => void,
): number {
  const theirs = t
    .prepare(
      `SELECT id, thread_id FROM messages WHERE role = 'owner' AND run_id IS NULL
         AND device_id IN (SELECT value FROM json_each(?)) ORDER BY +n`,
    )
    .all([JSON.stringify(devices)]);
  for (const threadId of new Set(theirs.map((m) => String(m['thread_id'])))) {
    const id = e.newId('run');
    t.prepare(
      `INSERT INTO runs (id, root_id, thread_id, bot, space, source, mode, attended, state, state_reason, model, lane,
         budget_micro, spent_micro, generation, created_at, ended_at)
       SELECT ?1, ?1, id, bot, space, 'owner', 'ask', 1, 'cancelled', ?2, '', 'native', 0, 0, 0, ?3, ?3
       FROM threads WHERE id = ?4`,
    ).run([id, by, e.clock.now(), threadId]);
    t.append({ type: 'run.state', threadId, payload: { runId: id, state: 'cancelled', reason: by } });
    for (const m of theirs)
      if (m['thread_id'] === threadId)
        t.prepare('UPDATE messages SET run_id = ? WHERE id = ?').run([id, m['id'] ?? null]);
    const isLeft =
      t
        .prepare(
          "SELECT 1 AS n FROM messages WHERE thread_id = ? AND role = 'owner' AND run_id IS NULL LIMIT 1",
        )
        .get([threadId]) !== undefined;
    for (const run of runsWhere(t, "thread_id = ? AND state IN ('queued', 'running')", [threadId])) {
      if (run.state === 'queued' && (isLeft || run.source !== 'owner' || run.parentId !== undefined))
        continue;
      stop(run.id, isLeft || heardOwner(t, run.id, devices));
    }
  }
  return theirs.length;
}
