import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject, TasksPage } from '@xinu/proto';
import { type Task, writeTask } from '../../src/bots/delegation/tasks.ts';
import { delegationLab } from '../support/delegation-lab.ts';
import { NO_LABELS } from '../support/temp-store.ts';

test('library: tasks sent or received by a bot fill the page only in the chosen space and visible threads', async (t) => {
  const x = await delegationLab(t);
  const threadId = x.chat();
  const hidden = x.chat({ privateTo: x.e.newId('dev') });
  const other = x.chat({ space: 'personal' });
  const query = { space: 'work', bot: 'research', state: 'open' };
  const page = async (q: JsonObject): Promise<TasksPage> =>
    (await x.route('GET /tasks', {}, {}, { query: q })) as unknown as TasksPage;
  const { expected, unseen } = x.tx((tx) => {
    const add = (more: Partial<Task>): string => {
      const task: Task = {
        id: x.e.newId('tsk'),
        title: 'Look it up',
        body: { v: 1, text: '', attempts: 0, notes: [] },
        state: 'open',
        mode: 'ask',
        origin: 'agent',
        labels: NO_LABELS,
        createdAt: x.clock.now(),
        threadId,
        space: 'work',
        fromBot: 'primary',
        toBot: 'research',
        ...more,
      };
      writeTask(tx, task, task.threadId ?? null);
      return task.id;
    };
    const expected = Array.from({ length: 51 }, (_, i) =>
      add(i % 2 === 0 ? {} : { fromBot: 'research', toBot: 'primary' }),
    )
      .sort()
      .reverse();
    add({ state: 'done' });
    add({ toBot: 'third' });
    add({ threadId: other, space: 'personal' });
    return { expected, unseen: add({ threadId: hidden }) };
  });
  const first = await page(query);
  assert.equal(first.tasks.length, 50);
  assert.equal(first.next, expected[49]);
  assert.ok(first.next);
  const last = await page({ ...query, after: first.next });
  assert.equal(last.next, undefined);
  assert.deepEqual(
    [...first.tasks, ...last.tasks].map((task) => task.id),
    expected,
  );
  assert.deepEqual(await page({ ...query, after: unseen }), { tasks: [] });
  assert.equal((await page({ space: 'work', bot: 'third' })).tasks.length, 1);
  assert.equal((await page({ space: 'personal' })).tasks.length, 1);
});
