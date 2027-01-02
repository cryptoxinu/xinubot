import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { shownKey } from '../../src/memory/predicates.ts';
import { type CaptureLab, captureLab, isOver, item, row } from '../support/capture-lab.ts';
import { NO_LABELS } from '../support/temp-store.ts';

/** What is in force, as its key and value read. */
const values = (s: CaptureLab): string[] => s.facts('valid_to IS NULL').map((f) => f.value);
const last = (s: CaptureLab) => s.facts('valid_to IS NULL').at(-1);
const says =
  (...items: JsonObject[]) =>
  (): JsonObject[] =>
    items;
const med = (value: string, more: JsonObject = {}): JsonObject =>
  item({ predicate: 'medication', value, sensitive: true, ...more });

/** Two things said one after the other. `second` gets the row of the first. Gives the values in force and the cards. */
async function two(
  t: TestContext,
  first: [string, JsonObject],
  second: [string, (id: string) => JsonObject],
  isSettled = false,
): Promise<{ s: CaptureLab; values: string[]; cards: number }> {
  const s = captureLab(t);
  const chat = s.chat();
  s.writer = says(first[1]);
  await s.say(chat, first[0]);
  const id = s.facts()[0]?.id ?? '';
  s.writer = says(second[1](id));
  if (isSettled) s.settles = (_, words) => isOver(words);
  await s.say(chat, second[0]);
  return { s, values: values(s), cards: s.cards().length };
}

test('beside.also: a second medicine, debt, account or decision stands beside the first, however it is read', async (t) => {
  type Case = [string, string, JsonObject, string, JsonObject[]];
  const cases: Case[] = [
    [
      'medicine',
      'I take ramipril, 5 mg',
      med('5 mg', { predicate: 'medication/ramipril' }),
      'I also take metformin, 500 mg',
      [
        med('500 mg', { predicate: 'medication/metformin' }),
        med('500 mg'),
        med('500 mg', { span: 'I also take metformin, 500 mg' }),
        med('metformin, 500 mg'),
        med('500 mg', { subject: 'metformin', predicate: 'dose' }),
      ],
    ],
    [
      'debt',
      'I owe Idris €300',
      med('€300', { predicate: 'debt/idris' }),
      'I also owe Mika €200',
      [med('€200', { predicate: 'debt/mika' }), med('€200', { predicate: 'debt' })],
    ],
    [
      'savings',
      'I have €5000 in savings at Numbat Bank',
      med('€5000', { predicate: 'savings/numbat bank' }),
      'I have another savings account at Fennel Bank with €2000',
      [med('€2000', { predicate: 'savings/fennel bank' }), med('€2000', { predicate: 'savings' })],
    ],
    [
      'decision',
      'We decided on 5000 euros for the booth',
      item({ kind: 'decision', predicate: 'decision/booth', value: '5000 euros' }),
      'We decided on 800 euros for the van too',
      [
        item({ kind: 'decision', predicate: 'decision/van', value: '800 euros' }),
        item({ kind: 'decision', predicate: 'decision', value: '800 euros' }),
      ],
    ],
    [
      'twice a day',
      'I take ramipril, 5 mg in the morning',
      med('5 mg in the morning', { predicate: 'medication/ramipril' }),
      '10 mg in the evening too',
      [med('10 mg in the evening', { predicate: 'medication/ramipril' }), med('10 mg in the evening')],
    ],
  ];
  for (const [name, first, one, second, readings] of cases)
    for (const reading of readings)
      // Also when the reading names the first row as the one that this replaces.
      for (const wrong of [false, true]) {
        const r = await two(
          t,
          [first, one],
          [second, (id) => ({ ...reading, ...(wrong ? { updates: id } : {}) })],
        );
        const about = `${name} ${JSON.stringify(reading)}`;
        assert.equal(r.values.length, 2, `${about}: ${r.values.join(' | ')}`);
        assert.ok(r.values[0]?.includes(one['value'] as string), about);
        assert.ok(r.values[1]?.includes(/[\d€]+/.exec(reading['value'] as string)?.[0] ?? '-'), about);
        // Of a medicine the owner is asked where the reading names another one, or none.
        assert.ok(r.cards <= (/medicine|twice/.test(name) ? 1 : 0), `${about}: ${r.cards}`);
      }
});

