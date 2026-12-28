import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { MessageEvent } from '../../src/connectors/shared/message-source.ts';
import { slackStartsKey } from '../../src/policy/slack-items.ts';
import type { Trigger } from '../../src/scheduler/automation.ts';
import { findSource } from '../../src/scheduler/triggers/port.ts';
import { automationApp } from '../support/automation-app.ts';
import { automation } from '../support/automations.ts';
import { app as connections } from '../support/connections-journey.ts';
import { SLACK_CLIENT } from '../support/connections-start.ts';
import { alex } from '../support/fake-auth/profiles.ts';
import { DANA, KIM } from '../support/fake-slack/index.ts';
import { askedOnceRead, signIn } from '../support/mail-daemon.ts';
import { until } from '../support/model-lab.ts';
import { type SlackDaemon, call, says, slackDaemon } from '../support/slack-daemon.ts';

const LOOK = 61_000;

async function setting({ phone }: SlackDaemon['d'], key: string, value: boolean) {
  const items = [{ kind: 'thing_setting', key, value }];
  const { pendingId = '', diffDigest = '', policyVersion = 0 } = await askedOnceRead(phone, items);
  const authority = phone.own({ kind: 'policy', pendingId, diffDigest, policyVersion });
  await phone.change('POST', '/policy/confirm', { authority: { ...authority } });
}

async function secondAccount({ d, there, auth }: SlackDaemon) {
  there.is(alex, { id: KIM, name: 'Kim Lee' });
  const app = connections(d.phone);
  const { id } = await app.add('slack', 'personal');
  for (let n = 0; n < 20 && (await app.view(id))?.next === 'guide'; n += 1) {
    await app.enter(id, 'client_id', SLACK_CLIENT);
    await app.check(id);
  }
  await signIn(d, auth, alex, id);
  await setting(d, slackStartsKey(id), true);
  return id;
}

async function mentions(t: TestContext, group: boolean | 'accounts' = false) {
  const x = await slackDaemon(t);
  const { account, d, next, there } = x;
  await x.sign('starts_work', true);
  const app = automationApp(d.phone);
  const named: Trigger = {
    kind: 'message',
    account,
    filter: [{ field: 'mentions_owner', op: 'equals', value: 'true' }],
  };
  const second = group === 'accounts' ? await secondAccount(x) : account;
  const team: Trigger = {
    kind: 'message',
    account: second,
    filter: group === 'accounts' ? named.filter : [{ field: 'channel', op: 'equals', value: 'team' }],
  };
  const made = await app.put(
    automation({
      ...{ slug: 'watch', name: 'When named', prompt: 'Read Slack.', tools: ['slack'] },
      trigger: group ? { kind: 'group', any: [named, team] } : named,
    }),
  );
  if (!made.free) await app.enable(made.ref);
  await until('all watches to open', () => {
    const ready = d.rows(
      "SELECT member FROM watches WHERE automation = 'watch' AND state ->> '$.places.C0TEAM' IS NOT NULL",
    );
    return ready.length === (group ? 2 : 1);
  });
  next.push(call('send_card', { op: 'text', markdown: 'Dana has a question.' }), says('Done.'));
  const rows = () =>
    d.rows(
      `SELECT o.trigger_key, coalesce(h.state, o.state) AS state, o.run_id, o.started_at, o.unknown_since
       FROM occurrences o LEFT JOIN occurrences h ON h.id = o.folded_into
       WHERE o.automation = 'watch' ORDER BY o.trigger_key`,
    );
  const replies = () =>
    there.asked.filter((a) => a.method === 'conversations.replies').map((a) => a.args['ts']);
  const ranOnce = () => {
    assert.equal(d.rows("SELECT id FROM runs WHERE automation = 'watch'").length, 1);
    assert.equal(d.rows("SELECT id FROM cards WHERE kind = 'text' AND state = 'open'").length, 1);
  };
  return { ...x, second, rows, replies, ranOnce };
}

const membership = (id: string, member: boolean) => ({
  type: 'application/json',
  body: JSON.stringify({ ok: true, channel: { id, is_member: member } }),
});

