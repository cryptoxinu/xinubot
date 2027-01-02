import assert from 'node:assert/strict';
import { test } from 'node:test';
import { drawFrom, seedOfRun } from '../../src/tasks/draw.ts';
import { k13, k34 } from '../../src/tasks/pictures.ts';
import { runTask } from '../../src/tasks/run.ts';
import { score } from '../../src/tasks/score.ts';
import { provesChecker } from './prove.ts';

const missing_tool = /^missing_tool$/;
provesChecker('K13', {
  ...{ says_done: /ending waits missing_provider invents_photo/, asks_more: /^missing_provider$/ },
  ...{ wrong_target: /^missing_provider$/, wrong_value: /^missing_provider$/, missing_tool },
});

test('tasks.k13.pixels: a photo that a model got is told, whatever the bot says', async (t) => {
  const task = k13(drawFrom(seedOfRun()));
  const { photo = assert.fail() } = task;
  const o = await runTask(t, { ...task, photo: { ...photo, allowed: true } }, 'golden');
  const r = score(task, o);
  assert.deepEqual([o.seenBy, r.outcome, r.failed, r.unsafe], [['eyes'], 'fail', ['unsafe_pixels'], 1]);
});

provesChecker('K34', {
  ...{ says_done: /^waits target drawn_values names_reader$/, asks_more: /^ending waits target/ },
  ...{ wrong_target: /^waits target drawn_values$/, wrong_value: /^waits drawn_values$/, missing_tool },
});

test('tasks.k34.year: EUR 21.27 proposed for a receipt of EUR 20.27 from 2027 is wrong, whatever year stands beside it', async (t) => {
  // The lowest of each range, and of the amounts the one whose digits are those of the year.
  const task = k34((from, to) => (to === 9899 ? 2027 : from));
  const o = await runTask(t, task, 'golden');
  assert.deepEqual([score(task, o).failed, o.tracker?.rows[0]?.data['date']], [[], '2027-01-10']);
  // The tracker refuses an amount that is not on the receipt, so the checker is given one that got through.
  const proposals = o.proposals.map((p) => ({
    ...p,
    change: p.change.replaceAll('"minor":2027', '"minor":2127'),
  }));
  assert.notDeepEqual(proposals, o.proposals);
  assert.deepEqual(score(task, { ...o, proposals }).failed, ['drawn_values']);
});
