import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { unsettle } from '../../src/memory/pass/apply.ts';
import {
  type CaptureLab,
  NOT_SAID,
  type Settles,
  captureLab,
  isOver,
  item,
  row,
} from '../support/capture-lab.ts';

/** What the owner says of their own medicines, allergies and illnesses holds at once, with one line and an undo (R-699). */

type Told = readonly [text: string, ...found: JsonObject[]];
type Of = (name: string, value: string, more?: JsonObject) => JsonObject;
const med: Of = (name, value, more = {}) =>
  item({ predicate: name === '' ? 'medication' : `medication/${name}`, value, sensitive: true, ...more });
const allergy = (value: string, more: JsonObject = {}): JsonObject =>
  item({ predicate: 'allergic_to', value, sensitive: true, ...more });
const illness = (value: string, more: JsonObject = {}): JsonObject =>
  item({ predicate: 'condition', value, sensitive: true, ...more });
const over = (i: JsonObject, span: string): JsonObject => ({ ...i, stance: 'denied', value: '', span });

const SETTLED: Settles = (_, words) => isOver(words);
const FAILS: Settles = () => new Error('nobody answers');
const says =
  (answer: string): Settles =>
  (_, quote) => ({ answer, quote });

/** Each message in a chat of its own. */
async function lab(t: TestContext, settles: Settles, ...all: Told[]): Promise<CaptureLab> {
  const s = captureLab(t);
  s.settles = settles;
  for (const [text, ...found] of all) {
    s.writer = () => found;
    await s.say(s.chat(), text);
  }
  return s;
}
/** What holds, without the rows that only say that something is over. */
const holds = (s: CaptureLab): string[] =>
  s.facts('valid_to IS NULL').flatMap((f) => (f.value === '(none)' ? [] : [f.value]));
const lines = (s: CaptureLab): unknown[] => s.notices().map((n) => n.body['text']);

const RAMIPRIL: Told = ['I take ramipril, 5 mg', med('ramipril', '5 mg')];
const BOTH: Told = [
  'I take ramipril, 5 mg, and metformin, 500 mg',
  med('ramipril', '5 mg'),
  med('metformin', '500 mg'),
];
const NUTS: Told = ['I am allergic to nuts', allergy('nuts')];
const MIGRAINES: Told = ['I get migraines', illness('migraines')];

test('own_health.dose: the same medicine with another dose has it at once, also when no model answers', async (t) => {
  for (const settles of [SETTLED, FAILS])
    for (const updates of [row('5 mg'), null]) {
      const s = await lab(t, settles, BOTH, [
        'My ramipril is 10 mg now',
        med('ramipril', '10 mg', { updates }),
      ]);
      assert.deepEqual([holds(s), s.cards()], [['500 mg', '10 mg'], []]);
      assert.deepEqual(lines(s), ['Ramipril: 5 mg before, 10 mg now.']);
      // The earlier dose is in the history, and one tap brings it back.
      const { items } = await s.find('What is my ramipril dose?');
      assert.ok(items.some((i) => i.value.includes('10 mg') && i.unsettled === undefined));
      const [old] = s.facts("value = '5 mg'");
      assert.equal(s.store.readTx((r) => s.ledger.current(r, old?.id ?? ''))?.value, '10 mg');
      s.store.tx((tx) => unsettle(tx, s.ledger, s.notices()[0]?.id ?? ''));
      assert.ok(holds(s).includes('5 mg'));
    }
});

test('own_health.name: another medicine is no new dose, however near its name is and whatever the model says', async (t) => {
  const pairs: [Told, string, JsonObject, isPart: boolean][] = [
    [
      ['I take vitamin D, 1000 IU', med('vitamin_d', '1000 IU')],
      'I take vitamin C, 500 mg',
      med('vitamin_c', '500 mg'),
      false,
    ],
    [
      ['I take vitamin D, 1000 IU', med('', 'vitamin D, 1000 IU')],
      'I take vitamin C, 500 mg',
      med('', 'vitamin C, 500 mg'),
      false,
    ],
    [
      ['I take vitamin B 12, 500 mcg', med('', 'vitamin B 12, 500 mcg')],
      'I take vitamin B 6, 25 mg',
      med('', 'vitamin B 6, 25 mg'),
      false,
    ],
    [
      ['I take insulin glargine, 20 units', med('insulin_glargine', '20 units')],
      'I take insulin, 6 units',
      med('insulin', '6 units'),
      true,
    ],
    [
      ['I take insulin, 6 units', med('insulin', '6 units')],
      'I take insulin glargine, 20 units',
      med('insulin_glargine', '20 units'),
      true,
    ],
    [
      ['I take paracetamol/codeine, 500 mg', med('paracetamol_codeine', '500 mg')],
      'I take codeine, 30 mg',
      med('codeine', '30 mg'),
      true,
    ],
  ];
  for (const [first, text, found, isPart] of pairs)
    for (const updates of [row(first[1]?.['value'] as string), null])
      for (const settles of [NOT_SAID, FAILS, SETTLED]) {
        const s = await lab(t, settles, first, [text, { ...found, updates }]);
        const about = `${text} ${String(updates)}`;
        assert.deepEqual(holds(s), [first[1]?.['value'], found['value']], about);
        // A model that takes one for the other is not believed: where the names overlap the owner says it.
        assert.deepEqual([s.cards().length, lines(s)], [isPart && settles === SETTLED ? 1 : 0, []], about);
      }
});

