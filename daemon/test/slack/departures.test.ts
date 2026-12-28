import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { AccountsAnswer } from '@xinu/proto';
import { rowOf } from '../../src/connections/rows.ts';
import { endLeft } from '../../src/connectors/slack/access.ts';
import type { Trigger } from '../../src/scheduler/automation.ts';
import { findSource } from '../../src/scheduler/triggers/port.ts';
import type { Tx } from '../../src/store/index.ts';
import { automationApp } from '../support/automation-app.ts';
import { automation } from '../support/automations.ts';
import { DANA, KIM, OWNER } from '../support/fake-slack/index.ts';
import { mayConnect } from '../support/mail-daemon.ts';
import { until } from '../support/model-lab.ts';
import { call, says, slackDaemon } from '../support/slack-daemon.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

const LOOK = 61_000;

async function watching(t: TestContext, group?: 'C0TEAM' | 'D0KIM') {
  const x = await slackDaemon(t);
  const { account, d, next } = x;
  await x.sign('starts_work', true);
  const named: Trigger = {
    kind: 'message',
    account,
    filter: [{ field: 'mentions_owner', op: 'equals', value: 'true' }],
  };
  const other: Trigger = {
    kind: 'message',
    account,
    filter:
      group === 'D0KIM'
        ? [{ field: 'direct', op: 'equals', value: 'true' }]
        : [{ field: 'channel', op: 'equals', value: 'team' }],
  };
  const app = automationApp(d.phone);
  const made = await app.put(
    automation({
      ...{ slug: 'watch', name: 'When named', prompt: 'Read Slack.', tools: ['slack'] },
      trigger: group ? { kind: 'group', any: [named, other] } : named,
    }),
  );
  if (!made.free) await app.enable(made.ref);
  await until('the initial positions', () => {
    const ready = d.rows(
      "SELECT member FROM watches WHERE automation = 'watch' AND state ->> '$.places.C0TEAM' IS NOT NULL",
    );
    return ready.length === (group ? 2 : 1);
  });
  next.push(call('send_card', { op: 'text', markdown: 'A question.' }), says('Done.'));
  return x;
}

const rows = (d: WholeDaemon) =>
  d.rows(
    "SELECT trigger_key, state, unknown_since, run_id FROM occurrences WHERE automation = 'watch' ORDER BY trigger_key",
  );

for (const picker of [true, false]) {
  test(`daemon.slack_left: ${picker ? 'picker' : 'inventory'} settles a retry before rejoin`, async (t) => {
    const x = await watching(t);
    const { d, account, there, web } = x;
    if (picker) await x.sign({ in: 'C0TEAM' }, 'write');
    const at = d.host.clock.now() + 5000;
    const old = there.say('C0TEAM', DANA, '<@U0SAM> Old question', { at });
    let status: boolean | undefined;
    web.set('slack.com/api/conversations.info', () => ({
      type: 'application/json',
      body: JSON.stringify({ ok: true, channel: { id: 'C0TEAM', is_member: status } }),
    }));
    await d.waited(LOOK);
    await until('a deferred confirmation', () => typeof rows(d)[0]?.['unknown_since'] === 'number');
    const path = `/accounts?choices=${account}${picker ? '&conversation=C0TEAM' : ''}`;
    const list = async () => (await d.phone.call('GET', path)) as unknown as AccountsAnswer;
    const inventory = (partial: boolean) =>
      web.set('slack.com/api/users.conversations', {
        type: 'application/json',
        body: JSON.stringify({
          ok: true,
          channels: [{ id: 'C0PLAN' }, { id: 'D0DANA', is_im: true }, ...(partial ? [{}] : [])],
        }),
      });
    if (!picker) inventory(true);
    assert.equal((await list()).choicesIncomplete, true);
    assert.equal(rows(d)[0]?.['state'], 'due');
    if (picker) status = false;
    else inventory(false);
    assert.equal((await list()).choicesIncomplete, undefined);
    assert.equal(rows(d)[0]?.['state'], 'gated_out');
    status = true;
    const back = (await d.phone.call(
      'GET',
      `/accounts?choices=${account}&conversation=C0TEAM`,
    )) as unknown as AccountsAnswer;
    assert.equal(back.choices?.[0]?.access, 'read');
    await d.waited(LOOK);
    assert.deepEqual(
      rows(d).map((r) => [r['trigger_key'], r['state'], r['run_id']]),
      [[`slack:${account}:C0TEAM:${old.ts}`, 'gated_out', null]],
    );
  });
}

