import type { Reader } from '../engine/rows.ts';
import type { Mandates } from '../policy/mandates/index.ts';
import { findMandate } from '../policy/mandates/rows.ts';
import type { Tx } from '../store/index.ts';
import type { Holds } from './holds.ts';
import type { Parts } from './parts.ts';
import { type Stored, automationsWhere, patchStored } from './rows.ts';

const under = (r: Reader, mandateId: string): Stored[] => automationsWhere(r, 'mandate_id = ?', [mandateId]);

/** Everything under a mandate that has stopped, or that rests at its end, stands still. */
export function holdUnder(t: Tx, holds: Holds, mandateId: string): Stored[] {
  const all = under(t, mandateId);
  for (const s of all) holds.add(t, s, 'mandate');
  return all;
}

/** Signed, for the first time or again: its work goes on. */
export function freeUnder(t: Tx, holds: Holds, mandateId: string): void {
  for (const s of under(t, mandateId)) free(t, holds, s);
}
function free(t: Tx, holds: Holds, s: Stored): void {
  // When it ends once more, that is told once more.
  patchStored(t, s, { toldDigest: null });
  holds.end(t, s, 'mandate');
}

/** One that waits after a restore, or for the signature of a device that is there, is judged at each start of its work. */
const hasStopped = (r: Reader, id: string): boolean => {
  const m = findMandate(r, id);
  return (
    m === null ||
    m.state === 'stopped' ||
    m.state === 'ended' ||
    (m.state === 'suspended' && m.why === 'time')
  );
};

/** What was signed, stopped or over while nothing of this ran is made up for at the start (R-665). */
export function compareMandates(t: Tx, p: Pick<Parts, 'mandates'>, holds: Holds): void {
  for (const s of automationsWhere(t, 'mandate_id IS NOT NULL')) {
    const isHeld = s.holds.some((h) => h.cause === 'mandate');
    const id = String(s.mandateId);
    if (isHeld && p.mandates().inForce(id, t)) free(t, holds, s);
    else if (!isHeld && hasStopped(t, id)) holds.add(t, s, 'mandate');
  }
}
