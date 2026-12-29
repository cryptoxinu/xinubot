import { noticeThread } from '../engine/health.ts';
import type { Reader } from '../engine/rows.ts';
import type { Run } from '../engine/types.ts';
import type { Host } from '../host.ts';
import type { Tx } from '../store/index.ts';
import { putSure } from '../tries/notices.ts';
import { lockSettings } from './settings.ts';

const CODE = 'standing_paused';

/** With "Pause these too" (R-704), what the owner set up rests while no app is open. A job that they ordered goes on. */
export const isPaused = (r: Reader, run: Run, isAppOpen: () => boolean): boolean =>
  lockSettings(r).pausesStanding && !isAppOpen() && !isOrdered(r, run.rootId);

const isOrdered = (r: Reader, root: string): boolean =>
  r
    .prepare(
      `SELECT 1 AS n FROM messages WHERE run_id = ? AND role = 'owner'
         AND (proof GLOB 'session:*' OR proof GLOB 'held:*') LIMIT 1`,
    )
    .get([root]) !== undefined;

/** One open notice, however much rests. */
export function tellPaused(t: Tx, h: Host, { space }: Pick<Run, 'space'>): void {
  if (openOne(t) !== null) return;
  const threadId = noticeThread(t, [space]);
  const text =
    'Your app is closed, and you chose “Pause these too”. So work that goes on alone does nothing outside. ' +
    'It goes on once you open the app.';
  putSure(t, h, { code: CODE, text, ...(threadId === null ? {} : { threadId }) });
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
