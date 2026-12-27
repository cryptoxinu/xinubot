import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { AppOnly } from '../../src/connectors/telegram/app-only.ts';
import { putFact } from '../support/put-bot.ts';
import { NO_LABELS, tempStore } from '../support/temp-store.ts';

const item = (title: string, summary: string): JsonObject => ({ title, summary });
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
    const put = tx.prepare(
      `INSERT INTO cards (id, thread_id, kind, state, body, created_by, labels, created_at)
       VALUES (?, ?, ?, 'open', ?, 'engine', ?, 1)`,
    );
    for (const [id, kind, body] of [
      ['crd_1', 'digest', { title: 'This morning', items: DIGEST }],
      ['crd_2', 'approval', { summary: ASKS }],
    ] as const)
      put.run([id, threadId, kind, JSON.stringify(body), JSON.stringify(NO_LABELS)]);
  });
  const only = new AppOnly();
  t.after(() => {
    only.close();
  });
  return (text: string): boolean => s.store.readTx((r) => only.holds(r, text));
}

const STAYS = {
  'health that is kept': ['By the way, I am allergic to peanuts.'],
  'money that is kept': ['I have 41,300 dollars at Harbor Credit.'],
  'health that is only said': [
    ...['I was diagnosed with asthma last week.', 'My blood pressure is 150 over 95.', 'I am HIV positive.'],
    ...['She put me on 20 mg of it.', 'The biopsy came back.', 'Ich bin schwanger.', 'Estoy embarazada.'],
  ],
  'money that is only said': [
    ...['My salary is going up to 82,000.', 'I earn 5,200 a month.', 'Send it to DE89 3704 0044 0532 0130 00.'],
    ...['My bank balance is 312.', 'Our mortgage is 1,900 a month.', 'Mein Gehalt ist 4.100.'],
  ],
  'a whole digest': [
    DIGEST.map((x) => String(x['summary'])).join('\n'),
    `Here is all: ${String(DIGEST[0]?.['summary'])} ${String(DIGEST[2]?.['summary'])}`,
  ],
  'an approval': [`Is this right? ${ASKS}.`, `Say yes to act_${'0'.repeat(26)}`],
};
const GOES = [
  ...["I'll be there at six.", 'I will pay for dinner, you got the tickets.', 'It takes ten minutes to walk.'],
  ...['The dentist moved the visit to Tuesday at nine.', 'Did you test the new lamp?', 'What a healthy salad!'],
  ...['The bank of the river is lovely.', 'Your half is 24 dollars.', 'Shall we make 12 cakes?'],
];
test('tg.app_only: health, money, whole digests and what an approval says stay in the app, and ordinary words go', (t) => {
  const holds = lab(t);
  for (const [name, texts] of Object.entries(STAYS))
    for (const text of texts) assert.equal(holds(text), true, `${name}: ${text}`);
  for (const text of GOES) assert.equal(holds(text), false, text);
});
