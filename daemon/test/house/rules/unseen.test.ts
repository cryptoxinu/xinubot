import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { Value } from '../../../src/house/model.ts';
import type { HouseRule } from '../../../src/house/rules/types.ts';
import { HOUR, MINUTE } from '../../support/scheduler-lab.ts';
import { prt } from '../support/fake-house.ts';
import { awayLab } from '../support/rules-lab.ts';

// R-482, point 3: what is older than the window of a rule starts nothing, also when nobody was there to hear it.

const [HALL, READING, SENSOR, OLD] = [1, 2, 3, 4] as const;
const lightsHall = (when: HouseRule['when']): HouseRule => ({
  when,
  do: [{ part: prt(HALL), ability: 'power', value: 'on' }],
});
const READING_OFF = lightsHall({ state: prt(READING), ability: 'power', is: 'off' });
const warm = (temperature: number): Value => ({ motion: false, temperature });

const lab = (t: TestContext) =>
  awayLab(t, (d) => {
    d.has(HALL, { name: 'Hall light', kind: 'light', told: { power: 'off' } });
    d.has(READING, { name: 'Reading lamp', kind: 'light', told: { power: 'on' } });
    d.has(SENSOR, { name: 'Hall sensor', kind: 'sensor', told: { sensor: warm(205) } });
    d.has(OLD, { name: 'Old lamp', kind: 'light', told: { power: 'off' }, tells: false });
  });

test('house.rules.unseen: what turned while the server was down for longer than the window is written and starts nothing, and the log of the rule says why', async (t) => {
  const { l, turns, isDown, left } = await lab(t);
  const slug = await l.on('Evening', READING_OFF);
  turns(READING, 'power', 'off');
  await isDown(30 * MINUTE);
  assert.equal(l.is(READING, 'power'), 'off');
  assert.deepEqual(l.acts(), []);
  assert.deepEqual(left(slug), [['skipped', 'unseen']]);
  // What comes after that is news again.
  await l.tells(READING, 'power', 'on', 'switch');
  await l.tells(READING, 'power', 'off', 'switch');
  assert.deepEqual(l.acts(), ['act power "on"']);
});

test('house.rules.unseen: after a short time down it starts the rule, late but not for nothing', async (t) => {
  const { l, turns, isDown } = await lab(t);
  await l.on('Evening', READING_OFF);
  turns(READING, 'power', 'off');
  await isDown(2 * MINUTE);
  assert.deepEqual(l.acts(), ['act power "on"']);
});

test('house.rules.unseen: a thing that did not answer for longer than the window starts nothing by its first word, and everything by the next', async (t) => {
  const { l, left } = await lab(t);
  const slug = await l.on('Evening', READING_OFF);
  l.driver.isNow(READING, 'no_answer');
  await l.passes(20 * MINUTE, MINUTE);
  l.driver.isNow(READING, 'ok');
  await l.tells(READING, 'power', 'off');
  assert.deepEqual([l.acts(), left(slug)], [[], [['skipped', 'unseen']]]);

  // It is back as it was, and then somebody turns it.
  await l.tells(READING, 'power', 'on', 'switch');
  l.driver.isNow(READING, 'no_answer');
  await l.passes(20 * MINUTE, MINUTE);
  l.driver.isNow(READING, 'ok');
  await l.tells(READING, 'power', 'on');
  await l.tells(READING, 'power', 'off');
  assert.equal(l.acts().length, 1);

  // A short gap in the connection takes nothing away.
  await l.tells(READING, 'power', 'on', 'switch');
  l.driver.isNow(READING, 'no_answer');
  await l.passes(MINUTE);
  l.driver.isNow(READING, 'ok');
  await l.tells(READING, 'power', 'off');
  assert.equal(l.acts().length, 2);
});

test('house.rules.unseen: a line that was crossed while nobody listened can be crossed again', async (t) => {
  const { l, turns, isDown, left } = await lab(t);
  const slug = await l.on(
    'Cold',
    lightsHall({ sensor: prt(SENSOR), what: 'temperature', op: 'below', value: 180 }),
  );
  turns(SENSOR, 'sensor', warm(150));
  await isDown(30 * MINUTE);
  assert.deepEqual([l.acts(), left(slug)], [[], [['skipped', 'unseen']]]);
  await l.tells(SENSOR, 'sensor', warm(205));
  await l.tells(SENSOR, 'sensor', warm(150));
  assert.deepEqual(l.acts(), ['act power "on"']);
});

