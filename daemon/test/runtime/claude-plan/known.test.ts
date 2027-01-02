import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  forgetKnown,
  knownOf,
  noteEnd,
  noteRoom,
  timeIn,
  usedPctIn,
} from '../../../src/runtime/claude-plan/known.ts';
import type { PlanRoom } from '../../../src/models/plan-door.ts';
import { resetIn } from '../../../src/runtime/claude-plan/runtime.ts';
import { tempStore } from '../../support/temp-store.ts';

const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;
const [ONE, TWO] = ['acc_one', 'acc_two'];

test('known.used: a share is read only where a frame says it beyond doubt', () => {
  const rows = [
    ['allowed_warning', 0.9, 90],
    ['allowed_warning', 1, 99],
    ['allowed_warning', 90, 90],
    ['allowed', 42, 42],
    ['allowed', 0.9, null],
    ['allowed', undefined, null],
    ['allowed', -3, null],
    ['allowed', 400, null],
    ['allowed', Number.NaN, null],
    // That is for the breaker.
    ['rejected', 1, null],
  ] as const;
  for (const [status, utilization, pct] of rows) {
    const info = { status, ...(utilization === undefined ? {} : { utilization }) };
    assert.equal(usedPctIn(info), pct, `${status} ${String(utilization)}`);
  }
});

test('known.times: seconds, milliseconds and words, and nothing that cannot be a date', () => {
  const at = NOW + HOUR;
  assert.equal(timeIn(at, NOW), at);
  assert.equal(timeIn(at / 1000, NOW), at);
  assert.equal(timeIn(new Date(at).toISOString(), NOW), at);
  for (const odd of ['', 'soon', null, true, {}, -1, NOW * 50]) assert.equal(timeIn(odd, NOW), null);
  assert.equal(resetIn({ status: 'rejected', resetsAt: at }, NOW), at);
  assert.equal(resetIn({ status: 'rejected', resetsAt: NOW - HOUR }, NOW), undefined);
});

test('known.room: the tightest of several limits counts until its time has passed, and each account has its own', (t) => {
  const s = tempStore(t);
  const room = (profile: string): PlanRoom | undefined => s.store.readTx((r) => knownOf(r, profile).room);
  const note = (profile: string, usedPct: number, fullAgainAt: number, now = NOW): void =>
    s.store.tx((tx) => noteRoom(tx, profile, { usedPct, fullAgainAt }, now));
  note(ONE, 80, NOW + HOUR);
  note(ONE, 30, NOW + 50 * HOUR);
  assert.deepEqual(room(ONE), { usedPct: 80, fullAgainAt: NOW + HOUR });
  assert.equal(room(TWO), undefined);
  note(ONE, 31, NOW + 50 * HOUR, NOW + 2 * HOUR);
  assert.deepEqual(room(ONE), { usedPct: 31, fullAgainAt: NOW + 50 * HOUR });
  note(TWO, 10, NOW + HOUR);
  s.store.tx((tx) => forgetKnown(tx, ONE));
  assert.equal(room(ONE), undefined);
  assert.equal(room(TWO)?.usedPct, 10, 'the other one stays');
});

test('known.ends: it is kept since when a date stands still', (t) => {
  const s = tempStore(t);
  const ends = () => s.store.readTx((r) => knownOf(r, ONE).ends);
  const note = (at: number | null, now: number): void => s.store.tx((tx) => noteEnd(tx, ONE, at, now));
  const at = NOW + 100 * HOUR;
  note(at, NOW);
  note(at + 1000, NOW + HOUR);
  assert.deepEqual(ends(), { at, saidAt: NOW });
  note(at + 30 * HOUR, NOW + 2 * HOUR);
  assert.deepEqual(ends(), { at: at + 30 * HOUR, saidAt: NOW + 2 * HOUR });
  note(null, NOW + 3 * HOUR);
  assert.equal(ends(), undefined);
});
