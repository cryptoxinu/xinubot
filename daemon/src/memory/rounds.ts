import type { Labels, MessageBlock } from '@xinu/proto';
import { orderRun, runsOfOrder } from '../engine/again.ts';
import { Strangers } from '../engine/in-question.ts';
import { FOR_ONE_ELSE } from '../engine/unheard.ts';
import type { IdPrefix } from '../ids.ts';
import type { Tx } from '../store/index.ts';
import { holdsHealth, ofHealthRun } from '../tools/labels.ts';
import { ownWords } from './pass/own-words.ts';
import { textOf } from './pass/turns.ts';
import { masked } from './secrets.ts';
import { HIDDEN } from './tombstones.ts';
import type { Reader } from './types.ts';

const MOST = 1_200;
/** The owner's part of a round, when both sides are long. */
const OWNERS = 700;

/** Whether what is said in a thread leaves it: not from one that is private to a device, nor from its helpers (R-140). */
export function staysInside(r: Reader, threadId: string): boolean {
  return (
    r
      .prepare(
        `WITH RECURSIVE up (thread) AS (SELECT ?1 UNION SELECT p.thread_id FROM up JOIN runs c ON c.thread_id = up.thread
           JOIN runs p ON p.id = c.parent_id)
         SELECT 1 AS n FROM up JOIN threads t ON t.id = up.thread WHERE t.private_to IS NOT NULL LIMIT 1`,
      )
      .get([threadId]) !== undefined
  );
}

/** At the end of a sentence, a line or a word. */
function cut(text: string, most: number): string {
  if (text.length <= most) return text;
  const part = text.slice(0, most);
  const end = Math.max(part.lastIndexOf('. '), part.lastIndexOf('\n'), part.lastIndexOf('? '));
  return end > most / 2
    ? part.slice(0, end + 1).trimEnd()
    : `${part.slice(0, part.lastIndexOf(' ')).trimEnd()}…`;
}

/**
 * What was said in one run, as one piece that recall finds: the owner's words and the last of the bot's. It is made once,
 * by code, and not from a thread that has read text from outside, nor of words that were for one model alone which never
 * answered them (R-736). The answer is the id of the new row.
 */
export function keepRound(
  t: Tx,
  /** `strangers`: of this transaction, for whoever makes many. */
  o: { runId: string; newId: (p: IdPrefix) => string; now: number; strangers?: Strangers },
): string | null {
  const run = t
    .prepare(
      `SELECT r.thread_id, r.space, r.ended_at, t.labels FROM runs r JOIN threads t ON t.id = r.thread_id WHERE r.id = ?`,
    )
    .get([o.runId]);
  if (run === undefined) return null;
  const labels = JSON.parse(String(run['labels'])) as Labels;
  const threadId = String(run['thread_id']);
  // Words of a device in question wait: the round is made when the owner has called it theirs (R-541).
  const until = Number(run['ended_at'] ?? o.now);
  const strangers = o.strangers ?? new Strangers(t);
  if (labels.untrusted || staysInside(t, threadId) || strangers.heardBy(o.runId, until)) return null;
  // Nor of a run that had a number from Apple Health (R-642).
  if (holdsHealth(ofHealthRun(t, o.runId))) return null;
  const messages = t
    .prepare(
      `SELECT m.id, m.role, m.blocks, m.created_at FROM messages m
       WHERE (m.run_id = ?1 OR (m.role = 'owner' AND m.run_id = ${orderRun('?1')})) AND m.id NOT IN (${HIDDEN})
         AND NOT ${FOR_ONE_ELSE} ORDER BY m.n`,
    )
    .all([o.runId])
    .map((m) => ({
      ...{ id: String(m['id']), role: String(m['role']), at: Number(m['created_at']) },
      blocks: JSON.parse(String(m['blocks'])) as MessageBlock[],
    }));
  const [first] = messages.filter((m) => m.role === 'owner');
  const asked = messages
    .flatMap((m) =>
      m.role === 'owner'
        ? [
            ownWords(m.blocks)
              .replace(/[ \t]+/g, ' ')
              .trim(),
          ]
        : [],
    )
    .filter((s) => s !== '')
    .join('\n');
  const answer = messages.findLast((m) => m.role === 'bot' && textOf(m.blocks) !== '');
  const said = answer === undefined ? '' : textOf(answer.blocks);
  if (first === undefined || asked === '' || said === '') return null;
  const own = cut(asked, said.length > MOST - OWNERS ? OWNERS : Math.max(OWNERS, MOST - said.length));
  const text = masked(`${own}\n${cut(said, MOST - own.length)}`);
  // An order that was turned down and then done has one round, and that holds the answer.
  t.prepare(
    `DELETE FROM chunks WHERE kind = 'round' AND path = ?1 AND file_sha < ?2 AND file_sha IN ${runsOfOrder(orderRun('?2'))}`,
  ).run([first.id, o.runId]);
  const there = t.prepare("SELECT 1 AS n FROM chunks WHERE kind = 'round' AND path = ?").get([first.id]);
  if (there !== undefined) return null;
  const id = o.newId('chk');
  t.prepare(
    `INSERT INTO chunks (id, kind, scope, space, path, heading, text, origin, labels, file_sha, created_at)
     VALUES (?, 'round', ?, ?, ?, '', ?, 'agent', ?, ?, ?)`,
  ).run([
    ...[id, `thread:${threadId}`, String(run['space']), first.id, text, JSON.stringify(labels), o.runId],
    first.at,
  ]);
  return id;
}
