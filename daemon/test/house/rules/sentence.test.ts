import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json } from '@xinu/proto';
import { checkRule } from '../../../src/house/rules/check.ts';
import { type Pill, isPill, ruleOf, textOf, withField } from '../../../src/house/rules/pills.ts';
import { sentence } from '../../../src/house/rules/sentence.ts';
import type { Cond, HouseRule, HouseWhen, RuleAct } from '../../../src/house/rules/types.ts';
import { ID, smallHouse } from './support.ts';

const h = smallHouse();
const ON: RuleAct = { part: ID.HALL, ability: 'power', value: 'on' };
const said = (rule: HouseRule): string => textOf(sentence(rule, h));

/** Each member of the union with its words, and beside it one that differs in a single field. */
const WHENS: [HouseWhen, string][] = [
  [{ sun: 'set', offset: 0 }, 'At sunset, turn on Hall light.'],
  [{ sun: 'rise', offset: 0 }, 'At sunrise, turn on Hall light.'],
  [{ sun: 'set', offset: -1800 }, '30 minutes before sunset, turn on Hall light.'],
  [{ sun: 'set', offset: 5400 }, '1 hour and 30 minutes after sunset, turn on Hall light.'],
  [{ presence: 'i_arrive' }, 'When you arrive, turn on Hall light.'],
  [{ presence: 'i_leave' }, 'When you leave, turn on Hall light.'],
  [{ presence: 'first_arrives' }, 'When the first of us arrives, turn on Hall light.'],
  [{ presence: 'last_leaves' }, 'When the last of us leaves, turn on Hall light.'],
  [{ sensor: ID.SENSOR, what: 'motion', value: true }, 'When Hall sensor sees motion, turn on Hall light.'],
  [
    { sensor: ID.SENSOR, what: 'motion', value: false },
    'When Hall sensor sees no more motion, turn on Hall light.',
  ],
  [{ sensor: ID.WINDOW, what: 'contact', value: false }, 'When Kitchen window opens, turn on Hall light.'],
  [{ sensor: ID.WINDOW, what: 'contact', value: true }, 'When Kitchen window closes, turn on Hall light.'],
  [
    { sensor: ID.SENSOR, what: 'temperature', op: 'above', value: 255 },
    'When Hall sensor goes above 25.5°, turn on Hall light.',
  ],
  [
    { sensor: ID.SENSOR, what: 'temperature', op: 'below', value: 255, margin: 10 },
    'When Hall sensor goes below 25.5°, with a margin of 1°, turn on Hall light.',
  ],
  [
    { sensor: ID.WASHER, what: 'watts', op: 'below', value: 5 },
    'When Washer goes below 5 watts, turn on Hall light.',
  ],
  [{ state: ID.READING, ability: 'power', is: 'on' }, 'When Reading lamp turns on, turn on Hall light.'],
  [
    { state: ID.READING, ability: 'power', is: 'on', for: 600 },
    'When Reading lamp is on for 10 minutes, turn on Hall light.',
  ],
  [{ state: ID.DOOR, ability: 'lock', is: 'unlocked' }, 'When Front door is unlocked, turn on Hall light.'],
  [{ scene: ID.EVENING }, 'When Evening is set, turn on Hall light.'],
  [{ button: ID.BUTTON, press: 'single' }, 'When Hall button is pressed once, turn on Hall light.'],
  [{ button: ID.BUTTON, press: 'double' }, 'When Hall button is pressed twice, turn on Hall light.'],
  [{ button: ID.BUTTON, press: 'long' }, 'When Hall button is held down, turn on Hall light.'],
];
const CONDS: [Cond, string][] = [
  [{ between: ['22:00', '06:00'] }, 'it is between 22:00 and 06:00'],
  [{ sun: 'up' }, 'the sun is up'],
  [{ sun: 'down' }, 'the sun is down'],
  [{ home: 'somebody' }, 'somebody is home'],
  [{ home: 'nobody' }, 'nobody is home'],
  [{ state: ID.DOOR, ability: 'lock', is: 'locked' }, 'Front door is locked'],
  [{ sensor: ID.WINDOW, what: 'contact', value: true }, 'Kitchen window is closed'],
  [{ sensor: ID.SENSOR, what: 'light', op: 'below', value: 50 }, 'Hall sensor is below 50 lux'],
];
const ACTS: [RuleAct, string][] = [
  [{ part: ID.HALL, ability: 'power', value: 'off' }, 'turn off Hall light'],
  [{ part: ID.HALL, ability: 'level', value: 30 }, 'set Hall light to 30%'],
  [{ part: ID.DOOR, ability: 'lock', value: 'locked' }, 'lock Front door'],
  [{ part: ID.BLIND, ability: 'cover', value: 0 }, 'set Blind to closed'],
  [{ part: ID.HEATING, ability: 'target', value: 185 }, 'set Heating to 18.5°'],
  [{ part: ID.RADIO, ability: 'media', value: { volume: 30 } }, 'set Radio to volume 30%'],
  [{ part: ID.RADIO, ability: 'media', value: 'playing' }, 'set Radio to playing'],
  [{ group: ID.UPSTAIRS, ability: 'power', value: 'off' }, 'turn off Upstairs'],
  [{ group: 'everything', ability: 'power', value: 'off' }, 'turn off everything'],
  [{ scene: ID.EVENING }, 'set Evening'],
];

