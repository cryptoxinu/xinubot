import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AccountsAnswer, ConnectionChoice, Json, JsonObject } from '@xinu/proto';
import { DANA, LEE, OWNER } from '../support/fake-slack/index.ts';
import { askedOnceRead } from '../support/mail-daemon.ts';
import { says, slackCall, slackDaemon } from '../support/slack-daemon.ts';

test('slack.picker: the list shows what bots may do in each conversation, and one signature changes several of them', async (t) => {
  const x = await slackDaemon(t);
  const { d, there, account, next } = x;
  there.room('C0BOTH', 'with-birch', [OWNER, LEE], { external: true });
  const list = async () =>
    (await d.phone.call('GET', `/accounts?choices=${account}`)) as unknown as AccountsAnswer;
  const { accounts, choices = [] } = await list();
  assert.equal(accounts.find((a) => a.id === account)?.hasConversations, true);
  const seen = (all: ConnectionChoice[]) => all.map((c) => [c.title, c.kind, c.access, c.external]);
  assert.deepEqual(seen(choices), [
    ['Dana Reed', 'dm', 'read', false],
    ['#planning', 'private', 'read', false],
    ['#team', 'public', 'read', false],
    ['#with-birch', 'public', 'read', true],
  ]);
  assert.ok(!JSON.stringify(choices).includes('C0ELSE'), 'the owner is not in it');

  const settingOf = (title: string): string =>
    choices.find((c) => c.title === title)?.setting ?? assert.fail(`nothing can be signed for ${title}`);
  const sign = async (wanted: Record<string, Json>): Promise<string> => {
    const items = Object.entries(wanted).map(([title, value]): JsonObject => ({
      kind: 'thing_setting',
      key: settingOf(title),
      value,
    }));
    const { pendingId = '', diffDigest = '', policyVersion = 0, diff } = await askedOnceRead(d.phone, items);
    assert.deepEqual(accessNow(await list()), before, 'nothing counts before it is signed');
    const authority = d.phone.own({ kind: 'policy', pendingId, diffDigest, policyVersion });
    await d.phone.change('POST', '/policy/confirm', { authority: { ...authority } });
    return JSON.stringify(diff ?? null);
  };
  const accessNow = (a: AccountsAnswer) => (a.choices ?? []).map((c) => c.access);
  let before = accessNow(await list());
  const diff = await sign({ '#planning': 'none', '#team': 'write' });
  assert.match(diff, /neither read nor write in the conversation C0PLAN/);
  assert.match(diff, /post there after your approval/);
  before = accessNow(await list());
  assert.deepEqual(before, ['read', 'none', 'write', 'read']);

  // What was closed is closed: a bot that asks for it gets nothing of it.
  there.say('C0PLAN', DANA, 'The plan is secret');
  next.push(slackCall('history', { channelId: 'C0PLAN' }), says('I cannot read it.'));
  assert.equal(await d.ask(await d.thread(), 'What is the plan?'), 'succeeded');
  assert.doesNotMatch(x.given(), /The plan is secret/);

  await sign({ '#planning': null, '#team': null });
  assert.deepEqual(accessNow(await list()), ['read', 'read', 'read', 'read']);
});

test('slack.picker_limit: a cut list says so and a member can still close a conversation by id', async (t) => {
  const { d, there, account } = await slackDaemon(t);
  for (let n = 0; n < 2001; n += 1) there.room(`C8${n}`, `room-${n}`, [OWNER, DANA]);
  const path = `/accounts?choices=${account}`;
  const list = await d.phone.call('GET', path);
  assert.equal(list['choicesIncomplete'], true);
  const found = (await d.phone.call('GET', `${path}&conversation=C82000`)) as unknown as AccountsAnswer;
  const [choice] = found.choices ?? [];
  assert.equal(choice?.id, 'C82000');
  const items = [{ kind: 'thing_setting', key: choice.setting ?? '', value: 'none' }];
  const { pendingId = '', diffDigest = '', policyVersion = 0 } = await askedOnceRead(d.phone, items);
  const authority = d.phone.own({ kind: 'policy', pendingId, diffDigest, policyVersion });
  await d.phone.change('POST', '/policy/confirm', { authority: { ...authority } });
  const updated = (await d.phone.call('GET', `${path}&conversation=C82000`)) as unknown as AccountsAnswer;
  assert.equal(updated.choices?.[0]?.access, 'none');
  const other = await d.phone.call('GET', `${path}&conversation=C0ELSE`);
  assert.deepEqual(other['choices'], []);
});

