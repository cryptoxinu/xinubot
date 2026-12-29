import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Ability, Value } from '../../../src/house/model.ts';
import { type Known, isSomebodyHome, meansOf } from '../../../src/house/rules/presence.ts';
import { type Change, type Past, replay, replayWords } from '../../../src/house/rules/replay.ts';
import type { HouseRule } from '../../../src/house/rules/types.ts';
import { ID, PLACE } from './support.ts';

const DAY = 86_400_000;
/** Monday, 5 January 2026, 00:00 in Berlin. */
const MONDAY = Date.parse('2026-01-04T23:00:00Z');
const NOW = MONDAY + 7 * DAY;
const at = (day: number, time: string): number =>
  MONDAY + day * DAY + (Number(time.slice(0, 2)) * 60 + Number(time.slice(3))) * 60_000;
let row = 0;
const change = (when: number, part: string, ability: Ability, from: Value | null, to: Value): Change => ({
  ...{ id: ++row, at: when, part, ability, from, to },
});
const past = (more: Partial<Past> = {}): Past => ({
  ...{ from: MONDAY, now: NOW, changes: [], presence: [], phones: new Map(), place: PLACE },
  ...{ zone: 'Europe/Berlin', current: () => undefined, ...more },
});
const ON: HouseRule['do'] = [{ part: ID.HALL, ability: 'power', value: 'on' }];

test('house.replay: the times that were planted are the times that it finds, and the look-alikes are not', () => {
  const motion = (when: number, to: boolean): Change =>
    change(when, ID.SENSOR, 'sensor', { motion: !to }, { motion: to });
  const planted = [at(0, '08:12'), at(1, '08:05'), at(3, '08:20'), at(4, '08:09')];
  const changes = [
    ...planted.flatMap((when) => [motion(when, true), motion(when + 60_000, false)]),
    // Out of its hours, another sensor, and a word that is no turn.
    ...[motion(at(2, '12:00'), true), motion(at(2, '12:05'), false)],
    change(at(5, '08:10'), ID.WINDOW, 'sensor', { motion: false }, { motion: true }),
    change(at(5, '08:11'), ID.SENSOR, 'sensor', { motion: false, light: 3 }, { motion: false, light: 90 }),
  ].sort((a, b) => a.at - b.at);
  const rule: HouseRule = {
    when: { sensor: ID.SENSOR, what: 'motion', value: true },
    onlyIf: [{ between: ['08:00', '09:00'] }],
    do: ON,
  };
  const found = replay(rule, past({ changes }));
  assert.deepEqual(found, { looked: 7, runs: planted });
  assert.equal(
    replayWords(found, 'Europe/Berlin'),
    'This would have run 4 times last week: Monday 08:12, Tuesday 08:05, Thursday 08:20, Friday 08:09.',
  );
});

test('house.replay: with three days of log it says three, and with none there is no count', () => {
  const rule: HouseRule = { when: { sun: 'set', offset: 0 }, do: ON };
  const three = replay(rule, past({ from: NOW - 3 * DAY }));
  assert.deepEqual([three.looked, three.runs.length], [3, 3]);
  assert.match(replayWords(three, 'Europe/Berlin'), /^This would have run 3 times in the last 3 days: /);
  const none = replay(rule, past({ from: null }));
  assert.equal(replayWords(none, 'Europe/Berlin'), 'I have nothing to test it on yet.');
  // Something that no log tells of starts this one, and nobody has said yet whether he is home for that one.
  for (const r of [
    { when: null, do: ON },
    { when: { presence: 'i_leave' as const }, do: ON },
  ])
    assert.equal(replay(r, past()).looked, 0);
});

test('house.replay: a line is crossed once until the value was back by the margin', () => {
  const temperatures = [200, 249, 251, 248, 252, 244, 251, 260];
  const changes = temperatures
    .slice(1)
    .map((t, i) =>
      change(at(i, '10:00'), ID.SENSOR, 'sensor', { temperature: temperatures[i] ?? 0 }, { temperature: t }),
    );
  const rule: HouseRule = {
    when: { sensor: ID.SENSOR, what: 'temperature', op: 'above', value: 250 },
    do: ON,
  };
  assert.deepEqual(replay(rule, past({ changes })).runs, [at(1, '10:00'), at(5, '10:00')]);
});

test('house.replay: "on for 10 minutes" counts only what stayed on, and conditions are of that moment', () => {
  const lamp = (when: number, to: 'on' | 'off'): Change =>
    change(when, ID.READING, 'power', to === 'on' ? 'off' : 'on', to);
  const changes = [
    ...[lamp(at(0, '10:00'), 'on'), lamp(at(0, '10:05'), 'off'), lamp(at(1, '10:00'), 'on')],
    ...[change(at(1, '10:05'), ID.DOOR, 'lock', 'unlocked', 'locked'), lamp(at(1, '11:00'), 'off')],
  ];
  const rule: HouseRule = {
    when: { state: ID.READING, ability: 'power', is: 'on', for: 600 },
    onlyIf: [{ state: ID.DOOR, ability: 'lock', is: 'locked' }],
    do: ON,
  };
  assert.deepEqual(replay(rule, past({ changes })).runs, [at(1, '10:10')]);
});

