import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { until } from '../support/model-lab.ts';
import { decidesBy, proposal, teachDay } from '../support/teach-day.ts';
import { upkept } from '../support/upkeep.ts';

const HOUR = 60 * 60_000;
/** A task with two rules about the same thing, and the owner has asked to forget "the rule about the sum". */
async function asked(t: TestContext) {
  const d = await teachDay(t, {
    writes: () =>
      proposal({
        ...{ title: 'Expenses', when: 'Whenever I ask for my expenses' },
        steps: ['open the ledger', 'add up the month'].map((words) => ({ words, source: null })),
      }),
    chat: decidesBy((words) =>
      words.startsWith('Whenever')
        ? { as: 'task' }
        : { as: words.includes('forget the rule') ? 'remove_rule' : 'task_rule', task: 'expenses' },
    ),
  });
  const thread = await d.thread();
  for (const words of [
    'Whenever I ask for my expenses, open the ledger, add up the month.',
    'Change Expenses: never round a sum.',
    'Change Expenses: always repeat the sum.',
    'Change Expenses: forget the rule about the sum.',
  ])
    assert.equal(await d.ask(thread, words), 'succeeded', d.lines.slice(-6).join(''));
  const card = d.question(thread) ?? assert.fail('nothing is asked');
  assert.equal(card.prompt, 'Which rule do you mean?');
  return {
    ...{ d, thread, card },
    rules: (): string[] => d.task('expenses')?.rules.map((r) => r.words) ?? [],
    state: (): string => String(d.rows('SELECT state FROM cards WHERE id = ?', card.id)[0]?.['state']),
    forget: (): Promise<JsonObject> =>
      d.phone.change('DELETE', `/tasks/primary/${d.task('expenses')?.id ?? ''}`, {}),
  };
}

test('taught.question: it stands for hours after its run, and the tap still does it', async (t) => {
  const x = await asked(t);
  await upkept(x.d, 5 * HOUR);
  assert.equal(x.state(), 'open');
  await x.d.phone.answer(x.card.id, { option: x.card.options[1] ?? '' });
  await until('that rule is gone', () => x.rules().length === 1);
  assert.deepEqual(x.rules(), ['never round a sum.']);
});

test('taught.question: it ends with its task, and a tap before that says that the task is gone', async (t) => {
  const ended = await asked(t);
  await ended.forget();
  await upkept(ended.d, HOUR);
  assert.equal(ended.state(), 'superseded');

  const late = await asked(t);
  await late.forget();
  await late.d.phone.answer(late.card.id, { option: late.card.options[0] ?? '' });
  await until('the tap is answered', () => /gone already/.test(late.d.said(late.thread).text));
  assert.equal(late.d.said(late.thread).text, 'This task is gone already, and its rules with it.');
});

test('taught.question: a tap after a plain no cannot remove a rule before upkeep', async (t) => {
  const x = await asked(t);
  const before = x.rules();
  assert.equal(await x.d.ask(x.thread, 'Never mind'), 'succeeded');
  assert.equal(x.state(), 'open');
  await x.d.phone.answer(x.card.id, { option: x.card.options[0] ?? '' });
  await until(
    'the answer was handled',
    () => x.d.rows('SELECT 1 FROM taught WHERE card_id = ?', x.card.id).length === 0,
  );
  assert.deepEqual(x.rules(), before);
  assert.equal(x.state(), 'superseded');
});
