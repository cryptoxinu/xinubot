import { type Origin, openThread, originAt } from '../gateway/open-thread.ts';
import type { Host } from '../host.ts';
import { ACTIVE_STATES } from '../engine/links.ts';
import type { Reader } from '../engine/rows.ts';
import type { Tx } from '../store/index.ts';

// R-707: work that the owner ordered goes on under that order, whatever comes while their app is closed. So words from a
// closed app never join it. They go on in a talk of their own beside it, which knows what was said before.

/** What is at work or waits in this talk holds words that nobody has to prove any more: only a run of closed words does not. */
const HAS_JOB = `SELECT 1 AS n FROM runs x WHERE x.thread_id = ?1 AND x.state IN (${ACTIVE_STATES}) AND (
    SELECT ifnull(min(ifnull(m.proof, '') GLOB 'closed:*'), 0) FROM messages m WHERE m.role = 'owner' AND m.thread_id = ?1
      AND (m.run_id = x.id OR m.run_id IS NULL)) = 0 LIMIT 1`;
const hasJob = (r: Reader, threadId: string): boolean => r.prepare(HAS_JOB).get([threadId]) !== undefined;

const TITLE = 'Asked while your app was closed';
const DAY_MS = 24 * 60 * 60_000;

const HERE =
  'The work in the talk before this one goes on there and is not yours to do. What follows came while the owner’s app was closed.';
const THERE =
  'Something was asked here while your app was closed. Your own work goes on, so that is answered in a talk of its own.';

/** The talk in which words of this proof are taken in, when that is not the one that they were sent to. */
export function ownTalk(
  t: Tx,
  h: Host,
  q: { threadId: string; proof: string | undefined; deviceId: string },
): string | null {
  if (q.proof?.startsWith('closed:') !== true || !hasJob(t, q.threadId)) return null;
  // One such talk takes in all that comes while the same work goes on.
  const there = t
    .prepare(
      `SELECT id FROM threads WHERE forked_from = ? AND title = ? AND archived_at IS NULL AND created_at >= ?
       ORDER BY created_at DESC LIMIT 1`,
    )
    .get([q.threadId, TITLE, h.clock.now() - DAY_MS]);
  if (there !== undefined && !hasJob(t, String(there['id']))) return String(there['id']);
  const talk = t.prepare('SELECT bot, space, private_to FROM threads WHERE id = ?').get([q.threadId]);
  if (talk === undefined) return null;
  const from = lastRead(t, q);
  const { private_to: privateTo } = talk;
  const { thread } = openThread(t, h, {
    ...{ bot: String(talk['bot']), space: String(talk['space']), title: TITLE },
    ...(from === null ? {} : { from }),
    ...(typeof privateTo === 'string' ? { privateTo } : {}),
  });
  for (const [threadId, text] of [
    [thread.id, HERE],
    [q.threadId, THERE],
  ] as const)
    t.putMessage({
      ...{ threadId, role: 'system', source: 'system', origin: 'system' },
      blocks: [{ type: 'text', text }],
    });
  return thread.id;
}

/** The last word there that a bot has read. The new talk goes on from it. */
function lastRead(t: Tx, { threadId, deviceId }: { threadId: string; deviceId: string }): Origin | null {
  const row = t
    .prepare(
      `SELECT id FROM messages WHERE thread_id = ? AND role IN ('owner', 'bot') AND run_id IS NOT NULL
         AND json_array_length(blocks) > 0 ORDER BY n DESC LIMIT 1`,
    )
    .get([threadId]);
  return row === undefined ? null : originAt(t, String(row['id']), deviceId);
}
