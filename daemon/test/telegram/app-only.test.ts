import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ApprovalCard, DigestCard, DigestItem } from '@xinu/proto';
import { AppOnly } from '../../src/connectors/telegram/app-only.ts';
import { putFact } from '../support/put-bot.ts';
import { sample } from '../support/routes.ts';
import { NO_LABELS, tempStore } from '../support/temp-store.ts';

const item = (title: string, summary: string) => ({ title, summary });
const DIGEST = [
  item('Rent', 'The rent for March is due on Friday.'),
  item('Dentist', 'The dentist moved the visit to Tuesday at nine.'),
  item('Parcel', 'The parcel with the lamp comes tomorrow.'),
];
const ASKS = 'Pay 140 dollars to the garden shop from the shared card';

/** With what is kept of the owner, a digest and an approval that wait in the app. */
function lab(t: Parameters<typeof tempStore>[0]) {
  const s = tempStore(t);
  const threadId = s.thread();
  s.store.tx((tx) => {
    for (const [n, predicate, value] of [
      [1, 'allergic_to/peanuts', 'peanuts'],
      [2, 'savings/harbor', '41,300 dollars at Harbor Credit'],
      [3, 'passport', 'X4410992'],
    ] as const)
      putFact(tx, {
        ...{ id: `fct_${String(n).padStart(26, '0')}`, scope: 'space:personal', space: 'personal' },
        ...{ subject: 'owner', predicate, value, since: 1, told: ['primary'] },
      });
    const card = { threadId, createdBy: 'engine', labels: NO_LABELS } as const;
    const items = DIGEST.map((x, n): DigestItem => ({
      ...{ id: `i${n}`, source: { kind: 'mail', ref: 'x' }, asksOwner: false, actions: [] },
      ...x,
    }));
    tx.putCard({ ...card, kind: 'digest', body: { ...sample<DigestCard>('DigestCard'), items } });
    tx.putCard({
      ...card,
      kind: 'approval',
      body: { ...sample<ApprovalCard>('ApprovalCard'), summary: ASKS },
    });
  });
  const only = new AppOnly();
  t.after(() => {
    only.close();
  });
  return {
    holds: (text: string): boolean => s.store.readTx((r) => only.holds(r, text)),
    tells: (text: string): string | null => s.store.readTx((r) => only.tells(r, text)),
  };
}

const TELLS = {
  'health that is kept': ['By the way, I am allergic to peanuts.'],
  'money that is kept': ['I have 41,300 dollars at Harbor Credit.'],
  'health that is only said': [
    ...['I was diagnosed with asthma last week.', 'My blood pressure is 150 over 95.', 'I am HIV positive.'],
    ...[
      'She put me on 20 mg of it.',
      'I have news. The biopsy came back.',
      'Ich bin schwanger.',
      'Estoy embarazada.',
    ],
  ],
  'money that is only said': [
    ...[
      'My salary is going up to 82,000.',
      'I earn 5,200 a month.',
      'Send it to DE89 3704 0044 0532 0130 00.',
    ],
    ...['My bank balance is 312.', 'Our mortgage is 1,900 a month.', 'Mein Gehalt ist 4.100.'],
  ],
};
const STAYS = {
  'a whole digest': [
    DIGEST.map((x) => x.summary).join('\n'),
    `Here is all: ${DIGEST[0]?.summary} ${DIGEST[2]?.summary}`,
  ],
  'an approval': [`Is this right? ${ASKS}.`, `Say yes to act_${'0'.repeat(26)}`],
};
const GOES = [
  ...[
    "I'll be there at six.",
    'I will pay for dinner, you got the tickets.',
    'It takes ten minutes to walk.',
  ],
  ...[
    'The dentist moved the visit to Tuesday at nine.',
    'Did you test the new lamp?',
    'What a healthy salad!',
  ],
  // An amount, a topic or a number of that form is of nobody's health or money by itself.
  ...['Can you bring 200 ml of cream?', 'I drank 200 ml of it.', 'We need 250 ml of milk and 3 eggs.'],
  ...['Add 20 mg of saffron.', 'The test results of the build are green.', 'I make 12 cakes a day.'],
  ...['The order is AB12 3456 7890 1234 5678.', 'The film is about cancer.'],
  ...['The bank of the river is lovely.', 'Your half is 24 dollars.', 'Shall we make 12 cakes?'],
];
test('tg.app_only: whole digests and what an approval says stay in the app, health and money are asked about, and ordinary words go', (t) => {
  const { holds, tells } = lab(t);
  for (const [name, texts] of Object.entries(STAYS))
    for (const text of texts) assert.equal(holds(text), true, `${name}: ${text}`);
  for (const [name, texts] of Object.entries(TELLS))
    for (const text of texts) {
      assert.equal(holds(text), false, `${name}: ${text}`);
      assert.notEqual(tells(text), null, `${name}: ${text}`);
    }
  for (const text of GOES) assert.deepEqual([holds(text), tells(text)], [false, null], text);
});

test('tg.app_only: what is asked about is the sentence that tells it, or all of them where none does alone', (t) => {
  const { tells } = lab(t);
  assert.equal(
    tells('See you at six. I was diagnosed with asthma last week. Bring the lamp.'),
    'I was diagnosed with asthma last week.',
  );
  const both = 'I have news. The biopsy came back.';
  assert.equal(tells(both), both);
});

test('tg.app_only: the newest approval stays in the app when its id sorts before the others', (t) => {
  const s = tempStore(t);
  const threadId = s.thread();
  const only = new AppOnly();
  t.after(() => only.close());
  const approval = sample<ApprovalCard>('ApprovalCard');
  const words = 'Move the meeting with the designers to Thursday afternoon.';
  const held = () => s.store.readTx((r) => only.holds(r, words));
  assert.equal(held(), false);
  s.store.tx((tx) => {
    // Fill the window, then put the clock back before the final card.
    for (let n = 100; n >= 0; n--) {
      if (n === 0) s.clock.set(-60_000);
      tx.putCard({
        id: `crd_${String(n).padStart(26, '0')}`,
        threadId,
        createdBy: 'engine',
        labels: NO_LABELS,
        kind: 'approval',
        body: { ...approval, summary: n === 0 ? words : 'Review the latest notes from the office.' },
      });
    }
  });
  assert.equal(held(), true, 'the last approval is still private');
});
