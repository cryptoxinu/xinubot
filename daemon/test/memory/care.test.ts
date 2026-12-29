import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { unsettle } from '../../src/memory/pass/apply.ts';
import { type CaptureLab, captureLab, item } from '../support/capture-lab.ts';

const drug = (name: string, amount = '', more: JsonObject = {}): JsonObject => ({
  kind: 'medication',
  whose: 'owner',
  name,
  name_words: name,
  amount,
  schedule: '',
  is: 'now',
  how: 'all',
  ...more,
});
const dose = (amount: string, more: JsonObject = {}): JsonObject => drug('ramipril', amount, more);
const first = dose('5 mg');
const other = drug('cetirizine', '10 mg');
const now = dose('10 mg');
const rows = (s: CaptureLab) =>
  s
    .facts('valid_to IS NULL')
    .filter(
      (f) =>
        ['medication', 'allergic_to', 'condition'].includes(f.predicate.split('/')[0] ?? '') &&
        f.value !== '(none)',
    );
async function tell(s: CaptureLab, text: string, ...readings: JsonObject[]): Promise<void> {
  s.writer = () =>
    readings.map((care) =>
      item({
        predicate: care['kind'],
        subject: care['whose'],
        sensitive: true,
        span: text,
        care,
        value: care['amount'] || care['name'] || text,
      }),
    );
  await s.say(s.chat(), text);
}

for (const words of [
  'My ramipril is 10 mg now.',
  'Can you update my ramipril dose to 10 mg?',
  'I take 10 mg of ramipril now, is that too much?',
  "I'm on 10 mg of ramipril now",
]) {
  test(`care.change: ${words}`, async (t) => {
    const s = captureLab(t);
    await tell(s, 'Ramipril 5 mg', first);
    await tell(s, words, now);
    assert.deepEqual(
      rows(s).map((f) => f.value),
      ['10 mg'],
    );
    assert.equal(s.cards().length, 0);
    assert.equal(s.judgments.length, 2);
    const undo = s.notices()[0]?.id ?? assert.fail('missing undo');
    s.store.tx((tx) => unsettle(tx, s.ledger, undo));
    assert.deepEqual(
      rows(s).map((f) => f.value),
      ['5 mg'],
    );
    assert.throws(() => s.store.tx((tx) => unsettle(tx, s.ledger, undo)));
    await tell(s, '5 mg of ramipril is right', first);
    assert.equal(s.cards().length, 0);
    assert.equal(rows(s).length, 1);
  });
}

test('care.fields: the whole schedule, a second dose and a second medicine', async (t) => {
  for (const [words, schedule, how] of [
    ['My ramipril is 10 mg, twice a day.', 'twice a day', 'all'],
    ['My ramipril is 10 mg daily', 'daily', 'all'],
    ['In the evening, I take 10 mg of ramipril.', 'In the evening', 'beside'],
    ['I also take ramipril 10 mg in the evening', 'in the evening', 'beside'],
  ] as const) {
    const s = captureLab(t);
    await tell(s, 'I take ramipril 5 mg in the morning', dose('5 mg', { schedule: 'in the morning' }));
    await tell(s, words, dose('10 mg', { schedule, how }));
    await tell(s, 'I also take metformin, 500 mg', drug('metformin', '500 mg'));
    assert.deepEqual(
      rows(s).map((f) => f.value),
      [...(how === 'beside' ? ['5 mg in the morning'] : []), '10 mg ' + schedule, '500 mg'],
      words,
    );
    assert.equal(s.cards().length, 0);
  }
});

test('care.agree: a different medicine, person or intent cannot change a row, even with the same amount', async (t) => {
  for (const [words, wrong, right] of [
    ['My cetirizine is 5 mg now', first, drug('cetirizine', '5 mg')],
    ['I also take cetirizine 10 mg', now, other],
    ['She stopped taking ramipril.', dose('', { is: 'stops' }), dose('', { is: 'stops', whose: 'Mother' })],
    ['My doctor wants me to start ramipril, at a dose of 10 mg.', now, { ...now, is: 'maybe' }],
    ['Can you remember whether I take 10 mg of ramipril?', now, { ...now, is: 'asks' }],
    ['My ramipril is not 10 mg.', now, { ...now, is: 'denies' }],
  ] as const) {
    const s = captureLab(t);
    await tell(s, 'Ramipril 5 mg and cetirizine 10 mg', first, other);
    const before = rows(s);
    s.judge = () => [right];
    await tell(s, words, wrong);
    assert.deepEqual(rows(s), before, words);
    assert.equal(s.cards().length, 1, words);
    assert.equal(s.notices().length, 0);
  }
});

test('care.unnamed: no guess between two rows or two names in the preceding question', async (t) => {
  for (const known of [true, false]) {
    const s = captureLab(t);
    if (known) await tell(s, 'Ramipril 5 mg and cetirizine 10 mg', first, other);
    const chat = s.chat();
    s.answers(chat, 'Ramipril or cetirizine?');
    s.writer = () => [item({ predicate: 'medication', value: '10 mg', care: drug('', '10 mg') })];
    const before = rows(s);
    await s.say(chat, '10 mg now.');
    assert.deepEqual(rows(s), before);
    assert.equal(s.cards().length, 1);
  }
});

test('care.silent: one question per message and no change for any combination of fields', async (t) => {
  const s = captureLab(t);
  await tell(s, 'Ramipril 5 mg and cetirizine 10 mg', first, other);
  const before = rows(s);
  s.judge = () => null;
  let seed = 31;
  const pick = (...xs: string[]): string => xs[(seed = (seed * 16807) % 2147483647) % xs.length] ?? '';
  for (let n = 0; n < 24; n++) {
    const whose = pick('Mother', 'owner');
    const amount = pick('10 mg', '20 mg', '15 mg');
    const schedule = pick('daily', 'in the evening', 'twice a day');
    const name = pick('ramipril', 'cetirizine');
    const kind = pick('condition', 'allergic_to');
    await tell(
      s,
      `${whose}: ${name} ${amount} ${schedule}. Also milk.`,
      drug(name, amount, { schedule, whose }),
      drug('milk', '', { kind, whose }),
    );
    assert.deepEqual(rows(s), before);
    assert.equal(s.cards().length, n + 1);
  }
});
