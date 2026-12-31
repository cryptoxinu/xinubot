import assert from 'node:assert/strict';
import { test } from 'node:test';
import { silenceModule } from '../../src/scheduler/silence-module.ts';
import { unattendedGate } from '../../src/policy/registries.ts';
import { readRun } from '../../src/engine/rows.ts';
import { automation, every } from '../support/automations.ts';
import { rest } from '../support/engine-start.ts';
import { putBot } from '../support/put-bot.ts';
import { DAY, HOUR, MINUTE, type SchedulerLab, id, schedulerLab, tells } from '../support/scheduler-lab.ts';

// A routine that the owner has set up goes on until they say otherwise (R-707).

/** So many days, each with the ten minutes in which something falls due. The hours between are put forward at once. */
async function days(lab: SchedulerLab, count: number): Promise<void> {
  for (let i = 0; i < count; i++) {
    lab.b.clock.set(DAY - 10 * MINUTE);
    await lab.pass(10 * MINUTE, 5 * MINUTE);
  }
}
const report = (text: string) => ({ result: 'report', text });
/** The clock of the lab stands at nine. */
const daily = every('55 8 * * *');

test('goes_on.unread: twelve results that nobody opened, and it is asked once whether it should go on', async (t) => {
  const lab = await schedulerLab(t);
  lab.scripts.answer = () => report('Again.');
  await lab.make(automation({ trigger: daily }));
  await days(lab, 12);
  assert.equal(lab.told('text').length, 12);
  assert.deepEqual([lab.stored().holds, lab.stored().unread], [[], 12]);
  const asked = lab.notices('automation_unread');
  assert.equal(asked.length, 1);
  assert.match(asked[0] ?? '', /ten results .* not opened\. It goes on/);
});

test('goes_on.old_holds: what an older build had stopped goes on after a start, and nothing is made up for', async (t) => {
  const lab = await schedulerLab(t);
  lab.scripts.answer = () => report('Again.');
  const causes = ['unread', 'budget', 'failures', 'check_failed', 'model'];
  const slugs = causes.map((c) => c.replace('_', '-'));
  for (const slug of [...slugs, 'paused']) await lab.make(automation({ slug, name: slug, trigger: daily }));
  const holds = lab.b.port('holds');
  lab.b.tx((x) => {
    causes.forEach((c, i) => holds.add(x, id(slugs[i]), c));
    holds.add(x, id('unread'), 'owner');
    holds.add(x, id('paused'), 'owner');
  });
  await days(lab, 3);
  assert.equal(lab.scripts.seen.length, 0);
  await lab.b.crash();
  await lab.pass(5 * MINUTE, MINUTE);
  assert.equal(lab.scripts.seen.length, 0, 'none of those days is made up for');
  assert.deepEqual(
    [...slugs, 'paused'].map((s) => lab.stored(s).holds.map((h) => h.cause)),
    [['owner'], [], [], [], [], ['owner']],
    'what the owner paused stays so',
  );
  assert.equal(lab.notices('automation_goes_on').length, 1, 'told once, for all of them');
  await days(lab, 1);
  assert.equal(lab.scripts.seen.length, 4, 'each at its next time');
});

test('goes_on.budget: its own limit ends that run and not the routine, and is told at once', async (t) => {
  const lab = await schedulerLab(t);
  lab.scripts.answer = () => ({ wake: true, context: 'New.' });
  const gate = { language: 'sh', source: 'true' } as const;
  await lab.make(automation({ gate, prompt: 'Look.', trigger: every('0 * * * *') }));
  const over = (ctx: Parameters<ReturnType<typeof tells>>[0]) => {
    ctx.commit((x) => void ctx.takeInputs(x));
    const got = ctx.budget.reserve({
      ...{ runId: ctx.run.id, stepId: 'stp_1', attempt: 1, amountMicro: 1000, priceVersion: 1 },
    });
    if (got.ok)
      ctx.budget.settle(got.id, {
        ...{ provider: 'p', model: 'm', input: 1, cachedRead: 0, cacheWrite: 0, output: 1, units: {} },
        ...{ requestBytes: 1, costMicro: 1000, estimated: false },
      });
    return { state: 'out_of_budget', limit: 'run' } as const;
  };
  lab.b.worker.next.push(over, over, over);
  await lab.pass(3 * HOUR, HOUR);
  assert.deepEqual([lab.stored().holds, lab.states()], [[], ['failed', 'failed', 'failed']]);
  assert.equal(lab.notices('automation_budget').length, 1, 'told once for each row of them');
  lab.b.worker.next.push(tells());
  await lab.pass(HOUR);
  assert.equal(lab.states().at(-1), 'done');
  assert.equal(lab.stored().budgetHits, 0);
});

test('goes_on.repair: a second failed check tells once and the next checks go on without an answer', async (t) => {
  const lab = await schedulerLab(t);
  lab.scripts.answer = () => Promise.reject(new Error('no'));
  const budget = { perRunMicro: 50_000, perDayMicro: 250_000 };
  await lab.make(automation({ trigger: every('0 * * * *'), budget }));
  lab.b.worker.next.push(tells('The check failed. Three are left.'));
  await lab.pass(2 * HOUR, HOUR);
  assert.deepEqual(lab.states(), ['done', 'failed']);
  assert.deepEqual(lab.stored().holds, []);
  const notice = lab.b.cards('notice').filter((c) => c.body['code'] === 'automation_failed');
  assert.deepEqual(
    notice.map((c) => c.body['actions']),
    [['open', 'ack']],
  );
  await lab.pass(2 * HOUR, HOUR);
  assert.equal(lab.notices('automation_failed').length, 1);
  lab.scripts.answer = () => report('Two are left.');
  await lab.pass(HOUR);
  assert.deepEqual(lab.states(), ['done', 'failed', 'failed', 'failed', 'done']);
  assert.equal(lab.runs().length, 1, 'only one paid repair in a day');
  assert.equal(lab.stored().failures, 0);
  assert.ok(lab.told('text').includes('Two are left.'));
});

