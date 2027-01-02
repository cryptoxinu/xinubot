import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { type Trigger, runsADay } from '../../src/scheduler/automation.ts';
import { rest } from '../support/engine-start.ts';
import { HOUR, MINUTE, id } from '../support/scheduler-lab.ts';
import { NO_LABELS } from '../support/temp-store.ts';
import { Feed, speaks, triggersLab, watches } from '../support/triggers-lab.ts';

const from = (name: string, params: JsonObject = {}): Trigger => ({
  ...{ kind: 'event_source', source: { type: 'registered', name, params } },
  ...{ extract: { type: 'text' }, state: 'new_items', cooldown: 0 },
});
/** Its money is enough for a hundred runs, so only the count can stop it. */
const cheap = {
  ...{ prompt: 'Say what failed.', budget: { perRunMicro: 1, perDayMicro: 100 } },
  // Three answers that nobody opened would stop any other.
  priority: 'high',
} as const;
const checks = (slug = 'check') => watches(slug, from('github'), cheap);

async function start(t: TestContext) {
  const feed = new Feed();
  const other = new Feed();
  const lab = await triggersLab(t, { 'registered:github': feed, 'registered:places': other });
  lab.b.worker.usual = speaks(lab, 'The build failed.');
  let n = 0;
  return {
    ...{ lab, feed, other },
    /** So many notices, one after the other: each finds the run of the one before it over. */
    async comes(times: number): Promise<void> {
      for (let i = 0; i < times; i++) {
        feed.add(`check:${++n}`);
        await lab.tell('registered:github');
        await lab.pass(MINUTE);
      }
    },
    /** What the scheduler is given while nothing may start. */
    fired: (...keys: string[]) =>
      lab.b.tx((x) =>
        keys.map((key) => lab.b.port('fire')(x, id('check'), { key: `check:${key}`, labels: NO_LABELS })),
      ),
    hold: (on: boolean): void =>
      lab.b.tx((x) => lab.b.port('holds')[on ? 'add' : 'end'](x, id('check'), 'owner')),
    runs: (bot = 'primary', slug = 'check'): number =>
      Number(
        lab.b.read((r) =>
          r.prepare('SELECT count(*) AS n FROM runs WHERE bot = ? AND automation = ?').get([bot, slug]),
        )?.['n'],
      ),
    last: () => {
      const o = lab.all('check').at(-1);
      return [o?.state, o?.reason];
    },
    told: () => lab.notices('automation_daily_limit'),
  };
}
const LEFT_OUT = ['skipped', 'daily_limit'];

test('github.many: five runs in a day whatever they cost, one line counts the rest, and midnight begins anew', async (t) => {
  const x = await start(t);
  await x.lab.make(checks());
  await x.comes(5);
  assert.deepEqual([x.runs(), x.told()], [5, []]);
  await x.comes(1);
  assert.deepEqual([x.runs(), x.last()], [5, LEFT_OUT]);
  assert.match(x.told().join(), /has had its 5 runs for today\. One more notice came/);

  // Three in one look are one firing, and each of them is counted.
  x.feed.add('three:1');
  x.feed.add('three:2');
  x.feed.add('three:3');
  await x.lab.tell('registered:github');
  await x.lab.pass(MINUTE);
  assert.deepEqual([x.runs(), x.told().length], [5, 1]);
  assert.match(x.told().join(), /4 more notices came/);

  // It is ten to midnight, and then ten past.
  await x.lab.pass(14 * HOUR + 43 * MINUTE, HOUR);
  await x.comes(1);
  assert.equal(x.runs(), 5);
  await x.lab.pass(20 * MINUTE);
  await x.comes(5);
  assert.deepEqual([x.runs(), x.told().length], [10, 1]);
  await x.comes(1);
  assert.deepEqual([x.runs(), x.told().length], [10, 2], 'another day has a line of its own');
});

test('github.many: each automation of each bot has its own five, and another source has no such limit', async (t) => {
  const x = await start(t);
  const { lab } = x;
  await lab.putBots('second');
  await lab.make(checks());
  await x.comes(5);
  await lab.make(checks('more'));
  await lab.makeFor('second', checks());
  await x.comes(1);
  assert.deepEqual([x.runs(), x.runs('primary', 'more'), x.runs('second')], [5, 1, 1]);

  await lab.make(watches('car', from('places'), cheap));
  for (let n = 1; n <= 7; n++) {
    x.other.add(`car:${n}`);
    await lab.tell('registered:places');
    await lab.pass(MINUTE);
  }
  assert.equal(x.runs('primary', 'car'), 7);
});

