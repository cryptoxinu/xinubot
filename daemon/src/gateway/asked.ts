import type { CardRecord, JsonObject, Labels, QuestionCard } from '@xinu/proto';
import type { CallContext } from '../ports.ts';
import type { Tx } from '../store/index.ts';
import { type QuestionAct, questionActs } from './ports.ts';

/** Questions that code asks and no run waits for. What the answer leads to is kept beside the card and gone with it. */
const ASKED = 'question:';
/** They ask whether a person or a program writes to them. Its notice can be answered as it stands on a locked phone. */
export const WHO_WRITES = 'who_writes';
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
    allowFreeText?: true;
    threadId: string;
    runId?: string;
    labels: Labels;
    kept: JsonObject;
  },
  now: number,
): string {
  const card = t.putCard({
    ...{ kind: 'question', threadId: q.threadId, createdBy: 'engine', labels: q.labels },
    ...(q.runId === undefined ? {} : { runId: q.runId }),
    body: { prompt: q.prompt, options: [...q.options], allowFreeText: q.allowFreeText === true },
  });
  t.prepare('INSERT INTO cursors (account_id, stream, position, created_at) VALUES (?, ?, ?, ?)').run([
    ...[`${ASKED}${q.kind}`, streamOf(card), JSON.stringify(q.kept), now],
  ]);
  return card;
}

/** The kind of a question that code asks, or null for one of a bot. */
export function askedAs(r: Pick<Tx, 'prepare'>, cardId: string): string | null {
  const row = r
    .prepare('SELECT account_id FROM cursors WHERE stream = ? AND substr(account_id, 1, ?) = ?')
    .get([streamOf(cardId), ASKED.length, ASKED]);
  return row === undefined ? null : String(row['account_id']).slice(ASKED.length);
}
/** The open questions of a kind, with what is kept beside each. */
export const openAsked = (r: Pick<Tx, 'prepare'>, kind: string): { cardId: string; kept: JsonObject }[] =>
  r
    .prepare(
      `SELECT k.id, c.position FROM cursors c JOIN cards k ON c.stream = 'card:' || k.id
       WHERE c.account_id = ? AND k.state = 'open' ORDER BY k.rowid`,
    )
    .all([`${ASKED}${kind}`])
    .map((c) => ({ cardId: String(c['id']), kept: JSON.parse(String(c['position'])) as JsonObject }));
/** An open question says something more, or less. It is the same card, so nobody is told of it anew. */
export function reword(t: Tx, cardId: string, change: (prompt: string) => string): void {
  const row = t.prepare('SELECT body FROM cards WHERE id = ?').get([cardId]);
  const body = JSON.parse(String(row?.['body'])) as QuestionCard;
  const prompt = change(body.prompt);
  if (body.prompt !== prompt) t.updateCard(cardId, { body: { ...body, prompt } });
}
/**
 * Whether this is the card of a message that was to go by itself and waits for the owner's word on who writes, or in a talk
 * that they have taken over. Of the one with which the open question came they are told by that question. `isLate`: they have
 * known the card before, and what they took over themself is no news to them.
 */
export const isWaitingDraft = (r: Pick<Tx, 'prepare'>, cardId: string, isLate = false): boolean =>
  r
    .prepare(
      `SELECT 1 AS n FROM drafts d WHERE d.card_id = ? AND d.state = 'open' AND d.context ->> '$.toGo.since' IS NOT NULL
         AND (d.context ->> '$.asksWho' IS NOT NULL OR d.context ->> '$.takenOver' = 1)
         AND NOT (? = 1 AND d.context ->> '$.takenOver' IS NOT NULL)
         AND NOT EXISTS (SELECT 1 FROM cursors c JOIN cards k ON c.stream = 'card:' || k.id
           WHERE c.account_id = ? AND k.state = 'open' AND c.position ->> '$.draftId' = d.id)`,
    )
    .get([cardId, isLate ? 1 : 0, `${ASKED}${WHO_WRITES}`]) !== undefined;
/** Nobody needs the answer any more. */
export function takeBack(t: Tx, cardId: string): void {
  t.updateCard(cardId, { state: 'superseded' });
  t.prepare('DELETE FROM cursors WHERE stream = ? AND substr(account_id, 1, ?) = ?').run([
    ...[streamOf(cardId), ASKED.length, ASKED],
  ]);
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
