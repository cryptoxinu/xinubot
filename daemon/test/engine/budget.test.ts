import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { keepAutomationAudience, markPriorRuns } from '../../src/engine/automation-visibility.ts';
import {
  type LimitName,
  type NewUsage,
  type Refusal,
  LeaseLost,
  type RunContext,
  setAutomationGate,
  setLinkHooks,
} from '../../src/engine/module.ts';
import { storedInputs, writeInputs } from '../../src/engine/run-states.ts';
import {
  type AtWork,
  type EngineTest,
  atWork,
  engineStart,
  phone,
  queueRun,
  rest,
} from '../support/engine-start.ts';
import { CLOCK, type Refused, waitReason } from '../../src/engine/budget.ts';
import { codeIs, randomFrom } from '../support/temp-store.ts';

const DAY = 24 * 60 * 60_000;
const usage = (costMicro: number, o: Partial<NewUsage> = {}): NewUsage => ({
  ...{ provider: 'p', model: 'm', input: 10, cachedRead: 0, cacheWrite: 0, output: 1, units: {} },
  ...{ requestBytes: 40, costMicro, estimated: false },
  ...o,
});
const ask = (
  c: Pick<RunContext, 'run' | 'budget'>,
  amountMicro: number,
  attempt = 1,
): ReturnType<RunContext['budget']['reserve']> =>
  c.budget.reserve({ runId: c.run.id, stepId: 'stp_1', attempt, amountMicro, priceVersion: 1 });
/** Reserves, or fails the test. */
function hold(c: Pick<RunContext, 'run' | 'budget'>, amountMicro: number): string {
  const got = ask(c, amountMicro);
  assert.ok(got.ok, JSON.stringify(got));
  return got.id;
}
const spend = (c: Pick<RunContext, 'run' | 'budget'>, costMicro: number, o: Partial<NewUsage> = {}): void =>
  c.budget.settle(hold(c, costMicro), usage(costMicro, o));
const refused = (c: Pick<RunContext, 'run' | 'budget'>, amountMicro: number): Refusal => {
  const got = ask(c, amountMicro);
  assert.ok(!got.ok, 'it was allowed');
  return got;
};
const sum = (x: EngineTest, sql: string): number =>
  Number(x.store.readTx((r) => r.prepare(sql).get()?.['n']) ?? 0);
const settledSum = (x: EngineTest): number => sum(x, 'SELECT sum(cost_micro) AS n FROM usage');
const heldSum = (x: EngineTest): number =>
  sum(x, "SELECT sum(amount_micro) AS n FROM reservations WHERE state = 'held'");
const dollars = (micro: number): number => micro / 1_000_000;

async function limited(
  t: TestContext,
  o: Partial<Record<string, number>> = {},
  wire?: () => void,
): Promise<EngineTest> {
  const x = await engineStart(t, wire === undefined ? {} : { wire });
  for (const [key, micro] of Object.entries({ day: 1000, month: 100_000, run: 1_000_000, ...o }))
    x.limit(key, dollars(micro ?? 0));
  return x;
}
const automated = (x: EngineTest, slug: string): Promise<AtWork> =>
  atWork(x, () => queueRun(x, { thread: x.thread(), automation: slug }));
function automation(x: EngineTest, slug: string, priority: string): void {
  x.tx((t) =>
    t
      .prepare(
        `INSERT INTO automations (bot, slug, file_sha, version, enabled, priority, provenance, unread_count, failure_count,
           budget_hits, holds, space, per_run_micro, per_day_micro, created_at) VALUES ('primary', ?, 's', 1, 1, ?, 'user', 0, 0, 0, '[]', 'work', 1000000000, 1000000000, 0)`,
      )
      .run([slug, priority]),
  );
}

const textOf = (card?: { body: JsonObject }): string => JSON.stringify(card?.body['text']);

test('budget.property', async (t) => {
  for (const seed of [1, 2, 3, 4])
    await t.test(`seed ${seed}`, async (t) => {
      const random = randomFrom(seed);
      const x = await limited(t, { day: 1000, run: 700 });
      const root = await atWork(x);
      const children: AtWork[] = [];
      for (let i = 0; i < 2; i++)
        children.push(
          await atWork(x, () =>
            queueRun(x, { thread: x.thread(), parent: root.run.id, source: 'delegate', attended: true }),
          ),
        );
      const all = [root, ...children];
      const open: { c: RunContext; id: string; amount: number }[] = [];
      let counted = 0;
      for (let i = 0; i < 150; i++) {
        const c = all[random(3)]?.ctx ?? root.ctx;
        if (random(5) < 3) {
          // A fail-over reserves its second attempt while the first is still open.
          for (let attempt = 1; attempt <= 1 + random(2); attempt++) {
            const amount = 1 + random(60);
            const got = ask(c, amount, attempt);
            if (got.ok) open.push({ c, id: got.id, amount });
          }
        } else {
          const [one] = open.splice(random(Math.max(1, open.length)), 1);
          if (one === undefined) continue;
          const cost = random(4) === 0 ? null : random(one.amount + 1);
          one.c.budget.settle(one.id, cost === null ? null : usage(cost));
          counted += cost ?? 0;
        }
        const total = settledSum(x) + heldSum(x);
        assert.ok(total <= 700, `${total} after ${i} steps`);
        assert.equal(settledSum(x), counted);
      }
      assert.ok(counted > 0);
      for (const w of [...children, root]) await w.end();
      assert.equal(heldSum(x), 0);
    });
  await t.test('a call that cost more than its estimate', async (t) => {
    const x = await limited(t, { day: 100 });
    const w = await atWork(x);
    const first = hold(w.ctx, 50);
    const second = hold(w.ctx, 40);
    w.ctx.budget.settle(first, usage(75));
    assert.equal(settledSum(x), 75);
    assert.equal(refused(w.ctx, 1).limit, 'day');
    w.ctx.budget.settle(second, null);
    assert.equal(refused(w.ctx, 26).spent, 75);
    hold(w.ctx, 25);
    // A result that comes again counts once.
    w.ctx.budget.settle(first, usage(75));
    assert.equal(settledSum(x), 75);
    await w.end();
  });
});

