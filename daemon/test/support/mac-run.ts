import type { RunState } from '@xinu/proto';
import type { Tx } from '../../src/store/index.ts';

const NEVER = 4_000_000_000_000;

/** A run that is at work in a thread of its own, and holds the bot's own Mac of its space unless a test says otherwise. */
export function macRun(
  t: Tx,
  o: { n?: number; space?: string; privateTo?: string; state?: RunState; holds?: boolean } = {},
): { runId: string; space: string } {
  const { n = 0, space = 'work', state = 'running', privateTo = null, holds = true } = o;
  const end = `01JZMAC${String(n).padStart(19, '0')}`;
  const [runId, threadId] = [`run_${end}`, `thr_${end}`];
  t.prepare(
    `INSERT INTO threads (id, bot, space, title, session_no, labels, taint_sources, private_to, created_at)
     VALUES (?, 'primary', ?, 'Work', 1, '{"spaces":[],"private":false,"untrusted":false,"privateSources":[]}', '[]', ?, 1)`,
  ).run([threadId, space, privateTo]);
  t.prepare(
    `INSERT INTO runs (id, root_id, thread_id, bot, space, source, mode, attended, state, model, lane, budget_micro,
       spent_micro, generation, created_at)
     VALUES (?, ?, ?, 'primary', ?, 'owner', 'ask', 1, ?, '', 'native', 0, 0, 1, 1)`,
  ).run([runId, runId, threadId, space, state]);
  if (holds) macLease(t, { runId, space });
  return { runId, space };
}
/** The run takes the Mac, in the place of whoever had it. */
export function macLease(t: Tx, o: { runId: string; space: string; isBeside?: true }): void {
  if (o.isBeside !== true) t.prepare("DELETE FROM leases WHERE kind = 'vm'").run([]);
  t.prepare(
    "INSERT INTO leases (id, kind, run_id, resource, pinned, expires_at, created_at) VALUES (?, 'vm', ?, ?, 0, ?, 1)",
  ).run([`lse_${o.runId.slice(4)}`, o.runId, `vm:${o.space}`, NEVER]);
}