test('beside.languages: in no language does a wrong reading replace a medicine: both stay, and the owner is asked', async (t) => {
  for (const text of [
    'Ich nehme auch Metformin, 500 mg',
    'También tomo metformina, 500 mg',
    'Je prends aussi de la metformine, 500 mg',
    'Prendo anche metformina, 500 mg',
    'Ik neem ook metformine, 500 mg',
    'Biorę też metforminę, 500 mg',
    'Также принимаю метформин, 500 mg',
    '我也吃二甲双胍, 500 mg',
  ]) {
    const r = await two(
      t,
      ['Ramipril, 5 mg', med('5 mg', { predicate: 'medication/ramipril' })],
      [text, (updates) => med('500 mg', { updates })],
    );
    assert.deepEqual([r.values.length, r.cards], [2, 1], `${text}: ${r.values.join(' | ')}`);
    // Without a name in the reading, the owner's words say what it is the amount of.
    assert.equal(r.values[1], text);
  }
});

test('beside.one_message: two of a kind in one message are two rows, and one that changed is one', async (t) => {
  const s = captureLab(t);
  const chat = s.chat();
  s.writer = says(med('5 mg ramipril in the morning'), med('10 mg ramipril in the evening'));
  await s.say(chat, 'I take 5 mg ramipril in the morning and 10 mg ramipril in the evening');
  assert.deepEqual(values(s), ['5 mg in the morning', '10 mg in the evening']);
  // Said again, nothing is new.
  const repeat = med('10 mg ramipril in the evening');
  s.writer = says({ ...repeat, care: { ...(repeat['care'] as JsonObject), how: 'beside' } });
  await s.say(chat, 'As I said, 10 mg ramipril in the evening');
  assert.deepEqual([values(s).length, s.cards().length], [2, 0]);
  s.writer = says(med('5 mg Quokkaril'), med('10 mg Quokkaril'));
  await s.say(chat, 'I had 5 mg Quokkaril, it is 10 mg Quokkaril now');
  assert.deepEqual(values(s).slice(2), ['5 mg', '10 mg']);
  const { items } = await s.find('How much Quokkaril do I take?');
  // Automatic recall includes the other medicine too. Each dose must still belong to the right one.
  assert.deepEqual(items.map((i) => `${shownKey(i.predicate ?? '')}: ${i.value}`).sort(), [
    'medication/quokkaril: 10 mg',
    'medication/quokkaril: 5 mg',
    'medication/ramipril: 10 mg in the evening',
    'medication/ramipril: 5 mg in the morning',
  ]);
});

test('beside.named: an amount stands beside the medicine until the owner says that it is a new dose of it', async (t) => {
  const first: [string, JsonObject] = [
    'I take ramipril, 5 mg',
    med('5 mg', { predicate: 'medication/ramipril' }),
  ];
  for (const [text, reading, expected, cards] of [
    ['My ramipril is 10 mg now', med('10 mg'), '10 mg', 1],
    ['I take ramipril, 10 mg', med('10 mg'), '10 mg', 1],
    ['It was raised to 10 mg', med('10 mg'), '10 mg', 1],
    ['The dose is 10 mg now', med('10 mg'), '10 mg', 1],
    // The reading names the wrong medicine: the owner says so.
    ['I take ramipril and metformin, 500 mg', med('500 mg'), '500 mg', 1],
    ['I now take metformin, 500 mg', med('500 mg'), '500 mg', 1],
  ] as const) {
    const r = await two(t, first, [text, (updates) => ({ ...reading, updates })]);
    const about = `${text}: ${r.values.join(' | ')}`;
    assert.deepEqual([r.values.length, r.values[0], r.cards], [2, '5 mg', cards], about);
    assert.ok(r.values[1]?.includes(expected), about);
  }
});

