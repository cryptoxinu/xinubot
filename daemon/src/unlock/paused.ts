import { noticeThread, putNotice } from '../engine/health.ts';
import type { Reader } from '../engine/rows.ts';
import type { Run } from '../engine/types.ts';
import type { Tx } from '../store/index.ts';
import type { Sessions } from './sessions.ts';
import { lockSettings } from './settings.ts';

const CODE = 'standing_paused';

/** With "Pause these too" (R-704), what the owner set up rests while no app is open. A job that they ordered goes on. */
export const isPaused = (r: Reader, run: Run, sessions: Sessions): boolean =>
  lockSettings(r).pausesStanding && !sessions.anyOpen(r) && !isOrdered(r, run.rootId);

const isOrdered = (r: Reader, root: string): boolean =>
  r
    .prepare(
      `SELECT 1 AS n FROM messages WHERE run_id = ? AND role = 'owner'
         AND (proof GLOB 'session:*' OR proof GLOB 'held:*') LIMIT 1`,
    )
    .get([root]) !== undefined;

/** One open notice, however much rests. */
export function tellPaused(t: Tx, { space }: Pick<Run, 'space'>): void {
  if (openOne(t) !== null) return;
  const threadId = noticeThread(t, [space]);
  if (threadId === null) return;
  const text =
    'Your app is closed, and you chose “Pause these too”. So work that goes on alone does nothing outside. ' +
    'It goes on once you open the app.';
  putNotice(t, { code: CODE, text, threadId });
}
/** An app is open: nothing rests any more. */
export function endPaused(t: Tx): void {
  const id = openOne(t);
  if (id !== null) t.updateCard(id, { state: 'resolved', resolvedBy: null });
}
const openOne = (r: Reader): string | null => {
  const row = r
    .prepare(
      "SELECT id FROM cards WHERE kind = 'notice' AND state = 'open' AND json_extract(body, '$.code') = ? LIMIT 1",
    )
    .get([CODE]);
  return row === undefined ? null : String(row['id']);
};
