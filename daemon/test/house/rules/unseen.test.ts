import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { UpRecord } from '../../../src/host/up.ts';
import type { Value } from '../../../src/house/model.ts';
import type { HouseRule } from '../../../src/house/rules/types.ts';
import { MINUTE } from '../../support/scheduler-lab.ts';
import { prt } from '../support/fake-house.ts';
import { rulesLab } from '../support/rules-lab.ts';

// R-482, point 3: what is older than the window of a rule starts nothing, also when nobody was there to hear it.

const [HALL, READING, SENSOR, OLD] = [1, 2, 3, 4] as const;
const lightsHall = (when: HouseRule['when']): HouseRule => ({
  when,
  do: [{ part: prt(HALL), ability: 'power', value: 'on' }],
});
const READING_OFF = lightsHall({ state: prt(READING), ability: 'power', is: 'off' });
const warm = (temperature: number): Value => ({ motion: false, temperature });

/** `away`: nobody knows it before a test says it. */
async function lab(t: TestContext) {
  const up: { known: NonNullable<UpRecord['known']> } = { known: { since: 0, away: null } };
  const l = await rulesLab(
    t,
    (d) => {
      d.has(HALL, { name: 'Hall light', kind: 'light', told: { power: 'off' } });
      d.has(READING, { name: 'Reading lamp', kind: 'light', told: { power: 'on' } });
      d.has(SENSOR, { name: 'Hall sensor', kind: 'sensor', told: { sensor: warm(205) } });
      d.has(OLD, { name: 'Old lamp', kind: 'light', told: { power: 'off' }, tells: false });
    },
    up,
  );
  return {
    ...{ l, up },
    /** Somebody does it while nobody listens. */
    turns: (n: number, ability: 'power' | 'sensor', value: Value): void => {
      const part = l.driver.parts.get(prt(n));
      if (part !== undefined) part.told[ability] = value;
    },
    isDown: async (ms: number): Promise<void> => {
      const from = l.b.clock.now();
      up.known = { since: 0, away: { from, until: from + ms } };
      await l.dies(ms);
      await l.passes(25_000, 1_000);
    },
    left: (slug: string) => l.lab.all(slug).map((o) => [o.state, o.reason]),
  };
}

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
