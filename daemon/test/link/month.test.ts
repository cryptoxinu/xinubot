import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  LIMIT,
  MOST,
  STEP,
  emptyMonth,
  isSpent,
  limitOf,
  monthOf,
  nextBill,
  spendOf,
} from '../../src/link/month.ts';

const at = (text: string): number => Date.parse(`${text}Z`);
const GB = 1_000_000_000;

test('link.month: the limit is 20 GB, grows by what the owner adds, and never beyond that of the relay', () => {
  const month = { ...emptyMonth(at('2026-12-25T10:00')), bytes: LIMIT - 1 };
  assert.deepEqual([month.month, limitOf(month), isSpent(month)], ['2026-12', 20 * GB, false]);
  assert.equal(isSpent({ ...month, bytes: LIMIT }), true);
  assert.equal(limitOf({ ...month, more: STEP }), 30 * GB);
  assert.equal(limitOf({ ...month, more: 5 * STEP }), MOST);
  assert.equal(limitOf({ ...month, most: 5 * GB }), 5 * GB, 'a relay with less of its own');
});

test('link.month: a month is one of UTC', () => {
  assert.equal(monthOf(at('2026-12-31T23:59')), '2026-12');
  assert.equal(monthOf(at('2027-01-01T00:00')), '2027-01');
});

test('link.month: the estimate goes on at the pace of the month and never beyond the limit', () => {
  const cents = (bytes: number, now: string): number =>
    spendOf({ ...emptyMonth(at(now)), bytes }, at(now)).cents;
  assert.equal(cents(0, '2026-12-25T10:00'), 90, 'at rest');
  // Ten of thirty-one days: 1 GB becomes 3.1 GB of 5 cents.
  assert.equal(cents(GB, '2026-12-11T00:00'), 90 + 16);
  assert.equal(cents(GB, '2026-12-01T00:05'), 90 + 100, 'one file on the first morning');
  assert.equal(cents(15 * GB, '2026-12-05T00:00'), 90 + 100);
  assert.equal(cents(21 * GB, '2026-12-31T00:00'), 90 + 105, 'what has passed is paid for');
});

test('link.month: 10 GB more cost 50 cents, less where the relay ends, nothing where it has ended', () => {
  const now = at('2026-12-25T10:00');
  const more = (m: object): number => spendOf({ ...emptyMonth(now), ...m }, now).moreCents;
  assert.deepEqual([more({}), more({ most: 25 * GB }), more({ more: 2 * STEP })], [50, 25, 0]);
});

test('link.month: the bill comes on its day, and on the last of a shorter month', () => {
  const day = (d: number, now: string): string => new Date(nextBill(d, at(now))).toISOString().slice(0, 10);
  assert.equal(day(14, '2026-12-10T10:00'), '2026-12-14');
  assert.equal(day(14, '2026-12-14T22:00'), '2026-12-14');
  assert.equal(day(14, '2026-12-25T10:00'), '2027-01-14');
  assert.equal(day(31, '2027-02-02T10:00'), '2027-02-28');
});
