import type { MessageBlock } from '@xinu/proto';
import { ACTIVE_STATES } from '../engine/links.ts';
import { writeOrigin } from '../engine/origin.ts';
import type { Reader } from '../engine/rows.ts';
import { stopWordIn } from '../engine/stop-words.ts';
import type { Host } from '../host.ts';
import type { Tx } from '../store/index.ts';

// R-707: work that the owner ordered goes on under that order, whatever comes while their app is closed. A new word from a
// closed app does not join it, as nobody has shown whose it is. Only less is always allowed: a stop word stops at once.

/** Whether something is at work or waits in this talk that did not begin with words from a closed app. */
export function hasJob(r: Reader, threadId: string): boolean {
  return (
    r
      .prepare(
        `SELECT 1 AS n FROM runs x WHERE x.thread_id = ?1 AND x.state IN (${ACTIVE_STATES}) AND NOT EXISTS (
           SELECT 1 FROM messages m WHERE m.role = 'owner' AND m.proof GLOB 'closed:*' AND m.thread_id = ?1
             AND (m.run_id = x.id OR (m.run_id IS NULL AND x.state = 'queued')))
         LIMIT 1`,
      )
      .get([threadId]) !== undefined
  );
}

/** The run that this message is put aside with. It is over before it began, so nobody reads the message as a word to them. */
export function putAside(t: Tx, h: Host, threadId: string, newId: () => string): string {
  const id = newId();
  t.prepare(
    `INSERT INTO runs (id, root_id, thread_id, bot, space, source, mode, attended, state, model, lane, budget_micro,
       spent_micro, generation, created_at)
     SELECT ?1, ?1, id, bot, space, 'owner', 'ask', 1, 'queued', '', 'native', 0, 0, 0, ?2 FROM threads WHERE id = ?3`,
  ).run([id, h.clock.now(), threadId]);
  writeOrigin(t, id, 'owner_message');
  t.append({ type: 'run.state', threadId, payload: { runId: id, state: 'queued' } });
  h.port('linkedRuns').cancelIn(t, id, 'held');
  return id;
}

/** A stop word that came by Telegram, mail or another way of the owner's ends what this bot is doing for them. */
export function stopsByWord(
  t: Tx,
  h: Host,
  { bot, space, blocks }: { bot: string; space: string; blocks: readonly MessageBlock[] },
): boolean {
  if (stopWordIn(blocks) === null) return false;
  const runs = t
    .prepare(
      `SELECT id FROM runs WHERE bot = ? AND space = ? AND source = 'owner' AND parent_id IS NULL
         AND state IN (${ACTIVE_STATES})`,
    )
    .all([bot, space])
    .map((row) => String(row['id']));
  for (const id of runs) h.port('linkedRuns').cancelIn(t, id, 'owner');
  // The worker hears of it after the commit. Marked is it already, so it starts nothing more in between.
  queueMicrotask(() => {
    for (const id of runs)
      try {
        h.port('engine').cancel(id, 'owner');
      } catch (e) {
        h.log.error('unlock.stop', e, { run: id });
      }
  });
  return true;
}
