import { onQuestion } from '../gateway/asked.ts';
import type { Tx } from '../store/index.ts';
import { type Reader, shownAt } from './rows.ts';
import type { ResumedBy, Run } from './types.ts';

// R-707 supersedes the timeout in R-584. No new break questions are issued. Read old answers at upgrade,
// especially Stop, and let unfinished work resume without waiting for an answer on an old card.
export const GO_ON = 'Go on';
const STOP = 'Stop';

/** The word of a device that the owner has not called their own is none of theirs. */
const isOwners = (device: string): string =>
  `NOT EXISTS (SELECT 1 FROM devices d WHERE d.id = ${device} AND d.is_owners = 0)`;
interface Asked {
  id: string;
  state: string;
  answer: unknown;
  isOwners: boolean;
}
/** The card `c` asks whether a run shall go on. The question at the end of a task offers "Go on" too, but not "Stop". */
export const IS_ASKED = `c.kind = 'question' AND c.created_by = 'engine'
  AND json_extract(c.body, '$.options[0]') = '${GO_ON}' AND json_extract(c.body, '$.options[1]') = '${STOP}'`;
const ASKED = `SELECT c.id, c.state, json_extract(c.body, '$.answer') AS answer,
    c.resolved_by IS NOT NULL AND ${isOwners('c.resolved_by')} AS is_owners
  FROM cards c WHERE c.id = ? AND ${IS_ASKED}`;
/** The card that a wait names: another one of the same run says nothing on it. */
function askedOn(t: Reader, cardId: string): Asked | null {
  const row = t.prepare(ASKED).get([cardId]);
  if (row === undefined) return null;
  return {
    ...{ id: String(row['id']), state: String(row['state']) },
    ...{ answer: row['answer'], isOwners: row['is_owners'] === 1 },
  };
}

export function retireBreakQuestions(t: Tx): void {
  const open = t.prepare(`SELECT c.id FROM cards c WHERE c.state = 'open' AND ${IS_ASKED}`).all([]);
  for (const { id } of open) t.updateCard(String(id), { state: 'superseded' });
}

const AFTER_BREAK = 'after_break';
/** In `wire`. The run itself waits for the answer, so nothing is asked any more once it has ended. */
export function onAfterBreak(): void {
  onQuestion(AFTER_BREAK, {
    over: (r, { runId, answer }) =>
      answer === STOP ||
      r.prepare('SELECT 1 AS n FROM runs WHERE id = ? AND ended_at IS NULL').get([runId]) !== undefined
        ? null
        : 'That work has ended, so I did not go on with it. Say it once more if you still want it.',
  });
}

/** Whether a wait is the one for that card. */
export const isAskedToGoOn = (t: Reader, w: { needs: string; ref: string }): boolean =>
  w.needs === 'question' &&
  t.prepare(`SELECT 1 AS n FROM cards c WHERE c.id = ? AND ${IS_ASKED}`).get([w.ref]) !== undefined;

/** What ends that wait. A message that lay unread before the card is no answer to it. */
export function goOnEnd(t: Reader, run: Run, cardId: string): ResumedBy | null {
  const asked = askedOn(t, cardId);
  if (asked === null) return 'expired';
  const later = t
    .prepare(
      `SELECT 1 AS n FROM events e JOIN messages m ON m.id = e.payload ->> '$.message.id'
       WHERE e.thread_id = ?1 AND e.type = 'message.created' AND e.seq > ${shownAt('?1', '?2')}
         AND m.role = 'owner' AND m.run_id IS NULL LIMIT 1`,
    )
    .get([run.threadId, asked.id]);
  if (later !== undefined) return 'owner_message';
  if (asked.state === 'open') return null;
  return asked.state === 'resolved' || asked.state === 'dismissed' ? 'answer' : 'expired';
}

/** A stop or dismissal still stands. A delay in itself no longer changes the plan. */
export function wordToGoOn(t: Tx, cardId: string, by: ResumedBy): 'stop' | Run['lane'] {
  const asked = askedOn(t, cardId);
  if (asked?.answer === STOP || asked?.state === 'dismissed') return 'stop';
  if (asked?.state === 'open') t.updateCard(asked.id, { state: 'superseded' });
  if (by === 'answer') return asked?.isOwners === true && asked.answer === GO_ON ? 'runtime' : 'native';
  return 'runtime';
}