test('budget.wait: little left, nothing left and closed are three reasons', () => {
  const day = (o: Partial<Refused>): string =>
    waitReason({ ok: false, limit: 'day', scope: 'day:2026-09-26', spent: 3, ceiling: 5, ...o });
  assert.deepEqual(
    [day({}), day({ spent: 5 }), day({ spent: 6 }), day({ mark: 80 }), day({ unsure: 'restore', spent: 5 })],
    ['budget', 'budget_spent', 'budget_spent', 'budget_closed', 'budget_closed'],
  );
  // Nobody has set it yet, or the time is not known: nothing is spent, and still nothing goes out.
  assert.equal(day({ scope: 'day', spent: 0, ceiling: 0 }), 'budget_closed');
  assert.equal(day({ scope: CLOCK, spent: 0, ceiling: 0 }), 'budget_closed');
});

test('budget.cases', async (t) => {
  await t.test('a price is needed, and per-item services reserve what they may cost', async (t) => {
    const x = await limited(t);
    const w = await atWork(x);
    const q = { runId: w.run.id, stepId: 's', attempt: 1 };
    assert.throws(
      () => w.ctx.budget.reserve({ ...q, amountMicro: 5, priceVersion: undefined as unknown as number }),
      codeIs('price_unknown'),
    );
    assert.throws(
      () => w.ctx.budget.reserve({ ...q, amountMicro: NaN, priceVersion: 1 }),
      codeIs('price_unknown'),
    );
    const id = hold(w.ctx, 900);
    assert.equal(refused(w.ctx, 200).limit, 'day');
    w.ctx.budget.settle(id, usage(100, { units: { search: 1 } }));
    hold(w.ctx, 200);
    await w.end();
  });
  await t.test('a hold keeps whom it asks, and one left by a crash is counted there', async (t) => {
    const x = await limited(t);
    const w = await atWork(x);
    const got = w.ctx.budget.reserve({
      ...{ runId: w.run.id, stepId: 'stp_1', attempt: 2, amountMicro: 300, priceVersion: 7 },
      ...{ provider: 'p', model: 'm', profile: 'acc_1', requestBytes: 40 },
    });
    assert.ok(got.ok);
    await x.crash();
    const read = (sql: string): unknown[] =>
      x.store.readTx((r) => r.prepare(sql).all()).map((r) => ({ ...r }));
    assert.deepEqual(read('SELECT id, provider, model, profile, price_version, state FROM reservations'), [
      { id: got.id, provider: 'p', model: 'm', profile: 'acc_1', price_version: 7, state: 'settled' },
    ]);
    assert.deepEqual(
      read(
        'SELECT reservation_id, provider, model, profile, request_bytes, attempt, cost_micro, estimated FROM usage',
      ),
      [
        {
          ...{ reservation_id: got.id, provider: 'p', model: 'm', profile: 'acc_1' },
          ...{ request_bytes: 40, attempt: 2, cost_micro: 300, estimated: 1 },
        },
      ],
    );
  });
  await t.test('a refusal that is taken as free', async (t) => {
    const x = await limited(t);
    const w = await atWork(x);
    const free = { input: 0, output: 0, estimated: true };
    assert.deepEqual(x.e.budget.report().assumedFree, { count: 0, wouldCostMicro: 0 });
    w.ctx.budget.settle(hold(w.ctx, 300), usage(0, { ...free, assumedFreeMicro: 300 }));
    w.ctx.budget.settle(hold(w.ctx, 200), usage(0, { ...free, assumedFreeMicro: 200 }));
    spend(w.ctx, 100);
    assert.equal(settledSum(x), 100);
    assert.deepEqual(x.e.budget.report().assumedFree, { count: 2, wouldCostMicro: 500 });
    await w.end();
  });
  await t.test('what was reckoned here says so', async (t) => {
    const x = await limited(t);
    const w = await atWork(x);
    spend(w.ctx, 100);
    spend(w.ctx, 30, { provider: 'q', estimated: true });
    const { byBot, byProvider, byDay } = x.e.budget.report();
    assert.deepEqual(byProvider, [
      { provider: 'p', costMicro: 100 },
      { provider: 'q', costMicro: 30, estimated: true },
    ]);
    assert.deepEqual(byBot, [{ bot: 'primary', costMicro: 130, estimated: true }]);
    assert.deepEqual(
      byDay.slice(-2).map((d) => [d.costMicro, d.estimated]),
      [
        [0, undefined],
        [130, true],
      ],
    );
    await w.end();
  });
  await t.test('the lines of a thread that is private to another device', async (t) => {
    const x = await limited(t);
    const thread = x.thread();
    x.tx((tx) => tx.prepare('UPDATE threads SET private_to = ? WHERE id = ?').run(['dev_phone', thread]));
    const secret = await atWork(x, () => x.say(thread, 'Hello'));
    spend(secret.ctx, 30, { provider: 'other' });
    await secret.end();
    const open = await atWork(x);
    spend(open.ctx, 50);
    await open.end();
    const seen = (device?: string): unknown[] => {
      const { byBot, byProvider, byDay, limits } = x.e.budget.report(device);
      return [
        ...[byBot.map((b) => b.costMicro), byProvider.map((p) => p.provider)],
        ...[byDay.at(-1)?.costMicro, limits.find((l) => l.limit === 'day')?.spentMicro],
      ];
    };
    assert.deepEqual(seen(), [[80], ['p', 'other'], 80, 80]);
    assert.deepEqual(seen('dev_phone'), seen());
    // What counts against a limit is the owner's whole spending, so the sums stay as they are.
    assert.deepEqual(seen('dev_mac'), [[50], ['p'], 80, 80]);
  });
  await t.test('a settlement that failed ends the run, and nothing repeats it', async (t) => {
    const x = await limited(t);
    const w = await atWork(x);
    const id = hold(w.ctx, 300);
    assert.throws(() => w.ctx.budget.settle(id, usage(NaN)));
    assert.equal(heldSum(x), 300);
    const run = await w.end({ state: 'failed', reason: 'accounting_failed' });
    assert.deepEqual([run.state, run.stateReason], ['failed', 'accounting_failed']);
    assert.deepEqual([heldSum(x), settledSum(x)], [0, 300]);
    await x.clock.advance(60 * 60_000);
    assert.equal(sum(x, 'SELECT count(*) AS n FROM runs'), 1);
    assert.equal(x.worker.seen.length, 1);
  });
  await t.test('a release that comes late', async (t) => {
    const x = await limited(t);
    const w = await atWork(x);
    const [unused, used, billed] = [hold(w.ctx, 300), hold(w.ctx, 200), hold(w.ctx, 100)];
    w.ctx.budget.settle(billed, usage(100, { estimated: true }));
    x.e.cancel(w.run.id, 'owner');
    await w.end();
    // Nobody could say yet whether they had gone out, so both count in full.
    assert.deepEqual([settledSum(x), x.run(w.run.id).spentMicro], [600, 600]);
    w.ctx.budget.settle(unused, null);
    assert.deepEqual([settledSum(x), x.run(w.run.id).spentMicro], [300, 300]);
    assert.deepEqual(x.events('usage.recorded').at(-1)?.['totals'], {
      ...{ runMicro: 300, botDayMicro: 300, dayMicro: 300, monthMicro: 300 },
    });
    // Once, and never for a hold whose cost its own caller has stated.
    w.ctx.budget.settle(unused, null);
    w.ctx.budget.settle(billed, null);
    assert.equal(settledSum(x), 300);
    assert.throws(() => w.ctx.budget.settle(used, usage(1)), LeaseLost);
    const other = await atWork(x);
    assert.throws(() => other.ctx.budget.settle(used, null), codeIs('invalid_argument'));
    await other.end();
  });
  await t.test('a crash between the request and its usage row', async (t) => {
    const x = await limited(t);
    phone(x, 'UTC');
    const w = await atWork(x);
    const at = x.clock.now();
    hold(w.ctx, 300);
    x.e.queue.close();
    await x.clock.jump(DAY);
    await x.crash();
    const [row, ...more] = x.store.readTx((r) => r.prepare('SELECT * FROM usage').all());
    assert.deepEqual([row?.['cost_micro'], row?.['estimated'], row?.['created_at'], more], [300, 1, at, []]);
    assert.equal(heldSum(x), 0);
    const { byDay } = x.e.budget.report();
    assert.deepEqual(
      byDay.slice(-2).map((d) => d.costMicro),
      [300, 0],
    );
  });
  await t.test('the share of the month for work without the owner', async (t) => {
    const x = await limited(t, { day: 10_000, month: 1000 });
    const alone = await atWork(x, () => queueRun(x, { thread: x.thread(), source: 'webhook' }));
    spend(alone.ctx, 600);
    const no = refused(alone.ctx, 1);
    assert.deepEqual([no.limit, no.spent, no.ceiling], ['unattended_month', 600, 600]);
    const owner = await atWork(x);
    spend(owner.ctx, 400);
    assert.equal(refused(owner.ctx, 1).limit, 'month');
    await owner.end();
    const ended = await alone.end({ state: 'out_of_budget', limit: 'unattended_month' });
    assert.deepEqual([ended.state, ended.stateReason], ['out_of_budget', 'unattended_month']);
  });
  await t.test('one notice at the notice mark, and one when it is reached', async (t) => {
    const x = await limited(t);
    const w = await atWork(x);
    spend(w.ctx, 790);
    assert.deepEqual(x.events('budget.warning'), []);
    for (let i = 0; i < 5; i++) spend(w.ctx, 10);
    assert.deepEqual(
      x.events('budget.warning').map((e) => [e['limit'], e['spent']]),
      [['day', 800]],
    );
    for (let i = 0; i < 3; i++) refused(w.ctx, 500);
    assert.deepEqual(
      x.events('budget.reached').map((e) => e['limit']),
      ['day'],
    );
    assert.deepEqual(
      x.cards('notice').map((c) => c.body['code']),
      ['budget_warning', 'budget_reached'],
    );
    assert.equal(
      x.cards('notice')[0]?.body['text'],
      'The daily spending limit is nearly used up: $0.00 of $0.00.',
      'of the present day no date is said',
    );
    // Only a signature raises a limit, so the button leads to where one is given.
    const { actions, opens } = x.cards('notice')[1]?.body ?? {};
    assert.deepEqual(
      { actions, opens },
      { actions: ['open', 'ack'], opens: { place: 'editor_at', values: { limit: 'day' } } },
    );
    await w.end();
  });
  await t.test('a refused second opinion leaves run inputs and the next daily notice alone', async (t) => {
    const x = await limited(t);
    const w = await atWork(x);
    const { id: runId } = await w.end();
    const inputs = [{ kind: 'limit', limit: 'run', amountMicro: 10 }] as const;
    x.tx((tx) => writeInputs(tx, runId, inputs));
    const result = x.e.budget.beside().reserve({
      runId,
      stepId: 'second:card:1',
      attempt: 1,
      amountMicro: 1001,
      priceVersion: 1,
    });
    assert.deepEqual(result, { ok: false, limit: 'day', spent: 0, ceiling: 1000 });
    assert.deepEqual(
      x.store.readTx((r) => storedInputs(r, runId)),
      inputs,
    );
    assert.deepEqual(x.cards('notice'), []);
    const next = await atWork(x);
    assert.equal(refused(next.ctx, 1001).limit, 'day');
    const { actions, opens } = x.cards('notice')[0]?.body ?? {};
    assert.deepEqual(
      { actions, opens },
      { actions: ['open', 'ack'], opens: { place: 'editor_at', values: { limit: 'day' } } },
    );
    await next.end();
  });
  await t.test('each priority stops at its mark', async (t) => {
    const x = await limited(t, {}, () => setAutomationGate(() => null));
    const works: Record<string, AtWork> = {};
    for (const p of ['low', 'normal', 'high']) {
      automation(x, p, p);
      works[p] = await automated(x, p);
    }
    const owner = await atWork(x);
    const answers = (): unknown[] =>
      ['low', 'normal', 'high'].map((p) => {
        const c = works[p]?.ctx ?? owner.ctx;
        const got = ask(c, 1);
        if (got.ok) c.budget.settle(got.id, null);
        return got.ok ? 'ok' : (got.mark ?? 'ceiling');
      });
    spend(owner.ctx, 799);
    assert.deepEqual(answers(), ['ok', 'ok', 'ok']);
    spend(owner.ctx, 1);
    assert.deepEqual(answers(), [80, 'ok', 'ok']);
    assert.match(textOf(x.cards('notice').at(-1)), /80 percent/);
    spend(owner.ctx, 100);
    assert.deepEqual(answers(), [80, 90, 'ok']);
    spend(owner.ctx, 100);
    assert.deepEqual(answers(), ['ceiling', 'ceiling', 'ceiling']);
    // It never sent a request, so it does not count as a budget that was used up.
    const low = await works['low']?.end({ state: 'out_of_budget', limit: 'day' });
    assert.equal(low?.stateReason, 'day.no_request');
    for (const w of [works['normal'], works['high'], owner]) await w?.end();
  });
  await t.test('the narrower limits, and a raise', async (t) => {
    const x = await limited(t, { run: 50, 'bot_day:primary': 80, 'automation:primary/digest': 30 }, () =>
      setAutomationGate(() => null),
    );
    const a = await automated(x, 'digest');
    assert.equal(refused(a.ctx, 31).limit, 'automation' satisfies LimitName);
    const w = await atWork(x);
    assert.equal(refused(w.ctx, 51).limit, 'run');
    const waits = await w.end({ state: 'out_of_budget', limit: 'run' });
    // Fifty are left of it, and that is too little for this.
    assert.deepEqual([waits.state, waits.needs, waits.stateReason], ['needs_owner', 'limit', 'budget']);
    x.limit(`run:${w.run.id}`, dollars(60));
    await rest();
    assert.equal(x.worker.seen.at(-1)?.resumed?.by, 'limit');
    assert.equal(x.run(w.run.id).state, 'succeeded');
    const v = await atWork(x);
    spend(v.ctx, 45);
    await v.end();
    const u = await atWork(x);
    assert.equal(refused(u.ctx, 40).limit, 'bot_day');
    for (const r of [a, u]) await r.end();
    // Each notice names its limit as the owner signs it, and that of one task the task and how much it is now.
    assert.deepEqual(
      x.cards('notice').map((c) => (c.body['opens'] as { values: unknown } | undefined)?.values),
      [
        { limit: 'automation:primary/digest' },
        { limit: 'run', run: w.run.id, ceilingMicro: 50 },
        { limit: 'bot_day:primary' },
      ],
    );
  });
  await t.test('nobody raises it', async (t) => {
    const x = await limited(t, { day: 10 });
    const w = await atWork(x);
    refused(w.ctx, 11);
    await w.end({ state: 'out_of_budget', limit: 'day' });
    // At midnight there is room again; a limit of the run itself has no such moment.
    x.limit('day', dollars(5));
    x.limit('month', dollars(5));
    await x.clock.jump(DAY);
    await rest();
    const run = x.run(w.run.id);
    assert.deepEqual([run.state, run.stateReason], ['out_of_budget', 'day.no_request']);
  });
  await t.test('at a pace that would take ages the limit has no date', async (t) => {
    const x = await limited(t, { month: 100_000_000 });
    phone(x, 'UTC');
    const w = await atWork(x);
    spend(w.ctx, 1);
    await w.end();
    await x.clock.jump(DAY);
    const month = x.e.budget.report().limits.find((l) => l.limit === 'month');
    assert.deepEqual([month?.spentMicro, month?.leftMicro, month?.reachedOn], [1, 99_999_999, undefined]);
  });
  await t.test('pace, credit and the sums', async (t) => {
    const x = await limited(t, { day: 1_000_000, month: 2000 });
    phone(x, 'UTC');
    x.tx((tx) =>
      tx
        .prepare(
          "INSERT INTO credits (provider, loaded_micro, loaded_at, created_at) VALUES ('p', 1000, ?, 0)",
        )
        .run([x.clock.now()]),
    );
    // The clock stands at the 15th; seven days of 100 make the month reach 2,000 on the 28th or later.
    let total = 0;
    for (let i = 0; i < 7; i++) {
      const w = await atWork(x);
      for (const cost of [60, 40]) {
        spend(w.ctx, cost, i === 6 ? { provider: 'q' } : {});
        total += cost;
      }
      await w.end();
      await x.clock.jump(DAY);
    }
    const r = x.e.budget.report();
    const month = r.limits.find((l) => l.limit === 'month');
    assert.deepEqual([month?.spentMicro, month?.leftMicro], [700, 1300]);
    assert.equal(month?.reachedOn, undefined, '13 days from the 22nd is another month');
    x.limit('month', dollars(1100));
    const today = new Date(x.clock.now());
    const reached = new Date(today.getTime() + 4 * DAY).toISOString().slice(0, 10);
    assert.equal(x.e.budget.report().limits.find((l) => l.limit === 'month')?.reachedOn, reached);
    assert.equal(total, settledSum(x));
    assert.deepEqual(r.byProvider, [
      { provider: 'p', costMicro: 600 },
      { provider: 'q', costMicro: 100 },
    ]);
    assert.deepEqual([r.zone, r.byBot], ['UTC', [{ bot: 'primary', costMicro: 700 }]]);
    assert.deepEqual(r.credits, [{ provider: 'p', loadedMicro: 1000, leftMicro: 400 }]);
    assert.equal(r.byDay.length, 31);
    assert.deepEqual(
      r.byDay.slice(-8).map((d) => d.costMicro),
      [100, 100, 100, 100, 100, 100, 100, 0],
    );
    const credits = (): unknown[] => x.events('budget.warning').filter((e) => e['limit'] === 'credit');
    assert.deepEqual(credits(), []);
    const w = await atWork(x);
    spend(w.ctx, 200);
    spend(w.ctx, 10);
    assert.equal(credits().length, 1);
    assert.ok(x.cards('notice').some((c) => c.body['code'] === 'credit_low'));
    await w.end();
  });
});

