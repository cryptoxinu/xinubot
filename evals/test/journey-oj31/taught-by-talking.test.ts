import assert from 'node:assert/strict';
import { test } from 'node:test';
import { textOf } from '../../../daemon/test/support/loop-lab.ts';
import { says } from '../../../daemon/test/support/teach-day.ts';
import {
  FIRST,
  PLACES,
  SECOND,
  SKIPS,
  filesOf,
  neededNothing,
  tell,
  tripDay,
} from '../journey-s26/trip-search.ts';

/** Within this time the owner has the answer. A Mac or a runner that does much else at once gets more. */
const SECONDS = 5;
const SLOW = 3;
const REQUEST = 'Trip search to Lisbon, 12 to 19 March.';
const RULE = `Rule: ${SKIPS}`;

test('OJ31: taught by talking, changed for the next request, and one tap gives back the task as it was', async (t) => {
  const requests: string[] = [];
  const d = await tripDay(t, (seen) => {
    requests.push(textOf(seen));
    return says('Larkwing is the pick.');
  });
  const thread = await d.thread();
  const times: number[] = [];
  const timed = async (words: string): ReturnType<typeof tell> => {
    const at = performance.now();
    const said = await tell(d, thread, words);
    times.push((performance.now() - at) / 1000);
    return said;
  };

  await timed(FIRST);
  const learnt = await timed(SECOND);
  for (const name of PLACES) assert.ok(learnt.text.includes(name), learnt.text);
  assert.match(learnt.text, /Give me a place and dates\.$/);
  const before = filesOf(d);

  const changed = await timed(SKIPS);
  assert.equal(changed.text, 'Done. No basic economy from now on.');
  assert.ok(Math.max(...times) <= SECONDS * SLOW, `the answers took ${times.join(', ')} s`);

  /** The one request that the model got for the task, in a talk that knows nothing of the teaching. */
  const asked = async (): Promise<string> => {
    requests.length = 0;
    await tell(d, await d.thread(), REQUEST);
    assert.equal(requests.length, 1);
    const [text = ''] = requests;
    assert.match(text, /A task that the owner taught you: "Trip search"/);
    assert.match(text, /place: Lisbon \(from: message\)\ndates: 12 to 19 March/);
    return text;
  };
  assert.ok((await asked()).includes(RULE), 'it holds for the very next request');

  const [receipt] = changed.receipts;
  await d.phone.change('POST', `/tasks/primary/${receipt?.task ?? ''}/undo`, {
    version: receipt?.version ?? '',
  });
  assert.deepEqual(filesOf(d), before, 'byte for byte');
  assert.ok(!(await asked()).includes(RULE), 'and it holds no more');

  neededNothing(d);
});
