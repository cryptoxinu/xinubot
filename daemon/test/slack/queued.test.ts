import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { Trigger } from '../../src/scheduler/automation.ts';
import { automationApp } from '../support/automation-app.ts';
import { automation } from '../support/automations.ts';
import { DANA } from '../support/fake-slack/index.ts';
import { until } from '../support/model-lab.ts';
import { call, says, slackDaemon } from '../support/slack-daemon.ts';

const LOOK = 61_000;

async function mentions(t: TestContext, group = false) {
  const x = await slackDaemon(t);
  const { account, d, next, there } = x;
  await x.sign('starts_work', true);
  const app = automationApp(d.phone);
  const named: Trigger = {
    kind: 'message',
    account,
    filter: [{ field: 'mentions_owner', op: 'equals', value: 'true' }],
  };
  const team: Trigger = {
    kind: 'message',
    account,
    filter: [{ field: 'channel', op: 'equals', value: 'team' }],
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
      `SELECT o.trigger_key, coalesce(h.state, o.state) AS state, o.run_id, o.started_at
       FROM occurrences o LEFT JOIN occurrences h ON h.id = o.folded_into
       WHERE o.automation = 'watch' ORDER BY o.trigger_key`,
    );
  const replies = () =>
    there.asked.filter((a) => a.method === 'conversations.replies').map((a) => a.args['ts']);
  const ranOnce = () => {
    assert.equal(d.rows("SELECT id FROM runs WHERE automation = 'watch'").length, 1);
    assert.equal(d.rows("SELECT id FROM cards WHERE kind = 'text' AND state = 'open'").length, 1);
  };
  return { ...x, rows, replies, ranOnce };
}

const membership = (id: string, member: boolean) => ({
  type: 'application/json',
  body: JSON.stringify({ ok: true, channel: { id, is_member: member } }),
});

for (const pause of ['account', 'global']) {
  test(`daemon.slack_queue: ${pause} pause keeps just the unresolved room`, async (t) => {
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
      return membership(id, back);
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
    const old = [`slack:${account}:C0PLAN:${left.ts}`, 'gated_out', false];
    const key = `slack:${account}:C0TEAM:${pending.ts}`;
    assert.deepEqual(states(), [old, [key, 'due', false]]);
    back = true;
    if (pause === 'account') {
      const asked = await phone.change('POST', '/policy/pending', {
        items: [{ kind: 'thing_setting', key: `connection.${account}.paused`, value: false }],
      });
      const { pendingId = '', diffDigest = '', policyVersion = 0 } = asked;
      const authority = phone.own({ kind: 'policy', pendingId, diffDigest, policyVersion });
      await phone.change('POST', '/policy/confirm', { authority: { ...authority } });
    } else await phone.change('POST', '/resume', { authority: { ...phone.own({ kind: 'resume' }) } });
    await until('the pending question', () => rows().some((r) => r['state'] === 'done'));
    assert.deepEqual(states(), [old, [key, 'done', true]]);
    assert.deepEqual(checked, ['C0PLAN', 'C0TEAM', 'C0TEAM']);
    assert.deepEqual(replies(), [pending.ts]);
    ranOnce();
  });
}

for (const group of [false, true]) {
  const where = group ? 'overlapping watches' : 'more than twenty mentions';
  test(`daemon.slack_queue: departure covers ${where} but allows new messages`, async (t) => {
    const { d, there, web, rows, replies, ranOnce, account } = await mentions(t, group);
    const at = d.host.clock.now() + 5000;
    const old = Array.from({ length: group ? 1 : 21 }, (_, i) =>
      there.say('C0TEAM', DANA, '<@U0SAM> Old request', { at: at + i * 1000 }),
    );
    const count = group ? 2 : old.length;
    let checks = 0;
    web.set('slack.com/api/conversations.info', async () => {
      const back = ++checks > 1;
      // Both watches must have queued their events before the first answer comes back.
      if (!back) await until('all the old mentions', () => rows().length === count);
      return membership('C0TEAM', back);
    });
    await d.waited(LOOK);
    await until('the departure', () => rows().some((r) => r['state'] === 'gated_out'));
    assert.equal(rows().length, count);
    if (group)
      assert.deepEqual(
        rows().map((r) => r['trigger_key']),
        [0, 1].map((i) => `m${i}:slack:${account}:C0TEAM:${old[0]?.ts}`),
      );
    assert.deepEqual(
      rows().map((r) => r['state']),
      Array<string>(count).fill('gated_out'),
    );
    assert.equal(checks, 1);
    const fresh = there.say('C0TEAM', DANA, group ? 'New question' : '<@U0SAM> New question', {
      at: d.host.clock.now() + 1000,
    });
    await d.waited(LOOK);
    await until('the fresh question', () => rows().some((r) => r['state'] === 'done'));
    assert.deepEqual(replies(), [fresh.ts]);
    assert.equal(rows().length, count + 1);
    ranOnce();
  });
}
