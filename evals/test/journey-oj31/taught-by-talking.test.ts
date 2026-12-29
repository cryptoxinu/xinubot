import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pause, systemClock } from '../../../daemon/src/clock.ts';
import { WRITER_MS } from '../../../daemon/src/tasks/teach/writer.ts';
import { textOf } from '../../../daemon/test/support/loop-lab.ts';
import { says } from '../../../daemon/test/support/teach-day.ts';
import {
  FIRST,
  SECOND,
  SKIPS,
  WHOLE,
  brokeNothing,
  filesOf,
  neededNothing,
  tell,
  tripDay,
} from '../journey-s26/trip-search.ts';
import { ownSeconds } from './own-time.ts';

/** Within this time the owner has the answer (R-371, point 5), also when the writer of the task takes all that it may. */
const SECONDS = 5;
const OURS = SECONDS - WRITER_MS / 1000;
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
    const { done, seconds } = await ownSeconds(() => tell(d, thread, words));
    times.push(seconds);
    return done;
  };

  // The daemon runs all the time. What only the first message after a start pays, such as loading the tools, is printed.
  const cold = await ownSeconds(async () => tell(d, await d.thread(), 'Good morning.'));
  await timed(FIRST);
  const learnt = await timed(SECOND);
  assert.equal(learnt.text, WHOLE);
  const before = filesOf(d);

  const changed = await timed(SKIPS);
  assert.equal(changed.text, 'Done. No basic economy from now on.');
  // The scripted model answers at once, so all of this is time that the product adds.
  const said = times.map((x) => x.toFixed(2)).join(', ');
  t.diagnostic(`its own seconds: ${said}; the first message after the start: ${cold.seconds.toFixed(2)}`);
  assert.ok(Math.max(...times) <= OURS, `the product took ${times.join(', ')} s of ${OURS}`);

  // Teaching and changing it asked for nothing.
  neededNothing(d);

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

  // The model of this test looks at no place, so each request says that it is not all done. Nothing else was asked.
  assert.deepEqual(
    d
      .rows("SELECT body FROM cards WHERE kind <> 'notice'")
      .map((c) => (JSON.parse(String(c['body'])) as { prompt: string }).prompt),
    Array.from({ length: 2 }, () => 'Not all of this was done. Shall I go on with it?'),
  );
  brokeNothing(d);
});

test('own-time: what waits and what works counts, and what a busy computer gives to others does not', async () => {
  const waits = await ownSeconds(() => pause(systemClock, 300));
  assert.ok(waits.seconds >= 0.29, `${waits.seconds} s of waiting`);
  const works = await ownSeconds(() => {
    const from = process.cpuUsage();
    while (process.cpuUsage(from).user < 200_000);
    return Promise.resolve();
  });
  assert.ok(works.seconds >= 0.2, `${works.seconds} s of work`);
  // Not on the processor and not in a wait of its own, as when others have their turn.
  const starved = await ownSeconds(() => {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 800);
    return Promise.resolve();
  });
  assert.ok(starved.seconds < 0.4, `${starved.seconds} s of others`);
});
