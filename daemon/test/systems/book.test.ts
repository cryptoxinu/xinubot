import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  EMPTY,
  type Ledger,
  type Posted,
  bookForStep,
  bookView,
  paperDays,
  post,
  standing,
} from '../../src/systems/book.ts';
import { StepFailed } from '../../src/systems/failed.ts';
import type { BookPlan } from '../../src/systems/manifest.ts';
import type { OrderIntent, StepResult } from '../../src/systems/result.ts';
import { BOOK } from './samples.ts';

const PLAN = BOOK as unknown as BookPlan;
const HOUR = 3_600_000;
const START = Date.UTC(2026, 0, 5, 12);
const dayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
type Given = Pick<StepResult, 'orders' | 'fills' | 'marks' | 'actions'>;

/** The book over several runs, an hour apart unless it is said otherwise. */
function runs(plan = PLAN) {
  let ledger: Ledger = EMPTY;
  let n = 0;
  return {
    get ledger() {
      return ledger;
    },
    run(r: Given, { hours = n, digest = 'one' } = {}): Posted {
      const now = START + hours * HOUR;
      const posted = post(plan, ledger, r, {
        occurrenceId: `occ${n++}`,
        digest,
        now,
        day: dayOf(now),
        dayOf,
      });
      ({ ledger } = posted);
      return posted;
    },
    at: (hours: number) => START + hours * HOUR - 1,
  };
}
const order = (id: string, more: Partial<OrderIntent> = {}): OrderIntent => ({
  ...{ id, instrument: 'AAA', side: 'buy', quantity: '10', limit: 100, currency: 'USD', ...more },
});
const mark = (instrument: string, price: number, at: number) => ({ instrument, price, at });
const reasonIn = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    if (e instanceof StepFailed) return `${e.reason}: ${e.message}`;
    throw e;
  }
  return '';
};

test('book.orders: each limit refuses by its name, the same id counts once, and a fill has a price of the book', () => {
  const b = runs();
  b.run({ marks: [mark('AAA', 100, b.at(0))], orders: [order('a')] });
  assert.equal(b.ledger.orders.length, 1);
  assert.deepEqual(b.run({ orders: [order('a', { quantity: '20' })] }).orders, [], 'the same id again');
  const refused = (o: OrderIntent): string | undefined => b.run({ orders: [o] }).orders[0]?.refusal;
  assert.equal(refused(order('b', { instrument: 'ZZZ' })), 'not_on_list');
  assert.equal(refused(order('c', { currency: 'EUR' })), 'currency');
  assert.equal(refused(order('d', { quantity: '0' })), 'size');
  assert.equal(refused(order('e', { quantity: '26' })), 'per_order');
  assert.equal(refused(order('f', { side: 'sell' })), 'not_held');
  // 1000 are asked for today already, and 5000 is the most of a day.
  assert.equal(refused(order('g', { quantity: '25' })), undefined);
  assert.equal(refused(order('h', { quantity: '16' })), 'per_day');

  const late = b.at(30);
  const fill = (price: number, at: number): string =>
    reasonIn(() => b.run({ fills: [{ order: 'a', price, at }] }, { hours: 31 }));
  assert.match(fill(100, late), /bad_fill.*no such price/);
  b.run({ marks: [mark('AAA', 101, late)] }, { hours: 30 });
  assert.match(fill(101, late), /outside its limit/);
  assert.match(fill(100, b.at(0)), /before the order/);
  assert.match(
    reasonIn(() =>
      b.run(
        {
          orders: [order('own')],
          fills: [{ order: 'own', price: 99, at: b.at(40) }],
          marks: [mark('AAA', 99, b.at(40))],
        },
        { hours: 41 },
      ),
    ),
    /no such order was open before/,
  );
  const done = b.run(
    { marks: [mark('AAA', 99, b.at(32))], fills: [{ order: 'a', price: 99, at: b.at(32) }] },
    { hours: 33 },
  );
  assert.deepEqual(done.lines, ['On paper: bought 10 AAA at 99.']);
  const s = standing(PLAN, b.ledger);
  // 990 and 10 basis points of it.
  assert.equal(s.cash, 10_000_000_000n - 990_000_000n - 990_000n);
  assert.match(
    reasonIn(() => b.run({ fills: [{ order: 'a', price: 99, at: b.at(32) }] }, { hours: 34 })),
    /no such order was open/,
    'an order is filled once',
  );
});