test('beside.asked: in doubt both stay and one card asks, for medicine and allergy only', async (t) => {
  const { s } = await two(
    t,
    ['I take ramipril, 5 mg', med('5 mg', { predicate: 'medication/ramipril' })],
    ['With breakfast I take 10 mg', () => med('10 mg')],
  );
  assert.equal(values(s).length, 2);
  const [card, ...more] = s.cards();
  assert.equal(more.length, 0);
  assert.deepEqual(card?.body['options'], ['Ramipril: 5 mg → 10 mg', 'No, change nothing']);
  await s.tap(card?.id ?? '', 'Ramipril: 5 mg → 10 mg');
  assert.deepEqual(
    s.facts('valid_to IS NULL').map((f) => [f.predicate, f.value]),
    [['medication/ramipril', '10 mg']],
  );
  assert.ok(s.facts('valid_to IS NOT NULL').some((f) => f.supersededBy === last(s)?.id));

  const nuts: [string, JsonObject] = ['I am allergic to nuts', med('nuts', { predicate: 'allergic_to' })];
  const eggs = (updates: string): JsonObject => med('eggs', { predicate: 'allergic_to', updates });
  const plain = await two(t, nuts, ['I am allergic to eggs', eggs]);
  assert.deepEqual([plain.values, plain.cards], [['nuts', 'eggs'], 0]);
  const { items } = await plain.s.find('What am I allergic to?');
  assert.deepEqual(items.map((i) => i.value).sort(), ['eggs', 'nuts']);
  assert.ok(items.every((i) => i.unsettled === undefined));

  const debts = await two(
    t,
    ['I owe €300', med('€300', { predicate: 'debt' })],
    ['I owe €250', () => med('€250', { predicate: 'debt' })],
  );
  assert.deepEqual([debts.values.length, debts.cards], [2, 0]);
  const decisions = await two(
    t,
    ['We decided on 5000 euros', item({ kind: 'decision', predicate: 'decision', value: '5000 euros' })],
    ['We decided on 800 euros', () => item({ kind: 'decision', predicate: 'decision', value: '800 euros' })],
  );
  assert.deepEqual([decisions.values.length, decisions.cards], [2, 0]);
  const ill = (value: string, more: JsonObject = {}): JsonObject =>
    med(value, { predicate: 'condition', ...more });
  const conditions = await two(
    t,
    ["I'm deaf in my left ear", ill('deaf in my left ear')],
    ['I get migraines', (updates) => ill('migraines', { updates })],
  );
  assert.deepEqual([conditions.values.length, conditions.cards], [2, 0]);
});

test('beside.instead: one thing in the place of another ends the old one once the owner says so, under a key of its own', async (t) => {
  const s = captureLab(t);
  const chat = s.chat();
  s.writer = says(med('5 mg', { predicate: 'medication/ramipril' }));
  await s.say(chat, 'I take ramipril, 5 mg');
  const text = 'I take metformin 500 mg instead of ramipril';
  s.writer = says(
    med('500 mg', { predicate: 'medication/metformin', span: text }),
    med('', { predicate: 'medication/ramipril', stance: 'denied', span: text }),
  );
  s.judge = () => [
    {
      kind: 'medication',
      whose: 'owner',
      name: 'Ramipril',
      name_words: 'ramipril',
      amount: '',
      schedule: '',
      is: 'stops',
      how: 'all',
      only: false,
    },
    {
      kind: 'medication',
      whose: 'owner',
      name: 'Metformin',
      name_words: 'metformin',
      amount: '500 mg',
      schedule: '',
      is: 'now',
      how: 'all',
      only: false,
    },
  ];
  await s.say(chat, text);
  assert.deepEqual([values(s).filter((v) => v !== '(none)'), s.cards()], [['500 mg'], []]);
  const [old, now] = s.facts();
  assert.ok(now && old);
  assert.equal(old.validTo === null, false);
  assert.equal(now.validTo, null);
  // A round that still says the old thing cannot bring it back.
  s.chunk({
    kind: 'round',
    text: 'So you take ramipril, 5 mg. Yes.',
    path: s.newId('msg'),
    scope: 'thread:thr_9',
  });
  assert.equal(s.store.readTx((r) => s.ledger.current(r, old.id))?.value, '(none)');
  const { items } = await s.find('How much ramipril do I take?', { purpose: 'tool' });
  assert.ok(!items.some((i) => i.value.includes('ramipril')), JSON.stringify(items));
});

