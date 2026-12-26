import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { NONE } from '../../src/tools/labels.ts';
import { type AtWork, atWork } from '../support/engine-start.ts';
import { DOLLAR, HOUR, type LegsTest, legsLab, waits } from '../support/legs-lab.ts';
import { DEVICE } from '../support/temp-store.ts';

// Long work on a plan (R-584): a leg after a leg is work and no break. When it has waited for more than half an hour, the
// plan goes on only at the word of the owner, in the first run of an order and in one that takes it up again.

const MINUTE = 60_000;
interface Work {
  x: LegsTest;
  w: AtWork;
}
const planned = (t: TestContext): Promise<LegsTest> => legsLab(t, { stepLimit: 2, lane: 'runtime' });
const order = (x: LegsTest): Promise<AtWork> => atWork(x, () => x.say(x.thread(), 'Sort the archive'));

/** The owner has the order done once more, `later` with the tap of a card or with nothing that says so. */
async function takenUp(x: LegsTest, later: number, taps: boolean): Promise<AtWork> {
  const w = await order(x);
  assert.equal(x.leg(w.ctx), null);
  const { id, threadId } = await w.end({ state: 'failed', reason: 'declined' });
  await x.clock.advance(later);
  return atWork(x, () => {
    x.tx((tx) => {
      const body = { code: 'declined', text: 'x', actions: ['ack' as const] };
      const card = tx.putCard({
        kind: 'notice',
        threadId,
        runId: id,
        createdBy: 'engine',
        labels: NONE,
        body,
      });
      if (taps) tx.updateCard(card, { state: 'resolved', resolvedBy: DEVICE });
      assert.ok('runId' in x.e.signals.takeUp(tx, id));
    });
  });
}
const STARTS: readonly [string, (t: TestContext) => Promise<Work>][] = [
  [
    'an order',
    async (t) => {
      const x = await planned(t);
      return { x, w: await order(x) };
    },
  ],
  [
    'an order that is taken up again',
    async (t) => {
      const x = await planned(t);
      return { x, w: await takenUp(x, MINUTE, false) };
    },
  ],
];

/** It waits, as its last leg brought nothing new. */
async function stuck({ x, w }: Work): Promise<void> {
  assert.equal(x.leg(w.ctx, { digest: 'same' }), null);
  const outcome = x.leg(w.ctx, { digest: 'same' }) ?? assert.fail('it goes on');
  await w.end(outcome);
  await waits(x, w.run.id);
}
/** No model answers until then. */
const away =
  (ms: number) =>
  async ({ x, w }: Work): Promise<void> => {
    await w.end({ state: 'needs_owner', needs: 'limit', ref: 'provider', until: x.clock.now() + ms });
    await waits(x, w.run.id);
  };
async function spent({ x, w }: Work): Promise<void> {
  await w.end(x.leg(w.ctx, { micro: 3 * DOLLAR }) ?? assert.fail('it goes on'));
  await waits(x, w.run.id);
}

const ENDS: readonly [
  what: string,
  lane: string,
  wait: (o: Work) => Promise<void>,
  ms: number,
  end: (o: Work) => unknown,
][] = [
  ['a tap on “Go on” after hours', 'runtime', stuck, 3 * HOUR, ({ x, w }) => x.tap(w.run.id, 'go_on')],
  ['a message after hours', 'runtime', stuck, 3 * HOUR, ({ x, w }) => x.say(w.run.threadId, 'Go on')],
  ['a model is back soon', 'runtime', away(20 * MINUTE), 0, ({ x }) => x.clock.advance(20 * MINUTE)],
  ['a model is back after hours', 'native', away(3 * HOUR), 0, ({ x }) => x.clock.advance(3 * HOUR)],
  // A limit that is raised leaves no sign of who did it.
  ['more money soon', 'runtime', spent, 20 * MINUTE, ({ x, w }) => x.limit(`run:${w.run.id}`, 9)],
  ['more money after hours', 'native', spent, 3 * HOUR, ({ x, w }) => x.limit(`run:${w.run.id}`, 9)],
];

test('legs.plan: a leg goes on with the plan, and after a long wait only at the word of the owner', async (t) => {
  for (const [start, begin] of STARTS)
    for (const [what, lane, wait, ms, end] of ENDS)
      await t.test(`${start}: ${what}`, async (t) => {
        const o = await begin(t);
        const { x, w } = o;
        const { id } = w.run;
        assert.equal(w.run.lane, 'runtime');
        assert.equal(x.leg(w.ctx), null);
        assert.deepEqual([x.run(id).lane, x.run(id).leg], ['runtime', 2]);
        await wait(o);
        await x.clock.advance(ms);
        const again = await atWork(x, () => end(o));
        assert.deepEqual([again.run.id, again.run.lane], [id, lane]);
        // Whoever has it now has the next leg too, and a crash right after it changes nothing.
        const next = await atWork(x, () => x.crash());
        assert.deepEqual([next.run.id, next.run.lane], [id, lane]);
        await next.end();
      });
});

test('legs.plan: an order is taken up again with the plan when the owner has just asked for it', async (t) => {
  for (const [taps, lane] of [
    [true, 'runtime'],
    [false, 'native'],
  ] as const) {
    const x = await planned(t);
    const w = await takenUp(x, 24 * HOUR, taps);
    assert.equal(w.run.lane, lane);
    assert.equal(x.leg(w.ctx), null);
    assert.deepEqual([x.run(w.run.id).lane, x.run(w.run.id).leg], [lane, 2]);
    await w.end();
  }
});
