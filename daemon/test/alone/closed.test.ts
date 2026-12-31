import assert from 'node:assert/strict';
import { test } from 'node:test';
import { calls, says, textOf } from '../support/loop-lab.ts';
import { until } from '../support/model-lab.ts';
import { OpenApp } from '../support/open-app.ts';
import { fakeTool, words } from '../support/tool-start.ts';
import { DAY, HOUR, alone } from './lab.ts';

// R-707 with the lock: what was ordered in the open app goes on under that order when its session is long over, and a word
// that comes from the closed app meanwhile neither stops it nor joins it.

test('alone.closed: an order outlives the session of the app, and a word from the closed app changes nothing of it', async (t) => {
  const PARTS = 40;
  const WORD = 'Forget the parts and book a car instead';
  let done = 0;
  let beside = '';
  const desk = fakeTool('desk', {
    read: {
      async does() {
        // Whoever holds the phone says something to a job that is at work.
        if (done === 5 && beside === '') {
          const { threadId } = await x.d.phone.send(thread, WORD, { way: 'siri' });
          beside = threadId as string;
        }
        x.d.later(HOUR);
        return words(`Part ${++done} is read.`);
      },
    },
  });
  const x = await alone(
    t,
    (seen) => {
      if (textOf(seen).includes(WORD)) return says('That waits until you open the app.');
      return done < PARTS ? calls({ name: 'desk', args: { op: 'read', n: done } }) : says('All are read.');
    },
    { tools: [desk] },
  );
  const { d } = x;
  const app = new OpenApp(d.phone, () => d.host.clock.now());
  await app.open();
  const thread = await d.thread();
  const began = d.host.clock.now();
  const { runId } = await app.say(thread, 'Read all forty parts');
  // Closing drops the connection. The later Siri request has no proof from the app.
  d.phone.close();
  const id = runId as string;
  await until('it is over', () => x.run(id).state === 'succeeded', 120_000).catch(() => assert.fail(x.why()));
  assert.ok(d.host.clock.now() - began > DAY);
  assert.equal(desk.ran.length, PARTS);
  await x.hears((p) => p.body === 'All are read.');
  assert.match(beside, /^thr_/, 'it was answered in a talk of its own');
  assert.notEqual(beside, thread);
  const of = (talk: string): unknown[] =>
    d
      .rows("SELECT DISTINCT run_id FROM messages WHERE thread_id = ? AND role = 'owner'", talk)
      .map((r) => r['run_id']);
  assert.deepEqual(of(thread), [id], 'the job read nothing but its order');
  assert.ok(!of(beside).includes(id));
});