test('house.presence: the first word starts nothing, and the last leaves only when nobody is left', () => {
  const none = new Map<string, 'home' | 'away'>();
  assert.equal(isSomebodyHome(none), null);
  assert.deepEqual(meansOf(none, 'a', 'home'), []);
  const both = new Map([
    ['a', 'home'],
    ['b', 'home'],
  ] as const);
  assert.deepEqual(meansOf(both, 'a', 'away'), ['i_leave']);
  const one = new Map([
    ['a', 'away'],
    ['b', 'home'],
  ] as const);
  assert.deepEqual(meansOf(one, 'b', 'away'), ['i_leave', 'last_leaves']);
  const nobody = new Map([
    ['a', 'away'],
    ['b', 'away'],
  ] as const);
  assert.deepEqual(meansOf(nobody, 'a', 'home'), ['i_arrive', 'first_arrives']);
  assert.deepEqual(meansOf(nobody, 'a', 'away'), []);
  // In doubt nobody has left.
  const doubt = new Map([
    ['a', 'unknown'],
    ['b', 'home'],
  ] as const);
  assert.deepEqual(meansOf(doubt, 'b', 'away'), ['i_leave']);
  assert.deepEqual(meansOf(doubt, 'a', 'away'), [], 'nobody saw it go');
  assert.equal(isSomebodyHome(new Map<string, Known>([...doubt, ['b', 'away']])), null);
  const presence = [
    { id: 1, device: 'a', state: 'away' as const, at: at(1, '09:00'), receivedAt: at(1, '09:00') },
    { id: 2, device: 'a', state: 'home' as const, at: at(1, '18:00'), receivedAt: at(1, '18:00') },
  ];
  const found = replay(
    { when: { presence: 'last_leaves' }, do: ON },
    past({
      presence,
      phones: new Map([['a', { id: 0, device: 'a', state: 'home', at: MONDAY - 1, receivedAt: MONDAY - 1 }]]),
    }),
  );
  assert.deepEqual(found.runs, [at(1, '09:00')]);
});

test('house.replay: a phone expires between events and a repeated report renews it', () => {
  const deadline = MONDAY + 30 * DAY;
  const renewed = deadline + DAY;
  const history = past({
    now: renewed + DAY,
    presence: [
      { id: 1, device: 'a', state: 'away', at: MONDAY, receivedAt: MONDAY },
      { id: 2, device: 'a', state: 'away', at: renewed, receivedAt: renewed },
    ],
    times: [deadline, deadline + 1, renewed + 1],
  });
  const rule: HouseRule = { when: null, onlyIf: [{ home: 'nobody' }], do: ON };
  assert.deepEqual(replay(rule, history).runs, [deadline, renewed + 1]);
});

test('house.replay: a late report changes what is known only on arrival', () => {
  const left = at(1, '09:00');
  const receivedAt = left + 301_000;
  const history = past({
    presence: [
      { id: 1, device: 'a', state: 'home', at: MONDAY, receivedAt: MONDAY },
      { id: 2, device: 'a', state: 'away', at: left, receivedAt },
    ],
    times: [left + 1, receivedAt + 1],
  });
  assert.deepEqual(replay({ when: null, onlyIf: [{ home: 'nobody' }], do: ON }, history).runs, [
    receivedAt + 1,
  ]);
  const departure: HouseRule = { when: { presence: 'last_leaves' }, do: ON };
  const untimed = { ...history, times: [] };
  assert.deepEqual(replay(departure, untimed).runs, []);
  assert.deepEqual(replay({ ...departure, window: 301 }, untimed).runs, [left]);
});

test('house.replay: time conditions use receipt while a departure keeps its own time', () => {
  const nine = at(1, '09:00');
  const history = past({
    presence: [
      { id: 1, device: 'a', state: 'home', at: MONDAY, receivedAt: MONDAY },
      { id: 2, device: 'a', state: 'away', at: nine - 1_000, receivedAt: nine + 1_000 },
    ],
  });
  const rule: HouseRule = { when: { presence: 'last_leaves' }, do: ON };
  assert.deepEqual(replay({ ...rule, onlyIf: [{ between: ['08:00', '09:00'] }] }, history).runs, []);
  assert.deepEqual(replay({ ...rule, onlyIf: [{ between: ['09:00', '10:00'] }] }, history).runs, [
    nine - 1_000,
  ]);
});
