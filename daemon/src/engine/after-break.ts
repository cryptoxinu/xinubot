import { onQuestion, putQuestion } from '../gateway/asked.ts';
import type { Tx } from '../store/index.ts';
import { NONE } from '../tools/labels.ts';
import { type Reader, isOwnersTurn, shownAt } from './rows.ts';
import type { ResumedBy, Run } from './types.ts';

// The plan of a vendor answers what its owner is there for (R-584). A run that they began stays theirs for as long as it
// works. After a break it goes on with a plan only when they have ended the break, or when it was a short one. Which lane
// it goes on in is written with the same commit that takes it up, so that a crash right after it changes nothing.
// Work that nobody attends has no such break: it has a plan only under a leave that the owner signed (R-637), which says
// yes to just that, and which is read anew before each turn.

const SHORT_BREAK_MS = 30 * 60_000;

export const GO_ON = 'Go on';
const STOP = 'Stop';

/** The word of a device that the owner has not called their own is none of theirs. */
const isOwners = (device: string): string =>
  `NOT EXISTS (SELECT 1 FROM devices d WHERE d.id = ${device} AND d.is_owners = 0)`;
/**
 * The messages of the owner and their taps on a view, their answers on cards, and the steps of the run. How long a step
 * went on that the daemon broke off is not known, only when it began.
 */
const LAST = `SELECT max(at) AS at FROM (
    SELECT max(m.created_at) AS at FROM messages m
      WHERE m.thread_id = ?1 AND m.role = 'owner' AND ${isOwners('m.device_id')}
    UNION ALL SELECT max(c.resolved_at) FROM cards c
      WHERE c.thread_id = ?1 AND c.resolved_by IS NOT NULL AND ${isOwners('c.resolved_by')}
    UNION ALL SELECT max(CASE WHEN s.status IN ('done', 'failed') THEN ifnull(s.ended_at, s.started_at) ELSE s.started_at END)
      FROM steps s WHERE s.run_id = ?2)`;
const OF_CHILDREN = `SELECT s.started_at AS began,
    CASE WHEN s.status IN ('done', 'failed') THEN ifnull(s.ended_at, s.started_at) ELSE s.started_at END AS ended
  FROM steps s JOIN runs r ON r.id = s.run_id WHERE r.root_id = ? AND r.id <> ? ORDER BY s.started_at, s.id`;

/**
 * When the owner last did something in this conversation or the run last worked, whichever is later. What a child does is
 * its work too, up to the first long break in it. `since`: when its own worker is known to have stopped.
 */
export function lastAtWork(t: Reader, run: Run, since: number | null = null): number {
  let at = Math.max(Number(t.prepare(LAST).get([run.threadId, run.id])?.['at'] ?? 0), since ?? 0);
  for (const { began, ended } of t.prepare(OF_CHILDREN).all([run.rootId, run.id])) {
    if (Number(began) - at > SHORT_BREAK_MS) break;
    at = Math.max(at, Number(ended));
  }
  return at;
}

/**
 * The lane in which a run is taken up again, or taken up at all when its message lay unread. Only a turn of the owner's
 * has such a break.
 */
export const laneAfterBreak = (
  t: Reader,
  run: Run,
  o: { lane: Run['lane']; now: number; since?: number | null },
): Run['lane'] =>
  o.lane === 'runtime' && isOwnersTurn(run) && o.now - lastAtWork(t, run, o.since) > SHORT_BREAK_MS
    ? 'native'
    : o.lane;

// -- When nothing but a plan could go on with it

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

/** Asks once whether the run shall go on, and gives the card. */
export function askToGoOn(t: Tx, run: Run, when: string): string {
  const open = t
    .prepare(`SELECT c.id FROM cards c WHERE c.run_id = ? AND c.state = 'open' AND ${IS_ASKED}`)
    .get([run.id]);
  if (open !== undefined) return String(open['id']);
  return putQuestion(t, {
    ...{ kind: AFTER_BREAK, asks: run.id, threadId: run.threadId, runId: run.id, labels: NONE },
    ...{ prompt: `I was interrupted ${when}. Shall I go on?`, options: [GO_ON, STOP] },
  });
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

/** What the owner has said to it. Without a "Stop" it goes on, and with the plan only at a word of theirs. */
export function wordToGoOn(
  t: Tx,
  run: Run,
  o: { cardId: string; by: ResumedBy; now: number },
): 'stop' | Run['lane'] {
  const { by, now } = o;
  const asked = askedOn(t, o.cardId);
  if (by === 'answer' && (asked?.answer === STOP || asked?.state === 'dismissed')) return 'stop';
  if (asked?.state === 'open') t.updateCard(asked.id, { state: 'superseded' });
  if (by === 'answer') return asked?.isOwners === true && asked.answer === GO_ON ? 'runtime' : 'native';
  return laneAfterBreak(t, run, { lane: 'runtime', now });
}