test('book.orders: over its loss the book takes no new buy, and still sells', () => {
  const plan = { ...PLAN, loss: 300 };
  const b = runs(plan);
  b.run({ marks: [mark('AAA', 100, b.at(0))], orders: [order('a', { quantity: '20' })] });
  b.run({ marks: [mark('AAA', 100, b.at(1))], fills: [{ order: 'a', price: 100, at: b.at(1) }] });
  b.run({ marks: [mark('AAA', 80, b.at(2))] });
  const { orders } = b.run({
    orders: [order('b', { quantity: '1' }), order('c', { side: 'sell', quantity: '5', limit: 70 })],
  });
  assert.deepEqual(
    orders.map((o) => [o.id, o.state, o.refusal]),
    [
      ['b', 'refused', 'loss'],
      ['c', 'open', undefined],
    ],
  );
});

test('book.against: the book stands beside the same money in one instrument, with the same cost', () => {
  const b = runs();
  b.run({ marks: [mark('SPY', 500, b.at(0))] });
  b.run({ marks: [mark('SPY', 550, b.at(1))] });
  const view = bookView(PLAN, b.ledger, 'one');
  assert.equal(view.value, '10000.00');
  // What is left of 10000 after 10 basis points, 10 percent higher.
  const wanted = (10_000 / 1.001) * 1.1;
  assert.ok(Math.abs(Number(view.against?.value) - wanted) < 0.02, view.against?.value);
  assert.equal(view.against?.difference, (10_000 - Number(view.against?.value)).toFixed(2));
});

test('book.actions: a split changes no value, a dividend is cash once, and a jump that nothing explains holds', () => {
  const b = runs();
  const { at } = b;
  b.run({ marks: [mark('AAA', 100, at(0)), mark('SPY', 500, at(0))], orders: [order('a')] });
  b.run({
    marks: [mark('AAA', 100, at(1))],
    fills: [{ order: 'a', price: 100, at: at(1) }],
    orders: [order('low', { limit: 60 })],
  });
  const before = standing(PLAN, b.ledger).value;
  b.run(
    {
      actions: [{ instrument: 'AAA', kind: 'split', ratio: 2, at: at(2) }],
      marks: [mark('AAA', 50, at(2) + 1)],
    },
    { hours: 3 },
  );
  const split = standing(PLAN, b.ledger);
  assert.equal(split.value, before);
  assert.deepEqual([split.held.get('AAA'), [...split.jumped]], [20_000_000n, []]);
  assert.deepEqual(
    split.open.map((o) => [o.quantity, o.limit]),
    [[20_000_000n, 30_000_000n]],
    'an order that waits is one for the new shares, so no stop is crossed by it',
  );
  const dividend = { instrument: 'AAA', kind: 'dividend' as const, amount: 1, at: at(4) };
  b.run({ actions: [dividend] }, { hours: 5 });
  b.run({ actions: [dividend] }, { hours: 6 });
  assert.equal(standing(PLAN, b.ledger).cash - split.cash, 20_000_000n, 'once, whoever says it again');

  // The next price after a dividend is explained by it. The one after that is not.
  b.run({ marks: [mark('AAA', 49, at(7))] }, { hours: 8 });
  const jump = b.run({ marks: [mark('AAA', 25, at(9))] }, { hours: 10 });
  assert.match(jump.lines.join(), /AAA is held: its price moved by more than 40 percent/);
  const held = standing(PLAN, b.ledger);
  assert.equal(held.last.get('AAA')?.price, 49_000_000n, 'its value stays the last good one');
  assert.equal(b.run({ orders: [order('x', { limit: 20 })] }, { hours: 11 }).orders[0]?.refusal, 'jumped');
  b.run({ marks: [mark('AAA', 48, at(12))] }, { hours: 13 });
  assert.equal(standing(PLAN, b.ledger).jumped.size, 0, 'a price near the last good one ends it');
});

test('book.days: the days of a version are its own, and a price that was kept once stays', () => {
  const b = runs();
  b.run({ marks: [mark('AAA', 100, b.at(0))] });
  b.run({ marks: [mark('AAA', 101, b.at(1))] });
  b.run({ marks: [mark('AAA', 102, b.at(24))] }, { hours: 24 });
  assert.equal(paperDays(b.ledger, 'one'), 2);
  b.run({ marks: [mark('AAA', 103, b.at(48))] }, { hours: 48, digest: 'two' });
  assert.deepEqual([paperDays(b.ledger, 'one'), paperDays(b.ledger, 'two')], [2, 1]);
  // The same moment again, with another price: the first one stands, and the day counts for nobody.
  assert.deepEqual(b.run({ marks: [mark('AAA', 1, b.at(48))] }, { hours: 72, digest: 'two' }).entries, []);
  assert.equal(paperDays(b.ledger, 'two'), 1);
  const seen = bookForStep(PLAN, b.ledger) as { marks: { price: number }[] };
  assert.equal(seen.marks[0]?.price, 103);
});
