import { type Reader, findRun, isOwnersTurn } from '../engine/rows.ts';
import type { Cause } from './acts.ts';

/**
 * The owner ordered it: by their own hand, or in a message that a bot has carried out, whatever else it read for it. A
 * rule, and a bot that a timer or another program has started, act by themselves.
 */
export function isOrdered(r: Reader, cause: Cause): boolean {
  if (!cause.startsWith('bot:')) return cause.startsWith('you');
  let run = findRun(r, cause.slice('bot:'.length));
  while (run?.parentId !== undefined) run = findRun(r, run.parentId);
  return run !== null && isOwnersTurn(run);
}
/** The volume at which the owner has set this speaker here last, unless something else has set it since. 0: neither. */
export function levelOf(r: Reader, part: string): number {
  const row = r
    .prepare(
      `SELECT cause, value_to ->> '$.volume' AS volume FROM house_log
       WHERE part_id = ? AND ability = 'media' AND t_in IS NOT NULL AND result = 'confirmed'
         AND value_to ->> '$.volume' IS NOT value_from ->> '$.volume' ORDER BY id DESC LIMIT 1`,
    )
    .get([part]);
  return row !== undefined && isOrdered(r, String(row['cause']) as Cause) ? Number(row['volume'] ?? 0) : 0;
}
