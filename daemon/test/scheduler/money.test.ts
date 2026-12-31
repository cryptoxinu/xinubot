import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AutomationsAnswer } from '@xinu/proto';
import { automation, every } from '../support/automations.ts';
import { rest } from '../support/engine-start.ts';
import { spend } from '../support/mandate-lab.ts';
import { HOUR, type SchedulerLab, schedulerLab, tells } from '../support/scheduler-lab.ts';
import type { Script } from '../support/scripted-worker.ts';

const gate = { language: 'sh', source: 'true' } as const;
const watch = (slug: string, o: Parameters<typeof automation>[0] = {}) =>
  automation({ slug, name: slug, gate, prompt: 'Look.', trigger: every('0 * * * *'), ...o });
async function start(t: Parameters<typeof schedulerLab>[0]): Promise<SchedulerLab> {
  const lab = await schedulerLab(t);
  lab.scripts.answer = () => ({ wake: true, context: 'New.' });
  return lab;
}
const over =
  (limit: 'run' | 'day'): Script =>
  (ctx) => {
    ctx.commit((x) => void ctx.takeInputs(x));
    // One request was paid, and the next was refused.
    spend(ctx, 1000);
    return { state: 'out_of_budget', limit };
  };

test('budget.stops: a stop is told once and holds nothing, and a limit of the owner counts for none', async (t) => {
  const lab = await start(t);
  const made = await lab.make(watch('shop'));
  lab.b.worker.next.push(over('day'));
  await lab.pass(HOUR);
  assert.deepEqual([lab.states(), lab.stored().budgetHits], [['failed'], 0]);
  assert.equal(lab.notices('automation_budget').length, 0, 'whoever keeps that limit tells of it');

  lab.b.worker.next.push(over('run'));
  await lab.pass(HOUR);
  assert.equal(lab.stored().budgetHits, 1);
  assert.match(lab.notices('automation_budget').join(), /stopped at its budget of 0\.05 dollars a run/);
  lab.b.worker.next.push(over('run'));
  await lab.pass(HOUR);
  assert.deepEqual([lab.stored().holds, lab.stored().budgetHits], [[], 2]);
  assert.equal(lab.notices('automation_budget').length, 1);
  assert.equal(lab.stored().failures, 0, 'money and failures are counted apart');
  const { length } = lab.runs();
  await lab.pass(3 * HOUR, HOUR);
  assert.equal(lab.runs().length, length + 3, 'it goes on at its times');

  await lab.sign(made);
  assert.deepEqual([lab.stored().holds, lab.stored().budgetHits], [[], 0]);
  await lab.pass(HOUR);
  assert.ok(lab.runs().length > length);
});

test('priority.marks: with little money left the least important waits first, and says for what', async (t) => {
  const lab = await start(t);
  lab.limits(10, 100, 10);
  lab.b.worker.usual = tells();
  for (const priority of ['low', 'normal', 'high'] as const) await lab.make(watch(priority, { priority }));
  /** The owner's own work has used so much of the day. */
  const used = async (dollars: number): Promise<void> => {
    const w = await lab.b.atWork({ thread: lab.b.thread('personal') });
    spend(w.ctx, dollars * 1_000_000);
    await w.end({ state: 'succeeded' });
    await rest();
  };
  const ran = (): number[] =>
    ['low', 'normal', 'high'].map((s) => lab.states(s).filter((x) => x === 'done').length);
  const opened = (): void =>
    lab.b.tx((x) => void x.prepare('UPDATE automations SET unread_count = 0').run([]));
  const waits = async (): Promise<(string | undefined)[]> => {
    const { automations } = await lab.b.route<AutomationsAnswer>('GET /automations');
    return ['low', 'normal', 'high'].map((s) => automations.find((a) => a.slug === s)?.waitsFor);
  };
  await lab.pass(HOUR);
  assert.deepEqual(ran(), [1, 1, 1]);
  opened();
  await used(8.1);
  await lab.pass(HOUR);
  assert.deepEqual(ran(), [1, 2, 2]);
  assert.deepEqual(await waits(), ['your limit for a day', undefined, undefined]);
  opened();
  await used(1);
  await lab.pass(HOUR);
  assert.deepEqual(ran(), [1, 2, 3]);
  opened();
  await used(0.9);
  await lab.pass(HOUR);
  assert.deepEqual(ran(), [1, 2, 3]);
  assert.deepEqual(await waits(), Array(3).fill('your limit for a day'));
  assert.deepEqual(
    lab.states('low').filter((s) => s === 'failed'),
    [],
    'waiting is no failure',
  );
  lab.limits(100, 1000);
  await lab.pass(60_000);
  assert.deepEqual(ran(), [2, 3, 4], 'what waited is one run and no more');
});
