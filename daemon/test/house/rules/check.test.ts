import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json } from '@xinu/proto';
import {
  NO_PLACE,
  ONLY_ON_ARRIVAL,
  OPENS_ON_ARRIVAL,
  checkRule,
  plainRule,
} from '../../../src/house/rules/check.ts';
import { overlaps, touchWords } from '../../../src/house/rules/overlap.ts';
import { allTargets } from '../../../src/house/rules/reach.ts';
import { sunOn, isSunUp, nextSun } from '../../../src/house/rules/sun.ts';
import type { HouseRule, RuleHouse } from '../../../src/house/rules/types.ts';
import { ID, PLACE, smallHouse } from './support.ts';

const h = smallHouse();
const SET = { sun: 'set', offset: 0 } as const;
const ON = { part: ID.HALL, ability: 'power', value: 'on' } as const;

test('house.rules.check: what is wrong is told of the member that was meant, with its form', () => {
  const wrong: [unknown, string, RegExp][] = [
    [{ do: [ON] }, 'rule', /when/],
    [{ when: SET, do: [] }, 'rule', /do/],
    [{ when: { moon: 'full' }, do: [ON] }, 'when', /one of sun, presence/],
    [{ when: { sun: 'set', offset: 11_000 }, do: [ON] }, 'when', /offset/],
    [{ when: { sensor: 'prt_x', what: 'motion', value: true }, do: [ON] }, 'when.sensor', /no such part/],
    [
      { when: { sensor: ID.SENSOR, what: 'motion', op: 'above', value: 3 }, do: [ON] },
      'when',
      /true or false/,
    ],
    [{ when: { sensor: ID.SENSOR, what: 'temperature', value: 3 }, do: [ON] }, 'when', /needs op/],
    [
      { when: { sensor: ID.WINDOW, what: 'motion', value: true }, do: [ON] },
      'when.what',
      /does not tell motion/,
    ],
    [
      { when: { state: ID.HALL, ability: 'lock', is: 'locked' }, do: [ON] },
      'when.ability',
      /no state for lock/,
    ],
    [{ when: { state: ID.HALL, ability: 'power', is: 'warm' }, do: [ON] }, 'when.is', /never that/],
    [{ when: { scene: ID.UPSTAIRS }, do: [ON] }, 'when.scene', /no such scene/],
    [{ when: SET, onlyIf: [{ between: ['22:00', '25:00'] }], do: [ON] }, 'onlyIf.0', /between/],
    [{ when: SET, do: [{ part: ID.HALL }] }, 'do.0', /ability/],
    [{ when: SET, do: [{ ...ON, value: 'dim' }] }, 'do.0', /no such value/],
    [{ when: SET, do: [{ ...ON, part: undefined, group: 'garden' }] }, 'do.0.group', /no such group/],
    [{ when: SET, do: [ON], except: [ID.HALL] }, 'except', /left out at once/],
    [{ when: SET, do: [ON], then: { do: [ON] } }, 'then', /either after or at/],
    [{ when: SET, do: [ON], then: { after: 5, at: 'sunset', do: [ON] } }, 'then', /either after or at/],
  ];
  for (const [rule, field, what] of wrong) {
    const [fault] = checkRule(JSON.parse(JSON.stringify(rule)), h);
    assert.equal(fault?.field, field, JSON.stringify(rule));
    assert.match(fault.what, what);
  }
});

test('house.rules.check: nobody waits for what a speaker never stands at, and it may still be asked of it', () => {
  const plays = ['next', 'radio', 'together', 'step'] as const;
  const house = {
    ...h,
    parts: h.parts.map((p) => (p.id === ID.RADIO ? { ...p, limits: { plays: [...plays] } } : p)),
  };
  const faultOf = (is: Json): string | undefined =>
    checkRule({ when: { state: ID.RADIO, ability: 'media', is }, do: [ON] }, house)[0]?.field;
  const asks = (value: Json, then?: object): unknown => {
    const act = { part: ID.RADIO, ability: 'media', value };
    return then === undefined
      ? { when: SET, do: [act] }
      : { when: SET, do: [ON], then: { ...then, do: [act] } };
  };
  for (const is of ['next', { step: 1 }]) assert.equal(faultOf(is), 'when.is', JSON.stringify(is));
  assert.deepEqual(checkRule(asks('next'), house), []);
  // It asks again when an answer got lost, and a step louder would then be two.
  assert.deepEqual(checkRule(asks({ volume: 20 }), house), []);
  for (const rule of [asks({ step: 1 }), asks({ step: -2 }), asks({ step: 1 }, { after: 60 })]) {
    const [fault] = checkRule(rule, house);
    assert.match(fault?.what ?? '', /\{volume: 0 to 100\}/, JSON.stringify(rule));
  }
  for (const is of ['playing', 'paused', 'radio', 'alone', { volume: 20 }])
    assert.equal(faultOf(is), undefined, JSON.stringify(is));
});

