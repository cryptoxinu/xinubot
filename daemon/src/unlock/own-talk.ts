import { type Origin, openThread, originAt } from '../gateway/open-thread.ts';
import type { Host } from '../host.ts';
import { ACTIVE_STATES } from '../engine/links.ts';
import type { Reader } from '../engine/rows.ts';
import type { Tx } from '../store/index.ts';

// R-707: work that the owner ordered goes on under that order, whatever comes while their app is closed, and what they order
// in their open app joins no work that somebody else may have asked for. So each of the two has a talk of its own beside the
// other, which knows what was said before.

/** What is at work or waits in this talk, with the words that it reads next. */
const AT_WORK = `SELECT 1 AS n FROM runs x WHERE x.thread_id = ?1 AND x.state IN (${ACTIVE_STATES}) AND `;
const WORDS = `FROM messages m WHERE m.role = 'owner' AND m.thread_id = ?1 AND (m.run_id = x.id OR m.run_id IS NULL)`;
/** Whom each kind of words does not join. A routine at work is the owner's, and a run of closed words alone is nobody's yet. */
const APART = {
  closed: `${AT_WORK} (SELECT ifnull(min(ifnull(m.proof, '') GLOB 'closed:*'), 0) ${WORDS}) = 0 LIMIT 1`,
  open: `${AT_WORK} EXISTS (SELECT 1 ${WORDS} AND m.proof GLOB 'closed:*') LIMIT 1`,
} as const;
type Kind = keyof typeof APART;
const isApart = (r: Reader, kind: Kind, threadId: string): boolean =>
  r.prepare(APART[kind]).get([threadId]) !== undefined;

const DAY_MS = 24 * 60 * 60_000;
/** `here` is for the bot in the new talk, and `there` for the owner in the old one. */
const SAYS: Readonly<Record<Kind, { title: string; here: string; there: string }>> = {
  closed: {
    title: 'Asked while your app was closed',
    here: 'The work in the talk before this one goes on there and is not yours to do. What follows came while the owner’s app was closed.',
    there:
      'Something was asked here while your app was closed. Your own work goes on, so that is answered in a talk of its own.',
  },
  open: {
    title: 'Beside a request that waits',
    here: 'In the talk before this one something waits that was asked while the owner’s app was closed. It is no order of theirs and not yours to do. What follows the owner has said in their open app.',
    there:
      'A request that came while your app was closed still waits here for your answer. What you say now goes on in a talk of its own.',
  },
};

/** The talk in which words of this proof are taken in, when that is not the one that they were sent to. */
export function ownTalk(
  t: Tx,
  h: Host,
  q: { threadId: string; proof: string | undefined; deviceId: string },
): string | null {
  if (q.proof === undefined) return null;
  const kind: Kind = q.proof.startsWith('closed:') ? 'closed' : 'open';
  if (!isApart(t, kind, q.threadId)) return null;
  const { title, here, there } = SAYS[kind];
  // One such talk takes in all that comes while the same work goes on.
  const had = t
    .prepare(
      `SELECT id FROM threads WHERE forked_from = ? AND title = ? AND archived_at IS NULL AND created_at >= ?
       ORDER BY created_at DESC LIMIT 1`,
    )
    .get([q.threadId, title, h.clock.now() - DAY_MS]);
  if (had !== undefined && !isApart(t, kind, String(had['id']))) return String(had['id']);
  const talk = t.prepare('SELECT bot, space, private_to FROM threads WHERE id = ?').get([q.threadId]);
  if (talk === undefined) return null;
  const from = lastRead(t, q);
  const { private_to: privateTo } = talk;
  const { thread } = openThread(t, h, {
    ...{ bot: String(talk['bot']), space: String(talk['space']), title },
    ...(from === null ? {} : { from }),
    ...(typeof privateTo === 'string' ? { privateTo } : {}),
  });
  for (const [threadId, text] of [
    [thread.id, here],
    [q.threadId, there],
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