test('budget.report: both threads protect the name and its limit, even after removal', async (t) => {
  const x = await limited(t, { 'automation:primary/digest': 100 }, () => setAutomationGate(() => null));
  automation(x, 'digest', 'normal');
  const own = x.thread();
  const work = await automated(x, 'digest');
  spend(work.ctx, 30);
  await work.end();
  const names = (device: string) => {
    const report = x.e.budget.report(device);
    return [
      report.byAutomation.map((a) => a.automation),
      report.limits.filter((l) => l.limit === 'automation').map((l) => l.scope),
    ];
  };
  const visible = [['digest'], ['primary/digest']];
  assert.deepEqual(names('dev_mac'), visible);
  x.tx((tx) => tx.prepare('UPDATE threads SET private_to = ? WHERE id = ?').run(['dev_phone', own]));
  for (const [origin, delivery] of [
    [work.run.threadId, own],
    [own, work.run.threadId],
  ] as const) {
    x.tx((tx) =>
      tx
        .prepare("UPDATE automations SET origin_thread = ?, thread_id = ? WHERE slug = 'digest'")
        .run([origin, delivery]),
    );
    assert.deepEqual(names('dev_mac'), [[], []]);
    assert.deepEqual(names('dev_phone'), visible);
  }
  x.tx((tx) => {
    keepAutomationAudience(tx, 'primary', 'digest');
    tx.prepare("DELETE FROM automations WHERE slug = 'digest'").run([]);
  });
  assert.deepEqual(names('dev_mac'), [[], []]);
  assert.deepEqual(names('dev_phone'), visible);
});

