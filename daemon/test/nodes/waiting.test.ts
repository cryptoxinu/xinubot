import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { HouseKind, HouseLimits } from '@xinu/proto';
import { waitsFor } from '../../src/house/far/waiting.ts';
import type { Ability, Value } from '../../src/house/model.ts';

const LONG = 12 * 60 * 60_000;
const SHORT = 10 * 60_000;

const ORDERS: [HouseKind, Ability, Value, number | null, HouseLimits?][] = [
  // Whoever says these goes to bed on them, or comes home to them.
  ['light', 'power', 'off', LONG],
  ['plug', 'power', 'off', LONG, { heats: true }],
  ['lock', 'lock', 'locked', LONG],
  ['thermostat', 'target', 180, LONG],
  // Hours later nobody means these any more.
  ['light', 'power', 'on', SHORT],
  ['light', 'level', 40, SHORT],
  ['lock', 'lock', 'unlocked', SHORT],
  // Of the moment alone.
  ['speaker', 'media', 'playing', null],
  ['vacuum', 'vacuum', 'cleaning', null],
  ['blind', 'cover', 'stop', null],
];

test('offline_is_not_host: how long an order still makes sense for a thing whose Mac is away', () => {
  for (const [kind, ability, value, expected, limits] of ORDERS)
    assert.equal(
      waitsFor({ kind, limits: limits ?? {} }, ability, value),
      expected,
      `${kind} ${JSON.stringify(value)}`,
    );
});
