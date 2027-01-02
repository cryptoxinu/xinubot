import type { RunState } from '@xinu/proto';
import type { IdPrefix } from '../../src/ids.ts';
import type { Tx } from '../../src/store/index.ts';

/** A run of a bot that is over, with the event that says so. */
export function finished(
  newId: (p: IdPrefix) => string,
  t: Tx,
  o: { bot: string; space?: string; state?: RunState; privateTo?: string; rootId?: string },
): string {
  const { bot, space = 'personal', state = 'succeeded' } = o;
  const [id, threadId] = [newId('run'), newId('thr')];
  t.prepare(
    `INSERT INTO threads (id, bot, space, title, session_no, labels, taint_sources, private_to, created_at)
     VALUES (?, ?, ?, 'Work', 1, '{"spaces":[],"private":false,"untrusted":false,"privateSources":[]}', '[]', ?, 1)`,
  ).run([threadId, bot, space, o.privateTo ?? null]);
  t.prepare(
    `INSERT INTO runs (id, root_id, thread_id, bot, space, source, mode, attended, state, model, lane, budget_micro,
       spent_micro, generation, created_at, ended_at)
     VALUES (?, ?, ?, ?, ?, 'owner', 'ask', 1, ?, '', 'native', 0, 0, 0, 1, 1)`,
  ).run([id, o.rootId ?? id, threadId, bot, space, state]);
  t.append({ type: 'run.state', threadId, payload: { runId: id, state } });
  return id;
}