test('github.many: a group with a notice in it is one automation with five runs, whatever starts them', async (t) => {
  const x = await start(t);
  const { lab } = x;
  await lab.make(watches('check', { kind: 'group', any: [from('github'), from('places')] }, cheap));
  for (let n = 1; n <= 6; n++) {
    x.other.add(`car:${n}`);
    await lab.tell('registered:places');
    // What follows within a minute waits for the end of that minute.
    await lab.pass(2 * MINUTE, MINUTE);
  }
  assert.deepEqual([x.runs(), x.last()], [5, LEFT_OUT]);
});

test('github.options: the number that the owner signed holds, in a group the smallest, and any other is none', async (t) => {
  const x = await start(t);
  const { lab } = x;
  const signed = (maxRunsPerDay: number): Trigger => from('github', { selection: { maxRunsPerDay } });
  await lab.make(watches('check', signed(1), cheap));
  await x.comes(2);
  assert.deepEqual([x.runs(), x.last()], [1, LEFT_OUT]);
  assert.match(x.told().join(), /has had its one run for today\. One more notice came/);
  await lab.make(watches('check', signed(7), cheap));
  await x.comes(7);
  assert.deepEqual([x.runs(), x.last()], [7, LEFT_OUT]);

  const group: Trigger = { kind: 'group', any: [signed(7), signed(3), from('places')] };
  await lab.make(watches('more', group, cheap));
  for (let n = 1; n <= 4; n++) {
    x.other.add(`car:${n}`);
    await lab.tell('registered:places');
    await lab.pass(2 * MINUTE, MINUTE);
  }
  assert.equal(x.runs('primary', 'more'), 3);
  for (const wrong of [0, 1.5, 21, 1000]) assert.equal(runsADay(signed(wrong)), 5, String(wrong));
});

test('github.many: what is folded into one run takes one place', async (t) => {
  const x = await start(t);
  const { lab } = x;
  await lab.make(checks());
  x.feed.page = 10;
  const gate = Promise.withResolvers<undefined>();
  lab.b.worker.next.push(async (ctx) => {
    ctx.commit((c) => void ctx.takeInputs(c));
    await gate.promise;
    return { state: 'nothing_to_do' };
  });
  x.feed.add('first');
  await lab.tell('registered:github');
  for (let n = 1; n <= 45; n++) x.feed.add(`many:${n}`);
  await lab.tell('registered:github');
  gate.resolve(undefined);
  await lab.pass(10 * MINUTE, MINUTE);
  assert.deepEqual(
    lab.groups('check').map((g) => g.length),
    [1, 20, 20, 5],
  );
  assert.equal(x.runs(), 4);
  await x.comes(2);
  assert.deepEqual([x.runs(), x.last()], [5, LEFT_OUT]);
});

test('github.stale: what does not hold any more takes no place, whoever says so', async (t) => {
  const x = await start(t);
  await x.lab.make(checks());
  x.feed.holds = (keys, when) => ({ keys: when === 'start' ? [] : keys });
  await x.comes(3);
  x.feed.holds = (keys) => ({ keys });
  let isGreen = true;
  x.feed.confirm = (_, keys) => Promise.resolve({ keys: isGreen ? [] : keys });
  await x.comes(3);
  assert.deepEqual([x.runs(), x.last()], [0, ['gated_out', 'changed']]);
  isGreen = false;
  await x.comes(5);
  assert.equal(x.runs(), 5);
});

test('github.limit: after the last run of the day nobody is asked about what comes, and the next day it is asked again', async (t) => {
  const x = await start(t);
  await x.lab.make(checks());
  let asked = 0;
  x.feed.confirm = (_, keys) => {
    asked++;
    return Promise.resolve({ keys });
  };
  await x.comes(5);
  assert.deepEqual([asked, x.runs()], [5, 5]);
  await x.comes(3);
  assert.deepEqual([asked, x.runs(), x.last()], [5, 5, LEFT_OUT]);
  assert.match(x.told().join(), /3 more notices came/);
  await x.lab.pass(15 * HOUR, HOUR);
  await x.comes(1);
  assert.deepEqual([asked, x.runs()], [6, 6]);
});

