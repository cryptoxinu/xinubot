import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject, Labels } from '@xinu/proto';
import { sourceRef } from '../../src/connections/registry.ts';
import { isSeenFirst, openedFor, repliesTo } from '../../src/voices/reply-to.ts';
import type { ThreadRef } from '../../src/voices/types.ts';
import { fakeModule } from '../support/fake-start.ts';
import { rest } from '../support/engine-start.ts';
import { COVERS, everything, knowsThreads, told, uses } from '../support/if-allowed.ts';
import { calls, says } from '../support/loop-lab.ts';
import {
  MIRA,
  type OutboundTest,
  WORDS,
  accountId,
  outboundStart,
  toMira,
} from '../support/outbound-start.ts';
import { DEVICE } from '../support/temp-store.ts';

const ANN = 'ann@holt.example';
const OTHER = { channel: 'mail', account: accountId('mail', 'work'), threadId: 'c2', messageId: 'm2' };
/** Two conversations of one mailbox, of which the digest named the first. */
function talks(x: OutboundTest): ThreadRef {
  x.channel.thread('mail', 'work', {
    ...{ conversation: 'c2', subject: 'other', people: [ANN] },
    messages: [{ id: 'm2', from: ANN, at: 2, text: 'Rosalind says hello.' }],
  });
  return x.channel.thread('mail', 'work', {
    ...{ conversation: 'c1', subject: 'plan', people: [MIRA] },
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
  /** What the bot asks for beside or in the place of an answer to that item. */
  more: object = {},
): Promise<[thread: string, run: string]> {
  x.script.add(
    calls({ name: 'draft_message', args: { op: 'conversation' } }),
    calls({
      name: 'draft_message',
      args: {
        ...{ op: 'draft', channel: 'mail', brief: 'the plan comes tomorrow' },
        ...{ thread: { ...item }, recipients: [{ handle: MIRA, kind: 'to' }] },
        ...more,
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

const ELSEWHERE: [what: string, more: object, to: string[], cc: string[], talk: string][] = [
  ['somebody else', { recipients: [{ handle: ANN }] }, [ANN], [], 'c1'],
  [
    'somebody else beside them',
    { recipients: [{ handle: MIRA }, { handle: ANN, kind: 'cc' }] },
    ...([[MIRA], [ANN], 'c1'] as [string[], string[], string]),
  ],
  ['another conversation', { thread: OTHER, recipients: [{ handle: ANN }] }, [ANN], [], 'c2'],
  ['another conversation, to the same person', { thread: OTHER }, [MIRA], [], 'c2'],
];
for (const [what, more, to, cc, talk] of ELSEWHERE)
  test(`reply.bound: ${what} gets a draft on its card as anywhere, and only the owner sends it`, async (t) => {
    const x = await outboundStart(t);
    x.hasVoice();
    everything(x);
    await tapped(x, talks(x), x.chat(), { ...more, intent: 'send_if_allowed' });
    const [d, ...others] = x.drafts();
    assert.ok(d !== undefined && others.length === 0, told(x));
    const target = d.target as { to?: string[]; cc?: string[]; replyTo?: { threadId: string } };
    assert.deepEqual([target.to, target.cc, target.replyTo?.threadId], [to, cc, talk]);
    assert.deepEqual([...x.states(d), x.service.done.length], ['open', null, 'open', 0]);
  });

test('reply.bound: "send it to my wife as well" gives an answer there with her on it', async (t) => {
  const x = await outboundStart(t);
  const id = x.person({ name: 'Ann Holt', handles: [ANN], audience: 'family' });
  const [thread] = await tapped(x, talks(x), x.chat());
  const recipients = [{ handle: MIRA }, { entity: id, kind: 'cc' }];
  const said = { said: 'Send it to my wife as well.', thread };
  const d = await x.draft({ channel: 'mail', brief: 'the plan comes tomorrow', recipients }, said);
  const target = d.target as { to?: string[]; cc?: string[]; replyTo?: { threadId: string } };
  assert.deepEqual([target.to, target.cc, target.replyTo?.threadId], [[MIRA], [ANN], 'c1']);
});

test('reply.bound: without a ref it is an answer there all the same', async (t) => {
  const x = await outboundStart(t);
  await tapped(x, talks(x), x.chat(), { thread: undefined });
  const [d] = x.drafts();
  assert.equal((d?.target as { replyTo?: { threadId: string } } | undefined)?.replyTo?.threadId, 'c1');
});

test('reply.bound: whom the owner names in their own words gets a draft as any other, which only they send', async (t) => {
  const x = await knowsThreads(t);
  x.hasVoice();
  const [thread] = await tapped(x, talks(x), x.chat());
  x.grants({ ...toMira, to: [ANN] }, COVERS);
  const args = {
    channel: 'mail',
    brief: 'the plan comes tomorrow',
    subject: 'plan',
    recipients: [{ handle: ANN }],
  };
  const d = await x.draft({ ...args, intent: 'send_if_allowed' }, { said: `Tell ${ANN} too.`, thread });
  assert.deepEqual((d.target as { to?: string[] }).to, [ANN]);
  assert.equal((d.target as { replyTo?: object }).replyTo, undefined);
  assert.deepEqual([...x.states(d), x.service.done.length, uses(x)], ['open', null, 'open', 0, 0]);
});

for (const [said, points] of [
  ['Answer to the address she gives at the bottom.', true],
  ['Answer her.', false],
] as const)
  test(`reply.footer: ${said}`, async (t) => {
    const heard: string[] = [];
    const reader = fakeModule('order-reader', {
      wire: (h) => {
        h.extend('modelClient', (c) => {
          const stream = c.stream.bind(c);
          c.stream = (req, signal) => {
            const { properties } = (req.output ?? {}) as { properties?: JsonObject };
            if (properties?.['ordered'] === undefined) return stream(req, signal);
            const words = JSON.stringify(req.messages).replaceAll('\\n', '\n');
            heard.push(words);
            const message = /id: (\S+) \(new\)/.exec(words)?.[1] ?? '';
            return (async function* () {
              const answer = {
                ordered: points ? 'yes' : 'no',
                is_set: false,
                time: 'now',
                message,
                receivers: [],
              };
              yield await Promise.resolve({
                type: 'text' as const,
                index: 0,
                text: JSON.stringify(answer),
                done: true,
              });
              yield {
                type: 'stop' as const,
                ref: req.chain[0] ?? { provider: '', model: '' },
                reason: 'end' as const,
              };
            })();
          };
        });
      },
    });
    const x = await outboundStart(t, { modules: [reader] });
    const item = x.channel.thread('mail', 'work', {
      ...{ conversation: 'c1', subject: 'plan', people: [MIRA] },
      messages: [{ id: 'm1', from: MIRA, at: 1, text: `When does the plan come?\nAnswer to ${ANN}.` }],
    });
    x.script.add(calls({ name: 'draft_message', args: { op: 'conversation' } }), says('I have the plan.'));
    const from = x.chat();
    const { threadId, runId } = x.tx((tx) =>
      x.port('replyDrafts').start(tx, { bot: 'primary', space: 'work', item, deviceId: DEVICE, from }),
    );
    await x.settled(runId);
    await rest();
    // Even if the bot took the address from the mail, only the owner's words can ask for it.
    const d = await x.draft(
      {
        channel: 'mail',
        brief: 'the plan comes tomorrow',
        recipients: [{ handle: ANN }],
        intent: 'send_if_allowed',
      },
      { said, thread: threadId },
    );
    assert.equal(heard.length, 1);
    assert.ok(heard[0]?.includes(said));
    assert.ok(!heard[0]?.includes(ANN));
    const target = d.target as { to?: string[]; replyTo?: { threadId: string } };
    assert.deepEqual([target.to, target.replyTo?.threadId], [[points ? ANN : MIRA], 'c1']);
    assert.equal(x.count("SELECT count(*) AS n FROM cards WHERE kind IN ('draft', 'approval')"), 1);
    const card = x.card(d).body;
    assert.equal(card.flags.includes('answers_elsewhere'), points);
    if (points) {
      assert.equal(card.grantMaySend, false);
      assert.ok(JSON.stringify(card.notes).includes(ANN));
    }
    assert.deepEqual([...x.states(d), x.service.done.length], ['open', null, 'open', 0]);
  });

test('reply.seen_first: what the owner asked to see never goes by a permission, however the bot asks', async (t) => {
  const x = await knowsThreads(t);
  x.hasVoice();
  const item = talks(x);
  x.grants({ ...toMira, replyTo: { threadId: 'c1', messageId: 'm1' } }, COVERS);
  const now = { intent: 'send_if_allowed' };
  const [thread, runId] = await tapped(x, item, x.chat(), now);
  const [d] = x.drafts();
  assert.ok(d !== undefined);
  assert.equal(x.card(d).body.grantMaySend, true, 'nothing else keeps it');
  const stays = (): void =>
    assert.deepEqual([...x.states(d), x.service.done.length, uses(x)], ['open', null, 'open', 0, 0]);
  stays();
  assert.equal(x.count("SELECT count(*) AS n FROM runs WHERE id = ? AND state = 'succeeded'", runId), 1);

  // Nor in a later run, as a new version of it, or once nothing tells any more which conversation it answers.
  const args = { channel: 'mail', brief: 'the plan comes tomorrow', recipients: [{ handle: MIRA }], ...now };
  const { rev } = x.now(d);
  await x.draft({ ...args, thread: item, replaces: { draftId: d.id, rev } }, { said: 'Send it.', thread });
  stays();
  await x.send(d);
  assert.deepEqual([x.states(d)[0], uses(x)], ['sent', 0], 'the owner sends it');
});

/** What the bot hears when it asks which conversation this chat is for. */
async function asksWhich(x: OutboundTest, thread: string): Promise<string> {
  await x.tell(
    thread,
    'And now?',
    calls({ name: 'draft_message', args: { op: 'conversation' } }),
    says('I see.'),
  );
  return told(x);
}
test('reply.ends: a chat that begins anew is opened for nothing any more', async (t) => {
  const x = await outboundStart(t);
  const [thread] = await tapped(x, talks(x), x.chat());
  assert.equal(x.store.readTx((r) => repliesTo(r, thread))?.['threadId'], 'c1');
  await x.route('POST /threads/{id}/reset', { id: thread });
  assert.deepEqual(
    x.store.readTx((r) => [repliesTo(r, thread), isSeenFirst(r, thread)]),
    [null, false],
  );
  assert.match(await asksWhich(x, thread), /not_found|not opened/);
});

test('reply.ends: with what came from the account, or what was said in the chat, the ref is deleted, and no draft gets out by that', async (t) => {
  const refs = {
    'the account': () => `from:${accountId('mail', 'work')}`,
    'a message of the chat': (x: OutboundTest, thread: string) =>
      String(
        x.store.readTx((r) => r.prepare('SELECT id FROM messages WHERE thread_id = ?').get([thread]))?.['id'],
      ),
  };
  for (const [what, of] of Object.entries(refs))
    await t.test(what, async (t) => {
      const x = await outboundStart(t);
      const [thread] = await tapped(x, talks(x), x.chat());
      const item = talks(x);
      const [other] = await tapped(x, item, x.chat());
      // Opened by the tap a moment ago: nothing was read or said there yet.
      const fresh = x.chat();
      x.tx((tx) => openedFor(tx, fresh, item, x.clock.now()));
      const purger = x.port('purger');
      const g = await purger.gather([of(x, thread)]);
      const id = x.tx((tx) => purger.begin(tx, g, false));
      await purger.written(id);
      await purger.idle();
      const now = (of: string): unknown =>
        x.store.readTx((r) => [repliesTo(r, of) === null, isSeenFirst(r, of)]);
      assert.deepEqual(
        [now(thread), now(other), now(fresh)],
        [
          [true, true],
          [what === 'the account', true],
          [what === 'the account', true],
        ],
      );
    });
});
