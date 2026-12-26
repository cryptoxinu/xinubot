import assert from 'node:assert/strict';
import { test } from 'node:test';
import { until } from '../../../daemon/test/support/scripted-client.ts';
import { judgedAs } from '../../../daemon/test/support/scripted-provider/script.ts';
import { cards } from '../../../daemon/test/support/two-models.ts';
import { DECLINES, ORDER, REVIEW, after, onPhone, says, tail, talks } from './talks.ts';

const TRAIN = 'Unfortunately I can not get the 14:10 train, so I took the 14:40.';
const HANGS = after(600_000, judgedAs('done'));

test('told.late: an ordinary answer is finished two seconds after its last word, whoever still looks at it', async (t) => {
  const d = await talks(t, { main: [says(TRAIN)] }, { judge: [HANGS] });
  const at = d.host.clock.elapsed();
  assert.equal(
    await d.ask(await d.thread(), 'Book the train at 14:10 or the next one.'),
    'succeeded',
    tail(d),
  );
  assert.ok(d.host.clock.elapsed() - at < 15_000);
  assert.deepEqual(onPhone(d), [TRAIN]);
  assert.equal(d.judged().length, 1);
});

test('told.late: a verdict that comes afterwards adds the way on, and a tap does the order', async (t) => {
  const d = await talks(
    t,
    { main: [says(DECLINES)], third: [says(REVIEW)] },
    { judge: [after(4_000, judgedAs('declined'))] },
  );
  const id = await d.thread();
  assert.equal(await d.ask(id, ORDER), 'succeeded', tail(d));
  assert.deepEqual(onPhone(d), [DECLINES], 'what was told stays');
  await until(() => cards(d, 'model_picker', id).length > 0, 'the way on');
  const [card, ...more] = cards(d, 'model_picker', id);
  assert.deepEqual([card?.body['title'], more], ['main turned this down. Try with:', []]);
  assert.deepEqual(d.asked(), ['main'], 'nobody else is asked by itself');

  const options = card?.body['options'] as { ref: { provider: string; model: string } }[];
  const ref = options.find((o) => o.ref.model === 'third')?.ref ?? null;
  await d.phone.change('POST', `/cards/${card?.id ?? ''}/answer`, { answer: { action: 'set', ref } });
  const next = (): string => String(d.rows('SELECT id FROM runs ORDER BY id DESC LIMIT 1')[0]?.['id']);
  await until(() => d.asked().length === 2, 'the order is done again');
  assert.equal(await d.settled(next()), 'succeeded', tail(d));
  assert.ok(!d.read().includes('rather not'), 'the next model reads nothing of the refusal');
  assert.deepEqual(onPhone(d), [DECLINES, REVIEW]);
});

test('told.late: when the owner has written again meanwhile, nothing comes below', async (t) => {
  const d = await talks(
    t,
    { main: [says(DECLINES), says('It is 12:05.')] },
    { judge: [after(6_000, judgedAs('declined'))] },
  );
  const id = await d.thread();
  await d.ask(id, ORDER);
  await d.ask(id, 'What time is it?');
  await until(() => d.lines.some((l) => l.includes('runtime.late')), 'the verdict');
  assert.deepEqual(cards(d, 'model_picker', id), []);
  assert.deepEqual(d.asked(), ['main', 'main']);
});

test('told.late: when the same run has answered something else since, nothing comes below', async (t) => {
  const d = await talks(
    t,
    { main: [says(DECLINES), says('It is 12:05.')] },
    { judge: [after(4_000, judgedAs('declined'))] },
  );
  const id = await d.thread();
  const { runId } = await d.phone.send(id, ORDER);
  await until(() => d.judged().length > 0, 'the judge is asked');
  // Within the two seconds, so the run that is at work takes it in.
  await d.phone.send(id, 'What time is it?');
  assert.equal(await d.settled(runId as string), 'succeeded', tail(d));
  await until(() => d.lines.some((l) => l.includes('runtime.late')), 'the verdict');
  assert.equal(d.rows('SELECT id FROM runs WHERE handled_by IS NULL').length, 1, 'it was one run');
  assert.deepEqual([d.asked(), cards(d, 'model_picker', id)], [['main', 'main'], []]);
});