for (const pause of ['account', 'global']) {
  test(`daemon.slack_queue: after an ${pause} pause every room is asked for again`, async (t) => {
    const { account, d, there, web, rows, replies, ranOnce } = await mentions(t);
    const at = d.host.clock.now() + 5000;
    const left = there.say('C0PLAN', DANA, '<@U0SAM> Old request', { at });
    const pending = there.say('C0TEAM', DANA, '<@U0SAM> Question', { at: at + 1000 });
    const checked: string[] = [];
    let back = false;
    web.set('slack.com/api/conversations.info', (_, request) => {
      const id = new URL(request.path, 'https://slack.com').searchParams.get('channel') ?? '';
      checked.push(id);
      if (!back && id === 'C0TEAM') return { stall: 'start' };
      return membership(id, id === 'C0TEAM');
    });
    await d.waited(LOOK);
    await until('the other room to stall', () => checked.length >= 2);
    assert.deepEqual(checked, ['C0PLAN', 'C0TEAM']);
    const { phone } = d;
    await phone.change('POST', pause === 'account' ? `/accounts/${account}/pause` : '/pause', {});
    await until('the check to stop', () =>
      rows().every((r) => r['state'] !== 'due' || r['started_at'] === null),
    );
    const states = () => rows().map((r) => [r['trigger_key'], r['state'], r['run_id'] !== null]);
    const old = `slack:${account}:C0PLAN:${left.ts}`;
    const key = `slack:${account}:C0TEAM:${pending.ts}`;
    assert.deepEqual(states(), [
      [old, 'due', false],
      [key, 'due', false],
    ]);
    back = true;
    if (pause === 'account') await setting(d, `connection.${account}.paused`, false);
    else await phone.change('POST', '/resume', { authority: { ...phone.own({ kind: 'resume' }) } });
    if (pause === 'account') await d.waited(LOOK);
    await until('the pending question', () => rows().some((r) => r['state'] === 'done'));
    // Both are settled by the one run, and that is given the question alone.
    assert.deepEqual(
      states().map(([, state]) => state),
      ['done', 'done'],
    );
    assert.deepEqual(checked, ['C0PLAN', 'C0TEAM', 'C0PLAN', 'C0TEAM']);
    assert.deepEqual(replies(), [pending.ts]);
    ranOnce();
  });
}

for (const first of ['live', 'paused']) {
  test(`daemon.slack_queue: two accounts resume once when the ${first} check finishes first`, async (t) => {
    const x = await mentions(t, 'accounts');
    const { account, second, d, there, web, rows, replies, ranOnce } = x;
    assert.notEqual(account, second);
    const info = 'slack.com/api/conversations.info';
    // An unanswered check lets the next account's message fold into the same waiting occurrence.
    web.set(info, {
      type: 'application/json',
      body: JSON.stringify({ ok: true, channel: { id: 'C0PLAN' } }),
    });
    const a = there.say('C0PLAN', DANA, '<@U0SAM> First question', { at: d.host.clock.now() + 1000 });
    await d.waited(LOOK);
    await until('the first check to wait', () => rows().some((r) => typeof r['unknown_since'] === 'number'));

    const finished: number[] = [];
    const source = findSource('message:slack') ?? assert.fail();
    const confirm = source.confirm?.bind(source) ?? assert.fail();
    source.confirm = async (w, ...args) => {
      try {
        return await confirm(w, ...args);
      } finally {
        finished.push(w.member);
      }
    };
    t.after(() => {
      source.confirm = confirm;
    });
    let stalled = false;
    let back = false;
    const release = Promise.withResolvers<void>();
    web.set(info, async (_, request) => {
      const id = new URL(request.path, 'https://slack.com').searchParams.get('channel') ?? '';
      if (!back && id === 'C0PLAN') {
        stalled = true;
        return { stall: 'start' };
      }
      if (first === 'paused') await release.promise;
      return membership(id, true);
    });
    const b = there.say('C0TEAM', DANA, '<@U0KIM> Second question', { at: d.host.clock.now() + 1000 });
    await d.waited(2000);
    d.host.port('sourceChanged')('message:slack');
    await until('both accounts in one check', () => stalled && rows().length === 2);
    if (first === 'live') await until('live answer', () => finished.includes(1));
    await d.phone.change('POST', `/accounts/${account}/pause`, {});
    await until('paused answer', () => finished.includes(0));
    release.resolve();
    await until('the check to end', () =>
      rows().every((r) => r['started_at'] === null || r['state'] !== 'due'),
    );
    assert.deepEqual(finished, first === 'live' ? [1, 0] : [0, 1]);
    assert.deepEqual(replies(), [b.ts]);
    const keys = [`m0:slack:${account}:C0PLAN:${a.ts}`, `m1:slack:${second}:C0TEAM:${b.ts}`];
    const states = () => rows().map((r) => [r['trigger_key'], r['state']]);
    assert.deepEqual(
      states(),
      keys.map((key) => [key, 'due']),
    );
    assert.equal(d.rows("SELECT id FROM runs WHERE automation = 'watch'").length, 0);
    back = true;
    await setting(d, `connection.${account}.paused`, false);
    await until('the combined run', () => rows().some((r) => r['state'] === 'done'));
    assert.deepEqual(
      states(),
      keys.map((key) => [key, 'done']),
    );
    assert.deepEqual(replies().slice(1).sort(), [a.ts, b.ts]);
    // A Slack event gives the run a reference, never the text of the message.
    const [input] = d.rows(
      `SELECT m.blocks ->> '$[0].text' AS context FROM messages m JOIN runs r ON r.id = m.run_id
       WHERE r.automation = 'watch' AND m.origin = 'untrusted' ORDER BY m.n LIMIT 1`,
    );
    const events = String(input?.['context'])
      .split('\n')
      .slice(1)
      .map((line) => JSON.parse(line) as MessageEvent);
    assert.deepEqual(
      events.map((e) => [e.accountId, e.conversation, e.itemId]),
      [
        [account, 'C0PLAN', a.ts],
        [second, 'C0TEAM', b.ts],
      ],
    );
    ranOnce();
  });
}

