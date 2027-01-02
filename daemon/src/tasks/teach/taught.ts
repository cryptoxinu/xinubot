import type { JsonObject, MessageBlock } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import type { Tx } from '../../store/index.ts';
import { threadOfMessage } from '../../store/talks.ts';
import type { Home } from '../schema/types.ts';
import type { Wish } from './asks.ts';
import { saidIn } from './said.ts';

/** `open`: to be written. `asked`: a card waits. `done`: it is written. `left`: nothing came of it. */
export type TaughtState = 'open' | 'asked' | 'done' | 'left';
export interface TaughtRow {
  messageId: string;
  start: number;
  end: number;
  home: Home;
  task: string | null;
  state: TaughtState;
  /** The owner has tapped for it on a card. */
  isTapped: boolean;
  /** Nobody said that it is to be kept: the bot picks up by itself what it did for these words. */
  isPickedUp: boolean;
}
/** What a row holds then, in the place of the buttons of a card. */
const PICKED_UP = JSON.stringify({ do: 'pick_up' });

const rowOf = (x: Record<string, unknown>): TaughtRow => ({
  ...{ messageId: String(x['message_id']), start: Number(x['from_at']), end: Number(x['to_at']) },
  ...{ home: x['home'] as Home, state: x['state'] as TaughtState },
  task: typeof x['task'] === 'string' ? x['task'] : null,
  isTapped: x['state'] === 'open' && x['card_id'] !== null,
  isPickedUp: x['card_id'] === null && x['wish'] === PICKED_UP,
});

/** Which statements of these messages have been seen, so that a sentence teaches once. */
export const taughtOf = (r: Reader, messageIds: readonly string[]): TaughtRow[] =>
  r
    .prepare(
      `SELECT * FROM taught WHERE message_id IN (SELECT value FROM json_each(?)) ORDER BY message_id, from_at`,
    )
    .all([JSON.stringify(messageIds)])
    .map(rowOf);
export const openRows = (r: Reader): TaughtRow[] =>
  r
    .prepare("SELECT * FROM taught WHERE state = 'open' ORDER BY created_at, message_id, from_at")
    .all()
    .map(rowOf);

export function markTaught(
  t: Tx,
  s: Omit<TaughtRow, 'task' | 'isTapped' | 'isPickedUp'> & {
    task?: string | null;
    isPickedUp?: boolean;
    card?: { id: string; options: Record<string, Wish> };
  },
  at: number,
): void {
  const mark = s.isPickedUp === true ? PICKED_UP : null;
  t.prepare(
    `INSERT INTO taught (message_id, from_at, to_at, home, task, state, card_id, wish, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (message_id, from_at) DO UPDATE SET to_at = excluded.to_at, home = excluded.home,
       task = excluded.task, state = excluded.state, card_id = excluded.card_id, wish = excluded.wish`,
  ).run([
    ...[s.messageId, s.start, s.end, s.home, s.task ?? null, s.state, s.card?.id ?? null],
    ...[s.card === undefined ? mark : JSON.stringify(cleaned(t, s.card.options, s.messageId)), at],
  ]);
}
/** A button is found by its words, so they are cleaned as those of the card are. */
function cleaned(t: Tx, options: Record<string, Wish>, messageId: string): JsonObject {
  const thread = threadOfMessage(t, messageId);
  return Object.fromEntries(
    Object.entries(options).map(([words, does]) => [
      t.clean(words, thread),
      t.cleanJson(does as unknown as JsonObject, thread),
    ]),
  );
}
/** The statement that a card asks about, with what each of its buttons does. */
export function askedBy(r: Reader, cardId: string): (TaughtRow & { options: Record<string, Wish> }) | null {
  const x = r.prepare("SELECT * FROM taught WHERE card_id = ? AND state = 'asked'").get([cardId]);
  if (x === undefined) return null;
  return { ...rowOf(x), options: JSON.parse(String(x['wish'] ?? '{}')) as Record<string, Wish> };
}
/** Before question cursors, only the card, its buttons in taught and the original message were kept. */
export function earlierQuestions(r: Reader, bot: string, space: string, prompt: string) {
  return r
    .prepare(
      `SELECT c.id, a.wish, m.id AS message_id, m.blocks
       FROM taught a JOIN cards c ON c.id = a.card_id JOIN threads h ON h.id = c.thread_id
         JOIN messages m ON m.id = a.message_id
       WHERE a.state = 'asked' AND c.state = 'open' AND h.bot = ? AND h.space = ? AND c.body ->> 'prompt' = ?
         AND NOT EXISTS (SELECT 1 FROM cursors x WHERE x.stream = 'card:' || c.id
           AND x.account_id GLOB 'question:*' AND x.position ->> 'asks' IS NOT NULL)`,
    )
    .all([bot, space, prompt])
    .map((x) => ({
      id: String(x['id']),
      options: JSON.parse(String(x['wish'])) as Record<string, Wish>,
      said: saidIn(String(x['message_id']), JSON.parse(String(x['blocks'])) as MessageBlock[]),
    }));
}
export const openCards = (r: Reader): string[] =>
  r
    .prepare(
      `SELECT t.card_id FROM taught t JOIN cards c ON c.id = t.card_id
       WHERE t.state = 'asked' AND c.state <> 'open'`,
    )
    .all()
    .map((x) => String(x['card_id']));
