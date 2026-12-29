import { type Reader, isOwnersTurn, readRun } from '../engine/rows.ts';
import type { Run } from '../engine/types.ts';
import { isLockOn } from './settings.ts';

export const IN_FORCE = `standing_orders s
  JOIN automations a ON a.bot = s.bot AND a.slug = s.automation AND a.own_id = s.own_id AND a.approved_digest = s.digest
  JOIN approval_keys k ON k.key_id = s.key_id JOIN devices d ON d.id = k.device_id
  WHERE s.revoked_at IS NULL AND d.disowned_at IS NULL`;

// A clock change does not cancel an order. Limits still count against the last trusted time.
export const orderedRoutine = (r: Reader, bot: string, slug: string): boolean =>
  isLockOn(r) &&
  r.prepare(`SELECT 1 FROM ${IN_FORCE} AND s.bot = ? AND s.automation = ? LIMIT 1`).get([bot, slug]) !==
    undefined;

export function orderedWork(r: Reader, run: Run): boolean {
  if (!isLockOn(r)) return false;
  const root = readRun(r, run.rootId);
  if (root.automation !== undefined) return orderedRoutine(r, root.bot, root.automation);
  return (
    isOwnersTurn(root) &&
    r
      .prepare(
        "SELECT 1 FROM messages WHERE run_id = ? AND role = 'owner' AND (proof GLOB 'session:*' OR proof GLOB 'held:*') LIMIT 1",
      )
      .get([root.id]) !== undefined
  );
}
