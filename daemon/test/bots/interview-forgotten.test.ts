import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Fields, beginInterview, fillIn, interviewOf } from '../../src/bots/designer/interview.ts';
import { memoryStart } from '../support/memory-start.ts';
import { DEVICE } from '../support/temp-store.ts';

/** The interview keeps what a model made of the owner's words, so it goes with the message that they stood in. */
test('interview.forgotten: what was made of a message goes with it, and is asked again', async (t) => {
  const x = await memoryStart(t);
  const threadId = x.chat();
  // What is said on no phone or Mac of the owner counts for nothing here.
  x.tx((tx) => {
    tx.prepare(
      `INSERT INTO devices (id, name, kind, host_installed, state, sign_pub, sign_key_id, namespaces, capabilities,
         last_seen_at, time_zone, created_at) VALUES (?, 'p', 'phone', 0, 'enrolled', 'p', 'k', '[]', '[]', 1, 'UTC', 1)`,
    ).run([DEVICE]);
  });
  const wish = 'I want a bot for quokkatown trips';
  await x.tell(threadId, wish);
  const message = String(
    x.store.readTx((r) => r.prepare("SELECT id FROM messages WHERE role = 'owner'").get([]))?.['id'],
  );
  const at = { threadId, now: x.clock.now() };
  const fields: Fields = {
    outcome: { said: { value: 'Finds boats to the marsupials', words: 'quokkatown trips' } },
  };
  const before = x.tx((tx) => {
    beginInterview(tx, 'stp_one', { wish }, at);
    return fillIn(tx, 'stp_one', fields, at);
  });
  assert.equal(before.said.outcome?.value, 'Finds boats to the marsupials');

  const purger = x.port('purger');
  const g = await purger.gather([message]);
  await purger.written(x.tx((tx) => purger.begin(tx, g, false)));
  await purger.idle();
  const kept = x.store.readTx((r) =>
    JSON.stringify(r.prepare("SELECT value FROM meta WHERE key GLOB 'bot_interview:*'").all([])),
  );
  assert.doesNotMatch(kept, /marsupials|quokkatown/);
  const after = x.store.readTx((r) => interviewOf(r, 'stp_one', at));
  assert.deepEqual([after.said, after.open, after.wish], [{}, ['outcome'], undefined]);
});
