import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { ProposedRule } from '@xinu/proto';
import type { Ability, Value } from '../../../src/house/model.ts';
import { wishIn } from '../../../src/house/rules/habits.ts';
import { textOf } from '../../../src/house/rules/pills.ts';
import { Registry } from '../../../src/registry.ts';
import { findJob } from '../../../src/scheduler/registries.ts';
import { rest } from '../../support/engine-start.ts';
import { DAY, HOUR, MINUTE, NINE } from '../../support/scheduler-lab.ts';
import { type FakeDriver, prt } from '../support/fake-house.ts';
import { rulesLab } from '../support/rules-lab.ts';

const [HALL, READING, DOOR, OVEN, NIGHT, BLIND, HEATING, GARAGE] = [1, 2, 3, 4, 5, 6, 7, 8] as const;
const things = (d: FakeDriver): void => {
  d.has(HALL, { name: 'Hall light', kind: 'light', told: { power: 'off', level: 80 } });
  d.has(READING, { name: 'Reading lamp', kind: 'light', told: { power: 'off', level: 40 } });
  d.has(DOOR, { name: 'Front door', kind: 'lock', told: { lock: 'unlocked' } });
  d.has(OVEN, { name: 'Oven', kind: 'plug', told: { power: 'on' }, limits: { heats: true } });
  d.has(NIGHT, { name: 'Night light', kind: 'light', told: { power: 'off' } });
  d.has(BLIND, { name: 'Blind', kind: 'blind', told: { cover: { position: 0, moving: false } } });
  d.has(HEATING, { name: 'Heating', kind: 'thermostat', told: { target: 200 } });
  d.has(GARAGE, { name: 'Garage', kind: 'garage', told: { cover: { position: 100, moving: false } } });
};
/** From the Monday on which the tests begin, by the clock in Berlin. */
const [MON, TUE, WED, FRI, SAT, SUN] = [0, 1, 2, 4, 5, 6] as const;

async function habitsLab(t: TestContext) {
  const l = await rulesLab(t, things);
  /** The time goes there at once: a day in steps takes the tests seconds. */
  const comes = async (day: number, time: string): Promise<void> => {
    const [hour = 0, minute = 0] = time.split(':').map(Number);
    const at = NINE - 9 * HOUR + day * DAY + hour * HOUR + minute * MINUTE;
    assert.ok(at >= l.b.clock.now(), `${day} ${time} is over`);
    await l.b.clock.jump(at - l.b.clock.now());
    await rest();
  };
  const turns = async (n: number, day: number, time: string, value: Value, by?: 'switch' | 'maker') => {
    await comes(day, time);
    await l.tells(n, typeof value === 'number' ? 'target' : 'power', value, by ?? 'switch');
  };
  return {
    ...{ l, comes, turns },
    /** On at that time, and off again so much later that no two days have it at the same time. */
    evening: async (n: number, day: number, time: string): Promise<void> => {
      await turns(n, day, time, 'on');
      await turns(n, day, `${21 + (day % 3)}:${10 + n}`, 'off');
    },
    /** What is offered now, as its card says it. */
    offers: () =>
      l.b
        .proposals('automation')
        .map(({ id }) => {
          const card = l.b.cards('proposal').findLast((c) => c.body['proposalId'] === id);
          return { id, ...(card?.body['rule'] as unknown as ProposedRule) };
        })
        .filter((o) => o.offer !== undefined),
    habits: () =>
      l.b.read((r) =>
        r.prepare('SELECT part_id, act, refused_at FROM house_habits ORDER BY offered_at').all([]),
      ),
  };
}

test('house.habit: a light turned on by hand around the same time on three weekdays is offered once, one tap makes it a routine, and it then does it', async (t) => {
  const { l, comes, turns, evening, offers } = await habitsLab(t);
  await evening(HALL, MON, '18:38');
  await evening(HALL, TUE, '18:46');
  assert.deepEqual(offers(), [], 'twice is no habit');
  await turns(HALL, WED, '18:41', 'on');
  const [offer, ...more] = offers();
  assert.deepEqual(more, []);
  assert.equal(offer?.offer, 'You turn Hall light on around 18:40. Make it a routine?');
  assert.equal(offer.name, 'Hall light on at 18:40');
  assert.match(textOf(offer.spans), /every weekday at 18:40.*turn on Hall light\.$/i);
  assert.equal(offer.isTapEnough, true);
  assert.equal(l.lab.stored(offer.slug).enabled, false, 'nothing is on before he says so');
  assert.deepEqual(l.acts(), []);

  await l.b.accept(offer.id, { plain: true });
  assert.deepEqual(
    [l.lab.stored(offer.slug).enabled, l.lab.stored(offer.slug).authority],
    [true, { by: 'free' }],
  );
  await turns(HALL, WED, '23:00', 'off');
  await comes(WED + 1, '18:39');
  assert.deepEqual(l.acts(), []);
  await l.passes(2 * MINUTE, MINUTE);
  assert.deepEqual(l.acts(), ['act power "on"']);
  assert.deepEqual(l.lab.runs(), [], 'and no model was asked for any of it');
});

