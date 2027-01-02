import type { MessageBlock, QuestionCard } from '@xinu/proto';
import { wasThereFirst } from '../engine/rows.ts';
import type { SqlDriver, Tx } from '../store/index.ts';
import type { TextRange } from './chip.ts';
import { type Source, sourceId } from './items.ts';

type Reader = Pick<SqlDriver, 'prepare'>;
type TextBlock = Extract<MessageBlock, { type: 'text' }>;

/** What the owner said in a message or on a card, as it stands now. */
export interface Said {
  source: Source;
  threadId: string;
  space: string;
  at: number;
  blocks: MessageBlock[];
  /** Of an answer: the question. */
  asked?: string;
  /** The device that gave it, when the owner has not said that it is theirs, or has said that it is not (R-541). */
  stranger?: { deviceId: string; isOut: boolean };
}

/** The answer to a question as the block that it was taken as. */
const answerOf = ({ answer = '', answerRanges }: QuestionCard): TextBlock => ({
  ...{ type: 'text', text: answer, inputKind: 'typed' },
  ...(answerRanges === undefined ? {} : { ranges: answerRanges }),
});

export function readSaid(r: Reader, source: Source): Said | null {
  const [table, column, by] =
    'messageId' in source ? ['messages', 'blocks', 'device_id'] : ['cards', 'body', 'resolved_by'];
  const row = r
    .prepare(
      `SELECT x.thread_id, x.${column} AS said, x.created_at, th.space, d.id AS stranger, d.disowned_at FROM ${table} x
       JOIN threads th ON th.id = x.thread_id LEFT JOIN devices d ON d.id = x.${by} AND d.is_owners = 0
       WHERE x.id = ?`,
    )
    .get([sourceId(source)]);
  if (row === undefined) return null;
  const said = JSON.parse(String(row['said'])) as unknown;
  const about = {
    ...{ source, threadId: String(row['thread_id']), space: String(row['space']) },
    at: Number(row['created_at']),
    ...(row['stranger'] === null
      ? {}
      : { stranger: { deviceId: String(row['stranger']), isOut: row['disowned_at'] !== null } }),
  };
  if ('messageId' in source) return { ...about, blocks: said as MessageBlock[] };
  const card = said as QuestionCard;
  return { ...about, blocks: [answerOf(card)], asked: card.prompt };
}

/**
 * From when on somebody may have repeated what was said here. Once the clock was put back, what came later has an earlier
 * time than this, so it is the earliest one that anything has which came after it.
 */
export function repeatedSince(
  r: Reader,
  { source, threadId, at }: Pick<Said, 'source' | 'threadId' | 'at'>,
): number {
  const what = 'messageId' in source ? 'message' : 'card';
  const row = r
    .prepare(
      `SELECT (SELECT min(e.at) FROM events e WHERE e.seq > (SELECT f.seq FROM events f WHERE f.thread_id = ?1
           AND f.type = '${what}.created' AND f.payload ->> '$.${what}.id' = ?2)) AS told,
         (SELECT min(s.started_at) FROM runs r JOIN steps s ON s.run_id = r.id WHERE r.thread_id = ?1 AND r.rowid >= (
           SELECT iif(${wasThereFirst('m')}, g.rowid, g.rowid + 1)
           FROM messages m JOIN runs g ON g.id = m.run_id WHERE m.id = ?2)) AS worked`,
    )
    .get([threadId, sourceId(source)]);
  return Math.min(at, ...[row?.['told'], row?.['worked']].flatMap((x) => (typeof x === 'number' ? [x] : [])));
}

/** The number of the newest message. What comes later has a higher one, whatever its time is. */
export const newest = (r: Reader): number =>
  Number(r.prepare('SELECT max(rowid) AS n FROM messages').get()?.['n'] ?? 0);
/**
 * Everything that the owner said in a space in their own words, a thread of it first, and the newest first. `after`: only
 * the messages behind this one. An answer comes onto a card that is there already, so all of those are looked at.
 */
export function saidIn(r: Reader, space: string, threadId: string, after = 0): Source[] {
  return r
    .prepare(
      `SELECT x.id, x.card FROM (
         SELECT id, 0 AS card, thread_id, created_at FROM messages
           WHERE role = 'owner' AND source = 'owner' AND rowid > ?3
         UNION ALL SELECT id, 1, thread_id, created_at FROM cards
           WHERE kind = 'question' AND json_extract(body, '$.answer') IS NOT NULL) x
       JOIN threads th ON th.id = x.thread_id WHERE th.space = ?1
       ORDER BY x.thread_id = ?2 DESC, x.created_at DESC, x.id DESC`,
    )
    .all([space, threadId, after])
    .map((x) => (x['card'] === 1 ? { cardId: String(x['id']) } : { messageId: String(x['id']) }));
}

/** What is stored of these messages and cards, by their ids: enough to tell whether one of them has changed. */
export const storedOf = (r: Reader, ids: readonly string[]): Map<string, string> =>
  new Map(
    r
      .prepare(
        `SELECT id, blocks AS said FROM messages WHERE id IN (SELECT value FROM json_each(?1))
         UNION ALL SELECT id, body FROM cards WHERE id IN (SELECT value FROM json_each(?1))`,
      )
      .all([JSON.stringify(ids)])
      .map((x) => [String(x['id']), String(x['said'])]),
  );

export function writeSaid(t: Tx, source: Source, blocks: readonly MessageBlock[]): void {
  if ('messageId' in source) return t.rewriteMessage(source.messageId, blocks);
  const row = t.prepare('SELECT body FROM cards WHERE id = ?').get([source.cardId]);
  const [said] = blocks;
  if (row === undefined || said?.type !== 'text') return;
  const body = JSON.parse(String(row['body'])) as QuestionCard;
  delete body.answerRanges;
  t.updateCard(source.cardId, {
    body: { ...body, answer: said.text, ...(said.ranges === undefined ? {} : { answerRanges: said.ranges }) },
  });
}

export const textsOf = (blocks: readonly MessageBlock[]): string[] =>
  blocks.map((b) => (b.type === 'text' ? b.text : ''));
export const standsIn = (b: MessageBlock | undefined): TextRange[] =>
  b?.type === 'text' ? (b.ranges ?? []).filter((r) => r.kind === 'vault') : [];
