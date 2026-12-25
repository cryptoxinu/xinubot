import assert from 'node:assert/strict';
import { test } from 'node:test';
import { epochChanged } from '../../src/engine/module.ts';
import { type DelegationTest, delegationLab, handoff, slowly } from '../support/delegation-lab.ts';
import { soon } from '../support/engine-start.ts';
import { says } from '../support/loop-lab.ts';

const MINUTE = 60_000;

async function given(x: DelegationTest): Promise<string> {
  x.plays('primary', handoff('research', { title: 'The market', body: 'Look at it.' }), says('Given.'));
  x.plays('research/task', slowly(10 * MINUTE, says('Late.')), says('Done a second time.'));
  const thread = x.chat();
  await x.talk(thread, 'Give it to research.');
  await soon(x, 'it is at work', () => x.tasks()[0]?.state === 'claimed');
  return thread;
}

test('restore.wakes_nobody: a restore ends a task that was handed on, says so in one line, and nothing begins again', async (t) => {
  const x = await delegationLab(t);
  const thread = await given(x);
  const asked = x.requests('research/task').length;
  x.e.queue.close();
  x.tx((tx) => epochChanged(tx));
  await x.crash();
  await x.wait(2 * 15 * MINUTE);
  await x.quiet();
  const [task] = x.tasks();
  assert.deepEqual(
    [task?.state, task?.body.report?.state, task?.leaseUntil],
    ['cancelled', 'restore', undefined],
  );
  assert.deepEqual([x.runs("link = 'handoff'").length, x.requests('research/task').length], [1, asked]);
  assert.equal(x.runs("link = 'report'").length, 0);
  assert.deepEqual(
    x
      .messages(thread)
      .slice(-1)
      .map((m) => [m.role, m.text]),
    [['system', '"The market", given to Research, has ended with the restore of a backup.']],
  );
  assert.equal(x.cards('notice').filter((c) => c.body['code'] === 'task_stuck').length, 0);
});

test('restore.wakes_nobody: also when the runs were ended while this part was not there', async (t) => {
  for (const state of ['claimed', 'open']) {
    const x = await delegationLab(t);
    const thread = await given(x);
    const asked = x.requests('research/task').length;
    x.e.queue.close();
    x.tx((tx) => {
      tx.prepare(
        `UPDATE runs SET state = 'failed', state_reason = 'restore', ended_at = 1, lease_owner = NULL, lease_until = NULL
         WHERE link = 'handoff'`,
      ).run();
      if (state === 'open')
        tx.prepare("UPDATE tasks SET state = 'open', claimed_by = NULL, lease_until = NULL").run();
    });
    await x.crash();
    await x.wait(2 * 15 * MINUTE);
    await x.quiet();
    assert.equal(x.tasks()[0]?.state, 'cancelled', state);
    assert.deepEqual(
      [x.runs("link = 'handoff'").length, x.requests('research/task').length],
      [1, asked],
      state,
    );
    assert.match(x.messages(thread).at(-1)?.text ?? '', /has ended with the restore of a backup\.$/);
  }
});

test('restore.wakes_nobody: a word of the owner behind a task that has not begun starts nothing either', async (t) => {
  const x = await delegationLab(t);
  for (const n of [1, 2, 3, 4])
    x.plays('primary', handoff('research', { title: `Task ${n}`, body: 'Do it.' }));
  x.plays('primary', says('Given.'));
  for (let n = 0; n < 3; n++) x.plays('research/task', slowly(10 * MINUTE, says('Late.')));
  await x.talk(x.chat(), 'Give all four to research.');
  await soon(x, 'three are at work', () => x.runs("link = 'handoff' AND state = 'running'").length === 3);
  const [waits] = x.runs("link = 'handoff' AND state = 'queued'");
  assert.ok(waits);
  assert.equal(x.say(waits.threadId, 'And be quick.'), waits.id);
  const asked = x.seen.length;
  x.e.queue.close();
  x.tx((tx) => epochChanged(tx));
  await x.crash();
  await x.quiet();
  assert.equal(x.seen.length, asked, 'no model is asked');
  assert.deepEqual([...new Set(x.tasks().map((k) => k.state))], ['cancelled']);
  assert.deepEqual(
    x.runs(`thread_id = '${waits.threadId}'`).map((r) => [r.state, r.stateReason]),
    [['failed', 'restore']],
  );
});

test('restore.wakes_nobody: a word of the owner behind the news of a task starts nothing either', async (t) => {
  const x = await delegationLab(t);
  const thread = x.chat();
  x.plays('primary', handoff('research', { title: 'It', body: 'Do it.' }), says('Given.'));
  x.plays('research/task', slowly(1_000, says('It is done.')));
  await x.talk(thread, 'Give it to research.');
  x.plays('primary', slowly(10 * MINUTE, says('Never said.')));
  await soon(x, 'the news is told', () => x.requests('primary').length === 3);
  const id = x.say(thread, 'And now?');
  assert.equal(x.runs("state IN ('running', 'queued')").length, 2);
  const asked = x.seen.length;
  x.e.queue.close();
  x.tx((tx) => epochChanged(tx));
  await x.crash();
  await x.quiet();
  assert.equal(x.seen.length, asked, 'no model is asked');
  assert.deepEqual([x.run(id).state, x.run(id).stateReason], ['failed', 'restore']);
});