test('house.habit: a tap in the app counts as his hand, and the days of a weekend are a kind of their own', async (t) => {
  const { l, comes, turns, offers } = await habitsLab(t);
  const phone = l.enrolled('Phone');
  const taps = async (day: number, value: 'on' | 'off', time: string): Promise<void> => {
    await comes(day, time);
    l.b.tx((x) =>
      l.b
        .port('houseTalk')
        .do(x, { threadId: l.thread }, [{ part: prt(HALL), ability: 'power', value }], `you:${phone}`),
    );
    await l.passes(200);
  };
  await taps(FRI, 'on', '10:00');
  await turns(HALL, FRI, '20:00', 'off');
  await taps(SAT, 'on', '10:05');
  await turns(HALL, SAT, '21:00', 'off');
  await taps(SUN, 'on', '10:02');
  await turns(HALL, SUN, '22:00', 'off');
  assert.equal(l.is(HALL, 'power'), 'off');
  assert.deepEqual(offers(), [], 'one day of the week and two of a weekend');
  await taps(SUN + 6, 'on', '10:10');
  const [offer] = offers();
  assert.equal(offer?.offer, 'You turn Hall light on around 10:05. Make it a routine?');
  assert.match(textOf(offer.spans), /Saturday and Sunday at 10:05/);
});

test('house.habit: a blind and the heating have words of their own, and one question comes a week', async (t) => {
  const { l, comes, turns, offers, habits } = await habitsLab(t);
  const opens = async (day: number, position: number, time: string): Promise<void> => {
    await comes(day, time);
    await l.tells(BLIND, 'cover', { position, moving: false }, 'switch');
  };
  for (const day of [MON, TUE, WED]) {
    await turns(HEATING, day, '09:30', 215);
    await opens(day, 100, '10:00');
    await turns(HEATING, day, `${12 + day}:00`, 180);
    await opens(day, 0, `${18 + day}:00`);
  }
  assert.deepEqual(
    offers().map((o) => o.offer),
    ['You set Heating to 21.5° around 09:30. Make it a routine?'],
    'the blind waits for its week',
  );
  const [first] = offers();
  for (const day of [MON, TUE, WED]) {
    await turns(HEATING, day + 7, '09:30', 215);
    await opens(day + 7, 100, '10:00');
    await turns(HEATING, day + 7, `${12 + day}:00`, 180);
    await opens(day + 7, 0, `${18 + day}:00`);
  }
  assert.deepEqual(
    offers().map((o) => o.offer),
    ['You open Blind around 10:00. Make it a routine?'],
    'the one that nobody answered gives way to it',
  );
  assert.equal(
    l.b.read((r) => r.prepare('SELECT state FROM proposals WHERE id = ?').get([first?.id ?? '']))?.['state'],
    'lapsed',
  );
  assert.deepEqual(
    habits().map((x) => [x['part_id'], x['act']]),
    [
      [prt(HEATING), 'warmth'],
      [prt(BLIND), 'open'],
    ],
  );
});

test('house.habit: what guards, heats or was told to be left alone is never offered, nor what no hand did, nor another time of day', async (t) => {
  const { l, turns, evening, offers, habits } = await habitsLab(t);
  l.b.tx((x) => x.prepare('UPDATE house_parts SET leave_alone = 1 WHERE id = ?').run([prt(NIGHT)]));
  const TIMES = ['18:00', '18:16', '18:08'];
  for (const day of [MON, TUE, WED]) {
    await turns(HALL, day, '10:00', 'on', 'maker');
    await turns(OVEN, day, '10:20', 'off');
    await turns(NIGHT, day, '10:30', 'on');
    await l.tells(DOOR, 'lock', 'locked', 'switch');
    await l.tells(GARAGE, 'cover', { position: 0, moving: false }, 'switch');
    await l.tells(READING, 'level', 41 + day, 'switch');
    await turns(HALL, day, '15:00', 'off', 'maker');
    await turns(OVEN, day, `${15 + day}:30`, 'on');
    await turns(READING, day, TIMES[day] ?? '', 'on');
    await turns(NIGHT, day, `${19 + day}:00`, 'off');
    await l.tells(READING, 'power', 'off', 'switch');
    await l.tells(DOOR, 'lock', 'unlocked', 'switch');
    await l.tells(GARAGE, 'cover', { position: 100, moving: false }, 'switch');
  }
  assert.deepEqual([offers(), habits()], [[], []]);
  // The same house does offer what is harmless.
  for (const day of [MON, TUE, WED]) await evening(HALL, day + 7, '18:40');
  assert.equal(offers().length, 1);
});

