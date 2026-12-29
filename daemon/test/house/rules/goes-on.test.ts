import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { Value } from '../../../src/house/model.ts';
import type { HouseRule, Yes } from '../../../src/house/rules/types.ts';
import { HOUR, MINUTE } from '../../support/scheduler-lab.ts';
import { prt } from '../support/fake-house.ts';
import { type RulesLab, awayLab } from '../support/rules-lab.ts';

// R-482, point 3: what goes on is so now, whenever it began. What happened in one moment is past.

const [HALL, HEATER, SENSOR] = [1, 2, 3] as const;
const lab = (t: TestContext, what: Yes = 'motion') =>
  awayLab(t, (d) => {
    d.has(HALL, { name: 'Hall light', kind: 'light', told: { power: 'off' } });
    d.has(HEATER, { name: 'Heater lamp', kind: 'light', told: { power: 'off' } });
    d.has(SENSOR, { name: 'Cellar sensor', kind: 'sensor', told: { sensor: { [what]: false } } });
  });
const FORGOTTEN: HouseRule = {
  when: { state: prt(HEATER), ability: 'power', is: 'on', for: 600 },
  do: [{ part: prt(HALL), ability: 'power', value: 'on' }],
};
const warns = (what: Yes, value = true): HouseRule => ({
  when: { sensor: prt(SENSOR), what, value },
  do: [{ part: prt(HALL), ability: 'power', value: 'on' }],
});
const dangers = (l: RulesLab): string[] =>
  l
    .notices()
    .filter((n) => n.code === 'house_danger')
    .map((n) => n.text);

test('house.rules.goes_on: “for ten minutes” begins to count from now for what turned while the server was down', async (t) => {
  const { l, turns, isDown } = await lab(t);
  await l.on('Forgotten', FORGOTTEN);
  turns(HEATER, 'power', 'on');
  await isDown(30 * MINUTE);
  await l.passes(8 * MINUTE, MINUTE);
  assert.deepEqual(l.acts(), [], 'nobody knows that it was on for ten minutes');
  await l.passes(3 * MINUTE, MINUTE);
  assert.deepEqual(l.acts(), ['act power "on"']);
});

test('house.rules.goes_on: a wait that ended while the server was down begins again, and one that has started its rule does not', async (t) => {
  const { l, isDown, left } = await lab(t);
  const slug = await l.on('Forgotten', FORGOTTEN);
  await l.tells(HEATER, 'power', 'on', 'switch');
  await l.passes(5 * MINUTE, MINUTE);
  await isDown(30 * MINUTE);
  assert.deepEqual(l.acts(), []);
  await l.passes(11 * MINUTE, MINUTE);
  assert.equal(l.acts().length, 1, 'it is on still, and nothing would ever say so again');
  assert.equal(left(slug)[0]?.[0], 'skipped');

  await isDown(30 * MINUTE);
  await l.passes(11 * MINUTE, MINUTE);
  assert.equal(l.acts().length, 1, 'it has had its start');
  await l.tells(HEATER, 'power', 'off', 'switch');
  await l.tells(HEATER, 'power', 'on', 'switch');
  await l.passes(11 * MINUTE, MINUTE);
  assert.equal(l.acts().length, 2, 'and this is another time');
});

test('house.rules.goes_on: a wait ends when the thing is off again as it is heard', async (t) => {
  const { l, turns, isDown } = await lab(t);
  await l.on('Forgotten', FORGOTTEN);
  await l.tells(HEATER, 'power', 'on', 'switch');
  turns(HEATER, 'power', 'off');
  await isDown(8 * MINUTE);
  await l.passes(20 * MINUTE, MINUTE);
  assert.deepEqual(l.acts(), []);
});

