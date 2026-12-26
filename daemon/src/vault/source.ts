import type { MessageBlock, QuestionCard } from '@xinu/proto';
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

/** Everything that the owner said in a space in their own words, a thread of it first, and the newest first. */
export function saidIn(r: Reader, space: string, threadId: string): Source[] {
  return r
    .prepare(
      `SELECT x.id, x.card FROM (
         SELECT id, 0 AS card, thread_id, created_at FROM messages WHERE role = 'owner' AND source = 'owner'
         UNION ALL SELECT id, 1, thread_id, created_at FROM cards
           WHERE kind = 'question' AND json_extract(body, '$.answer') IS NOT NULL) x
       JOIN threads th ON th.id = x.thread_id WHERE th.space = ?1
       ORDER BY x.thread_id = ?2 DESC, x.created_at DESC, x.id DESC`,
    )
    .all([space, threadId])
    .map((x) => (x['card'] === 1 ? { cardId: String(x['id']) } : { messageId: String(x['id']) }));
}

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
