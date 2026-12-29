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
  only: false,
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
        predicate: care['kind'] ?? assert.fail('missing kind'),
        subject: care['whose'] ?? assert.fail('missing subject'),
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
    const { items } = await s.find('What is my ramipril dose?');
    assert.ok(items.some((i) => i.value === '5 mg'));
    assert.ok(items.every((i) => !i.earlier?.some((x) => x.value === '10 mg')));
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

test('care.distinct: similar names never take one another’s place', async (t) => {
  for (const [kind, a, b] of [
    ['allergic_to', 'milk', 'almond milk'],
    ['allergic_to', 'eggs', 'nuts'],
    ['condition', 'type 1 diabetes', 'type 2 diabetes'],
    ['medication', 'vitamin C', 'vitamin D'],
    ['medication', 'B12', 'B6'],
    ['medication', 'insulin', 'insulin glargine'],
    ['medication', 'codeine', 'codeine with aspirin'],
  ] as const) {
    const s = captureLab(t);
    await tell(s, 'I have ' + a, drug(a, '', { kind }));
    await tell(s, 'I also have ' + b, drug(b, '', { kind }));
    assert.deepEqual(
      rows(s).map((f) => f.value),
      [a, b],
    );
    assert.deepEqual(s.cards(), []);
    if (kind === 'allergic_to') {
      await tell(s, `My allergy to ${a} was ruled out`, drug(a, '', { kind, is: 'stops' }));
      assert.deepEqual(
        rows(s).map((f) => f.value),
        [b],
      );
      assert.equal(s.notices().length, 1);
    }
  }
});

test('care.intention: plans, questions and denials of another dose leave the current dose alone', async (t) => {
  for (const [text, is] of [
    ['My doctor wants to raise ramipril to 10 mg', 'maybe'],
    ['My doctor wants me to start ramipril, at a dose of 10 mg.', 'maybe'],
    ['My ramipril is not 10 mg.', 'denies'],
    ['Can you remember whether I take 10 mg of ramipril?', 'asks'],
    ['Is my ramipril 10 mg?', 'asks'],
  ] as const) {
    const s = captureLab(t);
    await tell(s, 'I take 5 mg ramipril', first);
    const before = rows(s);
    await tell(s, text, dose('10 mg', { is }));
    assert.deepEqual(rows(s), before, text);
    assert.equal(s.facts().length, is === 'asks' ? 1 : 2, text);
    assert.deepEqual(s.cards(), []);
  }
});

test('care.reference: a single preceding name can identify a dose, two cannot', async (t) => {
  for (const only of [true, false]) {
    const s = captureLab(t);
    const thread = s.chat();
    s.answers(thread, only ? 'How much ramipril?' : 'Ramipril or cetirizine?');
    s.writer = () => [
      item({ predicate: 'medication', value: '10 mg', care: dose('10 mg', { only, name_words: '' }) }),
    ];
    await s.say(thread, '10 mg now.');
    assert.equal(rows(s).length, only ? 1 : 0);
    assert.equal(s.cards().length, only ? 0 : 1);
  }
});

test('care.ambiguous: an unnamed stop between two medicines or an amount alone needs one question', async (t) => {
  for (const [text, care] of [
    ['10 mg now', drug('', '10 mg')],
    ['I no longer take it', drug('', '', { is: 'stops' })],
  ] as const) {
    const s = captureLab(t);
    if (text.includes('longer')) await tell(s, 'Ramipril 5 mg and cetirizine 10 mg', first, other);
    const before = rows(s);
    await tell(s, text, care);
    assert.deepEqual(rows(s), before);
    assert.equal(s.cards().length, 1);
  }
});