for (const [what, says] of [
  ['smoke', 'smoke'],
  ['gas', 'gas'],
  ['leak', 'water'],
] as const)
  test(`house.rules.goes_on: ${what} that began while nobody listened starts its rules, and the owner is told`, async (t) => {
    const { l, turns, isDown } = await lab(t, what);
    const slug = await l.on('Danger', warns(what));
    turns(SENSOR, 'sensor', { [what]: true });
    await isDown(3 * HOUR);
    assert.deepEqual(l.acts(), ['act power "on"']);
    assert.deepEqual(dangers(l), [
      `Cellar sensor finds ${says} now. I could not hear it for 3 hours, so it may have begun in that time.`,
    ]);
    assert.deepEqual(
      l.lab.all(slug).map((o) => o.state),
      ['nothing_to_do'],
    );

    // It goes on, so the owner hears of it again. The rule has had its start.
    await isDown(HOUR);
    assert.deepEqual([l.acts().length, dangers(l).length], [1, 2]);
    // That it is over is of one moment.
    turns(SENSOR, 'sensor', { [what]: false });
    await isDown(HOUR);
    assert.deepEqual([l.acts().length, dangers(l).length], [1, 2]);
    await l.tells(SENSOR, 'sensor', { [what]: true });
    assert.deepEqual([l.acts().length, dangers(l).length], [2, 2], 'it was heard at once');
  });

test('house.rules.goes_on: a danger that began right before the server went down starts its rules when it is back', async (t) => {
  const { l, turns, isDown } = await lab(t, 'leak');
  await l.on('Danger', warns('leak'));
  // It is written, and the process ends before it does what comes next.
  const next = t.mock.method(globalThis, 'queueMicrotask', () => undefined);
  l.b.tx((x) =>
    l.b.port('house').acts.told(x, {
      ...{ part: prt(SENSOR), ability: 'sensor', value: { leak: true }, at: l.b.clock.now(), source: 'told' },
    }),
  );
  turns(SENSOR, 'sensor', { leak: true });
  assert.ok(next.mock.callCount() > 0);
  next.mock.restore();
  assert.deepEqual(l.acts(), []);
  await isDown(HOUR);
  assert.deepEqual(l.acts(), ['act power "on"']);
});

test('house.rules.goes_on: a leak is heard again before the scheduler has missed the old start', async (t) => {
  const { l, up } = await lab(t, 'leak');
  const slug = await l.on('Danger', warns('leak'));
  const { clock } = l.b;
  const tell = () =>
    l.b.tx((x) =>
      l.b.port('house').acts.told(x, {
        ...{ part: prt(SENSOR), ability: 'sensor', value: { leak: true }, at: clock.now(), source: 'told' },
      }),
    );
  // Sleep before the scheduler's microtask, and hear the sensor first on waking.
  tell();
  const from = clock.now();
  clock.set(HOUR);
  up.known = { since: 0, away: { from, until: clock.now() } };
  assert.deepEqual(
    l.lab.all(slug).map((o) => o.state),
    ['due'],
  );
  tell();
  const starts = l.lab.all(slug).map((o) => o.dueAt);
  await l.passes(MINUTE, 1_000);
  assert.deepEqual(starts, [from, from + HOUR], 'the old start was too late to act');
  assert.deepEqual(l.acts(), ['act power "on"']);
});

for (const [what, before, after] of [
  ['motion', false, true],
  ['contact', true, false],
  ['contact', false, true],
  ['smoke', true, false],
] as const)
  test(`house.rules.goes_on: that ${what} turned ${String(after)} while nobody listened is past, and starts nothing`, async (t) => {
    const { l, turns, isDown, left } = await lab(t, what);
    const told = (value: boolean): Value => ({ [what]: value });
    await l.tells(SENSOR, 'sensor', told(before));
    const slug = await l.on('Past', warns(what, after));
    turns(SENSOR, 'sensor', told(after));
    await isDown(HOUR);
    assert.deepEqual([l.acts(), dangers(l), left(slug)], [[], [], [['skipped', 'unseen']]]);
  });

test('house.rules.goes_on: a danger that is found while its rules are held starts them when they are free', async (t) => {
  const { l, turns } = await lab(t, 'leak');
  const slug = await l.on('Danger', warns('leak'));
  await l.moves('elsewhere');
  await l.passes(HOUR, 10 * MINUTE);
  assert.deepEqual(l.holds(slug), ['house_away']);
  turns(SENSOR, 'sensor', { leak: true });
  await l.moves('home');
  await l.passes(MINUTE, 10_000);
  assert.deepEqual([l.holds(slug), l.acts()], [[], ['act power "on"']]);
  assert.equal(dangers(l).length, 1);
});

