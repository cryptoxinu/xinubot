import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { CardRecord, QuestionCard } from '@xinu/proto';
import { ownerGate } from '../../src/attention/gate.ts';
import { Decisions } from '../../src/attention/log.ts';
import { WHO_WRITES, actOnAnswer, openAsked } from '../../src/gateway/asked.ts';
import { itemOfCard } from '../../src/gateway/push/words.ts';
import { visibleCard } from '../../src/gateway/routes/cards.ts';
import type { Draft } from '../../src/voices/types.ts';
import type { FixtureThread } from '../fakes/fixture-channel.ts';
import { answer, withThread } from './if-allowed.ts';
import { MIRA, type OutboundTest } from './outbound-start.ts';
import { DEVICE } from './temp-store.ts';

/* What the tests share in which somebody asks outright who is writing (R-547, point 6). */

export const ASKED = 'Am I talking to a bot?';
export const MINE = 'No, it is me.  Call me if you like!';
export type Question = CardRecord & { body: QuestionCard };

export const questions = (x: OutboundTest): Question[] =>
  x.store.readTx((r) =>
    openAsked(r, WHO_WRITES).map(({ cardId }) => visibleCard(r, cardId, DEVICE) as Question),
  );
export function only(x: OutboundTest): Question {
  const [one, ...more] = questions(x);
  assert.ok(one !== undefined && more.length === 0, `${questions(x).length} questions`);
  return one;
}
/** What the route does with an answer of the owner on that card. */
export function says(x: OutboundTest, words: string, device = DEVICE): string {
  const card = only(x);
  // What was pasted is theirs as well.
  const answerRanges = [{ start: 0, end: 2, kind: 'pasted' as const }];
  x.tx((tx) => {
    actOnAnswer(tx, card, words, { deviceId: device, kind: 'phone', epoch: 1 } as const);
    const body = { ...card.body, answer: words, answerRanges };
    tx.updateCard(card.id, { body, state: 'resolved', resolvedBy: device });
  });
  return card.id;
}
export const own = (x: OutboundTest): Draft => {
  const [one, ...more] = x.drafts().filter((d) => d.context.ownAnswer !== undefined);
  assert.ok(one !== undefined && more.length === 0);
  return one;
};
/** The notices of this kind, in their order. */
export const told = (
  x: OutboundTest,
  code: 'answer_not_sent' | 'draft_not_sent' = 'answer_not_sent',
): string[] =>
  x.store.readTx((r) =>
    r
      .prepare("SELECT body ->> 'text' AS text FROM cards WHERE body ->> 'code' = ? ORDER BY rowid")
      .all([code])
      .map((c) => String(c['text'])),
  );
/** Whether the gate of the owner lets this card speak, although the work behind it may only fill the inbox. */
export function speaks(x: OutboundTest, d: Draft): boolean {
  const gate = ownerGate({
    read: (fn) => x.store.readTx(fn),
    decisions: new Decisions({ store: () => x.store, log: () => ({ error: () => undefined }) }),
    work: { behind: () => ({ notify: 'inbox', isTheirs: false }), isMorningNear: () => false },
  });
  const item = x.store.readTx((r) => itemOfCard(r, x.card(d)));
  return gate({ ...item, asked: false }, 'time_sensitive', x.clock.now()).as === 'send';
}
/** Mira asks in the thread that the bot may answer. */
export async function asks(
  t: TestContext,
): Promise<{ x: OutboundTest; d: Draft; talk: FixtureThread; write: () => Promise<Draft> }> {
  const { x, thread, talk } = await withThread(t);
  talk.messages.push({ id: 'm2', from: MIRA, at: x.clock.now(), text: ASKED });
  const write = (): Promise<Draft> => answer(x, thread);
  return { x, d: await write(), talk, write };
}
