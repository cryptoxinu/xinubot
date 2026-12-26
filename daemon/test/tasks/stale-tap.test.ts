import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject, TaskChangeAnswer, TaskNote } from '@xinu/proto';
import { type TeachDay, decidesBy, proposal, teachDay } from '../support/teach-day.ts';

// A tap on what a device still shows, while the task has changed or another one has its place.

const STEPS = ['open the ledger', 'add up the month', 'compare it with May', 'write three lines'];
const TEACHES = `Whenever I ask for my expenses, ${STEPS.join(', ')}.`;
async function day(t: TestContext) {
  const d: TeachDay = await teachDay(t, {
    writes: () =>
      proposal({
        ...{ title: 'Expenses', when: 'Whenever I ask for my expenses' },
        steps: STEPS.map((words) => ({ words, source: null })),
      }),
    chat: decidesBy(() => ({ as: 'task' })),
  });
  const change = async (
    method: 'POST' | 'DELETE',
    path: string,
    body: JsonObject = {},
  ): Promise<TaskChangeAnswer> =>
    (await d.phone.change(method, `/tasks/primary/${path}`, body)) as unknown as TaskChangeAnswer;
  return {
    ...{ d, change },
    /** Teaches it in a new thread, and gives the id of the task. */
    learn: async (): Promise<string> => {
      assert.equal(await d.ask(await d.thread(), TEACHES), 'succeeded', d.lines.slice(-6).join(''));
      return d.task('expenses')?.id ?? '';
    },
    note: async (id: string): Promise<TaskNote> =>
      (await d.phone.call('GET', `/tasks/primary/${id}`)) as unknown as TaskNote,
    steps: (): string[] => d.task('expenses')?.steps.map((s) => s.text) ?? [],
  };
}

test('stale.step: a tap on an older list takes away the step that it shows, and no other (BO-26)', async (t) => {
  const { change, learn, note, steps } = await day(t);
  const id = await learn();
  assert.deepEqual(steps(), STEPS);
  const shown = (await note(id)).lines.filter((l) => l.part === 'step').map((l) => l.id);
  assert.equal(new Set(shown).size, STEPS.length);
  const take = (n: number): Promise<TaskChangeAnswer> =>
    change('DELETE', `${id}/lines/${encodeURIComponent(shown[n] ?? '')}`);
  await take(0);
  await take(1);
  assert.deepEqual(steps(), STEPS.slice(2));
  await assert.rejects(take(1), { code: 'not_found' });
  assert.deepEqual(steps(), STEPS.slice(2));
});

test('stale.earlier: a task has no version of the one that had its place before (BO-4)', async (t) => {
  const { change, learn, note } = await day(t);
  await change('DELETE', await learn());
  assert.deepEqual((await note(await learn())).earlier, []);
});

test('stale.task: no tap for a forgotten task touches the one that has its place now (BO-4)', async (t) => {
  const { d, change, learn, note } = await day(t);
  const old = await learn();
  const first = await note(old);
  const step = first.lines.find((l) => l.part === 'step')?.id ?? '';
  const less = await change('DELETE', `${old}/lines/${encodeURIComponent(step)}`);
  const out = await change('DELETE', old);
  const id = await learn();
  assert.notEqual(id, old);
  const files = (): (string | null)[] =>
    ['task.json', 'SKILL.md'].map((name) => d.file(`bots/primary/skills/expenses/${name}`));
  const before = files();

  for (const [how, version] of [
    ['undo', first.version],
    ['undo', less.version],
    ['undo', out.version],
    ['bring-back', first.version],
  ] as const) {
    await assert.rejects(change('POST', `${old}/${how}`, { version }), { code: 'conflict' }, how);
    await assert.rejects(change('POST', `${id}/${how}`, { version }), { code: 'not_found' }, how);
    assert.deepEqual(files(), before, how);
  }

  // Once its place is free the old one comes back.
  await change('DELETE', id);
  await change('POST', `${old}/undo`, { version: out.version });
  assert.equal(d.task('expenses')?.id, old);
});