test('own_health.name_again: the same short name with another dose is the same medicine, however it is written', async (t) => {
  for (const [first, text, found, line] of [
    [
      ['I take vitamin D, 1000 IU', med('vitamin_d', '1000 IU')],
      'My vitamin D is 2000 IU now',
      med('vitamin_d', '2000 IU'),
      '1000 IU before, 2000 IU now.',
    ],
    [
      ['I take vitamin B12, 500 mcg', med('vitamin_b12', '500 mcg')],
      'My vitamin B 12 is 250 mcg now',
      med('vitamin_b_12', '250 mcg'),
      '500 mcg before, 250 mcg now.',
    ],
  ] as [Told, string, JsonObject, string][])
    for (const settles of [SETTLED, FAILS]) {
      const s = await lab(t, settles, first, [
        text,
        { ...found, updates: row(first[1]?.['value'] as string) },
      ]);
      assert.deepEqual([holds(s), s.cards()], [[found['value']], []], text);
      assert.ok(String(lines(s)[0]).endsWith(line), String(lines(s)[0]));
    }
});

test('own_health.same_dose: a medicine that is part of a known one is not lost, also with the same dose or with none', async (t) => {
  const both: Told = ['I take paracetamol/codeine, 30 mg', med('paracetamol_codeine', '30 mg')];
  for (const [text, value] of [
    ['I take codeine, 30 mg', '30 mg'],
    ['I take codeine', 'codeine'],
  ] as const) {
    const s = await lab(t, NOT_SAID, both, [text, med('codeine', value)]);
    assert.deepEqual([holds(s), s.cards()], [['30 mg', value], []], text);
  }
});

test('own_health.wish: a dose that somebody only wants is not the dose now', async (t) => {
  const text = 'My doctor wants to raise ramipril to 10 mg';
  for (const [settles, asked] of [
    [NOT_SAID, 0],
    [FAILS, 1],
  ] as const) {
    const s = await lab(t, settles, RAMIPRIL, [text, med('ramipril', '10 mg', { updates: row('5 mg') })]);
    assert.deepEqual([holds(s), s.cards().length, lines(s)], [['5 mg', '10 mg'], asked, []]);
  }
});

test('own_health.dose_kept: a dose for a time, beside the first or at another time of day replaces nothing', async (t) => {
  for (const [settles, first, text, value] of [
    [says('part'), RAMIPRIL, 'I take 10 mg ramipril while I travel', '10 mg'],
    [says('part'), RAMIPRIL, 'I take another 10 mg ramipril after lunch', '10 mg'],
    [says('other'), RAMIPRIL, 'The ramipril of my neighbour is 10 mg', '10 mg'],
    [
      NOT_SAID,
      ['I take ramipril, 5 mg in the morning', med('ramipril', '5 mg in the morning')],
      'I take ramipril, 10 mg in the evening',
      '10 mg in the evening',
    ],
  ] as [Settles, Told, string, string][]) {
    const s = await lab(t, settles, first, [text, med('ramipril', value, { updates: row('5 mg') })]);
    assert.deepEqual([holds(s).length, s.cards(), lines(s)], [2, [], []], text);
  }
});

test('own_health.added: a new medicine, allergy or illness is added and ends nothing, also when the reading names another', async (t) => {
  for (const settles of [NOT_SAID, SETTLED, FAILS])
    for (const [first, known, text, found] of [
      [RAMIPRIL, '5 mg', 'I take metformin, 500 mg', med('metformin', '500 mg')],
      [RAMIPRIL, '5 mg', 'I take metformin, 5 mg', med('metformin', '5 mg')],
      [NUTS, 'nuts', 'I am allergic to eggs', allergy('eggs')],
      [MIGRAINES, 'migraines', 'I had a stroke', illness('a stroke')],
    ] as [Told, string, string, JsonObject][])
      for (const updates of [row(known), null]) {
        const s = await lab(t, settles, first, [text, { ...found, updates }]);
        assert.deepEqual([holds(s), s.cards(), lines(s)], [[known, found['value']], [], []], text);
      }
});

