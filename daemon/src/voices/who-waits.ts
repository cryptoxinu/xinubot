import { createHash } from 'node:crypto';
import type { Reader } from '../engine/rows.ts';
import { WHO_WRITES, openAsked, reword } from '../gateway/asked.ts';
import { WAITS } from '../runtime/who-writes.ts';
import type { Tx } from '../store/index.ts';
import type { AskedIn, ThreadRef } from './types.ts';

/* The question who writes says that a message waits for its answer, for as long as one does (R-547, point 6). */

export const digest = (...parts: string[]): string =>
  createHash('sha256').update(JSON.stringify(parts)).digest('hex');
export const placeOf = ({ account, threadId, conversation, chat, postId }: ThreadRef): string =>
  digest(account, threadId ?? conversation ?? chat ?? postId ?? '');

/** Whether a message waits to go after the answer. X allows just one reply, so the owner's answer stands alone. */
export const waitsAt = (r: Reader, place: string): boolean =>
  r
    .prepare(
      `SELECT context ->> '$.askedIn.thread' AS thread FROM drafts
       WHERE state = 'open' AND action_id IS NULL AND context ->> '$.toGo.since' IS NOT NULL
         AND context ->> '$.asksWho' IS NOT NULL AND context ->> '$.askedIn.thread' IS NOT NULL
         AND context ->> '$.askedIn.thread.channel' IS NOT 'x'
         AND context ->> '$.takenOver' IS NULL AND context ->> '$.untouched' = 1 AND context ->> '$.touched' IS NOT 1`,
    )
    .all()
    .some(({ thread }) => placeOf(JSON.parse(String(thread)) as ThreadRef) === place);

/** Another message waits there by now, or none does any more: the open question says so. */
export function sayWhatWaits(t: Tx, { thread }: AskedIn): void {
  const place = placeOf(thread);
  const open = openAsked(t, WHO_WRITES).filter((q) => q.kept['place'] === place);
  if (open.length === 0) return;
  const waits = waitsAt(t, place);
  for (const { cardId } of open)
    reword(t, cardId, (prompt) => {
      const alone = prompt.endsWith(WAITS) ? prompt.slice(0, -WAITS.length) : prompt;
      return waits ? `${alone}${WAITS}` : alone;
    });
}
