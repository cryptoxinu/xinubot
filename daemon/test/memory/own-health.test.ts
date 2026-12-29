import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { XinuError } from '../../src/errors.ts';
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
/** All that recall gives for a question: what holds, what was before it and what stands against it. */
async function told(s: CaptureLab, question = 'What is my ramipril dose?'): Promise<string[]> {
  const { items } = await s.find(question);
  return items.flatMap((i) => [
    i.value,
    ...[...(i.earlier ?? []), ...(i.unsettled?.sides ?? [])].map((x) => x.value),
  ]);
}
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

/** A model that takes every row for over, one that does not answer, and one that says that they stay. */
const ANY: readonly Settles[] = [SETTLED, FAILS, says('other')];
const RAMIPRIL_WHOLE: Told = ['I take 5 mg ramipril', med('', '5 mg ramipril')];

test('own_health.wish: a dose that is only wanted, planned or proposed is kept as a sentence and changes nothing', async (t) => {
  for (const [first, known] of [
    [RAMIPRIL, '5 mg'],
    [RAMIPRIL_WHOLE, '5 mg ramipril'],
  ] as [Told, string][])
    for (const text of [
      'My doctor wants to raise ramipril to 10 mg',
      'Maybe I should take 10 mg of ramipril',
      'My doctor suggested 10 mg of ramipril',
    ])
      for (const settles of ANY) {
        const s = await lab(t, settles, first, [text, med('ramipril', '10 mg', { updates: row(known) })]);
        assert.deepEqual([holds(s), s.cards(), lines(s)], [[known, text], [], []], text);
        assert.ok(!(await told(s)).includes('10 mg'), text);
      }
  const text = 'I would like to stop ramipril';
  const s = await lab(t, SETTLED, RAMIPRIL, [text, over(med('ramipril', ''), text)]);
  assert.deepEqual([holds(s), s.cards(), lines(s)], [['5 mg', text], [], []]);
});

test('own_health.asks: a question changes nothing and is no news, and what is said beside one still is', async (t) => {
  for (const settles of ANY) {
    for (const text of [
      'Is my ramipril 10 mg?',
      'My ramipril is 10 mg, right?',
      'Should I take 10 mg of ramipril',
    ]) {
      const s = await lab(t, settles, RAMIPRIL, [text, med('ramipril', '10 mg', { updates: row('5 mg') })]);
      assert.deepEqual([holds(s), s.cards(), lines(s)], [['5 mg'], [], []], text);
    }
    const text = 'Did I stop ramipril?';
    const s = await lab(t, settles, RAMIPRIL, [text, over(med('ramipril', ''), text)]);
    assert.deepEqual([holds(s), s.cards(), lines(s)], [['5 mg'], [], []], text);
  }
  const text = 'I take 10 mg of ramipril now, is that too much?';
  const s = await lab(t, FAILS, RAMIPRIL, [text, med('ramipril', '10 mg', { updates: row('5 mg') })]);
  assert.deepEqual([holds(s), s.cards().length], [['5 mg', '10 mg'], 1]);
});

test('own_health.other_name: the words name another medicine than the reading, and nothing happens to the known one', async (t) => {
  const text = 'I also take metformin, 500 mg';
  for (const settles of ANY)
    for (const found of [med('', '500 mg'), med('metformin', '500 mg'), med('ramipril', '500 mg')]) {
      const s = await lab(t, settles, RAMIPRIL, [text, { ...found, updates: row('5 mg') }]);
      const [known, news, ...more] = holds(s);
      assert.deepEqual([known, more, s.cards(), lines(s)], ['5 mg', [], [], []]);
      assert.match(String(news), /500 mg/);
      const [ramipril, ...others] = (await s.find('What is my ramipril dose?')).items.filter(
        (i) => i.predicate === 'medication/ramipril',
      );
      assert.deepEqual([ramipril?.value, ramipril?.unsettled, others], ['5 mg', undefined, []]);
    }
});

test('own_health.whole_dose: a new dose comes with how often and at what time of day it is taken', async (t) => {
  for (const settles of [SETTLED, FAILS])
    for (const [first, text, value] of [
      [RAMIPRIL, 'My ramipril is 10 mg daily', '10 mg daily'],
      [RAMIPRIL, 'I take 10 mg of ramipril twice a day now', '10 mg twice a day'],
      [RAMIPRIL, 'I take 10 mg of ramipril in the evening', '10 mg in the evening'],
      // Where the words speak of the dose alone, the rest stays.
      [
        ['I take ramipril, 5 mg daily', med('ramipril', '5 mg daily')],
        'My ramipril is 10 mg now',
        '10 mg daily',
      ],
      [
        ['I take ramipril, 5 mg daily', med('ramipril', '5 mg daily')],
        'My ramipril is 10 mg twice a day',
        '10 mg twice a day',
      ],
    ] as [Told, string, string][]) {
      const known = first[1]?.['value'] as string;
      const s = await lab(t, settles, first, [text, med('ramipril', '10 mg', { updates: row(known) })]);
      assert.deepEqual([holds(s), s.cards(), lines(s).length], [[value], [], 1], text);
      assert.ok((await told(s)).includes(value), text);
    }
});