test('slack.picker_search: a conversation behind 3,000 others is found by a part of its name', async (t) => {
  const { d, there, account, web } = await slackDaemon(t);
  // So many that a search which ends where the list does would not come to it.
  for (let n = 0; n < 3000; n += 1) there.room(`C8${n}`, `room-${n}`, [OWNER, DANA]);
  there.room('C9LATE', 'zürich-launch', [OWNER, LEE], { kind: 'private' });
  there.room('C9CAPS', 'design', [OWNER, LEE]);
  there.room('C9GONE', 'zurich-old', [LEE]);
  const path = `/accounts?choices=${account}`;
  const list = (await d.phone.call('GET', path)) as unknown as AccountsAnswer;
  assert.equal(list.choicesIncomplete, true);
  assert.ok(!(list.choices ?? []).some((c) => c.id === 'C9LATE'), 'the list ends before it');
  const search = async (words: string): Promise<AccountsAnswer> =>
    (await d.phone.call(
      'GET',
      `${path}&conversation=${encodeURIComponent(words)}`,
    )) as unknown as AccountsAnswer;
  const titles = async (words: string) => (await search(words)).choices?.map((c) => c.title);
  const asked = web.hits('slack.com/api/users.conversations');
  assert.deepEqual(await titles('Zurich'), ['#zürich-launch'], 'and none that the owner is not in');
  const once = web.hits('slack.com/api/users.conversations');
  assert.ok(once > asked);
  assert.deepEqual(await titles('#launch'), ['#zürich-launch']);
  assert.deepEqual(await titles('DESIGN'), ['#design'], 'capitals alone are no id');
  assert.deepEqual(await titles('dana'), ['Dana Reed']);
  assert.deepEqual(await titles('nothing like it'), []);
  assert.equal(web.hits('slack.com/api/users.conversations'), once, 'the next letters ask Slack nothing');
  const many = await search('room-');
  assert.equal(many.choices?.length, 40);
  assert.equal((await search('room-7')).choices?.[0]?.title, '#room-7', 'the nearest one comes first');
  assert.equal(many.choicesIncomplete, undefined, 'all of them were gone through');
  // What is found is signed for as any other.
  const [found] = (await search('zurich')).choices ?? [];
  assert.equal(found?.setting, `slack:${account}:conversation:C9LATE`);
});

for (const [reason, page] of [
  ['missing cursor', { channels: [{ id: 'C0PLAN' }], has_more: true }],
  ['contradictory membership', { channels: [{ id: 'C0PLAN', is_member: false }] }],
  ['invalid membership', { channels: [{ id: 'C0PLAN', is_member: 'true' }] }],
  ['invalid archive flag', { channels: [{ id: 'C0PLAN', is_archived: 'true' }] }],
] as const) {
  test(`slack.partial_inventory: ${reason} leaves omitted rooms unresolved`, async (t) => {
    const x = await slackDaemon(t);
    const { account, d, web } = x;
    await x.sign({ in: 'C0TEAM' }, 'write');
    web.set('slack.com/api/users.conversations', {
      type: 'application/json',
      body: JSON.stringify({ ok: true, ...page }),
    });
    const path = `/accounts?choices=${account}`;
    const list = (await d.phone.call('GET', path)) as unknown as AccountsAnswer;
    const back = (await d.phone.call('GET', `${path}&conversation=C0TEAM`)) as unknown as AccountsAnswer;
    assert.deepEqual([list.choicesIncomplete, back.choices?.[0]?.access], [true, 'write']);
    assert.deepEqual(
      list.choices?.map((room) => room.id),
      reason === 'missing cursor' ? ['C0PLAN'] : [],
    );
  });
}

test('slack.picker_membership: only a confirmed departure ends the signed permission', async (t) => {
  const x = await slackDaemon(t);
  const { account, d, web } = x;
  await x.sign({ in: 'C0TEAM' }, 'write');
  const path = `/accounts?choices=${account}`;
  web.set('slack.com/api/users.conversations', {
    type: 'application/json',
    body: JSON.stringify({ ok: true, channels: [{ name: 'team' }, { id: 'C0PLAN' }] }),
  });
  const list = (await d.phone.call('GET', path)) as unknown as AccountsAnswer;
  assert.equal(list.choicesIncomplete, true);
  assert.deepEqual(
    list.choices?.map((c) => c.id),
    ['C0PLAN'],
  );
  const lookup = async (membership: JsonObject) => {
    web.set('slack.com/api/conversations.info', {
      type: 'application/json',
      body: JSON.stringify({ ok: true, channel: { id: 'C0TEAM', ...membership } }),
    });
    return (await d.phone.call('GET', `${path}&conversation=C0TEAM`)) as unknown as AccountsAnswer;
  };
  const uncertain = await lookup({});
  assert.deepEqual(uncertain.choices, []);
  assert.equal(uncertain.choicesIncomplete, true);
  assert.equal((await lookup({ is_member: true })).choices?.[0]?.access, 'write');
  const left = await lookup({ is_member: false });
  assert.deepEqual(left.choices, []);
  assert.equal(left.choicesIncomplete, undefined);
  assert.equal((await lookup({ is_member: true })).choices?.[0]?.access, 'read');
});