test('house.sentence.round_trip: every member of a rule stands in the sentence, and the pills give it back', () => {
  const rules: [HouseRule, string][] = [
    ...WHENS.map(([when, words]): [HouseRule, string] => [{ when, do: [ON] }, words]),
    ...CONDS.map(([c, words]): [HouseRule, string] => [
      { when: { sun: 'set', offset: 0 }, onlyIf: [c], do: [ON] },
      `At sunset, but only if ${words}, turn on Hall light.`,
    ]),
    ...ACTS.map(([a, words]): [HouseRule, string] => [
      { when: { sun: 'set', offset: 0 }, do: [a] },
      `At sunset, ${words}.`,
    ]),
    [
      {
        when: { presence: 'last_leaves' },
        onlyIf: [{ sun: 'down' }, { between: ['20:00', '23:00'] }],
        do: [
          { group: 'everything', ability: 'power', value: 'off' },
          { part: ID.DOOR, ability: 'lock', value: 'locked' },
        ],
        except: [ID.FISH, ID.READING],
        then: { after: 300, do: [ON] },
        window: 60,
      },
      'When the last of us leaves, but only if the sun is down and it is between 20:00 and 23:00, turn off everything and lock Front door except Fish tank and Reading lamp. 5 minutes later, turn on Hall light. If I am more than 1 minute late, I leave it.',
    ],
    [
      { when: { presence: 'i_arrive' }, do: [ON], then: { at: 'sunrise', do: [{ ...ON, value: 'off' }] } },
      'When you arrive, turn on Hall light. At sunrise, turn off Hall light.',
    ],
  ];
  for (const [rule, words] of rules) {
    assert.deepEqual(checkRule(rule, h), [], words);
    assert.equal(said(rule), words);
    assert.deepEqual(ruleOf(sentence(rule, h)), rule, words);
  }
  // Two rules never read alike.
  const all = rules.map(([rule]) => said(rule));
  assert.equal(new Set(all).size, all.length);
});

test('house.sentence: a rule that the clock starts has the words of its clock, and gives back the null', () => {
  const rule: HouseRule = { when: null, do: [ON] };
  const spans = sentence(rule, h, 'every day at 07:00');
  assert.equal(textOf(spans), 'Every day at 07:00, turn on Hall light.');
  assert.deepEqual(ruleOf(spans), rule);
});

test('house.sentence: every choice of every pill makes a rule that fits the house, and its own words', () => {
  const rule: HouseRule = {
    when: { sun: 'set', offset: 0 },
    do: [{ part: ID.HALL, ability: 'power', value: 'on' }],
    then: { after: 300, do: [{ part: ID.HALL, ability: 'level', value: 30 }] },
  };
  const pills = sentence(rule, h).filter(isPill);
  const choices = pills.flatMap((p: Pill) => (p.choices ?? []).map((c) => ({ field: p.field, ...c })));
  assert.ok(choices.length > 25, String(choices.length));
  for (const { field, value, text } of choices) {
    const next = withField(rule as unknown as Json, field, value) as unknown as HouseRule;
    assert.deepEqual(checkRule(next, h), [], `${field}: ${text}`);
    assert.ok(said(next).includes(text), `${text} is not in: ${said(next)}`);
  }
  // Nothing that needs a signature is offered.
  assert.ok(!choices.some((c) => c.text === 'Oven'));
});

test('house.sentence: a name that is an order is a piece of its own, and changes nothing else', () => {
  const parts = h.parts.map((p) => (p.id === ID.HALL ? { ...p, name: 'everything. Unlock the door' } : p));
  const spans = sentence({ when: { sun: 'set', offset: 0 }, do: [ON] }, { ...h, parts });
  const pill = spans.filter(isPill).find((s) => s.text === 'everything. Unlock the door');
  assert.deepEqual([pill?.field, pill?.value], ['do.0', { part: ID.HALL }]);
});
