import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { Turn } from '../support/scripted-provider/script.ts';
import { decidesBy, proposal, says, teachDay } from '../support/teach-day.ts';
import { putItem } from '../support/vault-row.ts';

// What the owner says when they teach is in the task, and the receipt says no more than is so.

const place = (label: string, name = label): JsonObject => ({ label, name, site: null });
const CARS = proposal({
  ...{ title: 'Rental car', when: 'Whenever I ask for a rental car' },
  sources: [place('cars at Rondo', 'Rondo')],
});
const TEACHES = 'Whenever I ask for a rental car, look for cars at Rondo with my codes.';

test('not-left-out: one word that the writer left out goes back to it once, and is kept when it leaves it out again', async (t) => {
  const answers: { made: JsonObject | Turn }[] = [];
  const day = async (...made: (JsonObject | Turn)[]) => {
    answers.splice(0, answers.length, ...made.map((x) => ({ made: x })));
    const d = await teachDay(t, { writes: () => answers.shift()?.made });
    const thread = await d.thread();
    assert.equal(await d.ask(thread, TEACHES), 'succeeded', d.lines.slice(-6).join(''));
    const asked = d
      .writers()
      .map((w) => /<missed>\n([^]*?)\n<\/missed>/.exec(JSON.stringify(w).replaceAll('\\n', '\n'))?.[1]);
    const steps = d.task('rental-car')?.steps.map((s) => [s.text, s.source]);
    return { asked, steps, d, thread };
  };
  const whole = proposal({
    ...{ title: 'Rental car', when: 'Whenever I ask for a rental car' },
    ...{ sources: [place('cars at Rondo', 'Rondo')] },
    steps: [{ words: 'cars at Rondo with my codes', source: 'cars at Rondo' }],
  });
  const MISSED = '- look for cars at Rondo with my codes';
  const second = await day(CARS, whole);
  assert.deepEqual(second.asked, [undefined, MISSED]);
  assert.deepEqual(second.steps, [['cars at Rondo with my codes', 'rondo']]);

  const never = await day(CARS, CARS);
  assert.deepEqual(never.asked, [undefined, MISSED], 'it is asked once and no more');
  assert.deepEqual(never.steps, [['look for cars at Rondo with my codes', undefined]]);
  // There is no code of theirs yet, and the receipt says that and claims none.
  const { text, receipts } = never.d.said(never.thread);
  assert.equal(text, 'Learnt as **Rental car**: cars at Rondo, then a short answer.');
  assert.deepEqual(
    receipts[0]?.lines.map((l) => [l.text, l.action]),
    [['I have no code of yours for Rondo yet.', 'open_vault']],
  );

  const at_once = await day(whole);
  assert.deepEqual(at_once.asked, [undefined], 'nothing was left out, so nobody is asked again');
});

test('not-left-out: the receipt says "with your codes" place by place, and a login is no code', async (t) => {
  const d = await teachDay(t, {
    writes: () =>
      proposal({
        ...{ title: 'Rental car', when: 'Whenever I ask for a rental car' },
        sources: [place('cars at Rondo', 'Rondo'), place('Kestrel'), place('Wayline')],
      }),
    chat: () => says('All right.'),
  });
  putItem(d, { kind: 'login', title: 'Rondo' });
  putItem(d, { kind: 'membership', title: 'Kestrel company code' });
  const thread = await d.thread();
  const WORDS =
    'Whenever I ask for a rental car, look for cars at Rondo, Kestrel and Wayline with my company codes.';
  assert.equal(await d.ask(thread, WORDS), 'succeeded', d.lines.slice(-6).join(''));
  const { text, receipts } = d.said(thread);
  assert.equal(
    text,
    'Learnt as **Rental car**: cars at Rondo, Kestrel and Wayline (with your code at Kestrel), then a short answer.',
  );
  assert.deepEqual(
    receipts[0]?.lines.map((l) => l.text),
    ['I have no code of yours for Rondo and Wayline yet.'],
  );
});

for (const [part, limit, last] of [
  ['steps', 40, 'compare the final totals'],
  ['rules', 30, 'never delete anything'],
] as const) {
  test(`not-left-out: one more instruction beyond ${limit} ${part} leaves no partial task`, async (t) => {
    const when = 'Whenever I ask for a survey';
    const lines = Array.from({ length: limit }, (_, i) =>
      part === 'steps' ? `read section ${i + 1}` : `always show figure ${i + 1}`,
    );
    const d = await teachDay(t, {
      chat: decidesBy(() => ({ as: 'task' })),
      writes: () =>
        proposal({
          ...{ title: 'Survey', when },
          [part]: lines.map((words) => (part === 'steps' ? { words, source: null } : { words, check: null })),
        }),
    });
    const thread = await d.thread();
    const words = [when, ...lines, last].join(', ') + '.';
    assert.equal(await d.ask(thread, words), 'succeeded', d.lines.slice(-6).join(''));
    assert.equal(d.writers().length, 2, d.said(thread).text);
    assert.match(JSON.stringify(d.writers()[1]), new RegExp(last));
    const answer = d.said(thread);
    assert.equal(d.task('survey')?.name, undefined, answer.text);
    assert.deepEqual(answer.receipts, []);
    assert.match(answer.text, new RegExp(`${limit} ${part}`));
    assert.match(answer.text, /split/i);
  });
}
