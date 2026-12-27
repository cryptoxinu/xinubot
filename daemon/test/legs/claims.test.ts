import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { NoticeCard } from '@xinu/proto';
import { periodsNow, setClockRight } from '../../src/engine/periods.ts';
import { ALL, kept } from '../../src/engine/usage.ts';
import { type AtWork, atWork, rest } from '../support/engine-start.ts';
import { DOLLAR, HOUR, type LegsTest, legsLab, legsOfRun } from '../support/legs-lab.ts';

// Whose word is the limit of a run, and who has which claim on the money of a day and a month (L87, rules 4, 5 and 15). It
// is eight in the morning of 15 January when a test begins.

const TO_EVENING = 12 * HOUR;
const TO_MIDNIGHT = 4 * HOUR;
/** From there to eight in the evening of the last day of January. */
const TO_LAST_EVENING = 16 * 24 * HOUR + TO_EVENING;

const cents = (micro: number | undefined): number => Math.round((micro ?? NaN) / 10_000) / 100;
const asks = (w: AtWork, dollars: number) =>
  w.ctx.budget.reserve({
    ...{ runId: w.run.id, stepId: 'more', attempt: 1, priceVersion: 1 },
    amountMicro: dollars * DOLLAR,
  });
/** A request that is out: nobody knows yet what it will cost. */
function out(w: AtWork, dollars: number): string {
  const got = asks(w, dollars);
  assert.ok(got.ok, JSON.stringify(got));
  return got.id;
}
const costs = (w: AtWork, id: string, dollars: number): void =>
  w.ctx.budget.settle(id, {
    ...{ provider: 'p', model: 'm', input: 1, cachedRead: 0, cacheWrite: 0, output: 1, units: {} },
    ...{ requestBytes: 4, costMicro: dollars * DOLLAR, estimated: false },
  });
/** What the limit that stops a request of so much says: its name, what is used of it, and how much it is. */
function stopped(w: AtWork, dollars: number): unknown[] {
  const no = asks(w, dollars);
  assert.ok(!no.ok, 'the request went out');
  return [no.limit, cents(no.spent), cents(no.ceiling)];
}
/** What all legs keep, of the day or the month of now. */
const keeps = (x: LegsTest, of: 'day' | 'month' = 'day'): number =>
  cents(x.store.readTx((r) => kept(r, { ...ALL, period: periodsNow(r, x.clock.now())[of] })));
/** What is spent, held and left. */
const stands = (x: LegsTest, name: 'day' | 'month'): number[] => {
  const l = x.e.budget.report().limits.find((one) => one.limit === name);
  return [cents(l?.spentMicro), cents(l?.heldMicro), cents(l?.leftMicro)];
};
/** Its first leg has cost so much and its next one waits to be opened. */
async function atEnd(x: LegsTest, dollars = 1): Promise<AtWork> {
  const w = await atWork(x);
  x.spend(w.ctx, dollars * DOLLAR);
  x.toEnd(w.ctx);
  x.write(w.ctx);
  return w;
}
const opens = (w: AtWork): void =>
  assert.equal(
    legsOfRun(w.ctx).next(() => undefined),
    null,
  );
async function inSecond(x: LegsTest, dollars = 1): Promise<AtWork> {
  const w = await atEnd(x, dollars);
  opens(w);
  return w;
}
const reads = (w: AtWork): void => w.ctx.commit((t) => void w.ctx.takeInputs(t));

test('legs.latest_word: the limit of a run is what the owner signed or said last, up or down', async (t) => {
  const begin = async (t: TestContext): Promise<{ x: LegsTest; w: AtWork; key: string }> => {
    const x = await legsLab(t);
    const w = await atWork(x);
    return { x, w, key: `run:${w.run.id}` };
  };
  await t.test('a lower word after a signed raise', async (t) => {
    const { x, w, key } = await begin(t);
    x.limit(key, 9);
    x.spend(w.ctx, 3 * DOLLAR);
    assert.deepEqual(stopped(w, 50), ['run', 3, 9]);
    x.say(w.run.threadId, 'Take up to 4 dollars.');
    reads(w);
    assert.deepEqual(stopped(w, 1.01), ['run', 3, 4]);
    // Signed again, and said again: each time the last one counts.
    x.limit(key, 6);
    assert.deepEqual(stopped(w, 50), ['run', 3, 6]);
    x.say(w.run.threadId, 'Take up to 8 dollars.');
    reads(w);
    assert.deepEqual(stopped(w, 50), ['run', 3, 8]);
    x.limit(key, 3.5);
    assert.deepEqual(stopped(w, 0.51), ['run', 3, 3.5]);
  });
  await t.test('a word from before the signature that is read after it', async (t) => {
    const { x, w, key } = await begin(t);
    x.say(w.run.threadId, 'Take up to 4 dollars.');
    x.limit(key, 9);
    reads(w);
    assert.deepEqual(stopped(w, 50), ['run', 0, 9]);
  });
  await t.test('the clock was set back between them', async (t) => {
    const { x, w, key } = await begin(t);
    x.limit(key, 9);
    x.clock.set(-0.5 * HOUR);
    x.say(w.run.threadId, 'Take up to 4 dollars.');
    reads(w);
    assert.deepEqual(stopped(w, 50), ['run', 0, 4]);
  });
  await t.test('words that may be about a price lower a raise, and raise nothing', async (t) => {
    const { x, w, key } = await begin(t);
    x.limit(key, 9);
    x.say(w.run.threadId, 'Do not spend more than 20 dollars.');
    reads(w);
    assert.deepEqual(stopped(w, 50), ['run', 0, 9]);
    x.say(w.run.threadId, 'Do not spend more than 7 dollars.');
    reads(w);
    assert.deepEqual(stopped(w, 50), ['run', 0, 7]);
  });
});

