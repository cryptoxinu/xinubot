import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Candidate, balancedOrder, roomOf } from '../../src/model-control/balanced.ts';
import type { ProfileState } from '../../src/models/types.ts';
import { randomFrom } from '../support/temp-store.ts';

const at = (model: string, o: Partial<Candidate> = {}): Candidate => ({
  ...{ ref: { provider: 'one', model }, usable: true, room: null, plan: null },
  ...o,
});
const names = (all: Candidate[], headroomPct?: number): string =>
  balancedOrder(all, headroomPct)
    .map((r) => r.model)
    .join(' ');

test('balanced: the most room first, then the unknown, then what is nearly used up, then what is out', () => {
  const all = [
    at('barred', { usable: false, barred: true, room: 100 }),
    at('out', { usable: false, room: 100 }),
    at('low', { room: 8 }),
    at('unknown'),
    at('half', { room: 50 }),
    at('full', { room: 95 }),
  ];
  assert.equal(names(all), 'full half unknown low out barred', 'the limit before what it bars');
  assert.equal(names(all, 60), 'full unknown low half out barred', "the owner's own share");
  assert.equal(names(all, 0), 'full half low unknown out barred');
});

test('balanced: a small difference moves nothing, and two plans of one vendor do not take turns', () => {
  assert.equal(names([at('a', { room: 71 }), at('b', { room: 78 })]), 'a b');
  const plans = [
    at('plan-1', { plan: 'claude', room: 20 }),
    at('plan-2', { plan: 'claude', room: 90 }),
    at('key', { room: 40 }),
  ];
  assert.equal(names(plans), 'key plan-1 plan-2');
});

test('balanced: where one plan may take over from another, the one that can be used stands for both', () => {
  const plans = [
    at('plan-1', { plan: 'claude', usable: false }),
    at('plan-2', { plan: 'claude', room: 90 }),
    at('key', { room: 40 }),
  ];
  const order = (switches: boolean): string =>
    balancedOrder(plans, undefined, switches)
      .map((r) => r.model)
      .join(' ');
  assert.equal(order(true), 'plan-2 key plan-1');
  assert.equal(order(false), 'key plan-2 plan-1');
});

test('balanced: any candidates have one order, and no pair of them stands otherwise when the others are away', () => {
  const random = randomFrom(40);
  for (let n = 0; n < 2_000; n++) {
    const all = Array.from({ length: 2 + random(6) }, (_, i) =>
      at(`m${i}`, { usable: random(4) > 0, room: random(3) === 0 ? null : random(101) }),
    );
    const share = random(101);
    const order = names(all, share).split(' ');
    assert.deepEqual([...order].sort(), all.map((c) => c.ref.model).sort(), 'each of them once');
    for (const [i, a] of order.entries())
      for (const b of order.slice(i + 1)) {
        const two = all.filter((c) => [a, b].includes(c.ref.model));
        assert.equal(names(two, share), `${a} ${b}`, JSON.stringify({ all, share }));
      }
  }
});

test('balanced: the tightest limit of a sign-in counts, and one of which nothing is known has no share', () => {
  const state = (o: object): ProfileState => ({ ...o }) as ProfileState;
  assert.equal(roomOf(undefined), null);
  assert.equal(roomOf(state({})), null);
  assert.equal(roomOf(state({ quota: { tokens: { left: 5 } } })), null, 'of how many is not said');
  const both = { tokens: { left: 80, of: 100 }, requests: { left: 1, of: 50 } };
  assert.equal(roomOf(state({ quota: both })), 2);
  assert.equal(roomOf(state({ creditLeftMicro: 3, creditMicro: 4 })), 75);
});