test('github.held: what a hold kept starts as one run, on the count of the day on which it starts', async (t) => {
  const x = await start(t);
  const { lab } = x;
  await lab.make(checks());
  await x.comes(4);
  x.hold(true);
  assert.deepEqual(x.fired('kept:1', 'kept:2'), ['created', 'folded']);
  await lab.pass(MINUTE);
  assert.equal(x.runs(), 4);
  x.hold(false);
  await lab.pass(MINUTE);
  assert.equal(x.runs(), 5);
  await x.comes(1);
  assert.deepEqual([x.runs(), x.last()], [5, LEFT_OUT]);

  x.hold(true);
  x.fired('kept:3');
  await lab.pass(15 * HOUR, HOUR);
  assert.equal(x.runs(), 5);
  x.hold(false);
  await lab.pass(MINUTE);
  assert.deepEqual([x.runs(), x.last()], [6, ['done', undefined]]);
});

test('github.held: a run that was held back before it began gives its place back, and one that had begun does not', async (t) => {
  const x = await start(t);
  await x.lab.make(checks());
  await x.comes(5);
  const back = (generation: number): void =>
    x.lab.b.tx(
      (c) =>
        void c
          .prepare(
            `UPDATE runs SET state = 'cancelled', state_reason = 'held', generation = ?
             WHERE id = (SELECT max(id) FROM runs WHERE automation = 'check')`,
          )
          .run([generation]),
    );
  back(1);
  await x.comes(1);
  assert.deepEqual([x.runs(), x.last()], [5, LEFT_OUT]);
  back(0);
  await x.comes(1);
  assert.deepEqual([x.runs(), x.last()], [6, ['done', undefined]]);
  await x.comes(1);
  assert.deepEqual([x.runs(), x.last()], [6, LEFT_OUT]);
});

test('github.once: a new start of the daemon forgets no run, and what had not become one takes one place', async (t) => {
  const x = await start(t);
  const { lab } = x;
  await lab.make(checks());
  await x.comes(4);
  let isThere = false;
  x.feed.confirm = (_, keys) => (isThere ? Promise.resolve({ keys }) : new Promise(() => undefined));
  x.feed.add('half');
  await lab.tell('registered:github');
  assert.notEqual(lab.all('check').at(-1)?.startedAt, undefined);
  assert.equal(x.runs(), 4, 'its source is still being asked');
  await lab.b.crash();
  isThere = true;
  await lab.pass(5 * MINUTE, MINUTE);
  assert.deepEqual([x.runs(), x.last()], [5, ['done', undefined]]);
  await x.comes(1);
  assert.deepEqual([x.runs(), x.last()], [5, LEFT_OUT]);
  await lab.b.crash();
  await lab.pass(5 * MINUTE, MINUTE);
  await x.comes(1);
  assert.deepEqual([x.runs(), x.last(), x.told().length], [5, LEFT_OUT, 1]);
  assert.match(x.told().join(), /2 more notices came/);
});

test('github.many: a clock that is put back over midnight gives no more runs', async (t) => {
  const x = await start(t);
  await x.lab.make(checks());
  await x.lab.pass(15 * HOUR + 10 * MINUTE, HOUR);
  await x.comes(3);
  x.lab.b.clock.set(-20 * MINUTE);
  await rest();
  await x.comes(2);
  assert.equal(x.runs(), 5);
  await x.comes(1);
  const leftOut = x.lab.all('check').filter((o) => o.reason === 'daily_limit');
  assert.deepEqual([x.runs(), leftOut.length], [5, 1]);
});

test('github.many: a start by hand takes a place, and is refused with the reason when there is none', async (t) => {
  const x = await start(t);
  const { lab } = x;
  await lab.make(checks());
  const byHand = (clientOpId: string) =>
    lab.b.route('POST /automations/{bot}/{slug}/run', {
      params: { bot: 'primary', slug: 'check' },
      body: { clientOpId },
    });
  await x.comes(4);
  await byHand('op-hand-1');
  await lab.pass(MINUTE);
  assert.equal(x.runs(), 5);
  const { length } = lab.all('check');
  await assert.rejects(byHand('op-hand-2'), /5 runs for today/);
  await lab.pass(MINUTE);
  assert.deepEqual([x.runs(), lab.all('check').length], [5, length]);
});