test('beside.changed: what took the place of a thing keeps its place when the first thing is said again', async (t) => {
  const s = captureLab(t);
  const chat = s.chat();
  for (const [text, value, old] of [
    ['I like tea', 'tea', null],
    ['I like coffee instead of tea', 'coffee', 'tea'],
    ['I like tea', 'tea', null],
    ['I like tea', 'tea', null],
  ] as const) {
    s.writer = says(item({ predicate: 'likes', value, updates: old === null ? null : row(old) }));
    await s.say(chat, text);
  }
  assert.deepEqual(values(s), ['coffee', 'tea']);
});

test('beside.one_place: the dentist does not take the place of the therapist, nor Mika that of Idris', async (t) => {
  const doctor = (kind: string, value: string, more: JsonObject = {}): JsonObject =>
    med(value, { predicate: `doctor/${kind}`, ...more });
  const doctors = await two(
    t,
    ['My therapist is Dr Moss', doctor('therapist', 'Dr Moss')],
    ['My dentist is Dr Orr', (updates) => doctor('dentist', 'Dr Orr', { updates })],
  );
  assert.deepEqual(doctors.values, ['Dr Moss', 'Dr Orr']);
  const nuts = (subject: string, more: JsonObject = {}): JsonObject =>
    med('nuts', { subject, predicate: 'allergic_to', ...more });
  for (const text of ['Mika is allergic to nuts too', 'Mika is allergic to nuts']) {
    const people = await two(
      t,
      ['Idris is allergic to nuts', nuts('Idris')],
      [text, (updates) => nuts('Mika', { updates })],
    );
    assert.deepEqual(
      people.s.facts('valid_to IS NULL').map((f) => [f.subject, f.value]),
      [
        ['Idris', 'nuts'],
        ['Mika', 'nuts'],
      ],
    );
  }
  const work = (value: string): JsonObject => item({ predicate: 'employer', value });
  const jobs = await two(
    t,
    ['I work at Numbat', work('Numbat')],
    ['I also work at Fennel', (updates) => ({ ...work('Fennel'), updates })],
  );
  assert.deepEqual(jobs.values, ['Numbat', 'Fennel']);
  const moved = await two(
    t,
    ['I work at Numbat', work('Numbat')],
    ['I work at Fennel now', (updates) => ({ ...work('Fennel'), updates })],
    true,
  );
  assert.deepEqual(moved.values, ['Fennel']);
});

// -- Who knows it

test('between_us: what is only for one bot stays there when it is said again, gets sure or changes', async (t) => {
  const bonus = (value: string, more: JsonObject = {}): JsonObject =>
    item({ predicate: 'bonus', value, ...more });
  for (const [first, then, value] of [
    [bonus('a new roof', { who: 'only_you' }), bonus('a new roof'), 'a new roof'],
    [bonus('a new roof', { who: 'only_you', stance: 'guessed' }), bonus('a new roof'), 'a new roof'],
    [bonus('a new roof', { who: 'only_you' }), bonus('a garden', { updates: row('a new roof') }), 'a garden'],
    [
      bonus('a new roof', { who: 'only_you' }),
      bonus('a new roof', { reason: 'the old one leaks' }),
      'a new roof',
    ],
  ] as const) {
    const s = captureLab(t);
    s.settles = (_, words) => isOver(words);
    s.writer = says(first);
    await s.say(s.chat({ bot: 'one' }), 'Just between us: my bonus goes into a new roof');
    s.writer = says(then);
    for (const bot of ['one', 'two']) {
      await s.say(s.chat({ bot }), `My bonus goes into ${value}, as the old one leaks`);
      const [row, ...more] = s.facts('valid_to IS NULL');
      assert.deepEqual([row?.value, row?.knownTo, row?.knownBy, more.length], [value, ['one'], 'owner', 0]);
    }
    // Only words of the owner about who shall know it change that.
    s.writer = says({ ...then, who: 'everyone', updates: last(s)?.id ?? '' });
    await s.say(s.chat({ bot: 'one' }), `Tell everyone that my bonus goes into ${value}`);
    assert.equal(last(s)?.knownTo, null);
  }
});