for (const [slow, restart, room] of [
  [0, false, 'C0TEAM'],
  [1, false, 'C0TEAM'],
  [1, true, 'C0TEAM'],
  [1, false, 'D0KIM'],
] as const) {
  const when = restart ? 'after restart' : 'after a departure';
  test(`daemon.slack_left: watch ${slow} returns ${when} in ${room}`, async (t) => {
    const { d, there, web, account, next } = await watching(t, room);
    // Neither watch has a saved position for a newly discovered DM.
    const author = room === 'D0KIM' ? KIM : DANA;
    if (room === 'D0KIM') there.room(room, '', [OWNER, KIM]);
    const old = there.say(room, author, '<@U0SAM> Old question', { at: d.host.clock.now() + 5000 });
    const source = findSource('message:slack') ?? assert.fail();
    const poll = source.poll.bind(source);
    const resume = Promise.withResolvers<void>();
    let held = false;
    t.mock.method(source, 'poll', async (...args: Parameters<typeof poll>) => {
      const look = await poll(...args);
      if (args[0].member === slow && !held) {
        held = true;
        await resume.promise;
      }
      return look;
    });
    let back = false;
    web.set('slack.com/api/conversations.info', async () => {
      await until('the delayed poll', () => held);
      return {
        type: 'application/json',
        body: JSON.stringify(
          back
            ? { ok: true, channel: { id: room, is_member: true, is_im: room === 'D0KIM' } }
            : { ok: false, error: 'channel_not_found' },
        ),
      };
    });
    try {
      await d.waited(LOOK);
      await until('the first departure', () => rows(d)[0]?.['state'] === 'gated_out');
      back = true;
      if (restart) await d.stop();
    } finally {
      resume.resolve();
    }
    const fresh = there.say(room, author, 'New question', { at: d.host.clock.now() + 1000 });
    let live = d;
    if (restart) {
      live = await wholeDaemon(t, () => next.shift() ?? says('Done.'), {
        again: { root: d.root, secrets: Object.fromEntries(d.mac.secrets), mac: d.mac },
        ...{ web, rules: mayConnect, clockOff: 3 * LOOK, spaces: ['personal', 'work'] },
      });
      for (const part of ['scheduler', 'triggers', 'slack', 'connections'])
        assert.equal(await live.host.need(part), 'ready', live.lines.slice(-8).join('\n'));
    } else {
      await until(
        'the delayed watch to finish',
        () =>
          d.rows("SELECT member FROM watches WHERE automation = 'watch' AND next_at <= ?", d.host.clock.now())
            .length === 0,
      );
      await d.waited(LOOK);
    }
    await until('both watches to check Slack', () => {
      const due = live.rows(
        "SELECT member FROM watches WHERE automation = 'watch' AND next_at <= ?",
        live.host.clock.now(),
      );
      return due.length === 0;
    });
    assert.deepEqual(
      rows(live)
        .map((r) => r['trigger_key'])
        .sort(),
      [`m${1 - slow}:slack:${account}:${room}:${old.ts}`, `m1:slack:${account}:${room}:${fresh.ts}`].sort(),
    );
    await until('a single answer', () => rows(live).some((r) => r['state'] === 'done'));
    assert.deepEqual(
      there.asked.filter((a) => a.method === 'conversations.replies').map((a) => a.args['ts']),
      [fresh.ts],
    );
  });
}

test('daemon.slack_left: departure between batches stops the rest of the old poll', async (t) => {
  const { d, account, there } = await watching(t);
  const at = d.host.clock.now() + 5000;
  for (let i = 0; i < 101; i++) there.say('C0TEAM', DANA, '<@U0SAM> Old', { at: at + i });
  const other = there.say('C0PLAN', DANA, '<@U0SAM> Still here', { at: at + 200 });
  // The scheduler yields after the first hundred. Commit the departure right at that boundary.
  const tx = d.store.tx.bind(d.store);
  let left = false;
  const hook = t.mock.method(d.store, 'tx', <T>(fn: (t: Tx) => T) => {
    const result = tx(fn);
    if (!left && rows(d).length === 100) {
      left = true;
      hook.mock.restore();
      tx((t) => endLeft(t, d.host.clock, rowOf(t, account), (id) => id !== 'C0TEAM'));
    }
    return result;
  });
  await d.waited(LOOK);
  await until('the other room', () =>
    rows(d).some((r) => r['trigger_key'] === `slack:${account}:C0PLAN:${other.ts}`),
  );
  assert.equal(left, true);
  assert.equal(rows(d).length, 101);
  assert.equal(rows(d).filter((r) => r['state'] === 'gated_out').length, 100);
  await until('one surviving mention', () => rows(d).some((r) => r['state'] === 'done'));
});
