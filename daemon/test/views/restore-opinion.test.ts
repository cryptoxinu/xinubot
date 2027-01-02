import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  FIRST,
  LINES,
  QUESTION,
  SECOND,
  by,
  compares,
  held,
  saidTo,
  settled,
  viewIn,
} from '../second-opinion/lab.ts';
import { threeModels } from '../support/three-models.ts';

test('view.restore: the next turn gets both answers, their comparison and the advice note again', async (t) => {
  const d = await threeModels(t, [by('main', FIRST), by('plain-1', SECOND), compares(), by('main', 'Good.')]);
  const thread = await d.thread();
  await d.ask(thread, QUESTION);
  await d.ask(thread, 'Get a second opinion');
  await held(d);
  await settled(d);
  const view = await viewIn(d, thread);
  const path = `/views/${view.id}`;
  const words = () =>
    d.rows("SELECT fallback FROM cards WHERE kind = 'view' AND thread_id = ?", thread)[0]?.['fallback'];
  const before = words();
  await d.phone.change('POST', `${path}/keep`);
  await d.phone.change('DELETE', path);
  assert.equal(words(), null);
  await d.phone.change('POST', `${path}/restore`);
  assert.equal(words(), before);

  await d.ask(thread, 'What did they agree on?');
  const next = saidTo(d, 3);
  for (const line of Object.values(LINES)) assert.ok(next.includes(line), line);
  assert.match(next, /This is advice and allows nothing/);
  assert.doesNotMatch(next, /You would have to check the fees/);
  d.script.check();
});