test('budget.report: the sole owner of a legacy removal can still read its costs', async (t) => {
  const x = await limited(t, { 'automation:primary/digest': 100 }, () => setAutomationGate(() => null));
  const work = await automated(x, 'digest');
  spend(work.ctx, 30);
  await work.end();
  x.tx((tx) =>
    tx
      .prepare('INSERT INTO meta (key,value,created_at) VALUES (?,?,?)')
      .run(['automation_audience:primary/digest', JSON.stringify(['dev_phone', null]), x.clock.now()]),
  );
  const phone = x.e.budget.report('dev_phone');
  assert.deepEqual(
    phone.byAutomation.map((a) => a.costMicro),
    [30],
  );
  assert.ok(phone.limits.some((l) => l.scope === 'primary/digest'));
  assert.deepEqual(x.e.budget.report('dev_mac').byAutomation, []);
  x.tx((tx) =>
    tx
      .prepare('UPDATE meta SET value = ? WHERE key = ?')
      .run([JSON.stringify(['dev_phone', 'dev_mac']), 'automation_audience:primary/digest']),
  );
  assert.deepEqual(x.e.budget.report('dev_phone').byAutomation, []);
});

test('budget.report: a rollback after creation keeps new costs visible through removal', async (t) => {
  const x = await limited(t, { 'automation:primary/digest': 100 }, () => setAutomationGate(() => null));
  const createdAt = x.clock.now() + 60000;
  x.tx((tx) => markPriorRuns(tx, { bot: 'primary', slug: 'digest', createdAt }));
  automation(x, 'digest', 'normal');
  x.tx((tx) => tx.prepare("UPDATE automations SET created_at = ? WHERE slug = 'digest'").run([createdAt]));
  const work = await automated(x, 'digest');
  spend(work.ctx, 30);
  await work.end();
  const costs = () => x.e.budget.report('dev_mac').byAutomation.map((a) => a.costMicro);
  assert.deepEqual(costs(), [30]);
  x.tx((tx) => {
    keepAutomationAudience(tx, 'primary', 'digest');
    tx.prepare("DELETE FROM automations WHERE slug = 'digest'").run([]);
  });
  assert.deepEqual(costs(), [30]);
});

