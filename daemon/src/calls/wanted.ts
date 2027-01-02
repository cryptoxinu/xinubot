import type { CallNeed } from '@xinu/proto';
import { putNotice } from '../engine/health.ts';
import type { Tx } from '../store/index.ts';

/** The notice that the owner is wanted on the line now. */
export const WANTED = 'call_wants_you';
/** The short note after a call that the bot has answered. */
export const ANSWERED = 'call_answered';

const WHY: Readonly<Record<CallNeed, string>> = {
  who: 'They ask who is speaking',
  urgent: 'It is urgent, or somebody is upset',
  asked: 'They want to speak with you',
};

/** Tells the owner at once. What was said is not in it: it can stand on a locked screen. */
export function tellWanted(t: Tx, o: { callId: string; threadId: string; need: CallNeed }): void {
  endWanted(t, o.callId);
  putNotice(t, {
    ...{ code: WANTED, threadId: o.threadId, actions: ['open', 'ack'] },
    text: `${WHY[o.need]}. The call is waiting for you.`,
    opens: { place: 'call', id: o.callId },
  });
}
/** Nobody waits any more. */
export function endWanted(t: Tx, callId: string): void {
  const open = t
    .prepare(
      `SELECT id FROM cards WHERE kind = 'notice' AND state = 'open' AND json_extract(body, '$.code') = ?
         AND json_extract(body, '$.opens.id') = ?`,
    )
    .all([WANTED, callId]);
  for (const { id } of open) t.updateCard(String(id), { state: 'superseded' });
}
