import type { CardRecord, JsonObject, Labels } from '@xinu/proto';
import type { CallContext } from '../ports.ts';
import type { Tx } from '../store/index.ts';
import { type QuestionAct, questionActs } from './ports.ts';

/** Questions that code asks and no run waits for. What the answer leads to is kept beside the card and gone with it. */
const ASKED = 'question:';
const streamOf = (cardId: string): string => `card:${cardId}`;

export function onQuestion(kind: string, act: QuestionAct): void {
  questionActs.add(kind, act);
}

export function putQuestion(
  t: Tx,
  q: {
    kind: string;
    prompt: string;
    options: readonly string[];
    threadId: string;
    runId?: string;
    labels: Labels;
    kept: JsonObject;
    /** The owner may answer in their own words too. They come through the intake of the vault like any others. */
    allowFreeText?: true;
  },
  now: number,
): string {
  const card = t.putCard({
    ...{ kind: 'question', threadId: q.threadId, createdBy: 'engine', labels: q.labels },
    ...(q.runId === undefined ? {} : { runId: q.runId }),
    body: { prompt: q.prompt, options: [...q.options], allowFreeText: q.allowFreeText ?? false },
  });
  t.prepare('INSERT INTO cursors (account_id, stream, position, created_at) VALUES (?, ?, ?, ?)').run([
    ...[`${ASKED}${q.kind}`, streamOf(card), JSON.stringify(q.kept), now],
  ]);
  return card;
}

/** In the transaction of the answer. Nothing for a question of a bot. */
export function actOnAnswer(t: Tx, card: CardRecord, answer: string, c: CallContext): void {
  const row = t
    .prepare('SELECT account_id, position FROM cursors WHERE stream = ? AND substr(account_id, 1, ?) = ?')
    .get([streamOf(card.id), ASKED.length, ASKED]);
  if (row === undefined) return;
  const act = questionActs.get(String(row['account_id']).slice(ASKED.length));
  act?.(t, card, { answer, kept: JSON.parse(String(row['position'])) as JsonObject }, c);
  t.prepare('DELETE FROM cursors WHERE stream = ? AND account_id = ?').run([
    ...[streamOf(card.id), String(row['account_id'])],
  ]);
}
