import { type Reader, epochOf } from '../../engine/rows.ts';
import type { Tx } from '../../store/index.ts';
import type { MandateParts } from './parts.ts';
import { findMandate } from './rows.ts';

// What the ledger keeps of a mandate, so that no older copy of the database brings back what the owner took away (rule 32).
// A line has ids and numbers only: the mandate, for less of it also the revision that this made, and the epoch.

export const STOPPED_THINGS = ['mandate', 'mandate_reduced'] as const;
export type StoppedThing = (typeof STOPPED_THINGS)[number];
type Noting = Pick<MandateParts, 'ledger'>;

export const noteStopped = (p: Noting, t: Tx, id: string): void =>
  p.ledger()?.stopped(t, 'mandate' satisfies StoppedThing, `${id}:${epochOf(t)}`);
export const noteReduced = (p: Noting, t: Tx, id: string, revision: number): void =>
  p.ledger()?.stopped(t, 'mandate_reduced' satisfies StoppedThing, `${id}:${revision}:${epochOf(t)}`);

/**
 * Why this database must still end the mandate of this line; null: it need not. After a restore a mandate rests until
 * the owner signs it again, so one that is in force has been signed since. A line of this epoch whose change is missing
 * was written as its transaction failed: a stop is done now, and less of a mandate is not, for the owner was told that
 * it did not work. What a mandate was reduced to stands in no line, so one from before that ends.
 */
export function mustEnd(t: Tx, thing: StoppedThing, line: string): 'owner' | 'reduced_since' | null {
  const [id = '', ...numbers] = line.split(':');
  const m = findMandate(t, id);
  if (m === null) return null;
  const isOfNow = Number(numbers.at(-1)) === epochOf(t);
  if (thing === 'mandate') return isOfNow || m.state === 'suspended' ? 'owner' : null;
  const [revision = 0] = numbers.map(Number);
  if (isOfNow || m.state !== 'suspended' || backedRevision(t, id) >= revision) return null;
  return 'reduced_since';
}

/** The revisions that a restore brought back. To suspend them all is a change of its own, which no ledger knows. */
const BACKED = 'mandates_backed';
export function keepBacked(t: Tx, now: number): void {
  t.prepare(
    `INSERT INTO meta (key, value, created_at)
     SELECT ?, ifnull(json_group_object(id, revision), '{}'), ? FROM mandates WHERE state IN ('in_force', 'suspended')
     ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
  ).run([BACKED, now]);
}
function backedRevision(r: Reader, id: string): number {
  const row = r
    .prepare(`SELECT e.value AS revision FROM meta m, json_each(m.value) e WHERE m.key = ? AND e.key = ?`)
    .get([BACKED, id]);
  return Number(row?.['revision'] ?? findMandate(r, id)?.revision ?? 0);
}
