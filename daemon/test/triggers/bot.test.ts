import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Trigger } from '../../src/scheduler/automation.ts';
import type { Automation } from '../../src/scheduler/automation.ts';
import { finished } from '../support/finished-run.ts';
import { rest } from '../support/engine-start.ts';
import { id, tells } from '../support/scheduler-lab.ts';
import { NO_LABELS } from '../support/temp-store.ts';
import { triggersLab, watches } from '../support/triggers-lab.ts';

const after = (
  bot: string,
  event: 'run_succeeded' | 'run_failed' | 'task_done' = 'run_succeeded',
): Trigger => ({
  ...{ kind: 'bot', bot, event },
});
const asks = (slug: string, trigger: Trigger): Automation =>
  watches(slug, trigger, { prompt: 'Go on with it.' });

test('bot.events: whole work of another bot in the same space, told as ids and how it ended', async (t) => {
  const lab = await triggersLab(t);
  await lab.putBots('ada');
  const { b } = lab;
  const run = (o: Partial<Parameters<typeof finished>[2]> = {}): string =>
    b.tx((x) => finished(b.newId, x, { bot: 'ada', ...o }));
  run();
  await lab.make(watches('well', after('ada')));
  await lab.make(watches('badly', after('ada', 'run_failed')));
  const [good, bad] = [run(), run({ state: 'failed' })];
  // Nobody's business: another space, a private talk, a part of the work of another, one that was stopped, another bot.
  run({ space: 'work' });
  run({ privateTo: b.phone.deviceId });
  run({ rootId: good });
  run({ state: 'cancelled' });
  run({ bot: 'primary' });
  await rest();
  assert.deepEqual(
    lab.all('well').map((o) => o.key),
    [`b:${good}:run_succeeded`],
  );
  assert.deepEqual(
    lab.all('badly').map((o) => o.key),
    [`b:${bad}:run_failed`],
  );
  assert.deepEqual(lab.scripts.seen.find((j) => j.input.automation === 'well')?.input.events, [
    { bot: 'ada', event: 'run_succeeded', runId: good, state: 'succeeded' },
  ]);

  await lab.make(watches('tasks', after('ada', 'task_done')));
  const task = b.newId('tsk');
  b.tx((x) => {
    x.prepare(
      `INSERT INTO tasks (id, space, title, body, state, origin, labels, spaces, mode, to_bot, created_at)
       VALUES (?, 'personal', 'Compare them', '{}', 'done', 'agent', ?, '["personal"]', 'ask', 'ada', 1)`,
    ).run([task, JSON.stringify(NO_LABELS)]);
    const shown = { id: task, space: 'personal', title: 'Compare them', body: {}, state: 'done' } as const;
    x.append({
      type: 'task.changed',
      payload: { task: { ...shown, origin: 'agent', mode: 'ask', createdAt: 1, toBot: 'ada' } },
    });
  });
  await rest();
  assert.deepEqual(
    lab.all('tasks').map((o) => o.key),
    [`b:${task}:task_done`],
  );
  assert.ok(!JSON.stringify(lab.scripts.seen.at(-1)?.input.events).includes('Compare'), 'no text');

  assert.throws(() => lab.propose(watches('own', after('primary'))), /its own work/);
  assert.throws(() => lab.propose(watches('none', after('nobody'))), /no bot "nobody"/);
});

test('bot.no_loops: a circle of three ends where it began, and a chain has three links', async (t) => {
  const lab = await triggersLab(t);
  await lab.putBots('ada', 'bob', 'cid');
  lab.b.worker.usual = tells('Done.');
  // Bob starts the primary bot, that starts Ada, and she starts Bob.
  await lab.make(asks('one', after('bob')));
  await lab.makeFor('ada', asks('two', after('primary')));
  await lab.makeFor('bob', asks('three', after('ada')));
  lab.b.tx((x) => lab.b.port('fire')(x, id('one'), { key: 'n:by-hand', labels: NO_LABELS }));
  await rest(60);
  assert.deepEqual([lab.states('two'), lab.states('three')], [['done'], ['done']]);
  assert.deepEqual(
    lab.all('one').map((o) => [o.state, o.reason]),
    [
      ['done', undefined],
      ['skipped', 'chain'],
    ],
  );

  // The same without a circle: a fourth link is one too many.
  await lab.makeFor('cid', asks('four', after('bob')));
  lab.b.tx((x) => lab.b.port('fire')(x, id('one'), { key: 'n:again', labels: NO_LABELS }));
  await rest(60);
  assert.deepEqual(
    lab.all('four').map((o) => [o.state, o.reason]),
    [['skipped', 'chain']],
  );
  // What the owner asked Bob for is no chain, and begins one: Bob again, at its end, is the fourth of that.
  lab.b.tx((x) => finished(lab.b.newId, x, { bot: 'bob' }));
  await rest(60);
  assert.deepEqual(lab.states('four'), ['skipped', 'done', 'skipped']);
});