test('house.rules.check: nothing that needs a signature is taken, whatever holds it', () => {
  const guarded: [HouseRule['do'][number], RegExp][] = [
    [{ part: ID.DOOR, ability: 'lock', value: 'unlocked' }, new RegExp(ONLY_ON_ARRIVAL)],
    [{ part: ID.OVEN, ability: 'power', value: 'on' }, new RegExp(OPENS_ON_ARRIVAL)],
    [{ part: ID.HEATING, ability: 'target', value: 300 }, /needs your signature/],
  ];
  for (const [act, words] of guarded)
    for (const rule of [
      { when: SET, do: [act] },
      { when: SET, do: [ON], then: { after: 60, do: [act] } },
    ]) {
      const [fault] = checkRule(rule, h);
      assert.equal(fault?.refused, true);
      assert.match(fault.what, words);
    }
  // Only as the owner arrives: not later, not as one of many, and not by anything else that happens. "Always" is not needed.
  const unlock = { part: ID.DOOR, ability: 'lock', value: 'unlocked' };
  const set = (choice: 'ask' | 'always' | 'never'): RuleHouse => ({
    ...h,
    parts: h.parts.map((p) => (p.id === ID.DOOR ? { ...p, choice } : p)),
  });
  const what = (rule: unknown, choice: 'ask' | 'always' | 'never' = 'ask'): string | undefined =>
    checkRule(rule, set(choice))[0]?.what;
  const arrives = { when: { presence: 'i_arrive' }, do: [unlock] };
  assert.deepEqual([what(arrives), what(arrives, 'always')], [undefined, undefined]);
  assert.match(what(arrives, 'never') ?? '', /to Never/);
  for (const rule of [
    { when: { presence: 'first_arrives' }, do: [unlock] },
    { when: SET, do: [unlock] },
    { when: null, do: [unlock] },
    { when: { presence: 'i_arrive' }, do: [ON], then: { after: 60, do: [unlock] } },
  ])
    assert.equal(what(rule), ONLY_ON_ARRIVAL, JSON.stringify(rule));
});

test('house.rules.check: the sun asks for a place, and what was left out is said', () => {
  const nowhere = smallHouse(null);
  for (const rule of [
    { when: SET, do: [ON] },
    { when: { presence: 'i_leave' }, onlyIf: [{ sun: 'up' }], do: [ON] },
    { when: { presence: 'i_leave' }, do: [ON], then: { at: 'sunset', do: [ON] } },
  ])
    assert.equal(checkRule(rule, nowhere)[0]?.what, NO_PLACE);
  assert.deepEqual(plainRule({ when: { sensor: ID.SENSOR, what: 'motion' }, do: [ON] }).when, {
    ...{ sensor: ID.SENSOR, what: 'motion', value: true },
  });
});

test('house.rules.reach: everything is what may be set with no signature, but for what is left alone and left out', () => {
  const off = [{ group: 'everything', ability: 'power', value: 'off' }] as const;
  const parts = allTargets(off, [ID.FISH], h).map((t) => t.part);
  assert.deepEqual(parts, [ID.HALL, ID.READING, ID.WASHER]);
  const rule: HouseRule = { when: SET, do: [...off], except: [ID.FISH] };
  // The hall light is off already.
  assert.equal(touchWords(rule, h), 'It would turn off Reading lamp and Washer.');
  // A way that nobody has tried yet is no reason to leave a thing out, nor to refuse a rule that names it.
  const untried: RuleHouse = { ...h, parts: h.parts.map((p) => ({ ...p, untried: true })) };
  assert.deepEqual(
    allTargets(off, [ID.FISH], untried).map((t) => t.part),
    parts,
  );
  assert.deepEqual(checkRule({ when: SET, do: [ON] }, untried), checkRule({ when: SET, do: [ON] }, h));
});

test('house.rules.overlap: each rule that sets the same thing is named once, with its start', () => {
  const others = [
    { id: 'a', name: 'Evening lights', rule: { when: SET, do: [ON] } },
    {
      id: 'b',
      name: 'Radio',
      rule: { when: SET, do: [{ part: ID.RADIO, ability: 'media', value: 'playing' }] },
    },
    { id: 'c', name: 'Morning', rule: { when: null, do: [ON] }, starts: 'every day at 07:00' },
  ] satisfies Parameters<typeof overlaps>[1];
  const found = overlaps({ when: { presence: 'i_leave' }, do: [{ ...ON, value: 'off' }] }, others, h);
  assert.deepEqual(
    found.map((o) => o.words),
    [
      'This also sets Hall light, which Evening lights sets at sunset.',
      'This also sets Hall light, which Morning sets every day at 07:00.',
    ],
  );
});

test('house.rules.sun: rise and set fit an almanac, and where it does not set nothing is made up', () => {
  const near = (at: number | null, iso: string): void =>
    assert.ok(at !== null && Math.abs(at - Date.parse(iso)) <= 3 * 60_000, `${String(at)} is not ${iso}`);
  near(sunOn('2026-06-21', 'rise', PLACE), '2026-06-21T02:43:00Z');
  near(sunOn('2026-06-21', 'set', PLACE), '2026-06-21T19:33:00Z');
  near(sunOn('2026-12-21', 'set', PLACE), '2026-12-21T14:54:00Z');
  const south = { lat: -369, lon: 1748, tz: 'Pacific/Auckland' };
  near(sunOn('2026-12-21', 'rise', south), '2026-12-20T16:58:00Z');
  const north = { lat: 696, lon: 190, tz: 'Europe/Oslo' };
  assert.equal(sunOn('2026-12-21', 'rise', north), null);
  assert.equal(nextSun({ sun: 'rise', offset: 0 }, north, Date.UTC(2026, 11, 1))?.day.slice(0, 7), '2027-01');
  const set = sunOn('2026-06-21', 'set', PLACE) ?? 0;
  assert.deepEqual([isSunUp(set - 120_000, PLACE), isSunUp(set + 120_000, PLACE)], [true, false]);
  // An offset over midnight belongs to the day of its sunset, and comes once.
  const late = nextSun({ sun: 'set', offset: 10_800 }, PLACE, Date.parse('2026-06-21T22:10:00Z'));
  assert.equal(late?.day, '2026-06-21');
});
