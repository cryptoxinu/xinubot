import { type Reader, findRun } from '../engine/rows.ts';
import { IN_HAND } from '../gateway/owner-act.ts';
import { HIDDEN } from '../memory/tombstones.ts';
import { isBegunByOwner } from './steps.ts';

/** The newest message of the owner in the work that they began, and the device in their hand that it came from. */
export interface OwnersRun {
  threadId: string;
  deviceId: string;
  /** When they said it. */
  at: number;
}
/** Work is passed on a few times at most. */
const MOST_ABOVE = 20;

/**
 * Whether a message of the owner began this work, by itself or through the bot that passed it on. What they said is not
 * read, so this says who is asking and never that something was ordered: it is enough for what harms nobody and has "Undo",
 * and for showing the owner a sheet. Null for a mail, a page or a schedule that began it. Nothing else asks whose run it is.
 */
export function ownersRun(r: Reader, runId: string): OwnersRun | null {
  let run = findRun(r, runId);
  for (let n = 0; n < MOST_ABOVE && run?.parentId !== undefined; n += 1) run = findRun(r, run.parentId);
  // One that was taken up again has the message at the run before it.
  const first = run === null || !run.attended ? null : findRun(r, run.rootId);
  if (run === null || first === null || !isBegunByOwner(r, first)) return null;
  const row = r
    .prepare(
      `SELECT m.device_id, m.created_at FROM messages m WHERE m.run_id IN (?, ?) AND m.role = 'owner'
         AND m.source = 'owner' AND m.id NOT IN (${HIDDEN})
         AND m.device_id IN (SELECT id FROM devices WHERE ${IN_HAND} AND disowned_at IS NULL) ORDER BY m.n DESC LIMIT 1`,
    )
    .get([run.id, first.id]);
  if (row === undefined) return null;
  return { threadId: run.threadId, deviceId: String(row['device_id']), at: Number(row['created_at']) };
}

/** Whether the owner has said something in this work since they refused this proposal. Then their no is not the last word. */
export function hasSpokenSince(r: Reader, runId: string | undefined, proposalId: string): boolean {
  const at = runId === undefined ? undefined : ownersRun(r, runId)?.at;
  if (at === undefined) return false;
  const no = r
    .prepare(
      `SELECT ifnull((SELECT max(resolved_at) FROM cards WHERE kind = 'proposal' AND body ->> '$.proposalId' = p.id),
         p.created_at) AS at FROM proposals p WHERE p.id = ?`,
    )
    .get([proposalId]);
  return no !== undefined && at > Number(no['at']);
}
