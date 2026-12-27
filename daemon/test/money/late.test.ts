import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { questionsOf } from '../support/asked.ts';
import { NO_LABELS } from '../support/temp-store.ts';
import { eur } from '../trackers/support/lab.ts';
import { moneyLab, pay } from './support.ts';

const PAYMENTS = 'money-transactions';
/** A payment that the owner has told of, and a line of the bank that may be the same. */
async function doubted(t: TestContext) {
  const x = await moneyLab(t);
  assert.equal(await x.tries('Paid 3.50 euros for coffee', pay({ amount: eur(-350), text: 'coffee' })), 'ok');
  x.tx((tx) => {
    x.port('trackers').sheet.write(tx, {
      ...{ space: 'work', collection: PAYMENTS, key: { account: 'Current 7', ref: 'A-1' } },
      values: { text: 'Otter Books', date: x.today(), amount: eur(-350) },
      labels: { ...NO_LABELS, untrusted: true, private: true, spaces: ['work'] },
      evidence: [{ kind: 'file', ref: 'f1:A-1', digest: 'f1', observedAt: x.clock.now() }],
    });
  });
  const q = questionsOf(() => x.store);
  assert.deepEqual(q.states(), ['open']);
  const idOf = (text: string): string =>
    x.records(PAYMENTS).find((r) => r.data['text'] === text)?.id ?? assert.fail(text);
  return { x, q, idOf };
}

test('pairs.late: the question stands until it is answered, and an answer that comes too late joins nothing and says why', async (t) => {
  for (const [text, words] of [
    ['Otter Books', 'That line of your bank is not there any more, so nothing was joined.'],
    ['coffee', 'That payment has changed since, so nothing was joined.'],
  ] as const) {
    const { x, q, idOf } = await doubted(t);
    assert.deepEqual(q.upkeep(), ['open']);
    const id = idOf(text);
    // In the commit of the answer, so that nothing has looked at the payments in between.
    q.answer(`Otter Books, ${x.today()}`, (tx) => {
      tx.prepare('UPDATE records SET deleted_at = 1 WHERE id = ?').run([id]);
    });
    assert.equal(q.said(), words);
    assert.equal(x.held(PAYMENTS).filter((r) => (r['bank_ref'] ?? null) !== null).length, 0);
  }
});
