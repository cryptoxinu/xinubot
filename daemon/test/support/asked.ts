import assert from 'node:assert/strict';
import type { MessageBlock } from '@xinu/proto';
import { actOnAnswer, putQuestion } from '../../src/gateway/asked.ts';
import { type Store, type Tx, cardRecord } from '../../src/store/index.ts';
import { closeQuestions } from '../../src/tools/cards/ask-owner.ts';
import { DEVICE, NO_LABELS } from './temp-store.ts';

/** The questions that code has asked, as a lab without a gateway sees and answers them. */
export function questionsOf(store: () => Pick<Store, 'tx' | 'readTx'>) {
  const all = (): { id: string; state: string }[] =>
    store().readTx((r) =>
      r
        .prepare("SELECT id, state FROM cards WHERE kind = 'question' ORDER BY rowid")
        .all()
        .map((c) => ({ id: String(c['id']), state: String(c['state']) })),
    );
  return {
    states: (): string[] => all().map((c) => c.state),
    /** The upkeep of every ten minutes looks at them. */
    upkeep: (): string[] => {
      store().tx((t) => {
        closeQuestions(t);
      });
      return all().map((c) => c.state);
    },
    /** Answer a card (the last by default). `first`: what no part has heard of. */
    answer: (
      answer: string,
      first: (t: Tx) => void = () => undefined,
      id = all().at(-1)?.id ?? assert.fail('nothing was asked'),
    ): void => {
      store().tx((t) => {
        first(t);
        const card = cardRecord(t.prepare('SELECT * FROM cards WHERE id = ?').get([id]) ?? assert.fail());
        assert.ok(card.kind === 'question');
        if (actOnAnswer(t, card, answer, { deviceId: DEVICE, kind: 'phone', epoch: 1 }) === 'final')
          t.updateCard(id, { body: { ...card.body, answer }, state: 'resolved', resolvedBy: DEVICE });
      });
    },
    /** What the bot has said last. */
    said: (): string => {
      const [m] = store().readTx((r) =>
        r.prepare("SELECT blocks FROM messages WHERE role = 'bot' ORDER BY rowid DESC LIMIT 1").all(),
      );
      const blocks = JSON.parse(String(m?.['blocks'] ?? '[]')) as MessageBlock[];
      return blocks.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n');
    },
  };
}

/** A question left by a build that stopped using the plan after half an hour (former R-584). */
export const oldBreakCard = (tx: Tx, run: { id: string; threadId: string }): string =>
  putQuestion(tx, {
    kind: 'after_break',
    asks: run.id,
    runId: run.id,
    threadId: run.threadId,
    labels: NO_LABELS,
    prompt: 'Shall I go on?',
    options: ['Go on', 'Stop'],
  });
