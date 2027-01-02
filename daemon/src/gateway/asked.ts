import type { CardRecord, JsonObject, Labels, MessageBlock, QuestionCard } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { isClosedSpace } from '../engine/registry.ts';
import { type Reader, shownAt } from '../engine/rows.ts';
import { ownText } from '../engine/stop-words.ts';
import { XinuError } from '../errors.ts';
import type { CallContext } from '../ports.ts';
import { saysNo } from '../second-opinion/words.ts';
import type { Tx } from '../store/index.ts';
import { type CodeQuestion, type QuestionKind, questionKinds } from './ports.ts';

// Every question that code asks and no run waits for is made here. It stands for as long as what it asks about is
// open, however long ago its run has ended. Each kind says what ends it, and that is the one place where it says so: the
// upkeep closes what is over by it, and a late answer is told why it cannot be done any more.

/** What the answer leads to is kept beside the card and gone with it. */
const ASKED = 'question:';
/** They ask whether a person or a program writes to them. Its notice can be answered as it stands on a locked phone. */
export const WHO_WRITES = 'who_writes';
/** The same question in a support chat, where the answer goes into the window on the page. */
export const WHO_WRITES_CHAT = 'who_writes_chat';
export const isWhoWrites = (kind: string | null): boolean => kind === WHO_WRITES || kind === WHO_WRITES_CHAT;
const streamOf = (cardId: string): string => `card:${cardId}`;
/** Something else than what the kind knows of stood in the way. */
const NOT_DONE = 'I could not do that any more, so nothing was changed. Say it once more, please.';

export function onQuestion(kind: string, q: QuestionKind): void {
  questionKinds.add(kind, q);
}

/**
 * `asks`: what the question is about. Of the same thing one card is open at a time: what the same run asks again is the
 * card that is there, and a later question takes the place of the older one. Only its digest is kept.
 */
export function putQuestion(
  t: Tx,
  q: {
    kind: string;
    asks: string;
    /** Recover the same key from a cursor written before questions carried a digest. */
    legacyAsks?: (kept: JsonObject) => string;
    prompt: string;
    options: readonly string[];
    allowFreeText?: true;
    threadId: string;
    runId?: string;
    labels: Labels;
    kept?: JsonObject;
  },
): string {
  const asks = sha256Hex(q.asks);
  const same = t
    .prepare(
      `SELECT c.id, c.run_id, x.position, x.position ->> '$.asks' AS digest
       FROM cursors x JOIN cards c ON x.stream = 'card:' || c.id
       WHERE x.account_id = ? AND c.state = 'open' AND (digest = ? OR digest IS NULL)`,
    )
    .all([`${ASKED}${q.kind}`, asks])
    .filter((x) => x['digest'] === asks || q.legacyAsks?.(keptIn(x['position'])) === q.asks);
  const again = same.find((c) => q.runId !== undefined && c['run_id'] === q.runId);
  for (const c of same) if (c !== again) t.updateCard(String(c['id']), { state: 'superseded' });
  if (again !== undefined) return String(again['id']);
  const card = t.putCard({
    ...{ kind: 'question', threadId: q.threadId, createdBy: 'engine', labels: q.labels },
    ...(q.runId === undefined ? {} : { runId: q.runId }),
    body: { prompt: q.prompt, options: [...q.options], allowFreeText: q.allowFreeText === true },
  });
  t.prepare(
    'INSERT INTO cursors (account_id, stream, position, created_at) SELECT ?, ?, ?, created_at FROM cards WHERE id = ?',
  ).run([`${ASKED}${q.kind}`, streamOf(card), JSON.stringify({ ...q.kept, asks }), card]);
  // The new one can be what the owner said in the place of an older one of its kind.
  endQuestions(t, { kind: q.kind, threadId: q.threadId, except: card });
  return card;
}

