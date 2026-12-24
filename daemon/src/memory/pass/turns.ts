import type { Labels, MessageBlock } from '@xinu/proto';
import { HIDDEN } from '../tombstones.ts';
import type { Reader } from '../types.ts';
import type { Group, Said } from './apply.ts';
import { isAcknowledgement, ownWords, sentencesOf } from './own-words.ts';

export const IDLE_MS = 15 * 60_000;

export interface Message extends Said {
  blocks: MessageBlock[];
}

/** Neither read nor taken back by the owner before it was. */
export const UNREAD = `(m.id NOT IN (${HIDDEN})
  AND NOT EXISTS (SELECT 1 FROM memory_audit a WHERE a.op = 'capture' AND a.target = m.id))`;
/** Read once, named by no row, and in no second reading. */
export const AGAIN = `NOT ${UNREAD} AND NOT EXISTS (SELECT 1 FROM facts f WHERE f.source_msg = m.id)
  AND m.id NOT IN (${HIDDEN})
  AND m.id > coalesce((SELECT max(a.after ->> 'to') FROM memory_audit a WHERE a.op = 'digest'
    AND a.target GLOB m.thread_id || ':*'), '')`;

type Row = Record<string, unknown>;
export function groupOf(
  r: Reader,
  rows: readonly Row[],
  runId = '',
): { group: Group; messages: Message[] } | null {
  const [first] = rows;
  if (first === undefined) return null;
  const messages = rows.map((m): Message => {
    const blocks = JSON.parse(String(m['blocks'])) as MessageBlock[];
    return {
      ...{
        id: String(m['id']),
        runId: typeof m['run_id'] === 'string' ? m['run_id'] : runId,
        at: Number(m['created_at']),
        blocks,
      },
      words: ownWords(blocks),
    };
  });
  const threadId = String(first['thread_id']);
  const group = {
    ...{ threadId, bot: String(first['bot']), space: String(first['space']), messages },
    previousId: lastOfBot(r, threadId, messages[0]?.at ?? 0)?.id ?? null,
    labels: JSON.parse(String(first['labels'])) as Labels,
  };
  return { group, messages };
}

export const textOf = (blocks: readonly MessageBlock[]): string =>
  blocks.flatMap((b) => (b.type === 'text' && b.text.trim() !== '' ? [b.text] : [])).join('\n');

export function lastOfBot(r: Reader, threadId: string, before: number): { id: string; text: string } | null {
  const rows = r
    .prepare(
      `SELECT id, blocks FROM messages WHERE thread_id = ? AND role = 'bot' AND created_at <= ?
       ORDER BY created_at DESC, id DESC LIMIT 5`,
    )
    .all([threadId, before]);
  for (const m of rows) {
    const text = textOf(JSON.parse(String(m['blocks'])) as MessageBlock[]);
    if (text !== '') return { id: String(m['id']), text };
  }
  return null;
}

const PROMISES = /(?<!\p{L})(?:i['’]ll|i will|i['’]m going to|i am going to|i promise)(?!\p{L})/iu;
export const promisesOf = (said: string): string =>
  sentencesOf(said)
    .filter((s) => PROMISES.test(s.text))
    .map((s) => s.text)
    .join('\n');

/** What of a thread is due for its second reading, with what the bot said meanwhile. */
export function sessionDue(
  r: Reader,
  threadId: string,
  now: number,
): { group: Group; key: string; to: string; said: string } | null {
  const session = r
    .prepare('SELECT id, started_at FROM sessions WHERE thread_id = ? ORDER BY session_no DESC LIMIT 1')
    .get([threadId]);
  const newest = Number(
    r.prepare('SELECT max(created_at) AS at FROM messages WHERE thread_id = ?').get([threadId])?.['at'] ?? 0,
  );
  // A session that goes on is left alone; one that is over is not.
  const until = now - newest >= IDLE_MS ? now + 1 : Number(session?.['started_at'] ?? 0);
  const rows = r
    .prepare(
      `SELECT m.id, m.thread_id, m.run_id, m.blocks, m.created_at, t.bot, t.space, t.labels FROM messages m
         JOIN threads t ON t.id = m.thread_id
       WHERE m.thread_id = ? AND m.role = 'owner' AND t.private_to IS NULL AND m.created_at < ? AND ${AGAIN}
       ORDER BY m.n DESC LIMIT 40`,
    )
    .all([threadId, until])
    .toReversed();
  const found = groupOf(r, rows);
  const messages = (found?.messages ?? []).filter(
    (m) => m.words.trim() !== '' && !isAcknowledgement(m.words),
  );
  const [first] = messages;
  const last = messages.at(-1);
  if (found === null || first === undefined || last === undefined) return null;
  const bot = r
    .prepare(
      `SELECT id, blocks FROM messages WHERE thread_id = ? AND role = 'bot' AND created_at >= ? AND created_at < ?
       ORDER BY n`,
    )
    .all([threadId, first.at, until])
    .map((m) => ({ id: String(m['id']), text: textOf(JSON.parse(String(m['blocks'])) as MessageBlock[]) }));
  const promised = bot.findLast((m) => PROMISES.test(m.text));
  return {
    group: { ...found.group, messages, previousId: promised?.id ?? null },
    key: `${threadId}:${String(session?.['id'] ?? '')}:${first.id}-${last.id}`,
    to: rows.at(-1)?.['id'] as string,
    said: promised?.text ?? '',
  };
}
