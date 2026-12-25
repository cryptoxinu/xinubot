import type { Labels, MessageBlock } from '@xinu/proto';
import { Strangers } from '../../engine/in-question.ts';
import { masked } from '../secrets.ts';
import { HIDDEN } from '../tombstones.ts';
import type { Tx } from '../../store/index.ts';
import type { Day } from '../dates.ts';
import type { Ledger } from '../ledger.ts';
import type { Fact, Reader } from '../types.ts';
import type { Group, Said } from './apply.ts';
import { isAcknowledgement, ownWords, sentencesOf } from './own-words.ts';

export const IDLE_MS = 15 * 60_000;

export interface Message extends Said {
  blocks: MessageBlock[];
}

/**
 * Whether a device wrote this message that the owner has not called theirs. Such a one waits: memory reads it when the
 * device is, and never when it is not (R-541).
 */
const WAITS = 'EXISTS (SELECT 1 FROM devices v WHERE v.id = m.device_id AND v.is_owners = 0)';
/** Messages by the marks of `memory_due`, which go first: what is not due is not looked at. */
const DUE = `SELECT m.id, m.thread_id, m.run_id, m.blocks, m.created_at, t.bot, t.space, t.labels FROM memory_due d
  CROSS JOIN messages m ON m.id = d.message_id JOIN threads t ON t.id = m.thread_id
  WHERE t.private_to IS NULL AND m.id NOT IN (${HIDDEN})
    AND NOT ${WAITS}`;
/** Neither read nor taken back by the owner before it was. */
export const UNREAD = `${DUE} AND d.read = 0`;
/** Read once, named by no row, and in no second reading. */
const AGAIN = `${DUE} AND d.read = 1 AND NOT EXISTS (SELECT 1 FROM facts f WHERE f.source_msg = m.id)`;
export const isUnread = (r: Reader, id: string): boolean =>
  r
    .prepare(
      `SELECT 1 AS n FROM memory_due d JOIN messages m ON m.id = d.message_id
       WHERE d.message_id = ? AND d.read = 0 AND m.id NOT IN (${HIDDEN})
         AND NOT ${WAITS}`,
    )
    .get([id]) !== undefined;
/** What was read once is read again only when no row names it and it says something. */
export function markRead(t: Tx, m: Message, named: boolean): void {
  const over = named || m.words.trim() === '' || isAcknowledgement(m.words);
  t.prepare(
    over
      ? 'DELETE FROM memory_due WHERE message_id = ?'
      : 'UPDATE memory_due SET read = 1 WHERE message_id = ?',
  ).run([m.id]);
}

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
      // Nothing of memory reads a password or a code, and no place in the words moves.
      words: masked(ownWords(blocks)),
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

/** The owner's words, and their day, that a row was kept from. */
export function saidOf(r: Reader, ledger: Ledger, f: Fact): { words: string; day: Day } | null {
  const m = r
    .prepare(
      `SELECT blocks, created_at FROM messages WHERE id = ? AND role = 'owner' AND id NOT IN (${HIDDEN})`,
    )
    .get([f.source ?? '']);
  if (m === undefined) return null;
  const words = masked(ownWords(JSON.parse(String(m['blocks'])) as MessageBlock[]));
  return { words, day: ledger.dayOf(r, Number(m['created_at'])) };
}

export const textOf = (blocks: readonly MessageBlock[]): string =>
  blocks.flatMap((b) => (b.type === 'text' && b.text.trim() !== '' ? [b.text] : [])).join('\n');

/** Whether something that a run was asked, or that lies in its talk for it, waits for the owner's word about a device. */
export const isAside = (r: Reader, threadId: string, runId: string): boolean =>
  r
    .prepare(
      `SELECT 1 AS n FROM messages m WHERE m.thread_id = ? AND (m.run_id = ? OR m.run_id IS NULL)
         AND m.role = 'owner' AND ${WAITS} LIMIT 1`,
    )
    .get([threadId, runId]) !== undefined;

/** What the bot said last before that, or null where it may have said it to a device in question. */
export function lastOfBot(r: Reader, threadId: string, before: number): { id: string; text: string } | null {
  const rows = r
    .prepare(
      `SELECT id, run_id, blocks, created_at FROM messages WHERE thread_id = ? AND role = 'bot' AND created_at <= ?
       ORDER BY created_at DESC, id DESC LIMIT 5`,
    )
    .all([threadId, before]);
  for (const m of rows) {
    const text = textOf(JSON.parse(String(m['blocks'])) as MessageBlock[]);
    if (text === '') continue;
    return isTheirs(new Strangers(r), m) ? null : { id: String(m['id']), text: masked(text) };
  }
  return null;
}

/** Whether a bot said this where a device in question had a word before. */
const isTheirs = (s: Strangers, m: Row): boolean =>
  typeof m['run_id'] === 'string' && s.heardBy(m['run_id'], Number(m['created_at']));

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
    .prepare(`${AGAIN} AND d.thread_id = ? AND d.created_at < ? ORDER BY m.n DESC LIMIT 40`)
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
      `SELECT id, run_id, blocks, created_at FROM messages WHERE thread_id = ? AND role = 'bot' AND created_at >= ?
         AND created_at < ? ORDER BY n DESC LIMIT 100`,
    )
    .all([threadId, first.at, until])
    .map((m) => ({
      ...{ m, id: String(m['id']) },
      text: masked(textOf(JSON.parse(String(m['blocks'])) as MessageBlock[])),
    }));
  const strangers = new Strangers(r);
  const promised = bot.find(({ m, text }) => PROMISES.test(text) && !isTheirs(strangers, m));
  return {
    group: { ...found.group, messages, previousId: promised?.id ?? null },
    key: `${threadId}:${String(session?.['id'] ?? '')}:${first.id}-${last.id}`,
    to: rows.at(-1)?.['id'] as string,
    said: promised?.text ?? '',
  };
}
