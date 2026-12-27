import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Labels } from '@xinu/proto';
import { sourceRef } from '../../src/connections/registry.ts';
import type { ThreadRef } from '../../src/voices/types.ts';
import { rest } from '../support/engine-start.ts';
import { calls, says } from '../support/loop-lab.ts';
import { MIRA, type OutboundTest, WORDS, accountId, outboundStart } from '../support/outbound-start.ts';
import { DEVICE } from '../support/temp-store.ts';

/** Two conversations of one mailbox, of which the digest named the first. */
function talks(x: OutboundTest): ThreadRef {
  x.channel.thread('mail', 'work', {
    ...{ conversation: 'c2', subject: 'other', people: [] },
    messages: [{ id: 'm2', from: 'ann@holt.example', at: 2, text: 'Rosalind says hello.' }],
  });
  return x.channel.thread('mail', 'work', {
    ...{ conversation: 'c1', subject: 'plan', people: [] },
    messages: [{ id: 'm1', from: MIRA, at: 1, text: 'When does the plan come?' }],
  });
}
const rowOf = (x: OutboundTest, threadId: string): Record<string, unknown> =>
  x.store.readTx((r) => r.prepare('SELECT * FROM threads WHERE id = ?').get([threadId])) ?? {};

/** The tap on the item of a digest that stands in `from`, and all that the bot does then. */
async function tapped(
  x: OutboundTest,
  item: ThreadRef,
  from: string,
): Promise<[thread: string, run: string]> {
  x.script.add(
    calls({ name: 'draft_message', args: { op: 'conversation' } }),
    calls({
      name: 'draft_message',
      args: {
        ...{ op: 'draft', channel: 'mail', brief: 'the plan comes tomorrow' },
        ...{ thread: { ...item }, recipients: [{ handle: MIRA, kind: 'to' }] },
      },
    }),
    says('It is on the card.'),
  );
  const { threadId, runId } = x.tx((tx) =>
    x.port('replyDrafts').start(tx, { bot: 'primary', space: 'work', item, deviceId: DEVICE, from }),
  );
  await x.settled(runId);
  await rest();
  return [threadId, runId];
}

test('reply.fresh_context: a chat of its own that knows one conversation, and answers that one', async (t) => {
  const x = await outboundStart(t);
  const item = talks(x);
  const digest = x.chat({ labels: { private: true, privateSources: ['mail:something-else'] } });
  const [threadId, runId] = await tapped(x, item, digest);
  assert.notEqual(threadId, digest);
  const [d, ...others] = x.drafts();
  assert.ok(d !== undefined && others.length === 0, x.f.lines.slice(-3).join(''));
  assert.deepEqual([d.threadId, d.runId], [threadId, runId]);
  const target = d.target as { to?: string[]; replyTo?: { threadId: string } };
  assert.deepEqual([target.to, target.replyTo?.threadId], [[MIRA], 'c1']);
  assert.ok(x.card(d).body.text.includes(WORDS));
  assert.deepEqual([...x.states(d), x.service.done.length], ['open', null, 'open', 0], 'the owner sends it');
  // The bot reads it by itself first, and is not left with what the writer is shown.
  const [, afterRead] = x.asked.filter((r) => r.output === undefined);
  assert.match(JSON.stringify(afterRead?.messages), /When does the plan come\?/);
  const all = JSON.stringify(x.asked);
  assert.ok(!all.includes('Rosalind'));
  const row = rowOf(x, threadId);
  const labels = JSON.parse(String(row['labels'])) as Labels;
  assert.deepEqual(labels.privateSources, [sourceRef(accountId('mail', 'work'), 'c1')]);
  assert.equal(row['private_to'], null);
  // Which one it is was never put into the owner's mouth.
  const said = x.store.readTx((r) =>
    r.prepare("SELECT blocks FROM messages WHERE thread_id = ? AND role = 'owner'").all([threadId]),
  );
  assert.equal(said.length, 1);
  assert.doesNotMatch(JSON.stringify(said), /c1|m1/);
});

test('reply.private: from a digest that one device alone sees comes a chat that this one alone sees', async (t) => {
  const x = await outboundStart(t);
  const [threadId] = await tapped(x, talks(x), x.chat({ privateTo: DEVICE }));
  assert.equal(rowOf(x, threadId)['private_to'], DEVICE);
});

test('reply.other_chat: a chat that was opened for nothing has no conversation to read', async (t) => {
  const x = await outboundStart(t);
  talks(x);
  const heard = await x.call({ op: 'conversation' });
  assert.match(heard, /not_found|not opened/);
  assert.doesNotMatch(heard, /When does the plan come/);
  assert.deepEqual(x.drafts(), []);
});