for (const minutes of [2, 5])
  test(`house.rules.goes_on: warn after exactly ${minutes} minutes of silence even without a rule`, async (t) => {
    const { l } = await lab(t, 'leak');
    const at = l.b.clock.now();
    const part = prt(SENSOR);
    const { acts } = l.b.port('house');
    acts.fallSilent([part], at - minutes * MINUTE);
    l.b.tx((x) => acts.told(x, { part, ability: 'sensor', value: { leak: true }, at, source: 'told' }));
    assert.deepEqual(dangers(l), [
      `Cellar sensor finds water now. I could not hear it for ${minutes} minutes, so it may have begun in that time.`,
    ]);
  });

test('house.rules.goes_on: rearming after a long hold remembers a completed start until the leak ends', async (t) => {
  const { l } = await lab(t, 'leak');
  const slug = await l.on('Danger', warns('leak'));
  await l.tells(SENSOR, 'sensor', { leak: true });
  assert.deepEqual(l.acts(), ['act power "on"']);
  await l.moves('elsewhere');
  await l.passes(HOUR, 10 * MINUTE);
  assert.deepEqual(l.holds(slug), ['house_away']);
  await l.moves('home');
  await l.passes(MINUTE, 10_000);
  assert.deepEqual(l.holds(slug), []);
  assert.equal(l.lab.all(slug).length, 1, 'it is the same leak');
  await l.tells(SENSOR, 'sensor', { leak: false });
  await l.tells(SENSOR, 'sensor', { leak: true });
  assert.equal(l.acts().length, 2, 'a new leak gets a new start');
});

test('house.rules.goes_on: an unfinished wait starts over at renewed observation after a short silence', async (t) => {
  const { l } = await lab(t);
  await l.on('Forgotten', FORGOTTEN);
  await l.tells(HEATER, 'power', 'on', 'switch');
  await l.passes(4 * MINUTE, MINUTE);
  l.driver.isNow(HEATER, 'no_answer');
  await l.passes(4 * MINUTE, MINUTE);
  l.driver.isNow(HEATER, 'ok');
  await l.tells(HEATER, 'power', 'on');
  await l.passes(9 * MINUTE, MINUTE);
  assert.deepEqual(l.acts(), [], 'the time before the silence does not count');
  await l.passes(2 * MINUTE, MINUTE);
  assert.deepEqual(l.acts(), ['act power "on"']);
});

test('house.rules.goes_on: reconnecting without a reading cannot finish an interrupted wait', async (t) => {
  const { l, left } = await lab(t);
  const slug = await l.on('Forgotten', FORGOTTEN);
  await l.tells(HEATER, 'power', 'on', 'switch');
  await l.passes(4 * MINUTE, MINUTE);
  l.driver.isNow(HEATER, 'no_answer');
  await l.passes(5 * MINUTE, MINUTE);
  assert.deepEqual(left(slug), [['skipped', 'changed']]);
  l.driver.isNow(HEATER, 'ok');
  await l.passes(2 * MINUTE, MINUTE);
  assert.deepEqual(l.acts(), [], 'only the connection came back');
  await l.tells(HEATER, 'power', 'on');
  await l.passes(9 * MINUTE, MINUTE);
  assert.deepEqual(l.acts(), [], 'the first reading begins a full wait');
  await l.passes(2 * MINUTE, MINUTE);
  assert.deepEqual(l.acts(), ['act power "on"']);
});

test('house.rules.goes_on: a six-minute hold keeps the later step of a completed start', async (t) => {
  const { l } = await lab(t);
  const slug = await l.on('Forgotten', {
    ...FORGOTTEN,
    then: { after: 3600, do: [{ part: prt(HALL), ability: 'power', value: 'off' }] },
  });
  await l.tells(HEATER, 'power', 'on', 'switch');
  await l.passes(11 * MINUTE, MINUTE);
  assert.deepEqual(l.acts(), ['act power "on"']);
  await l.moves('elsewhere');
  await l.passes(6 * MINUTE, MINUTE);
  assert.deepEqual(l.holds(slug), ['house_away']);
  await l.moves('home');
  await l.passes(50 * MINUTE, MINUTE);
  assert.deepEqual(l.holds(slug), []);
  assert.deepEqual(l.acts(), ['act power "on"'], 'the same start does not run again');
  await l.passes(5 * MINUTE, MINUTE);
  assert.deepEqual(l.acts(), ['act power "on"', 'act power "off"']);
});
