import type { AccountHolds } from '../connections/parts.ts';
import { type Reader, meta } from '../engine/rows.ts';
import type { Clock } from '../ports.ts';
import type { Tx } from '../store/index.ts';
import { type Holds, accountHolds } from './holds.ts';
import { findAutomation } from './rows.ts';

const OWED = 'holds_owed';

interface Owed {
  does: 'add' | 'end';
  on: Parameters<Holds['add']>[1];
  cause: string;
}
const owedIn = (r: Reader): Owed[] => JSON.parse(meta(r, OWED) ?? '[]') as Owed[];

/**
 * Stands in for the holds of the scheduler in a start without it. No automation begins then, and what would have held or
 * freed one is written down, so that it counts before the first one begins again.
 */
export function owedHolds(clock: Clock): Holds {
  const owe = (t: Tx, more: Owed): void => {
    t.prepare(
      `INSERT INTO meta (key, value, created_at) VALUES (?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    ).run([OWED, JSON.stringify([...owedIn(t), more]), clock.now()]);
  };
  return {
    add(t, on, cause) {
      owe(t, { does: 'add', on, cause });
    },
    end(t, on, cause) {
      owe(t, { does: 'end', on, cause });
    },
    nameOf: (r, id) => findAutomation(r, id)?.slug ?? null,
    // Whoever has something to say of one says it at the next start with the scheduler.
    tell: () => null,
  };
}
export const owedAccountHolds = (clock: Clock): AccountHolds => accountHolds(owedHolds(clock));

/** In the order in which it was said, and once. */
export function payHolds(t: Tx, holds: Holds): void {
  const all = owedIn(t);
  if (all.length === 0) return;
  t.prepare('DELETE FROM meta WHERE key = ?').run([OWED]);
  for (const { does, on, cause } of all) holds[does](t, on, cause);
}
