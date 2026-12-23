import type { ActionState } from '@xinu/proto';
import { onActionState } from '../engine/registry.ts';
import { findRun, isActive } from '../engine/rows.ts';
import type { Action } from '../engine/types.ts';
import type { AuditSink, Clock } from '../ports.ts';
import type { Tx } from '../store/index.ts';
import { recount } from './flood.ts';

/** What the policy keeps of each action as it moves on, in the transaction that moves it. In `wire`. */
export function followActions(o: { clock: Clock; audit: AuditSink }): void {
  onActionState('*', '*', (t, a, from) => {
    if (from === null || from === a.state) return;
    // The time at which the duplicate check and the count of one text begin.
    if (a.state === 'dispatched') stamp(t, a, 'dispatched_at', o.clock.now());
    if (a.state === 'confirmed') stamp(t, a, 'confirmed_at', o.clock.now());
    if (from === 'proposed') recount(t, a.runId);
    if (a.state === 'expired' || a.state === 'superseded') {
      closeCards(t, a, a.state);
      o.audit.append(t, {
        kind: 'decision',
        body: {
          actionId: a.id,
          runId: a.runId,
          digest: a.digest,
          answer: a.state,
          reason: a.stateReason ?? '',
        },
      });
    }
  });
}

function stamp(t: Tx, a: Action, column: 'dispatched_at' | 'confirmed_at', at: number): void {
  t.prepare(`UPDATE actions SET ${column} = ? WHERE id = ?`).run([at, a.id]);
}

/** The card of an action that has ended is no longer open: nothing could come of an answer. */
function closeCards(t: Tx, a: Action, state: Extract<ActionState, 'expired' | 'superseded'>): void {
  const open = t
    .prepare("SELECT id FROM cards WHERE action_id = ? AND kind = 'approval' AND state = 'open'")
    .all([a.id]);
  for (const c of open) t.updateCard(String(c['id']), { state });
}

/** The runs with a task grant that have ended, also while nobody listened. */
export function endedRuns(t: Tx): string[] {
  return t
    .prepare("SELECT DISTINCT run_id FROM grants WHERE scope = 'task' AND state <> 'revoked'")
    .all()
    .map((g) => String(g['run_id']))
    .filter((id) => {
      const run = findRun(t, id);
      return run === null || !isActive(run.state);
    });
}