test('budget.report: only visible runs count by slug, but its signed balance spans owners', async (t) => {
  const x = await limited(t, { 'automation:primary/digest': 100 }, () => setAutomationGate(() => null));
  const bill = async (owner: string | null, cost: number): Promise<void> => {
    automation(x, 'digest', 'normal');
    const thread = x.thread();
    x.tx((tx) => {
      tx.prepare('UPDATE threads SET private_to = ? WHERE id = ?').run([owner, thread]);
      tx.prepare("UPDATE automations SET origin_thread = ?, created_at = ? WHERE slug = 'digest'").run([
        thread,
        x.clock.now(),
      ]);
    });
    const work = await automated(x, 'digest');
    spend(work.ctx, cost);
    await work.end();
  };
  const remove = (): void =>
    x.tx((tx) => {
      keepAutomationAudience(tx, 'primary', 'digest');
      tx.prepare("DELETE FROM automations WHERE slug = 'digest'").run([]);
    });
  const costs = (device: string): number[] => {
    const report = x.e.budget.report(device);
    assert.equal(
      report.limits.some((l) => l.scope === 'primary/digest'),
      false,
    );
    return report.byAutomation.map((a) => a.costMicro);
  };
  await bill('dev_phone', 10);
  remove();
  await bill('dev_mac', 20);
  assert.deepEqual(costs('dev_phone'), [10]);
  assert.deepEqual(costs('dev_mac'), [20]);
  assert.deepEqual(costs('dev_other'), []);
  remove();
  await bill(null, 30);
  assert.deepEqual(costs('dev_phone'), [40]);
  assert.deepEqual(costs('dev_mac'), [50]);
  assert.deepEqual(costs('dev_other'), [30]);
  assert.equal(x.e.budget.report().limits.find((l) => l.scope === 'primary/digest')?.spentMicro, 60);
});