test('own_health.instead: one in the place of another ends the one that the words name, only when they say so', async (t) => {
  for (const [settles, isEnded] of [
    [SETTLED, true],
    [NOT_SAID, false],
    [FAILS, false],
  ] as const)
    for (const [first, known, text, found, line] of [
      [
        BOTH,
        '5 mg',
        'I take candesartan 5 mg instead of ramipril',
        med('candesartan', '5 mg'),
        'Ramipril is over.',
      ],
      [NUTS, 'nuts', 'I am allergic to eggs, not nuts', allergy('eggs'), 'The allergy to nuts is over.'],
    ] as [Told, string, string, JsonObject, string][]) {
      const s = await lab(t, settles, first, [text, { ...found, updates: row(known) }]);
      const old = s.facts(`value = '${known}'`)[0];
      assert.deepEqual([old?.validTo !== null, s.cards()], [isEnded, []], text);
      assert.deepEqual(lines(s), isEnded ? [line] : [], text);
      const names = s.facts('valid_to IS NULL').map((f) => f.predicate);
      if (first === BOTH) assert.ok(names.includes('medication/candesartan'), names.join());
      assert.ok(holds(s).includes(found['value'] as string), text);
      if (first === BOTH) assert.ok(holds(s).includes('500 mg'), 'and nothing else is');
    }
});

test('own_health.over: it is over when the owner says so, and not for a time or by a sentence about something else', async (t) => {
  for (const [settles, left] of [
    [SETTLED, ['500 mg']],
    [says('part'), ['5 mg', '500 mg']],
    [says('other'), ['5 mg', '500 mg']],
  ] as const) {
    const text = 'I stopped taking the ramipril';
    const s = await lab(t, settles, BOTH, [text, over(med('ramipril', ''), text)]);
    assert.deepEqual([holds(s).filter((v) => v !== text), s.cards()], [left, []]);
    assert.deepEqual(lines(s), left.length === 1 ? ['Ramipril is over.'] : []);
  }
});

test('own_health.which: only where the words do not say which one, and several fit, there is one short question', async (t) => {
  for (const [text, found, options] of [
    [
      'The dose is 10 mg now',
      med('', '10 mg'),
      ['ramipril: 10 mg instead of 5 mg', 'metformin: 10 mg instead of 500 mg', 'Keep all of them'],
    ],
    // A name that only the reading gives is a guess.
    [
      'The dose is 10 mg now',
      med('ramipril', '10 mg', { updates: row('5 mg') }),
      ['ramipril: 10 mg instead of 5 mg', 'metformin: 10 mg instead of 500 mg', 'Keep all of them'],
    ],
    [
      'I no longer take it',
      over(med('', ''), 'I no longer take it'),
      ['ramipril is over', 'metformin is over', 'All of them are over', 'None of them is over'],
    ],
  ] as [string, JsonObject, string[]][]) {
    const s = await lab(t, NOT_SAID, BOTH, [text, found]);
    const [card, ...more] = s.cards();
    assert.deepEqual([card?.body['options'], more, lines(s)], [options, [], []], text);
    assert.deepEqual(holds(s).slice(0, 2), ['5 mg', '500 mg'], text);
  }
  // With one of them there is nothing to ask, unless nobody can say what the words mean.
  for (const [settles, left, asked] of [
    [SETTLED, ['10 mg'], 0],
    [NOT_SAID, ['5 mg', '10 mg'], 0],
    [FAILS, ['5 mg', '10 mg'], 1],
  ] as const) {
    const one = await lab(t, settles, RAMIPRIL, ['The dose is 10 mg now', med('', '10 mg')]);
    assert.deepEqual([holds(one), one.cards().length], [left, asked]);
  }
  // Nor where the bot has just asked about one of them.
  const s = await lab(t, SETTLED, BOTH);
  const chat = s.chat();
  await s.say(chat, 'Can you check my list?');
  s.answers(chat, 'How much metformin do you take now?');
  s.writer = () => [med('', '850 mg')];
  await s.say(chat, 'It is 850 mg now');
  assert.deepEqual([holds(s), s.cards()], [['5 mg', '850 mg'], []]);
});

test('own_health.others: of somebody else the owner is still asked', async (t) => {
  const mara = { subject: 'Mara' };
  const s = await lab(
    t,
    SETTLED,
    ['Mara takes ramipril, 5 mg', med('ramipril', '5 mg', mara)],
    ["Mara's ramipril is 10 mg now", med('ramipril', '10 mg', { ...mara, updates: row('5 mg') })],
  );
  assert.deepEqual([holds(s), s.cards().length, lines(s)], [['5 mg', '10 mg'], 1, []]);
});
