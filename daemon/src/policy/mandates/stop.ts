import type { MandateChangeAnswer } from '@xinu/proto';
import type { ActionStates } from '../../engine/types.ts';
import type { Tx } from '../../store/index.ts';
import type { MandateParts } from './parts.ts';
import { answerOf, raise } from './revisions.ts';
import { noteStopped } from './restored.ts';
import { readMandate, termRows } from './rows.ts';

/**
 * What another part does in the transaction that stops a mandate. `reason` `time`: it has reached its end, and goes on once
 * it is signed again. Answers the names of the work that stands still now.
 */
export type OnStop = (t: Tx, mandateId: string, reason: string) => readonly string[] | undefined;

/**
 * Rule 29: ends a mandate with everything that stands on it, in one transaction. After its commit nothing of it goes out:
 * its terms are revoked or wait, its runs end, and what waits to be sent, also in its undo time, is superseded.
 */
export function stop(
  p: MandateParts,
  t: Tx,
  id: string,
  o: {
    deviceId: string | null;
    states: ActionStates;
    onStop: readonly OnStop[];
    reason?: string;
    /** `suspended`: all of it waits for a new signature. */
    state?: 'stopped' | 'ended' | 'suspended';
    /** The ledger has it already, or needs none of it. */
    isKnown?: true;
  },
): MandateChangeAnswer & { work: string[] } {
  const m = readMandate(t, id);
  if (m.state === 'stopped' || m.state === 'ended') return { ...answerOf(m), work: [] };
  const [state, reason] = [o.state ?? 'stopped', o.reason ?? 'owner'];
  const rests = state === 'suspended';
  // Before the runs end: what they had asked for belongs to the mandate, whoever allowed it.
  const waiting = t
    .prepare(
      `SELECT id FROM actions WHERE state IN ('proposed', 'approved') AND (
         run_id IN (SELECT id FROM runs WHERE mandate = :id)
         OR authorised_by IN (SELECT 'grant:' || id FROM grants WHERE mandate_id = :id)) ORDER BY id`,
    )
    .all({ id });
  for (const row of [...termRows(t, id), ...termRows(t, id, 'suspended')])
    if (!rests) p.grants().end(t, String(row['id']), 'revoked', 'mandate_stopped');
    else if (row['state'] === 'in_force') p.grants().end(t, String(row['id']), 'suspended', reason);
  const answer = raise(p, t, id, {
    ...{
      act: ACTS[state],
      set: { state, state_reason: reason, ...(rests ? {} : { stopped_at: p.clock.now() }) },
    },
    ...(o.deviceId === null ? {} : { body: { deviceId: o.deviceId } }),
  });
  for (const a of waiting) o.states.supersede(t, String(a['id']), 'mandate_stopped');
  const work = o.onStop.flatMap((fn) => fn(t, id, reason) ?? []);
  if (!rests && o.isKnown !== true) noteStopped(p, t, id);
  return { ...answer, work };
}
const ACTS = { stopped: 'stop', ended: 'end', suspended: 'over' } as const;