for (const group of [false, true]) {
  const where = group ? 'overlapping watches' : 'more than twenty mentions';
  test(`daemon.slack_queue: a room that the owner has left starts nothing of ${where}, and new messages once they are back`, async (t) => {
    const { d, there, web, rows, replies, ranOnce, account } = await mentions(t, group);
    const at = d.host.clock.now() + 5000;
    const old = Array.from({ length: group ? 1 : 21 }, (_, i) =>
      there.say('C0TEAM', DANA, '<@U0SAM> Old request', { at: at + i * 1000 }),
    );
    const count = group ? 2 : old.length;
    let back = false;
    /** No look and no check is under way. Time that passes during one would run into its limit. */
    const rests = () =>
      d.rows('SELECT next_at FROM watches').every((w) => Number(w['next_at']) > d.host.clock.now()) &&
      rows().every((r) => r['state'] !== 'due' || r['started_at'] === null);
    web.set('slack.com/api/conversations.info', async () => {
      // Both watches must have queued their events before the first answer comes back.
      if (!back) await until('all the old mentions', () => rows().length === count);
      return membership('C0TEAM', back);
    });
    await d.waited(LOOK);
    await until('the old mentions', () => rows().length === count);
    await until('the departure', () => {
      if (rows().every((r) => r['state'] !== 'due')) return true;
      // What does not fit in one check gets its own, and waits a minute for that.
      if (rests()) void d.waited(LOOK);
      return false;
    });
    assert.ok(rows().every((r) => r['state'] === 'gated_out'));
    back = true;
    // The clock may not move while a look is under way.
    await until('the looks to end', rests);
    if (group)
      assert.deepEqual(
        rows().map((r) => r['trigger_key']),
        [0, 1].map((i) => `m${i}:slack:${account}:C0TEAM:${old[0]?.ts}`),
      );
    const fresh = there.say('C0TEAM', DANA, group ? 'New question' : '<@U0SAM> New question', {
      at: d.host.clock.now() + 1000,
    });
    await d.waited(LOOK);
    await until('the fresh question', () => {
      if (rows().some((r) => r['state'] === 'done')) return true;
      if (rows().length === count && rests()) void d.waited(LOOK);
      return false;
    });
    assert.deepEqual(replies(), [fresh.ts]);
    assert.equal(rows().length, count + 1);
    ranOnce();
  });
}
