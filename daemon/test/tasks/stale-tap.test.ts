import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject, TaskChangeAnswer, TaskNote } from '@xinu/proto';
import { stepIds } from '../../src/tasks/teach/keep-parts.ts';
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

test('stale.rule: a tap on an older list takes away the rule that it shows, and never the one that came after it', async (t) => {
  const { d, change, learn, note } = await day(t);
  const id = await learn();
  const thread = await d.thread();
  const rules = (): string[] => d.task('expenses')?.rules.map((r) => r.words) ?? [];
  const add = async (words: string): Promise<string> => {
    assert.equal(await d.ask(thread, `Change Expenses: ${words}`), 'succeeded', d.lines.slice(-6).join(''));
    return (await note(id)).lines.find((l) => l.part === 'rule')?.id ?? '';
  };
  const remove = (line: string): Promise<TaskChangeAnswer> =>
    change('DELETE', `${id}/lines/${encodeURIComponent(line)}`);
  const old = await add('never round a sum.');
  await remove(old);
  assert.deepEqual(rules(), []);
  const now = await add('always name the shop.');
  await assert.rejects(remove(old), { code: 'not_found' });
  assert.deepEqual(rules(), ['always name the shop.']);
  await remove(now);
  assert.deepEqual(rules(), []);
});

test('stale.twins: of two lines that say the same, one tap on an older list never takes the other', () => {
  const at = { messageId: 'msg_1', start: 0, end: 1 };
  const steps = ['save it', 'send it', 'save it'].map((text, i) => ({ n: i + 1, text, from: [at] }));
  const [before, after] = [stepIds(steps), stepIds(steps.slice(1))];
  assert.equal(new Set(before).size, before.length);
  assert.ok(!after.includes(before[0] ?? ''), 'a second tap on the one that is gone');
  assert.ok(!after.includes(before.at(-1) ?? ''), 'the one that is left is alone now');
});