test('budget.report: an old shared run with unknown creation thread stays hidden on reuse', async (t) => {
  const x = await limited(t, { 'automation:primary/digest': 100 }, () => setAutomationGate(() => null));
  const old = await automated(x, 'digest');
  spend(old.ctx, 10);
  await old.end();
  await x.clock.advance(1);
  automation(x, 'digest', 'normal');
  x.tx((tx) => {
    tx.prepare("UPDATE automations SET created_at = ? WHERE slug = 'digest'").run([x.clock.now()]);
  });
  const work = await automated(x, 'digest');
  spend(work.ctx, 20);
  await work.end();
  const report = x.e.budget.report('dev_mac');
  assert.deepEqual(report.byAutomation, [{ bot: 'primary', automation: 'digest', costMicro: 20 }]);
  assert.equal(
    report.limits.some((l) => l.scope === 'primary/digest'),
    false,
  );
});

/** A board that lets each task begin that is handed on. Without one it waits. */
const lets = (): void => {
  setAutomationGate(() => null);
  setLinkHooks({
    ...{ starts: () => null, works: () => true },
    ...{ ended: () => undefined, wordWaits: () => undefined, stopped: () => undefined },
  });
};

test('budget.handed_on: what an automation hands on counts under its day, through every step and once', async (t) => {
  const x = await limited(t, { day: 100_000, month: 1_000_000, 'automation:primary/digest': 100 }, lets);
  /** Another bot goes on with the work of this run, in a run that has a root of its own. */
  const handed = (from: AtWork): Promise<AtWork> => {
    const threadId = x.thread();
    return atWork(x, () =>
      x.tx((tx) =>
        x.e.linked.begin(tx, {
          ...{ link: 'handoff', from: from.run.id, stepId: `stp_${from.run.id}`, threadId },
          ...{ bot: 'primary', space: 'work', mode: 'ask', attended: false, budgetMicro: 0 },
        }),
      ),
    );
  };
  const its = () => {
    const l = x.e.budget.report().limits.find((q) => q.limit === 'automation');
    return [l?.spentMicro, l?.heldMicro];
  };
  phone(x, 'UTC');
  await x.clock.jump(DAY - 60_000 - (x.clock.now() % DAY)); // A minute before the day turns.
  const first = await automated(x, 'digest');
  spend(first.ctx, 40);
  const second = await handed(first);
  assert.equal(x.run(second.run.id).rootId, second.run.id);
  spend(second.ctx, 30);
  const third = await handed(second);
  hold(third.ctx, 20);
  assert.deepEqual(its(), [70, 20], 'each once');
  for (const w of [first, second, third]) assert.equal(refused(w.ctx, 11).limit, 'automation');
  assert.deepEqual(x.e.budget.report().byAutomation, [
    { bot: 'primary', automation: 'digest', costMicro: 70 },
  ]);

  x.tx((tx) =>
    tx.prepare('UPDATE threads SET private_to = ? WHERE id = ?').run(['dev_phone', first.run.threadId]),
  );
  const other = x.e.budget.report('dev_mac');
  assert.deepEqual(other.byAutomation, []);
  assert.equal(
    other.limits.some((l) => l.scope === 'primary/digest'),
    false,
  );
  const owner = x.e.budget.report('dev_phone');
  assert.equal(
    owner.limits.some((l) => l.scope === 'primary/digest'),
    true,
  );
  assert.deepEqual(owner.byAutomation, x.e.budget.report().byAutomation);

  // Few runs work at once. What these have spent counts on when they are over.
  for (const w of [first, second]) await w.end();

  // What the owner asked for and handed on is of no automation.
  const own = await atWork(x);
  const given = await handed(own);
  spend(given.ctx, 500);
  assert.deepEqual(its(), [70, 20]);

  // It is still at work as the day turns: what it asks for from now on counts in the new one, under the same limit.
  await x.clock.advance(2 * 60_000);
  assert.deepEqual(its(), [0, 0]);
  spend(third.ctx, 95);
  assert.deepEqual(its(), [95, 0]);
  assert.equal(refused(third.ctx, 6).limit, 'automation');
  for (const w of [third, own, given]) await w.end();
  const next = await automated(x, 'digest');
  assert.equal(refused(next.ctx, 6).limit, 'automation', 'the work of the new day has what is left of it');
  await next.end();
});

