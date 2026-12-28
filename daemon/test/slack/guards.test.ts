import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { accessOf, setAccess } from '../../src/connectors/slack/access.ts';
import { slackStated } from '../../src/connectors/slack/stated.ts';
import type { Action } from '../../src/engine/types.ts';
import { holdBytes } from '../../src/outbound/senders.ts';
import { sam } from '../support/fake-auth/profiles.ts';
import { ANN, OWNER } from '../support/fake-slack/index.ts';
import { slackStart } from '../support/slack-start.ts';

const text = 'Here is the key.';
const room = 'C0TEAM';

async function ready(t: TestContext) {
  const x = await slackStart(t);
  const account = await x.link();
  const { url } = await x.open(account, { use: 'read_write' });
  await x.soon(x.finish(account, x.auth.slack.consent(url, { as: sam })));
  const { sender, targets } = x.slackPort;
  const voice = { id: account, kind: 'slack', label: 'Acorn' };
  const target = await x.soon(targets.build(voice, [{ handle: room }] as never)) as unknown as JsonObject;
  const { space, binding } = x.account(account);
  const change = (access: 'write' | 'read' | 'none') =>
    x.tx((tx) => setAccess(tx, x.clock, account, room, access));
  change('write');
  const shown = x.read((r) => slackStated(r, target, text).facts);
  const action = {
    ...{ account, space, binding, target, facts: { shown } },
    ...{ idempotencyKey: 'post-one', createdAt: x.clock.now() },
  } as unknown as Action;
  const post = (body = text) => {
    holdBytes(action, new TextEncoder().encode(body));
    return x.soon(sender.send(action, 'post-one', null, new AbortController().signal));
  };
  return { x, account, change, action, post, sender };
}

test('slack.last_audience: a new reader between approval and the post stops the sender', async (t) => {
  const { x, post } = await ready(t);
  x.there.rooms.get(room)?.members.push(ANN);
  await assert.rejects(post(), /who can read/);
  assert.deepEqual(x.there.writes(), []);
});

test('slack.last_facts: the final post still needs approval of every broadcast', async (t) => {
  const { x, post } = await ready(t);
  await assert.rejects(post('@channel everyone'));
  assert.deepEqual(x.there.writes(), []);
});

test('slack.last_access: closing the room after membership was read stops the post', async (t) => {
  const { x, change, post } = await ready(t);
  x.there.before = (method) => {
    if (method === 'conversations.members') change('none');
  };
  await assert.rejects(post());
  assert.deepEqual(x.there.writes(), []);
});

test('slack.last_size: the final post checks the escaped size again', async (t) => {
  const { x, post } = await ready(t);
  await assert.rejects(post('&'.repeat(801)), /4,000/);
  assert.deepEqual(x.there.writes(), []);
});

test('slack.own_mark: matching words by the owner cannot confirm a different action', async (t) => {
  const { x, sender, action, post } = await ready(t);
  x.there.say(room, OWNER, text);
  assert.equal(await x.soon(sender.readBack(action)), null);
  await post();
  assert.equal((await x.soon(sender.readBack(action)))?.level, 'read_back');
  assert.equal(await x.soon(sender.readBack({ ...action, idempotencyKey: 'post-two' })), null);
});

test('slack.last_binding: a different account cannot read back or post an earlier action', async (t) => {
  const { x, sender, action, post } = await ready(t);
  action.binding += 1;
  await assert.rejects(x.soon(sender.readBack(action)), /signed in/);
  await assert.rejects(post(), /signed in/);
  assert.deepEqual(x.there.writes(), []);
});

test('slack.restored: the right to write from the earlier installation does not carry over', async (t) => {
  const { x, account } = await ready(t);
  const row = x.account(account);
  assert.equal(x.read((r) => accessOf(r, row, room)), 'write');
  x.tx((tx) => tx.prepare("UPDATE meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'epoch'").run([]));
  assert.equal(x.read((r) => accessOf(r, row, room)), 'read');
});