test('goes_on.failures: after ten it is tried less and less often, up to once a day, until it works', async (t) => {
  const lab = await schedulerLab(t);
  lab.scripts.answer = () => Promise.reject(new Error('no'));
  await lab.make(automation({ trigger: every('*/30 * * * *') }));
  /** So many half hours. */
  const halves = async (count: number): Promise<void> => {
    for (let i = 0; i < count; i++) {
      lab.b.clock.set(26 * MINUTE);
      await lab.pass(4 * MINUTE, MINUTE);
    }
  };
  await halves(10);
  assert.deepEqual([lab.stored().failures, lab.stored().holds], [10, []]);
  assert.equal(lab.scripts.seen.length, 10);
  await halves(4 * 24);
  const tries = lab.scripts.seen.length;
  assert.ok(tries >= 15 && tries <= 18, `${tries} tries in two days`);
  assert.deepEqual(
    lab.notices('automation_failed').map((n) => /at its next time|ten times/.exec(n)?.[0]),
    ['at its next time', 'ten times'],
  );
  lab.scripts.answer = () => ({ result: 'nothing' });
  await halves(48);
  assert.equal(lab.stored().failures, 0);
  const { length } = lab.scripts.seen;
  await halves(4);
  assert.equal(lab.scripts.seen.length, length + 4, 'and then as often as before');
});

test('goes_on.missed: the Mac was off over its time, and it is made up for once and told', async (t) => {
  const lab = await schedulerLab(t);
  lab.scripts.answer = () => report('Here it is.');
  // Each Friday at nine. It is Monday.
  await lab.make(automation({ name: 'Report', trigger: every('0 9 * * 5') }));
  await lab.b.crash(() => {
    lab.b.clock.set(17 * DAY);
  });
  await lab.pass(5 * MINUTE, MINUTE);
  assert.equal(lab.scripts.seen.length, 1, 'two Fridays, one run');
  assert.deepEqual(lab.states(), ['coalesced', 'done']);
  const [late, ...more] = lab.notices('automation_late');
  assert.deepEqual(more, []);
  assert.match(late ?? '', /“Report” was due .* It runs now, once for both times/);
});

test('goes_on.missed: more than half an hour late is told of one that comes each hour too, and less is not', async (t) => {
  const lab = await schedulerLab(t);
  lab.scripts.answer = () => report('Here it is.');
  await lab.make(automation({ name: 'Report', trigger: every('0 * * * *') }));
  const wakesAfter = async (ms: number): Promise<void> => {
    await lab.b.crash(() => lab.b.clock.set(ms));
    await lab.pass(5 * MINUTE, MINUTE);
  };
  await wakesAfter(HOUR + 10 * MINUTE);
  assert.deepEqual([lab.scripts.seen.length, lab.notices('automation_late')], [1, []]);
  await wakesAfter(HOUR + 30 * MINUTE);
  assert.equal(lab.scripts.seen.length, 2);
  assert.match(lab.notices('automation_late').join('|'), /^“Report” was due [^|]*It runs now, once/);
});

test('goes_on.silence: what the owner put in force acts however long they are away, and what a bot began does not', async (t) => {
  const lab = await schedulerLab(t, { modules: () => [silenceModule()] });
  lab.scripts.answer = () => ({ wake: true, context: 'New.' });
  const gate = { language: 'sh', source: 'true' } as const;
  await lab.make(automation({ gate, prompt: 'Look.', trigger: daily }));
  const seen: boolean[] = [];
  let last = '';
  lab.b.worker.usual = (ctx) => {
    last = ctx.run.id;
    ctx.commit((x) => {
      ctx.takeInputs(x);
      seen.push(unattendedGate()?.(readRun(x, ctx.run.id), x, 'act') ?? false);
    });
    return { state: 'nothing_to_do' };
  };
  await days(lab, 6);
  assert.ok(seen.length > 5 && seen.every(Boolean), JSON.stringify(seen));
  await rest();
  assert.deepEqual(lab.notices('silence_limit'), []);
  lab.b.tx((tx) =>
    putBot(lab.b, tx, {
      slug: 'ada',
      spaces: ['work'],
      soul: 'Ada compares offers.\n',
      at: lab.b.clock.now(),
    }),
  );
  const threadId = lab.b.thread('work', 'ada');
  const helper = lab.b.tx((tx) => {
    const linkedId = lab.b.port('linkedRuns').begin(tx, {
      ...{ link: 'handoff', from: last, stepId: 'stp_other', threadId, bot: 'ada' },
      ...{ space: 'work', mode: 'ask', attended: false, budgetMicro: 0 },
    });
    const run = readRun(tx, linkedId);
    assert.equal(run.rootId, linkedId);
    assert.equal(unattendedGate()?.(run, tx, 'handed'), true);
    return linkedId;
  });
  lab.b.tx((x) =>
    x.prepare(`UPDATE automations SET authority = '{"by":"free"}' WHERE slug = 'shop'`).run([]),
  );
  assert.equal(
    lab.b.read((r) => unattendedGate()?.(readRun(r, last), r, 'act')),
    false,
  );
  assert.equal(
    lab.b.read((r) => unattendedGate()?.(readRun(r, helper), r, 'handed')),
    false,
  );
});