test('budget.handed_on: a question the owner asks beside the work has its own money', async (t) => {
  const x = await limited(t, { 'automation:primary/digest': 100 }, () => setAutomationGate(() => null));
  const first = await automated(x, 'digest');
  const threadId = x.thread();
  const question = await atWork(x, () =>
    x.tx((tx) =>
      x.e.linked.begin(tx, {
        ...{ link: 'consult', beside: true, from: first.run.id, stepId: 'stp_1', threadId },
        ...{ bot: 'primary', space: 'work', mode: 'ask', attended: true, budgetMicro: 0 },
      }),
    ),
  );
  spend(question.ctx, 101);
  assert.deepEqual(x.e.budget.report().byAutomation, []);
  spend(first.ctx, 100);
  for (const w of [question, first]) await w.end();
});

test('budget.handed_on: it stops at the mark of the automation that began it', async (t) => {
  const x = await limited(t, { day: 1000 }, lets);
  automation(x, 'digest', 'low');
  const first = await automated(x, 'digest');
  const threadId = x.thread();
  const second = await atWork(x, () =>
    x.tx((tx) =>
      x.e.linked.begin(tx, {
        ...{ link: 'handoff', from: first.run.id, stepId: 'stp_1', threadId, bot: 'primary' },
        ...{ space: 'work', mode: 'ask', attended: false, budgetMicro: 0 },
      }),
    ),
  );
  spend(second.ctx, 800);
  assert.equal(refused(second.ctx, 1).mark, 80);
  for (const w of [first, second]) await w.end();
});