test('own_health.two_times: a dose in the evening beside one in the morning is a second row, and recall tells both as they are', async (t) => {
  const first: Told = ['I take ramipril, 5 mg in the morning', med('ramipril', '5 mg')];
  for (const settles of ANY)
    for (const text of [
      'I also take ramipril 10 mg in the evening',
      'I take 10 mg of ramipril in the evening',
    ]) {
      const s = await lab(t, settles, first, [
        text,
        med('ramipril', '10 mg', { updates: row('5 mg in the morning') }),
      ]);
      assert.deepEqual(
        [holds(s), s.cards(), lines(s)],
        [['5 mg in the morning', '10 mg in the evening'], [], []],
        text,
      );
      const { items } = await s.find('What is my ramipril dose?');
      const doses = items.filter((i) => i.value.includes('mg'));
      assert.deepEqual(
        doses.map((i) => i.value).sort(),
        ['10 mg in the evening', '5 mg in the morning'],
        text,
      );
      assert.ok(
        doses.every((i) => i.unsettled === undefined && i.earlier === undefined),
        text,
      );
    }
});

test('own_health.guess: a name that only the reading gives is never kept, also where nothing is known', async (t) => {
  for (const settles of ANY) {
    const s = await lab(t, settles, ['It is 10 mg now', med('ramipril', '10 mg')]);
    const rows = s.facts('valid_to IS NULL');
    assert.equal(rows.length, 1);
    assert.doesNotMatch(`${rows[0]?.predicate} ${rows[0]?.value}`, /ramipril/);
  }
});

test('own_health.whole_name: milk is not almond milk, whichever of them is known', async (t) => {
  for (const settles of ANY)
    for (const [known, news] of [
      ['almond milk', 'milk'],
      ['milk', 'almond milk'],
    ] as const) {
      const s = await lab(
        t,
        settles,
        [`I am allergic to ${known}`, allergy(known)],
        [`I am allergic to ${news}`, allergy(news)],
      );
      assert.deepEqual([holds(s), lines(s)], [[known, news], []]);
      assert.ok((await told(s, 'What am I allergic to?')).includes(news));
    }
});

test('own_health.taken_back: what was taken back is never told as an earlier dose, whatever settles it', async (t) => {
  for (const text of ['5 mg of ramipril is right', 'My ramipril is 5 mg', 'My ramipril is 2 mg now']) {
    const s = await lab(t, FAILS, RAMIPRIL, [
      'My ramipril is 10 mg now',
      med('ramipril', '10 mg', { updates: row('5 mg') }),
    ]);
    s.store.tx((tx) => unsettle(tx, s.ledger, s.notices()[0]?.id ?? ''));
    const value = text.includes('2 mg') ? '2 mg' : '5 mg';
    s.writer = () => [med('ramipril', value, { updates: row('10 mg') })];
    await s.say(s.chat(), text);
    if (value === '5 mg') {
      assert.deepEqual(holds(s), ['5 mg'], text);
      assert.equal(lines(s).at(-1), 'Ramipril: 5 mg now.');
      assert.ok(!(await told(s)).includes('10 mg'), text);
    } else assert.equal(s.cards().length, 2, 'two of them could be the one that changes');
  }
  // Said again by the owner, it was so after all.
  const s = await lab(t, FAILS, RAMIPRIL, [
    'My ramipril is 10 mg now',
    med('ramipril', '10 mg', { updates: row('5 mg') }),
  ]);
  s.store.tx((tx) => unsettle(tx, s.ledger, s.notices()[0]?.id ?? ''));
  for (const value of ['10 mg', '20 mg']) {
    s.writer = () => [med('ramipril', value)];
    await s.say(s.chat(), `My ramipril is ${value} now`);
  }
  assert.deepEqual([holds(s), lines(s).at(-1)], [['20 mg'], 'Ramipril: 10 mg before, 20 mg now.']);
  assert.ok((await told(s)).includes('10 mg'));
});

test('own_health.late_undo: an undo after the owner has said it anew changes nothing and says why', async (t) => {
  const s = await lab(
    t,
    FAILS,
    RAMIPRIL,
    ['I take candesartan 8 mg instead of ramipril', med('candesartan', '8 mg')],
    ['I take ramipril, 2 mg', med('ramipril', '2 mg')],
  );
  assert.deepEqual(holds(s), ['8 mg', '2 mg']);
  const late = (): void => s.store.tx((tx) => unsettle(tx, s.ledger, s.notices()[0]?.id ?? ''));
  assert.throws(
    late,
    (e: Error) => e instanceof XinuError && e.code === 'conflict' && /something new/.test(e.message),
  );
  assert.deepEqual(holds(s), ['8 mg', '2 mg']);
});

