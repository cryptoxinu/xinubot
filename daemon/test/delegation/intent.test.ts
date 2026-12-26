import assert from 'node:assert/strict';
import { test } from 'node:test';
import { delegationLab, handoff, slowly } from '../support/delegation-lab.ts';
import { signed } from '../support/engine-start.ts';
import { calls, says } from '../support/loop-lab.ts';

test('intent.travels: two bots that answer for one request send one answer, and the second is told of the first', async (t) => {
  const x = await delegationLab(t);
  const send = (text: string) => calls({ name: 'chatter', args: { op: 'send', text } });
  x.tx((tx) => {
    const at = x.clock.now();
    x.port('contactsSent').record(tx, x.account, 'sam@known.example', at, 'owner');
    for (const bot of ['primary', 'research'])
      signed(tx, { kind: 'bot_permission', key: `${bot}.tools.allow`, value: ['chatter'], at });
  });
  x.plays('primary', handoff('research', { body: 'Answer Sam.' }), send('Friday works.'), says('Sent.'));
  x.plays('research/task', slowly(60_000, send('Yes, on Friday.')), says('Sam has an answer.'));
  const id = await x.talk(x.chat(), 'Tell Sam that Friday works.');
  const [first] = x.asks();
  assert.equal(first?.runId, id);
  x.decide(first.id, 'once');
  await x.wait(60_000);
  await x.quiet();
  assert.equal(x.outside.chatter.ran.length, 1);
  assert.equal(x.action(first.id).state, 'confirmed');

  const [second] = x.asks();
  const [task] = x.tasks();
  assert.ok(second);
  assert.equal(x.run(second.runId).link, 'handoff');
  assert.equal(second.intentId, first.intentId);
  assert.equal(task?.body.requestRef, first.intentId);
  assert.deepEqual([second.decision.floor, second.decision.earlier], [true, [first.id]]);
});