/** Closes each question of code that is over. In a space that is closed they rest as they are. */
export function endQuestions(t: Tx, only?: { kind: string; threadId: string; except: string }): void {
  const open = t
    .prepare(
      `SELECT c.id, c.thread_id, c.run_id, c.created_at, x.account_id, x.position, d.space, r.state
       FROM cursors x JOIN cards c ON x.stream = 'card:' || c.id JOIN threads d ON d.id = c.thread_id
         LEFT JOIN runs r ON r.id = c.run_id
       WHERE x.account_id GLOB '${ASKED}${only?.kind ?? '*'}' AND c.state = 'open' ORDER BY c.rowid`,
    )
    .all();
  for (const row of open) {
    const [name, threadId] = [String(row['account_id']).slice(ASKED.length), String(row['thread_id'])];
    const cardId = String(row['id']);
    const isMeant = only === undefined || (only.threadId === threadId && only.except !== cardId);
    const kind = questionKinds.get(name);
    if (!isMeant || kind === undefined || isClosedSpace(String(row['space']))) continue;
    const q: CodeQuestion = {
      ...{ cardId, threadId, runId: row['run_id'] === null ? null : String(row['run_id']) },
      ...{ askedAt: Number(row['created_at']), kept: keptIn(row['position']) },
    };
    if (left(t, kind, q, row['state']) || kind.over(t, q) !== null)
      t.updateCard(cardId, { state: 'superseded' });
  }
}
const keptIn = (position: unknown): JsonObject => JSON.parse(String(position)) as JsonObject;

const left = (r: Reader, kind: QuestionKind, q: CodeQuestion, state: unknown): boolean =>
  kind.inTalk === true && (state === 'cancelled' || isDeclined(r, q));

/** The next thing that the owner has said in this talk is a plain no. */
function isDeclined(r: Reader, q: CodeQuestion): boolean {
  const next = r
    .prepare(
      `SELECT m.blocks FROM events e JOIN messages m ON m.id = e.payload ->> '$.message.id'
       WHERE e.thread_id = ?1 AND e.type = 'message.created' AND e.seq > ${shownAt('?1', '?2')} AND m.role = 'owner'
         AND NOT EXISTS (SELECT 1 FROM devices d WHERE d.id = m.device_id AND d.is_owners = 0)
       ORDER BY e.seq LIMIT 1`,
    )
    .get([q.threadId, q.cardId]);
  const words = next === undefined ? null : ownText(JSON.parse(String(next['blocks'])) as MessageBlock[]);
  return words !== null && saysNo(words);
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

/**
 * In the transaction of the answer. Nothing for a question of a bot. It is done as it was asked, however late, or the owner
 * reads why it cannot be any more.
 */
export function actOnAnswer(t: Tx, card: CardRecord, answer: string, c: CallContext): 'final' | 'superseded' {
  const row = t
    .prepare(
      `SELECT x.account_id, x.position, k.thread_id, k.run_id, k.created_at, r.state
       FROM cursors x JOIN cards k ON k.id = ? LEFT JOIN runs r ON r.id = k.run_id
       WHERE x.stream = ? AND substr(x.account_id, 1, ?) = ?`,
    )
    .get([card.id, streamOf(card.id), ASKED.length, ASKED]);
  if (row === undefined) return 'final';
  const kind = questionKinds.get(String(row['account_id']).slice(ASKED.length));
  const [threadId, kept] = [String(row['thread_id']), keptIn(row['position'])];
  const q: CodeQuestion = {
    ...{ cardId: card.id, threadId, runId: row['run_id'] === null ? null : String(row['run_id']) },
    ...{ askedAt: Number(row['created_at']), kept, answer },
  };
  kind?.takes?.(t, q, c);
  // A resolved card would also deliver the choice to listeners after this transaction.
  if (kind !== undefined && left(t, kind, q, row['state'])) {
    say(t, threadId, 'That request was cancelled, so nothing was changed.');
    t.updateCard(card.id, { state: 'superseded' });
    return 'superseded';
  }
  const why = kind === undefined || kind.tells === true ? null : kind.over(t, q);
  if (why !== null) say(t, threadId, why);
  else if (kind?.act !== undefined) {
    const { act } = kind;
    try {
      t.savepoint(() => {
        act(t, card, { answer, kept }, c);
      });
    } catch (e) {
      if (!(e instanceof XinuError) || e.retryable) throw e;
      say(t, threadId, NOT_DONE);
    }
  }
  t.prepare('DELETE FROM cursors WHERE stream = ? AND account_id = ?').run([
    ...[streamOf(card.id), String(row['account_id'])],
  ]);
  return 'final';
}
const say = (t: Tx, threadId: string, text: string): void =>
  void t.putMessage({
    ...{ role: 'bot', source: 'bot', origin: 'system', threadId },
    blocks: [{ type: 'text', text }],
  });