test('care.family: the same medicine for two people and a change for one', async (t) => {
  const s = captureLab(t);
  const mother = { whose: 'Mother' };
  await tell(s, 'I take ramipril 5 mg. Mother takes ramipril 5 mg.', first, dose('5 mg', mother));
  await tell(s, 'Mother takes ramipril 10 mg now.', dose('10 mg', mother));
  assert.deepEqual(
    rows(s).map((f) => [f.subject, f.value]),
    [
      ['owner', '5 mg'],
      ['Mother', '10 mg'],
    ],
  );
  const thread = s.chat();
  s.answers(thread, 'What does Mother take now?');
  s.writer = () => [
    item({
      predicate: 'medication',
      span: 'She stopped taking ramipril.',
      value: 'ramipril',
      care: dose('', { ...mother, is: 'stops' }),
    }),
  ];
  await s.say(thread, 'She stopped taking ramipril.');
  assert.deepEqual(
    rows(s).map((f) => [f.subject, f.value]),
    [['owner', '5 mg']],
  );
  assert.deepEqual(s.cards(), []);
});

test('care.instead: a substitution has two statements and two doses in one message both stand', async (t) => {
  const s = captureLab(t);
  await tell(s, 'I take ramipril 5 mg', first);
  await tell(s, 'I take candesartan instead of ramipril', drug('candesartan'), dose('', { is: 'stops' }));
  assert.deepEqual(
    rows(s).map((f) => f.value),
    ['candesartan'],
  );
  await tell(
    s,
    'I take ramipril 5 mg in the morning and 10 mg in the evening',
    dose('5 mg', { schedule: 'in the morning' }),
    dose('10 mg', { schedule: 'in the evening' }),
  );
  assert.deepEqual(
    rows(s).map((f) => f.value),
    ['candesartan', '5 mg in the morning', '10 mg in the evening'],
  );
  assert.deepEqual(s.cards(), []);
});

test('care.undo: a stale undo cannot replace a later dose and a wrong reading cannot restore it', async (t) => {
  const s = captureLab(t);
  await tell(s, 'I take ramipril 5 mg', first);
  await tell(s, 'My ramipril is 10 mg', now);
  const id = s.notices()[0]?.id ?? assert.fail();
  s.store.tx((tx) => unsettle(tx, s.ledger, id));
  s.judge = () => [other];
  await tell(s, 'I also take cetirizine 10 mg', now);
  assert.deepEqual(
    rows(s).map((f) => f.value),
    ['5 mg'],
  );
  assert.equal(s.cards().length, 1);
  delete s.judge;
  await tell(s, 'My ramipril is 15 mg', dose('15 mg'));
  assert.throws(() => s.store.tx((tx) => unsettle(tx, s.ledger, id)), /changed|later|since/i);
  assert.deepEqual(
    rows(s).map((f) => f.value),
    ['15 mg'],
  );
});

test('care.named: the named medicine changes even when its dose matches the other one', async (t) => {
  const s = captureLab(t);
  await tell(s, 'Ramipril 5 mg and cetirizine 10 mg', first, other);
  await tell(s, 'My cetirizine is 5 mg now', drug('cetirizine', '5 mg'));
  assert.deepEqual(
    rows(s).map((f) => f.value),
    ['5 mg', '5 mg'],
  );
  assert.equal(s.cards().length, 0);
  await tell(s, 'My ramipril is not 5 mg', dose('5 mg', { is: 'denies' }));
  assert.deepEqual(
    rows(s).map((f) => f.value),
    ['5 mg', '5 mg'],
  );
  assert.equal(s.cards().length, 1);
});

test('care.repeat: a silent reading of an existing dose still asks once', async (t) => {
  const s = captureLab(t);
  await tell(s, 'I take ramipril 5 mg', first);
  const before = rows(s);
  s.judge = () => null;
  await tell(s, 'Ramipril 5 mg is right', first);
  assert.deepEqual(rows(s), before);
  assert.equal(s.cards().length, 1);
});

test('care.import: saying the same dose in person gives it its own source', async (t) => {
  const s = captureLab(t);
  s.keep({ subject: 'owner', predicate: 'medication/ramipril', value: '5 mg', source: 'prp_example' });
  await tell(s, 'I take ramipril 5 mg', first);
  assert.equal(rows(s).length, 1);
  assert.match(rows(s)[0]?.source ?? '', /^msg_/);
  assert.deepEqual(s.cards(), []);
});