test('budget.ratio', async (t) => {
  const x = await limited(t, { day: 1_000_000 });
  const w = await atWork(x);
  const ratio = (): number | null => w.ctx.budget.ratio('p', 'm');
  assert.equal(ratio(), null);
  // Refused for nothing: no token was counted, so it says nothing about how many a byte makes.
  spend(w.ctx, 0, { input: 0, output: 0, requestBytes: 40 });
  assert.equal(ratio(), null);
  spend(w.ctx, 1, { input: 10, requestBytes: 40 });
  assert.equal(ratio(), 0.25);
  spend(w.ctx, 1, { input: 20, requestBytes: 40 });
  assert.equal(ratio(), 0.5);
  spend(w.ctx, 1, { input: 1, cachedRead: 20, cacheWrite: 9, requestBytes: 40 });
  assert.equal(ratio(), 0.75);
  spend(w.ctx, 1, { input: 0, output: 0, requestBytes: 40, estimated: true });
  spend(w.ctx, 1, { input: 1, requestBytes: 40 });
  assert.equal(ratio(), 0.75);
  // Only its price was estimated; its tokens were counted.
  spend(w.ctx, 1, { input: 36, requestBytes: 40, estimated: true });
  assert.equal(ratio(), 0.9);
  assert.equal(w.ctx.budget.ratio('p', 'other'), null);
  // What the calls in flight may cost beyond their reservations.
  assert.equal(w.ctx.budget.report().possibleOverrunMicro, 0);
  const late = hold(w.ctx, 100);
  assert.equal(w.ctx.budget.report().possibleOverrunMicro, 10);
  w.ctx.budget.settle(late, usage(150));
  hold(w.ctx, 100);
  assert.equal(w.ctx.budget.report().possibleOverrunMicro, 50);
  await w.end();
});

test('budget.unset', async (t) => {
  const x = await engineStart(t);
  const w = await atWork(x);
  assert.deepEqual([refused(w.ctx, 1).limit, ask(w.ctx, 0).ok], ['day', true]);
  assert.match(textOf(x.cards('notice')[0]), /Set a daily and a monthly/);
  x.limit('day', 1);
  assert.equal(refused(w.ctx, 1).limit, 'month');
  x.limit('month', 1);
  assert.equal(
    ask(w.ctx, 1).ok,
    true,
    'the limits of a bot and of an automation are not set, and need not be',
  );
  await w.end();
});

test('budget.day_boundary', async (t) => {
  const cases: [string, string, string, number][] = [
    ['the clocks go forward', '2027-03-28T00:00', 'Europe/Berlin', 23],
    ['the clocks go back', '2027-10-31T00:00', 'Europe/Berlin', 25],
    ['the end of a month', '2027-02-28T00:00', 'America/New_York', 24],
  ];
  for (const [name, begins, zone, hours] of cases)
    await t.test(name, async (t) => {
      const x = await limited(t, { day: 100, month: 150 });
      phone(x, zone);
      const start = Temporal.PlainDateTime.from(begins).toZonedDateTime(zone).epochMilliseconds;
      await x.clock.jump(start - x.clock.now());
      const w = await atWork(x);
      spend(w.ctx, 60);
      await w.end();
      await x.clock.jump(hours * 60 * 60_000 - 1);
      const late = await atWork(x);
      assert.equal(refused(late.ctx, 41).limit, 'day');
      spend(late.ctx, 40);
      await late.end();
      await x.clock.advance(1);
      const next = await atWork(x);
      // Only after the last day of a month does the month start afresh.
      const month = Temporal.Instant.fromEpochMilliseconds(x.clock.now()).toZonedDateTimeISO(zone).day === 1;
      if (month) spend(next.ctx, 100);
      else {
        spend(next.ctx, 50);
        assert.equal(refused(next.ctx, 1).limit, 'month');
      }
      await next.end();
      assert.equal(x.e.budget.report().byDay.at(-2)?.costMicro, 100);
    });
});

test('budget.quiet: work behind an answer goes on when its run has ended, and counts as unattended', async (t) => {
  const x = await limited(t, { unattended_day: 300, run: 100 });
  const w = await atWork(x);
  const quiet = w.ctx.budget.quiet();
  const about = { runId: w.run.id, stepId: 'stp_9', attempt: 1, priceVersion: 1 };
  const held = quiet.reserve({ ...about, amountMicro: 150 });
  assert.ok(held.ok, 'more than the run may spend');
  spend(w.ctx, 90);
  await w.end();
  assert.equal(heldSum(x), 150, 'the end of the run leaves it alone');
  quiet.settle(held.id, usage(140));
  assert.equal(settledSum(x), 230);
  assert.equal(sum(x, 'SELECT spent_micro AS n FROM runs'), 90);
  const no = quiet.reserve({ ...about, amountMicro: 200 });
  assert.deepEqual([no.ok, !no.ok && no.limit], [false, 'unattended_day']);
  assert.ok(quiet.reserve({ ...about, amountMicro: 160 }).ok);
});

test('budget.quiet_leaves_room: work behind the answers never takes the last fifth, which stays for the owner', async (t) => {
  // Nothing is set for work without the owner, so only the limits of all work stand.
  for (const limits of [{ day: 1000 }, { day: 100_000, month: 1000 }]) {
    const x = await limited(t, limits);
    const w = await atWork(x);
    const quiet = w.ctx.budget.quiet();
    let last: Refusal | null = null;
    for (let n = 0; n < 200 && last === null; n++) {
      const about = { runId: w.run.id, stepId: `stp_${n}`, attempt: 1, priceVersion: 1 };
      const got = quiet.reserve({ ...about, amountMicro: 30 });
      if (got.ok) quiet.settle(got.id, usage(30));
      else last = got;
    }
    assert.ok(last !== null);
    assert.ok(settledSum(x) > 400 && settledSum(x) <= 800, String(settledSum(x)));
    // The owner's own answer still has the rest.
    spend(w.ctx, 200);
    await w.end();
  }
});
