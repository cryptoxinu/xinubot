import assert from 'node:assert/strict';
import type { MessageBlock } from '@xinu/proto';
import { actOnAnswer } from '../../src/gateway/asked.ts';
import { type Store, type Tx, cardRecord } from '../../src/store/index.ts';
import { closeQuestions } from '../../src/tools/cards/ask-owner.ts';
import { DEVICE } from './temp-store.ts';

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
    /** What the gateway does with an answer to the last one, in one transaction. `first`: what no part has heard of. */
    answer: (answer: string, first: (t: Tx) => void = () => undefined): void => {
      const { id } = all().at(-1) ?? assert.fail('nothing was asked');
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