test('legs.claims: at midnight what a later leg kept yesterday takes nothing from an earlier one', async (t) => {
  const x = await legsLab(t, { stepLimit: 3 });
  await x.clock.advance(TO_EVENING);
  const a = await inSecond(x);
  const b = await inSecond(x);
  assert.equal(keeps(x), 2);
  // Two dollars of the month are spent, so it has room for one of the two legs.
  x.limit('month', 3);
  await x.clock.advance(TO_MIDNIGHT);
  assert.deepEqual([keeps(x), keeps(x, 'month')], [1, 1]);
  assert.deepEqual(stands(x, 'month'), [2, 1, 0]);
  assert.deepEqual(stopped(b, 0.1), ['month', 3, 3]);
  x.spend(a.ctx, DOLLAR);
  assert.deepEqual([keeps(x), stands(x, 'month')], [0, [3, 0, 0]]);
});

test('legs.claims: a start gives the money to the leg that was opened first, whichever run began first', async (t) => {
  const x = await legsLab(t, { stepLimit: 3 });
  const a = await atEnd(x, 1);
  const b = await atEnd(x, 0.75);
  opens(b);
  opens(a);
  assert.equal(keeps(x), 1.75);
  // Another day when it starts again, with room for one of them.
  x.limit('day', 1);
  x.clock.set(24 * HOUR);
  const again = await atWork(x, () => x.crash());
  assert.deepEqual([keeps(x), stands(x, 'day')], [0.75, [0, 0.75, 0.25]]);
  assert.equal(again.run.id, b.run.id);
  const { state, waitRef } = x.run(a.run.id);
  assert.deepEqual([state, waitRef], ['needs_owner', 'budget']);
});

test('legs.claims: once a wrong clock is right again, nothing that was spent comes off twice', async (t) => {
  const x = await legsLab(t, { stepLimit: 3 });
  await x.clock.advance(TO_EVENING);
  x.limit('day', 4);
  const a = await inSecond(x);
  x.spend(a.ctx, 0.4 * DOLLAR);
  assert.equal(keeps(x), 0.6);
  // The clock jumps into the next day, and what is spent there is part of the same leg.
  x.clock.set(6 * HOUR);
  x.spend(a.ctx, 0.2 * DOLLAR);
  assert.equal(keeps(x), 0.4);
  x.clock.set(-6 * HOUR);
  x.tx((tx) => setClockRight(tx, x.clock.now()));
  x.limit('day', 4);
  await rest();
  assert.equal(keeps(x), 0.4);
  assert.deepEqual(stands(x, 'day'), [1.6, 0.4, 2]);
});

test('legs.claims: over the end of a month the leg keeps its money in the new one, and a late bill counts in the old one', async (t) => {
  const x = await legsLab(t, { stepLimit: 3 });
  x.clock.set(TO_LAST_EVENING);
  x.limit('month', 4);
  const a = await inSecond(x);
  const open = out(a, 0.6);
  assert.deepEqual(stands(x, 'month'), [1, 1, 2]);
  await x.clock.advance(TO_MIDNIGHT);
  assert.deepEqual(
    [stands(x, 'month'), stands(x, 'day').slice(0, 2)],
    [
      [0, 1, 3],
      [0, 1],
    ],
  );
  const b = await atWork(x);
  assert.deepEqual(stopped(b, 3.1), ['month', 1, 4]);
  costs(a, open, 0.1);
  assert.deepEqual(stands(x, 'month'), [0, 0.9, 3.1]);
  const [january, february] = x.e.budget.report().byDay.slice(-2);
  assert.deepEqual(
    [january, february].map((d) => [d?.day, cents(d?.costMicro)]),
    [
      ['2027-01-31', 1.1],
      ['2027-02-01', 0],
    ],
  );
  x.spend(a.ctx, 0.9 * DOLLAR);
  assert.deepEqual(stands(x, 'month'), [0.9, 0, 3.1]);
});