test('house.habit: "Do not offer again" ends it for that act for good, also after a pill, a restart and at another hour', async (t) => {
  const { l, evening, offers, habits } = await habitsLab(t);
  for (const day of [MON, TUE, WED]) await evening(HALL, day, '18:40');
  const [offer] = offers();
  assert.ok(offer !== undefined);
  await l.b.route('PATCH /house/rules/{bot}/{slug}', {
    params: { bot: offer.bot, slug: offer.slug },
    body: {
      ...{ clientOpId: 'op-pill', version: offer.version ?? 0, field: 'do.0' },
      value: { ability: 'level', value: 40 },
    },
  });
  const [changed, ...more] = offers();
  assert.deepEqual(more, []);
  assert.ok(changed !== undefined && changed.id !== offer.id);
  assert.match(textOf(changed.spans), /40%/);
  assert.equal(changed.offer, offer.offer, 'it is an offer still');
  assert.equal(changed.isTapEnough, true);
  await l.b.reject(changed.id);
  assert.deepEqual(offers(), []);
  assert.equal(typeof habits()[0]?.['refused_at'], 'number');
  await l.dies();
  // Five weeks later, when one without an answer would come again.
  for (const day of [MON, TUE, WED]) await evening(HALL, day + 35, '19:30');
  assert.deepEqual(offers(), []);
  for (const day of [MON, TUE, WED]) await evening(READING, day + 42, '19:30');
  assert.deepEqual(
    offers().map((o) => o.name),
    ['Reading lamp on at 19:30'],
    'another lamp is another question',
  );
});

test('house.habit: one that had no answer comes again after a month, and none comes for what a rule sets, on or off', async (t) => {
  const { l, evening, offers } = await habitsLab(t);
  const slug = await l.on('Night', {
    when: { state: prt(NIGHT), ability: 'power', is: 'on' },
    do: [{ part: prt(READING), ability: 'power', value: 'on' }],
  });
  l.b.tx((x) => l.lab.versions.disable(x, { bot: 'primary', slug }));
  for (const day of [MON, TUE, WED]) await evening(READING, day, '18:40');
  assert.deepEqual(offers(), [], 'he has that rule, and has switched it off');
  for (const day of [MON, TUE, WED]) await evening(HALL, day + 7, '18:40');
  const [first] = offers();
  assert.ok(first !== undefined);
  for (const day of [MON, TUE, WED]) await evening(HALL, day + 21, '18:40');
  assert.deepEqual(
    offers().map((o) => o.id),
    [first.id],
    'after two weeks it is not asked again',
  );
  for (const day of [MON, TUE, WED]) await evening(HALL, day + 42, '18:40');
  const [again, ...more] = offers();
  assert.deepEqual(more, []);
  assert.ok(again !== undefined && again.id !== first.id && again.slug !== first.slug);
});

test('house.habit: only what a rule could ask for again is an act', () => {
  const cases: [Ability, Value, Value | null][] = [
    ['power', 'on', 'on'],
    ['cover', 100, 100],
    ['cover', { position: 0, moving: false }, 0],
    ['cover', { position: 0, moving: true }, null],
    ['cover', { position: 40, moving: false }, null],
    ['cover', 'stop', null],
    ['target', 215, 215],
    ['level', 40, null],
    ['media', { play: 'playing', volume: 20 }, null],
    ['mode', 'heat', null],
    ['lock', 'locked', null],
  ];
  for (const [ability, told, wish] of cases)
    assert.equal(wishIn(ability, told), wish, `${ability} ${JSON.stringify(told)}`);
});

test('house.habit: two reconnections in the log and one manual change are not three acts by hand', async (t) => {
  const { l, comes, turns, offers } = await habitsLab(t);
  for (const day of [MON, TUE]) {
    await comes(day, '18:40');
    l.b.port('house').acts.fallSilent([prt(HALL)], l.b.clock.now() - HOUR);
    await l.tells(HALL, 'power', 'on', 'switch');
    await turns(HALL, day, `${21 + day}:00`, 'off');
  }
  await turns(HALL, WED, '18:40', 'on');
  assert.deepEqual(offers(), []);
});

test('house.habit: a Wednesday card counts only the scheduled dates since the log began', async (t) => {
  const { turns, evening, offers } = await habitsLab(t);
  await evening(HALL, MON, '18:38');
  await evening(HALL, TUE, '18:46');
  await turns(HALL, WED, '18:41', 'on');
  assert.equal(
    offers()[0]?.tested,
    'This would have run 3 times in the last 3 days: Monday 18:40, Tuesday 18:40, Wednesday 18:40.',
  );
});

test('house.habit: rejection while the house job is missing still ends that subject for good', async (t) => {
  const { l, evening, offers, habits } = await habitsLab(t);
  for (const day of [MON, TUE, WED]) await evening(HALL, day, '18:40');
  const [offer] = offers();
  assert.ok(offer);
  type Lookup = (this: Registry<string, unknown>, key: string) => unknown;
  const get = Reflect.get(Registry.prototype, 'get') as Lookup;
  const missing = t.mock.method(Registry.prototype, 'get');
  missing.mock.mockImplementation(function (this: Registry<string, unknown>, key: string): unknown {
    if (this.what === 'job of an automation' && key === 'house') return undefined;
    return get.call(this, key);
  });
  assert.equal(findJob('house'), null);
  await l.b.reject(offer.id);
  missing.mock.restore();
  assert.equal(typeof habits()[0]?.['refused_at'], 'number');
  await l.dies();
  for (const day of [MON, TUE, WED]) await evening(HALL, day + 35, '19:30');
  assert.deepEqual(offers(), []);
});