test('between_us: neither an older value of it nor one that was is known to more bots', async (t) => {
  const s = captureLab(t);
  const [one, two] = [s.chat({ bot: 'one' }), s.chat({ bot: 'two' })];
  const bonus = (value: string, more: JsonObject = {}): JsonObject =>
    item({ predicate: 'bonus', value, ...more });
  const late = s.sent(two, 'My bonus goes into a boat');
  s.writer = says(bonus('a new roof', { who: 'only_you' }));
  await s.say(one, 'Just between us: my bonus goes into a new roof');
  s.writer = says(bonus('a boat'));
  await s.capture.run(late.runId);
  s.writer = says(bonus('a car', { stance: 'past' }));
  await s.say(two, 'My bonus went into a car once');
  assert.deepEqual(
    s.facts().map((f) => [f.value, f.knownTo, f.validTo === null]),
    [
      ['a new roof', ['one'], true],
      ['a boat', ['one'], false],
      ['a car', ['one'], false],
    ],
  );
});

// -- Times

test('times.clause: a time holds for its own clause, also when nothing else was found', async (t) => {
  const s = captureLab(t);
  const chat = s.chat();
  const work = (value: string, more: JsonObject = {}): JsonObject =>
    item({ predicate: 'employer', value, ...more });
  const said = 'I was at Numbat until May 2026, now I work at Fennel';
  s.writer = says(work('Fennel', { span: said }));
  await s.say(chat, said);
  assert.deepEqual(values(s), ['Fennel']);
  for (const [text, value] of [
    ['I left Numbat in May 2020 and I work at Brolga', 'Brolga'],
    ['Until May 2026 I was at Numbat; I work at Dingo', 'Dingo'],
    ['I work at Emu, before that I was at Numbat until May 2026', 'Emu'],
  ] as const) {
    s.writer = says(work(value));
    await s.say(chat, text);
    const row = last(s);
    assert.deepEqual([row?.value, row?.validTo], [value, null], text);
    assert.ok((row?.validFrom ?? 0) > s.clock.now() - 60_000, `${text}: it holds from today`);
  }
  // A clause that says only the time belongs to the one beside it.
  s.writer = says(work('Fennel', { stance: 'past' }));
  await s.say(chat, 'I was at Fennel, until May 2026');
  const past = s.facts("value = 'Fennel' AND valid_to IS NOT NULL").at(-1);
  assert.equal(new Date((past?.validTo ?? 0) + 43_200_000).toISOString().slice(0, 7), '2026-05');
});

test('beside.same: a dose that the owner had only said yes to, and now says themselves, is theirs, and nothing is asked', async (t) => {
  const s = captureLab(t);
  s.store.tx((tx) =>
    s.ledger.write(tx, {
      ...{
        kind: 'fact',
        scope: 'space:work',
        space: 'work',
        subject: 'Sam',
        predicate: 'medication/ramipril',
      },
      ...{ value: '5 mg', sensitive: true, unsure: false, knownTo: null, knownBy: 'rule' },
      ...{ validFrom: s.clock.now(), origin: 'owner', labels: NO_LABELS, source: 'prp_1' },
    }),
  );
  s.writer = says(med('5 mg', { subject: 'Sam', predicate: 'medication/ramipril' }));
  s.judge = () => [
    {
      kind: 'medication',
      whose: 'Sam',
      name: 'ramipril',
      name_words: 'ramipril',
      only: false,
      amount: '5 mg',
      schedule: '',
      is: 'now',
      how: 'all',
    },
  ];
  await s.say(s.chat(), 'Sam takes ramipril, 5 mg');
  assert.deepEqual(values(s), ['5 mg']);
  assert.match(last(s)?.source ?? '', /^msg_/);
  assert.deepEqual(s.cards(), []);
});