test('legs.late_bill: one that takes the month before past its mark warns once, and names that month', async (t) => {
  const x = await legsLab(t);
  x.clock.set(TO_LAST_EVENING);
  x.limit('run', 50);
  x.limit('month', 10);
  const w = await atWork(x);
  x.spend(w.ctx, 7.5 * DOLLAR);
  const late = [out(w, 1), out(w, 1)];
  const warned = () =>
    x
      .events('budget.warning')
      .map((e) => [e['scope'], cents(Number(e['spent'])), cents(Number(e['ceiling']))]);
  await x.clock.advance(TO_MIDNIGHT);
  assert.deepEqual(warned(), []);
  costs(w, late[0] ?? '', 0.2);
  // What is still out counts with it, as at any other time.
  assert.deepEqual(warned(), [['month:2027-01', 8.7, 10]]);
  costs(w, late[1] ?? '', 0.8);
  assert.equal(warned().length, 1);
  assert.deepEqual(stands(x, 'month'), [0, 0, 10]);
});

test('legs.card: the figures on the card of waiting work are those of now, and it stays the same card', async (t) => {
  const x = await legsLab(t, { stepLimit: 3 });
  const card = (id: string): { id: string; body: NoticeCard } => {
    const [one, ...more] = x.holds(id);
    assert.ok(one !== undefined && more.length === 0 && one.state === 'open', 'one card, and it is open');
    return { id: one.id, body: one.body as unknown as NoticeCard };
  };
  x.limit('day', 3);
  const w = await atWork(x);
  const outcome = x.leg(w.ctx, { micro: 2 * DOLLAR });
  assert.ok(outcome !== null);
  await w.end(outcome);
  const first = card(w.run.id);
  assert.match(first.body.text, /It has spent \$2\.00 of \$3\.00\. .*: \$2\.00 of \$3\.00\.$/);
  assert.deepEqual(first.body.raise, { limit: 'day', ceilingMicro: 6 * DOLLAR });

  x.limit('day', 2.5);
  await rest();
  const lowered = card(w.run.id);
  assert.equal(lowered.id, first.id);
  assert.match(lowered.body.text, /It has spent \$2\.00 of \$2\.50\. .*: \$2\.00 of \$2\.50\.$/);

  // Other work takes some of what is left.
  const other = await atWork(x);
  x.spend(other.ctx, 0.25 * DOLLAR);
  await rest();
  const less = card(w.run.id);
  assert.match(less.body.text, /It has spent \$2\.00 of \$2\.25\. .*: \$2\.25 of \$2\.50\.$/);
  assert.deepEqual(less.body.raise, { limit: 'day', ceilingMicro: 7 * DOLLAR });

  // That time goes by is no change.
  const updates = x.events('card.updated').length;
  await x.clock.advance(HOUR);
  x.limit('day', 2.5);
  await rest();
  assert.equal(x.events('card.updated').length, updates);
});

test('legs.uncut: a limit that was cut before 0139 is taken from the signed one again, where there is one', async (t) => {
  /** The stored limit of a run after the start that finds it as that state had left it. */
  const after = async (t: TestContext, words: string, signed: number | null, stored: number) => {
    const x = await legsLab(t);
    if (signed !== null) x.limit('run', signed);
    const w = await atWork(x, () => x.say(x.thread(), words));
    x.tx((tx) =>
      tx
        .prepare('UPDATE runs SET budget_micro = ?, limit_seq = NULL WHERE id = ?')
        .run([stored * DOLLAR, w.run.id]),
    );
    const again = await atWork(x, () => x.crash());
    assert.equal(again.run.id, w.run.id);
    return stopped(again, 50);
  };
  await t.test('as it was signed for every run', async (t) => {
    assert.deepEqual(await after(t, 'Sort the archive.', 4, 1), ['run', 0, 4]);
  });
  await t.test('what the owner said for this work comes after that', async (t) => {
    assert.deepEqual(await after(t, 'Sort the archive. Take up to 2 dollars.', 4, 2), ['run', 0, 2]);
  });
  await t.test('without a signed one it stays', async (t) => {
    assert.deepEqual(await after(t, 'Sort the archive.', null, 1), ['run', 0, 1]);
  });
});
