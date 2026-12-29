import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { questionsOf } from '../support/asked.ts';
import { RUNS, captureLab, today } from './support/lab.ts';

const DAY = 24 * 60 * 60_000;
async function where(t: TestContext) {
  const x = await captureLab(t);
  x.tracker('runs', RUNS);
  x.tracker('training', RUNS);
  const thread = x.chat();
  assert.equal(await x.hears(thread, 'ran 5k'), 0);
  const q = questionsOf(() => x.store);
  assert.deepEqual(q.states(), ['open']);
  const without = (...slugs: string[]): void => {
    x.tx((tx) => {
      for (const slug of slugs)
        tx.prepare('UPDATE collections SET put_away_at = 1 WHERE slug = ?').run([slug]);
    });
  };
  return { x, q, thread, without };
}

test('capture.where: it stands for days, and ends when no log takes the sentence any more', async (t) => {
  const { x, q, without } = await where(t);
  await x.away(3 * DAY);
  assert.deepEqual(q.upkeep(), ['open']);
  without('runs');
  assert.deepEqual(q.upkeep(), ['open'], 'the other log is there still');
  without('training');
  assert.deepEqual(q.upkeep(), ['superseded']);
});

test('capture.where: a plain no ends it, and so does the same entry that is there by now', async (t) => {
  const no = await where(t);
  await no.x.tell(no.thread, 'Never mind');
  assert.deepEqual(no.q.upkeep(), ['superseded']);

  const { x, q, thread } = await where(t);
  await x.does(thread, 'Put the 5 km of today into Runs', [
    'tracker',
    { op: 'upsert', collection: 'runs', values: { date: today(x), distance: 5 } },
  ]);
  assert.equal(x.data().length, 1);
  assert.deepEqual(q.upkeep(), ['superseded']);
});

test('capture.where: the same sentence said twice is asked on one open card', async (t) => {
  const { x, q, thread } = await where(t);
  await x.hears(thread, 'ran 5k');
  assert.deepEqual(q.states(), ['superseded', 'open']);
  await x.picks('Training');
  assert.deepEqual([x.data().length, x.data('training').length], [0, 1]);
});

test('capture.end: whether they still keep a log is asked until it is answered, or the log is at rest', async (t) => {
  const x = await captureLab(t);
  x.tracker('runs', RUNS);
  await x.hears(x.chat(), 'ran 5k');
  await x.away(14 * DAY);
  const q = questionsOf(() => x.store);
  assert.deepEqual(q.upkeep(), ['open']);
  // Put away by something that has not heard of the card.
  x.tx((tx) => tx.prepare('UPDATE collections SET put_away_at = 1, asked_card = NULL').run([]));
  assert.deepEqual(q.upkeep(), ['superseded']);
});