test('house.rules.unseen: what cannot tell by itself is asked every five minutes, and its answer is news', async (t) => {
  const { l, turns, isDown } = await lab(t);
  await l.on('Old', lightsHall({ state: prt(OLD), ability: 'power', is: 'on' }));
  await l.passes(11 * MINUTE, MINUTE);
  turns(OLD, 'power', 'on');
  await l.passes(6 * MINUTE, MINUTE);
  assert.deepEqual(l.acts(), ['act power "on"']);
  turns(OLD, 'power', 'off');
  await l.passes(6 * MINUTE, MINUTE);
  turns(OLD, 'power', 'on');
  await isDown(30 * MINUTE);
  await l.passes(6 * MINUTE, MINUTE);
  assert.equal(l.acts().length, 1, 'it was asked for half an hour ago the last time');
});

test('house.rules.unseen: a silence began when the thing was last heard, and not when somebody noticed it', async (t) => {
  const { l, left } = await lab(t);
  const slug = await l.on('Evening', READING_OFF);
  const heardAt = l.b.clock.now();
  await l.passes(3 * HOUR, 10 * MINUTE);
  l.driver.isNow(READING, 'no_answer', { heardAt });
  await l.passes(MINUTE);
  await l.tells(READING, 'power', 'off');
  l.driver.isNow(READING, 'ok');
  assert.deepEqual([l.acts(), left(slug)], [[], [['skipped', 'unseen']]]);

  // One that sleeps was not listened to either, and of a minute the rule still hears.
  await l.passes(MINUTE);
  await l.tells(READING, 'power', 'on', 'switch');
  l.driver.isNow(READING, 'sleeping', { heardAt: l.b.clock.now() - 20 * MINUTE });
  await l.tells(READING, 'power', 'off');
  assert.deepEqual(l.acts(), []);
  l.driver.isNow(READING, 'ok');
  await l.tells(READING, 'power', 'on', 'switch');
  l.driver.isNow(READING, 'sleeping', { heardAt: l.b.clock.now() - MINUTE });
  await l.tells(READING, 'power', 'off');
  assert.equal(l.acts().length, 1);
});

test('house.rules.unseen: while the Mac sleeps nobody listens, also when no thing was missed', async (t) => {
  const { l, up, left } = await lab(t);
  const slug = await l.on('Evening', READING_OFF);
  const sleeps = async (ms: number): Promise<void> => {
    await l.passes(5 * MINUTE, MINUTE);
    const from = l.b.clock.now();
    await l.b.clock.jump(ms);
    up.known = { since: 0, away: { from, until: from + ms } };
  };
  await sleeps(5 * HOUR);
  await l.tells(READING, 'power', 'off');
  assert.deepEqual([l.acts(), left(slug)], [[], [['skipped', 'unseen']]]);
  // The next word is news, however soon after the sleep.
  await l.tells(READING, 'power', 'on', 'switch');
  await l.tells(READING, 'power', 'off', 'switch');
  assert.equal(l.acts().length, 1);

  // It is lost a while after the next sleep, and comes back at once. It has been silent for as long as the Mac slept.
  await l.tells(READING, 'power', 'on', 'switch');
  await sleeps(5 * HOUR);
  await l.passes(4 * MINUTE, MINUTE);
  l.driver.isNow(READING, 'no_answer');
  await l.passes(MINUTE);
  await l.tells(READING, 'power', 'off');
  assert.equal(l.acts().length, 1);

  // Hours after a sleep a word is of its own moment.
  l.driver.isNow(READING, 'ok');
  await l.tells(READING, 'power', 'on', 'switch');
  await sleeps(5 * HOUR);
  await l.passes(HOUR, 10 * MINUTE);
  await l.tells(READING, 'power', 'off', 'switch');
  assert.equal(l.acts().length, 2);
});

test('house.rules.unseen: restart keeps an earlier last word supplied by the device', async (t) => {
  const { l, up, left } = await lab(t);
  const slug = await l.on('Evening', READING_OFF);
  const now = l.b.clock.now();
  up.known = { since: 0, away: { from: now - MINUTE, until: now } };
  const part = prt(READING);
  const { acts } = l.b.port('house');
  acts.begins([{ id: part, reach: 'ok', since: now - HOUR }]);
  acts.fallSilent([part], now - HOUR);
  await l.tells(READING, 'power', 'off');
  assert.deepEqual([l.acts(), left(slug)], [[], [['skipped', 'unseen']]]);
});
