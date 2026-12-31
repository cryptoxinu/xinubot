import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { sheet } from '../../src/memory/sheet.ts';
import { unanswered } from '../../src/memory/retrieve/unsettled.ts';
import { matchOf, putTombstone } from '../../src/memory/tombstones.ts';
import { NO_LABELS } from '../support/temp-store.ts';
import { question, unsettle } from '../../src/memory/pass/apply.ts';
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
async function tell(s: CaptureLab, text: string, ...readings: JsonObject[]): Promise<string> {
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
  return (await s.say(s.chat(), text)).messageId;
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
    if (how === 'beside') {
      const { items } = await s.find('What is my ramipril dose?');
      assert.deepEqual(items.map((i) => i.value).sort(), ['10 mg ' + schedule, '5 mg in the morning'], words);
      assert.ok(
        items.every((i) => i.unsettled === undefined),
        words,
      );
    }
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
    s.judge = () => [drug(a.toLowerCase(), '', { kind })];
    await tell(s, 'I have ' + a, drug(a, '', { kind }));
    s.judge = () => [drug(b.toLowerCase(), '', { kind })];
    await tell(s, 'I also have ' + b, drug(b, '', { kind }));
    assert.deepEqual(
      rows(s).map((f) => f.value),
      [a, b],
    );
    assert.deepEqual(s.cards(), []);
    if (kind === 'allergic_to') {
      s.judge = () => [drug(a, '', { kind, is: 'stops' })];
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
    s.judge = () => [drug('Ramipril', '10 mg', { is })];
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
    s.judge = () => [drug('Ramipril', '10 mg', { only, name_words: '' })];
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

const active = (s: CaptureLab) => s.cards().filter((c) => c.state === 'open');
const values = (s: CaptureLab) => rows(s).map((f) => f.value);

for (const words of ['I take ramipril.', 'I take ramipril 10 mg.'])
  test(
    'care.import: an unconfirmed reading of a name cannot confirm the imported dose in ' + words,
    async (t) => {
      const s = captureLab(t);
      const row = s.keep({
        subject: 'owner',
        predicate: 'medication/ramipril',
        value: '5 mg daily',
        source: 'prp_example',
      });
      // The other reader either did not answer or also missed the amount.
      s.judge = () => (words.includes('10 mg') ? [drug('Ramipril')] : null);
      await tell(s, words, dose(''));
      assert.deepEqual(values(s), ['5 mg daily']);
      assert.equal(active(s).length, 1);
      assert.deepEqual(
        s.store.readTx((r) => s.ledger.saidShort(r, row.id)),
        [],
      );
      const disputed = s.store.readTx((r) => unanswered(r, [row.id]));
      assert.deepEqual(
        disputed.map((q) => q.cardId),
        [active(s)[0]?.id],
      );
    },
  );

test('audit.amount: a point cannot go missing, including in a stored dose', async (t) => {
  const s = captureLab(t);
  s.judge = () => [drug('Ramipril', '.5 mg')];
  await tell(s, 'I take ramipril .5 mg', dose('.5 mg'));
  assert.deepEqual(values(s), ['.5 mg']);
  s.judge = () => [drug('Ramipril', '5 mg')];
  await tell(s, 'I take ramipril 5 mg now', first);
  assert.deepEqual(values(s), ['5 mg']);
  await tell(s, 'I take ramipril .5 mg now', first);
  assert.equal(active(s).length, 1);
});
test('audit.words: a dose in words changes without becoming a time', async (t) => {
  const s = captureLab(t);
  s.judge = () => [drug('Ramipril', 'two tablets')];
  await tell(s, 'Ramipril two tablets', dose('two tablets'));
  s.judge = () => [drug('Ramipril', 'one tablet')];
  await tell(s, 'Ramipril one tablet', dose('one tablet'));
  assert.deepEqual(values(s), ['one tablet']);
});
for (const words of [
  'I take ramipril. Mother takes cetirizine 20 mg.',
  'Mother takes ramipril 20 mg.',
  'Mother takes ramipril, I take cetirizine 20 mg.',
  'I take ramipril and Mother takes cetirizine 20 mg.',
]) {
  test('audit.whose: ' + words, async (t) => {
    const s = captureLab(t);
    s.keep({ subject: 'owner', predicate: 'medication/ramipril', value: '5 mg' });
    s.judge = () => [drug('Ramipril', '20 mg')];
    await tell(s, words, dose('20 mg'));
    assert.deepEqual(values(s), ['5 mg']);
    assert.equal(active(s).length, 1);
    assert.equal(
      s.store.readTx((r) =>
        unanswered(
          r,
          rows(s).map((f) => f.id),
        ),
      ).length,
      1,
    );
  });
}
test('audit.only: confirming one of two as the entire intake ends the other', async (t) => {
  const s = captureLab(t);
  s.judge = () => [
    drug('Ramipril', '5 mg', { schedule: 'mornings' }),
    drug('Ramipril', '10 mg', { schedule: 'evenings' }),
  ];
  await tell(
    s,
    'Ramipril 5 mg mornings and 10 mg evenings',
    dose('5 mg', { schedule: 'mornings' }),
    dose('10 mg', { schedule: 'evenings' }),
  );
  assert.equal(rows(s).length, 2);
  s.judge = () => [drug('Ramipril', '5 mg', { schedule: 'mornings' })];
  await tell(s, 'Ramipril only 5 mg mornings now', dose('5 mg', { schedule: 'mornings' }));
  assert.deepEqual(values(s), ['5 mg mornings']);
});
for (const is of ['stops', 'pauses'])
  test('round2.4: a bounded pause is visible and expires even when read as ' + is, async (t) => {
    const s = captureLab(t);
    s.clock.set(Date.parse('2027-01-13T12:00Z') - s.clock.now());
    const row = s.keep({ subject: 'owner', predicate: 'medication/ramipril', value: '5 mg daily' });
    const schedule = is === 'pauses' ? 'until Friday' : '';
    s.judge = () => [drug('Ramipril', '', { is, schedule })];
    await tell(s, 'Pause ramipril until Friday', dose('', { is, schedule }));
    const recall = async () =>
      (await s.find('What is my ramipril dose?')).items.find((i) => i.ref === row.id)?.value;
    assert.match((await recall()) ?? '', /paused until 2027-01-15/i);
    const shown = () =>
      s.store.readTx((r) =>
        sheet(r, { stems: s.retriever.stems, clock: s.clock }, { space: 'work', bot: null }),
      );
    assert.match(JSON.stringify(shown()), /paused until 2027-01-15/i);
    assert.equal(active(s).length, 0);
    assert.deepEqual(values(s), ['5 mg daily']);
    s.clock.set(Date.parse('2027-01-15T00:00Z') - s.clock.now());
    assert.equal(await recall(), '5 mg daily');
    assert.doesNotMatch(JSON.stringify(shown()), /paused until/i);
  });
test('care.pause: ask once for the missing end', async (t) => {
  const s = captureLab(t);
  s.keep({ subject: 'owner', predicate: 'medication/ramipril', value: '5 mg' });
  s.judge = () => [drug('Ramipril', '', { is: 'pauses' })];
  await tell(s, 'Pause ramipril', dose('', { is: 'pauses' }));
  assert.equal(active(s).length, 1);
  assert.match(JSON.stringify(active(s)), /pause as ending/);
});
async function pauseUntil(s: CaptureLab, day: string) {
  const pause = { is: 'pauses', schedule: 'until ' + day };
  s.judge = () => [drug('Ramipril', '', pause)];
  await tell(s, 'Pause ramipril until ' + day, dose('', pause));
}

async function paused(s: CaptureLab) {
  s.clock.set(Date.parse('2027-01-12T12:00Z') - s.clock.now());
  const { id } = s.keep({
    subject: 'owner',
    predicate: 'medication/ramipril',
    value: '5 mg daily',
    knownTo: ['one'],
  });
  await pauseUntil(s, 'Friday');
  s.clock.set(Date.parse('2027-01-13T12:00Z') - s.clock.now());
  const recall = async () =>
    (await s.find('What is my ramipril dose?')).items.find((i) => i.ref === id)?.value;
  assert.equal(await recall(), 'Paused until 2027-01-15 — 5 mg daily');
  return recall;
}

for (const [words, amount, schedule, name] of [
  ["I'm taking ramipril again", '', '', 'ramipril'],
  ['I take ramipril 5 mg daily', '5 mg', 'daily', 'ramipril'],
  ['5 mg daily as before', '5 mg', 'daily', ''],
] as const)
  test('pause.resume: ' + words, async (t) => {
    const s = captureLab(t);
    const recall = await paused(s);
    s.judge = () => [drug('Ramipril', amount, { schedule, name_words: name })];
    const message = await tell(s, words, dose(amount, { schedule, name_words: name }));
    assert.equal(await recall(), '5 mg daily');
    assert.equal(active(s).length, 0);
    s.store.tx((tx) =>
      putTombstone(tx, {
        id: s.newId('tmb'),
        kind: 'message',
        reason: '',
        mode: 'suppress',
        at: s.clock.now(),
        match: matchOf(tx, [message]),
      }),
    );
    assert.equal(await recall(), 'Paused until 2027-01-15 — 5 mg daily');
  });

test('pause.change: the latest end wins even when it comes sooner', async (t) => {
  const s = captureLab(t);
  const recall = await paused(s);
  await pauseUntil(s, 'Sunday');
  assert.equal(await recall(), 'Paused until 2027-01-17 — 5 mg daily');
  await pauseUntil(s, 'Thursday');
  assert.equal(await recall(), 'Paused until 2027-01-14 — 5 mg daily');
  s.clock.set(Date.parse('2027-01-14T12:00Z') - s.clock.now());
  assert.equal(await recall(), '5 mg daily');
  assert.equal(active(s).length, 0);
});

test('pause.mention: a question, a name or a possible return leaves the pause in force', async (t) => {
  const s = captureLab(t);
  const recall = await paused(s);
  for (const [words, is] of [
    ['Am I taking ramipril?', 'asks'],
    ['Ramipril', 'now'],
    ['I might take ramipril again', 'maybe'],
  ] as const) {
    s.judge = () => [drug('Ramipril', '', { is })];
    await tell(s, words, dose('', { is }));
    assert.equal(await recall(), 'Paused until 2027-01-15 — 5 mg daily', words);
  }
});

test('pause.replace: the new dose has no pause', async (t) => {
  const s = captureLab(t);
  await paused(s);
  s.judge = () => [drug('Ramipril', '10 mg', { schedule: 'daily' })];
  await tell(s, 'I take ramipril 10 mg daily now', dose('10 mg', { schedule: 'daily' }));
  const [current] = rows(s);
  assert.deepEqual(values(s), ['10 mg daily']);
  const { items } = await s.find('What is my ramipril dose?');
  assert.equal(items.find((i) => i.ref === current?.id)?.value, '10 mg daily');
});

test('audit.source: no borrowing from a private row', async (t) => {
  const s = captureLab(t);
  s.keep({
    subject: 'owner',
    predicate: 'medication/ramipril',
    value: '5 mg daily',
    knownBy: 'owner',
    knownTo: ['two'],
  });
  s.judge = () => [drug('Ramipril', '10 mg')];
  await tell(s, 'My ramipril is 10 mg now', now);
  assert.deepEqual(values(s), ['10 mg']);
  assert.deepEqual(rows(s)[0]?.knownTo, ['one']);
  assert.doesNotMatch(JSON.stringify(active(s)), /daily/);
});
for (const amount of ['5 mg', '10 mg'])
  test('audit.source: ' + amount + ' without the imported schedule leaves both sides in doubt', async (t) => {
    const s = captureLab(t);
    const before = s.keep({
      subject: 'owner',
      predicate: 'medication/ramipril',
      value: '5 mg daily',
      source: 'prp_example',
    }).id;
    s.judge = () => [drug('Ramipril', amount)];
    await tell(s, 'My ramipril is ' + amount + ' now', dose(amount));
    assert.deepEqual(values(s), ['5 mg daily']);
    assert.equal(active(s).length, 1);
    const [one, ...others] = s.store.readTx((r) => unanswered(r, [before]));
    assert.deepEqual(others, []);
    assert.equal(one?.cardId, active(s)[0]?.id);
    assert.equal(one?.news?.value, 'My ramipril is ' + amount + ' now');
    assert.deepEqual(one?.news?.knownTo, ['one']);
    assert.doesNotMatch(JSON.stringify(active(s)), /daily/);
    await s.tap(
      one?.cardId ?? assert.fail(),
      (active(s)[0]?.body['options'] as string[])[0] ?? assert.fail(),
    );
    assert.deepEqual(values(s), [amount]);
    assert.deepEqual(rows(s)[0]?.knownTo, ['one']);
    assert.match(rows(s)[0]?.source ?? '', /^msg_/);
  });
async function disputed(s: CaptureLab, n: number) {
  const names = ['ramipril', 'cetirizine', 'metformin', 'aspirin', 'candesartan'].slice(0, n);
  const ids = names.map(
    (name) => s.keep({ subject: 'owner', predicate: 'medication/' + name, value: '5 mg' }).id,
  );
  s.judge = () => names.map((name) => drug(name, '10 mg', { is: 'maybe' }));
  await tell(s, names.map((name) => name + ' 10 mg').join('. '), ...names.map((name) => drug(name, '10 mg')));
  assert.equal(active(s).length, 1);
  return ids;
}
test('audit.two: one decision leaves the other in doubt', async (t) => {
  const s = captureLab(t);
  const ids = await disputed(s, 2);
  const card = active(s)[0] ?? assert.fail();
  const options = card.body['options'] as string[];
  await s.tap(card.id, options.find((o) => /ramipril/i.test(o)) ?? assert.fail());
  assert.equal(active(s).length, 1);
  assert.equal(s.store.readTx((r) => unanswered(r, ids.slice(1))).length, 1);
  const next = active(s)[0] ?? assert.fail();
  await s.tap(
    next.id,
    (next.body['options'] as string[]).find((o) => /cetirizine/i.test(o)) ?? assert.fail(),
  );
  assert.deepEqual(values(s), ['10 mg', '10 mg']);
});
test('audit.refs: all five rows are disputed even with four buttons', async (t) => {
  const s = captureLab(t);
  const ids = await disputed(s, 5);
  for (const id of ids)
    assert.equal(
      s.store.readTx((r) => unanswered(r, [id])[0]?.rows.length),
      5,
    );
});
test('audit.forget: a card cannot offer an amount that went away', async (t) => {
  const s = captureLab(t);
  const [id] = await disputed(s, 2);
  assert.ok(id);
  s.store.tx((tx) =>
    putTombstone(tx, {
      id: s.newId('tmb'),
      kind: 'fact',
      reason: '',
      mode: 'suppress',
      at: s.clock.now(),
      match: matchOf(tx, [id]),
    }),
  );
  assert.doesNotMatch(JSON.stringify(active(s)), /ramipril/i);
});
for (const op of ['amend', 'over'] as const)
  test('audit.legacy: answer a waiting ' + op + ' card', async (t) => {
    const s = captureLab(t);
    const threadId = s.chat();
    const old = { subject: 'owner', predicate: 'medication/ramipril', value: '5 mg' };
    const { id } = s.keep(old);
    const { messageId } = s.sent(threadId, '10 mg');
    const fact = s.fact({ ...old, value: '10 mg', source: messageId });
    const beside = s.keep({
      subject: 'owner',
      predicate: 'said_of_test',
      value: '10 mg',
      source: messageId,
    }).id;
    const p =
      op === 'amend'
        ? { do: op, options: { Yes: id }, fact, beside, messageId }
        : { do: op, options: { Yes: [id] }, messageId };
    const card = s.store.tx((tx) =>
      question(tx, s.ledger, { threadId, labels: NO_LABELS }, 'Is that right?', ['Yes', 'No'], p),
    );
    await s.tap(card, 'Yes');
    assert.deepEqual(values(s), op === 'amend' ? ['10 mg'] : []);
  });

for (const amount of ['.5 mg', 'two tablets'])
  test('audit.time: a new time preserves ' + amount, async (t) => {
    const s = captureLab(t);
    s.keep({
      subject: 'owner',
      predicate: 'medication/ramipril',
      value: amount + ' daily',
      knownTo: ['one'],
    });
    s.judge = () => [drug('Ramipril', '', { schedule: 'at night' })];
    await tell(s, 'Ramipril at night now', dose('', { schedule: 'at night' }));
    assert.deepEqual(values(s), [amount + ' at night']);
  });
test('audit.later: naming one medicine in chat leaves another on the card', async (t) => {
  const s = captureLab(t);
  const ids = await disputed(s, 2);
  s.judge = () => [drug('Ramipril', '10 mg')];
  await tell(s, 'My ramipril is 10 mg now', now);
  assert.equal(active(s).length, 1);
  assert.match(JSON.stringify(active(s)), /Cetirizine/i);
  assert.doesNotMatch(JSON.stringify(active(s)), /Ramipril/i);
  assert.equal(s.store.readTx((r) => unanswered(r, ids.slice(1))).length, 1);
});
test('audit.separate: the second dose is not a continuation across a sentence boundary', async (t) => {
  const s = captureLab(t);
  s.keep({ subject: 'owner', predicate: 'medication/ramipril', value: '5 mg' });
  s.judge = () => [drug('Ramipril', '20 mg')];
  await tell(s, 'I take ramipril. 20 mg for another medicine.', dose('20 mg'));
  assert.deepEqual(values(s), ['5 mg']);
  assert.equal(active(s).length, 1);
});
test('audit.conflict: a second incompatible reading for the same dose keeps the old row', async (t) => {
  const s = captureLab(t);
  s.keep({ subject: 'owner', predicate: 'medication/ramipril', value: '5 mg' });
  s.judge = () => [drug('Ramipril', '10 mg'), drug('Ramipril', '20 mg')];
  await tell(s, 'I now take ramipril 10 mg', now);
  assert.deepEqual(values(s), ['5 mg']);
  assert.equal(active(s).length, 1);
});

test('round2.2: a second amount inherits the person as well as the name', async (t) => {
  for (const whose of ['owner', 'Mother']) {
    const s = captureLab(t);
    s.keep({ subject: 'owner', predicate: 'medication/ramipril', value: '2 mg' });
    s.judge = () => [drug('Ramipril', '10 mg', { whose, schedule: 'evenings' })];
    await tell(
      s,
      'Mother takes ramipril 5 mg mornings and 10 mg evenings.',
      dose('10 mg', { whose, schedule: 'evenings' }),
    );
    assert.deepEqual(
      rows(s)
        .filter((f) => f.subject === 'owner')
        .map((f) => f.value),
      ['2 mg'],
    );
    if (whose === 'Mother') {
      assert.equal(rows(s).find((f) => f.subject === 'Mother')?.value, '10 mg evenings');
      assert.equal(active(s).length, 0);
    } else assert.equal(active(s).length, 1);
  }
});

test('round2.7: choosing between replacement and addition leaves the other medicine open', async (t) => {
  const s = captureLab(t);
  s.keep({ subject: 'owner', predicate: 'medication/ramipril', value: '5 mg' });
  const y = s.keep({ subject: 'owner', predicate: 'medication/cetirizine', value: '5 mg' });
  s.judge = () => [
    drug('Ramipril', '10 mg', { how: 'unclear' }),
    drug('Cetirizine', '10 mg', { is: 'maybe' }),
  ];
  await tell(s, 'Ramipril 10 mg. Cetirizine 10 mg.', dose('10 mg', { how: 'unclear' }), other);
  const card = active(s)[0] ?? assert.fail();
  const options = card.body['options'] as string[];
  assert.equal(options.filter((o) => /ramipril/i.test(o)).length, 2);
  await s.tap(card.id, options.find((o) => /ramipril/i.test(o) && !/as well/i.test(o)) ?? assert.fail());
  assert.equal(active(s).length, 1);
  assert.match(JSON.stringify(active(s)), /cetirizine/i);
  assert.doesNotMatch(JSON.stringify(active(s)), /ramipril/i);
  assert.equal(s.store.readTx((r) => unanswered(r, [y.id])).length, 1);
});

test('round2.9: settling the next item after forgetting never offers the forgotten one again', async (t) => {
  const s = captureLab(t);
  const [id, , third] = await disputed(s, 3);
  assert.ok(id && third);
  s.store.tx((tx) =>
    putTombstone(tx, {
      id: s.newId('tmb'),
      kind: 'fact',
      reason: '',
      mode: 'suppress',
      at: s.clock.now(),
      match: matchOf(tx, [id]),
    }),
  );
  s.judge = () => [drug('Cetirizine', '10 mg')];
  await tell(s, 'My cetirizine is 10 mg now', other);
  assert.doesNotMatch(JSON.stringify(active(s)), /ramipril/i);
  const card = active(s)[0] ?? assert.fail();
  assert.deepEqual(
    s.store.readTx((r) => unanswered(r, [third])[0]?.rows.map((f) => f.id)),
    [third],
  );
  await s.tap(card.id, (card.body['options'] as string[]).find((o) => /metformin/i.test(o)) ?? assert.fail());
  assert.equal(active(s).length, 0);
});

test('round2.17: an amount shared by two times needs the owner to choose which stays', async (t) => {
  const s = captureLab(t);
  s.judge = () => ['mornings', 'evenings'].map((schedule) => drug('Ramipril', '5 mg', { schedule }));
  await tell(
    s,
    'Ramipril 5 mg mornings and 5 mg evenings',
    dose('5 mg', { schedule: 'mornings' }),
    dose('5 mg', { schedule: 'evenings' }),
  );
  const before = rows(s);
  assert.equal(before.length, 2);
  s.judge = () => [drug('Ramipril', '5 mg', { name_words: '' })];
  await tell(s, 'Only 5 mg now', dose('5 mg', { name_words: '' }));
  assert.deepEqual(rows(s), before);
  assert.equal(active(s).length, 1);
  assert.equal(
    s.store.readTx(
      (r) =>
        unanswered(
          r,
          before.map((f) => f.id),
        )[0]?.rows.length,
    ),
    2,
  );
  const card = active(s)[0] ?? assert.fail();
  await s.tap(card.id, (card.body['options'] as string[]).find((o) => /evenings/.test(o)) ?? assert.fail());
  assert.deepEqual(values(s), ['5 mg evenings']);
  assert.equal(active(s).length, 0);
});

for (const name of ['ramipril', ''])
  test(
    'round2.18: complete owner replacement of the only import with name ' + (name || 'omitted'),
    async (t) => {
      const s = captureLab(t);
      s.keep({
        subject: 'owner',
        predicate: 'medication/ramipril',
        value: '5 mg daily',
        source: 'prp_example',
      });
      s.judge = () => [drug(name, '10 mg', { name_words: '', schedule: 'every morning' })];
      await tell(
        s,
        'Replace that with 10 mg every morning',
        drug(name, '10 mg', { name_words: '', schedule: 'every morning' }),
      );
      assert.deepEqual(values(s), ['10 mg every morning']);
      assert.match(rows(s)[0]?.source ?? '', /^msg_/);
      assert.equal(active(s).length, 0);
    },
  );
for (const amount of ['1/2 tablet', '½ tablet', '1 1/2 tablets', 'half a tablet'])
  test('round2.19: a time change preserves ' + amount, async (t) => {
    const s = captureLab(t);
    s.keep({
      subject: 'owner',
      predicate: 'medication/ramipril',
      value: amount + ' daily',
      knownTo: ['one'],
    });
    s.judge = () => [drug('Ramipril', '', { schedule: 'at night' })];
    await tell(s, 'Ramipril at night now', dose('', { schedule: 'at night' }));
    assert.deepEqual(values(s), [amount + ' at night']);
  });
test('round2.19: a denominator is never a dose', async (t) => {
  const s = captureLab(t);
  const old = s.keep({ subject: 'owner', predicate: 'medication/ramipril', value: 'one tablet' });
  s.judge = () => [drug('Ramipril', '2 tablet')];
  await tell(s, 'Ramipril 1/2 tablet', dose('2 tablet'));
  assert.deepEqual(values(s), ['one tablet']);
  assert.equal(s.store.readTx((r) => unanswered(r, [old.id])).length, 1);
});
test('round2.19: a range cannot silently shrink to its final number', async (t) => {
  const s = captureLab(t);
  const old = s.keep({ subject: 'owner', predicate: 'medication/ramipril', value: '2–3 tablets daily' });
  s.judge = () => [drug('Ramipril', '', { schedule: 'at night' })];
  await tell(s, 'Ramipril at night now', dose('', { schedule: 'at night' }));
  assert.deepEqual(values(s), ['2–3 tablets daily']);
  assert.equal(s.store.readTx((r) => unanswered(r, [old.id])).length, 1);
});