test('own_health.not_theirs: what an import knew is written again as their own word, and its dose stays', async (t) => {
  for (const source of ['prp_import', '']) {
    const s = await lab(t, FAILS, RAMIPRIL);
    const [mine] = s.facts('valid_to IS NULL');
    assert.ok(mine);
    const { kind, scope, space, subject, labels, knownTo, knownBy, validFrom } = mine;
    s.store.tx((tx) =>
      s.ledger.write(tx, {
        ...{
          kind,
          scope,
          space,
          subject,
          labels,
          knownTo,
          knownBy,
          validFrom,
          sensitive: true,
          unsure: false,
        },
        ...{ predicate: 'medication/metformin', value: '500 mg', origin: 'owner' },
        source: source === '' ? (mine.source ?? '') : source,
      }),
    );
    s.writer = () => [med('metformin', 'metformin')];
    await s.say(s.chat(), 'I take metformin');
    const own = source === '' ? [] : ['metformin'];
    assert.deepEqual([holds(s), s.cards()], [['5 mg', '500 mg', ...own], []]);
  }
});

const CLEAR = [
  ...['My ramipril is 10 mg now', 'My ramipril is now 10 mg.', "I'm on 10 mg of ramipril now"],
  ...['I take 10 mg of ramipril now', 'I now take ramipril 10 mg', 'My ramipril dose is 10 mg now'],
  ...['My doctor raised my ramipril to 10 mg', 'My ramipril was raised from 5 mg to 10 mg'],
  ...['The ramipril is 10 mg instead of 5 mg', 'My ramipril went up to 10 mg', 'Ramipril: 10 mg now'],
  ...['Since Monday I take 10 mg of ramipril', 'Please note that my ramipril is 10 mg now'],
  ...['My ramipril is 10 mg now, because 5 mg was not enough', 'Update: ramipril 10 mg'],
  ...['They changed my ramipril to 10 mg', "I'm taking 10 mg of ramipril now, not 5 mg"],
] as const;
const CLEAR_ENDS = [
  ...['I stopped ramipril', 'I stopped taking ramipril', "I don't take ramipril anymore", "I'm off ramipril"],
  ...['I no longer take ramipril', 'I quit ramipril last week', 'My doctor stopped my ramipril'],
  ...['My doctor took me off ramipril', 'I stopped taking the ramipril on Monday', 'I am done with ramipril'],
] as const;
test('own_health.clear: an ordinary sentence gets no question, also when no model answers', async (t) => {
  const asked: string[] = [];
  for (const text of CLEAR) {
    const s = await lab(t, FAILS, BOTH, [text, med('ramipril', '10 mg', { updates: row('5 mg') })]);
    if (s.cards().length > 0 || holds(s).join() !== '500 mg,10 mg') asked.push(`${text}: ${holds(s).join()}`);
  }
  for (const text of CLEAR_ENDS) {
    const s = await lab(t, FAILS, BOTH, [text, over(med('ramipril', ''), text)]);
    if (s.cards().length > 0 || !lines(s).includes('Ramipril is over.')) asked.push(text);
  }
  assert.deepEqual(asked, []);
});

test('own_health.dose_kept: a dose for a time, beside the first or at another time of day replaces nothing', async (t) => {
  for (const [settles, first, text, value] of [
    [says('part'), RAMIPRIL, 'I take 10 mg ramipril while I travel', '10 mg'],
    [SETTLED, RAMIPRIL, 'I take another 10 mg ramipril after lunch', '10 mg'],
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

test('own_health.instead: one in the place of another ends the one that the words name, unless a model says no', async (t) => {
  for (const [settles, isEnded] of [
    [SETTLED, true],
    [NOT_SAID, false],
    [FAILS, true],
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
  // No answer of a model picks one of the two.
  for (const [text, found] of [
    ['10 mg now', med('', '10 mg', { updates: row('5 mg') })],
    ['I no longer take it', over(med('ramipril', '', { updates: row('5 mg') }), 'I no longer take it')],
  ] as [string, JsonObject][]) {
    const onlyOne: Settles = (note, words) =>
      note.value === '5 mg' ? isOver(words) : { answer: 'not_said', quote: words };
    const s = await lab(t, onlyOne, BOTH, [text, found]);
    assert.deepEqual([s.cards().length, lines(s), holds(s).slice(0, 2)], [1, [], ['5 mg', '500 mg']], text);
  }
  // With one of them there is nothing to ask.
  for (const [settles, left, asked] of [
    [SETTLED, ['10 mg'], 0],
    [NOT_SAID, ['5 mg', '10 mg'], 0],
    [FAILS, ['10 mg'], 0],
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
