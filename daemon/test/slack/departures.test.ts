import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { AccountsAnswer } from '@xinu/proto';
import { rowOf } from '../../src/connections/rows.ts';
import { accessOf } from '../../src/connectors/slack/access.ts';
import type { Trigger } from '../../src/scheduler/automation.ts';
import { automationApp } from '../support/automation-app.ts';
import { automation } from '../support/automations.ts';
import { DANA, OWNER } from '../support/fake-slack/index.ts';
import { until } from '../support/model-lab.ts';
import { type SlackDaemon, call, says, slackCall, slackDaemon } from '../support/slack-daemon.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';

const LOOK = 61_000;

async function watching(t: TestContext, group?: 'C0TEAM' | 'D0KIM') {
  const x = await slackDaemon(t);
  await watch(x, group);
  return x;
}

async function watch(x: SlackDaemon, group?: 'C0TEAM' | 'D0KIM') {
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
}

const rows = (d: WholeDaemon) =>
  d.rows(
    "SELECT trigger_key, state, unknown_since, run_id FROM occurrences WHERE automation = 'watch' ORDER BY trigger_key",
  );

async function queued(x: SlackDaemon) {
  const { d, there } = x;
  await x.sign({ in: 'C0TEAM' }, 'write');
  there.say('C0TEAM', DANA, '<@U0SAM> A question', { at: d.host.clock.now() + 5000 });
  there.refuse({ error: 'access_denied' }, { when: /conversations\.info/, times: 1 });
  await d.waited(LOOK);
  await until('a deferred confirmation', () => typeof rows(d)[0]?.['unknown_since'] === 'number');
}

for (const second of ['stalled', 'failed']) {
  test(`daemon.slack_answer: page one counts with a ${second} second page`, async (t) => {
    const x = await watching(t);
    const { d, account, web } = x;
    await queued(x);
    await x.sign({ in: 'C0PLAN' }, 'write');
    const access = (id: string) => d.store.readTx((r) => accessOf(r, rowOf(r, account), id));
    const answer = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    let asked = false;
    let pages = 0;
    web.set('slack.com/api/conversations.info', async () => {
      asked = true;
      await answer.promise;
      const channel = { id: 'C0TEAM', is_member: false };
      return { type: 'application/json', body: JSON.stringify({ ok: true, channel }) };
    });
    web.set('slack.com/api/users.conversations', async () => {
      pages++;
      if (pages === 1) {
        const first = { ok: true, channels: [{ id: 'C0TEAM' }], response_metadata: { next_cursor: 'more' } };
        return { type: 'application/json', body: JSON.stringify(first) };
      }
      await finish.promise;
      const last = second === 'failed' ? { ok: false, error: 'access_denied' } : { ok: true, channels: [] };
      return { type: 'application/json', body: JSON.stringify(last) };
    });
    const path = `/accounts?choices=${account}&conversation=C0TEAM`;
    const old = d.phone.call('GET', path);
    await until('the earlier lookup', () => asked);
    const { connector } = d.host.port('slack');
    const list = connector.channelList(d.store.readTx((r) => rowOf(r, account)));
    const done = second === 'failed' ? assert.rejects(list, { code: 'policy_blocked' }) : list;
    try {
      await until('the second page', () => pages === 2);
      if (second === 'failed') {
        finish.resolve();
        await done;
      }
      answer.resolve();
      const result = (await old) as unknown as AccountsAnswer;
      assert.deepEqual(
        [access('C0TEAM'), rows(d)[0]?.['state'], access('C0PLAN'), result.choicesIncomplete],
        ['write', 'due', 'write', true],
      );
    } finally {
      answer.resolve();
      finish.resolve();
      await done;
    }
    assert.equal(pages, 2);
    assert.equal(access('C0PLAN'), second === 'failed' ? 'write' : 'read');
  });
}

for (const check of ['canSend', 'open']) {
  for (const answer of ['is_member false', 'channel_not_found']) {
    test(`daemon.slack_answer: ${check} sees ${answer}, and a way back begins with reading`, async (t) => {
      const x = await slackDaemon(t);
      const { d, account, there, next } = x;
      await x.mayPost();
      const draft = check === 'canSend' ? await x.draft('C0TEAM') : undefined;
      if (!draft) await x.sign({ in: 'C0TEAM' }, 'write');
      const room = there.rooms.get('C0TEAM') ?? assert.fail();
      const start = there.asked.length;
      if (answer === 'is_member false') room.members = [DANA];
      else there.refuse({ error: 'channel_not_found' }, { when: /conversations\.(info|members)/, times: 2 });
      if (draft) {
        assert.equal(await d.host.port('slack').sender.canSend(draft.target), 'no_right');
      } else {
        next.unshift(slackCall('history', { channelId: room.id }), says('I cannot read it.'));
        assert.equal(await d.ask(await d.thread(), 'Read the team channel.'), 'succeeded');
      }
      assert.deepEqual(
        there.asked.slice(start).map((a) => a.method),
        // Before the right to post ends, Slack has to say it to another question too.
        answer === 'is_member false'
          ? ['conversations.info']
          : ['conversations.info', 'conversations.members'],
      );
      if (!room.members.includes(OWNER)) room.members.push(OWNER);
      const path = `/accounts?choices=${account}&conversation=C0TEAM`;
      const back = (await d.phone.call('GET', path)) as unknown as AccountsAnswer;
      assert.equal(back.choices?.[0]?.access, 'read');
    });
  }
}

test('daemon.slack_answer: one “not found” that Slack does not repeat ends no right to post', async (t) => {
  const x = await slackDaemon(t);
  const { d, account, there } = x;
  await x.mayPost();
  const draft = await x.draft('C0TEAM');
  const { sender } = d.host.port('slack');
  const access = () => d.store.readTx((r) => accessOf(r, rowOf(r, account), 'C0TEAM'));
  const before = access();
  there.refuse({ error: 'channel_not_found' }, { when: /conversations\.info/, times: 1 });
  await assert.rejects(sender.canSend(draft.target), /could not confirm membership/);
  assert.equal(access(), before);
  // Nor does one after which Slack says nothing at all.
  there.refuse({ error: 'channel_not_found' }, { when: /conversations\.info/, times: 1 });
  there.refuse({ error: 'access_denied' }, { when: /conversations\.members/, times: 1 });
  await assert.rejects(sender.canSend(draft.target));
  assert.equal(access(), before);
  assert.equal(await sender.canSend(draft.target), 'ok');
});

for (const change of ['departure', 'arrival']) {
  test(`daemon.slack_answer: ${change} while naming leaves the picker incomplete`, async (t) => {
    const { d, account, web } = await slackDaemon(t);
    const { connector } = d.host.port('slack');
    const a = d.store.readTx((r) => rowOf(r, account));
    const name = Promise.withResolvers<void>();
    let naming = false;
    const channels = [
      { id: 'D0DANA', is_im: true, user: DANA },
      { id: 'C0TEAM', name: 'team' },
    ];
    web.set('slack.com/api/users.conversations', {
      type: 'application/json',
      body: JSON.stringify({ ok: true, channels }),
    });
    web.set('slack.com/api/users.info', async () => {
      naming = true;
      await name.promise;
      return { type: 'application/json', body: JSON.stringify({ ok: true, user: { id: DANA } }) };
    });
    const left = change === 'departure';
    const channel = { id: 'C0PLAN', name: 'plan', is_member: true };
    const reply = left ? { ok: false, error: 'channel_not_found' } : { ok: true, channel };
    web.set('slack.com/api/conversations.info', {
      type: 'application/json',
      body: JSON.stringify(reply),
    });
    if (left)
      web.set('slack.com/api/conversations.members', {
        type: 'application/json',
        body: JSON.stringify(reply),
      });
    const list = connector.channelList(a);
    try {
      await until('the name lookup', () => naming);
      const direct = await connector.channelList(a, left ? 'D0DANA' : 'C0PLAN');
      assert.equal(direct.isWhole, true);
      assert.deepEqual(
        direct.items.map((item) => item.id),
        left ? [] : ['C0PLAN'],
      );
    } finally {
      name.resolve();
    }
    const { items, isWhole } = await list;
    assert.deepEqual(items.map((item) => item.id).sort(), left ? ['C0TEAM'] : ['C0TEAM', 'D0DANA']);
    assert.equal(isWhole, false);
  });
}

test('daemon.slack_answer: a DM is confirmed before its name arrives', async (t) => {
  const x = await slackDaemon(t);
  const { d, account, web } = x;
  await x.sign({ in: 'D0DANA' }, 'write');
  const answer = Promise.withResolvers<void>();
  const name = Promise.withResolvers<void>();
  let asks = 0;
  let naming = false;
  web.set('slack.com/api/conversations.info', async () => {
    if (++asks === 1) {
      await answer.promise;
      return { type: 'application/json', body: JSON.stringify({ ok: false, error: 'channel_not_found' }) };
    }
    const channel = { id: 'D0DANA', is_im: true, user: DANA };
    return { type: 'application/json', body: JSON.stringify({ ok: true, channel }) };
  });
  web.set('slack.com/api/users.info', async () => {
    naming = true;
    await name.promise;
    return { type: 'application/json', body: JSON.stringify({ ok: true, user: { id: DANA } }) };
  });
  const old = d.phone.call('GET', `/accounts?choices=${account}&conversation=D0DANA`);
  await until('the earlier lookup', () => asks === 1);
  const { connector } = d.host.port('slack');
  const a = d.store.readTx((r) => rowOf(r, account));
  const reading = connector.history(a, 'D0DANA', { limit: 1 });
  try {
    await until('the name lookup', () => naming);
    answer.resolve();
    const result = (await old) as unknown as AccountsAnswer;
    assert.equal(
      d.store.readTx((r) => accessOf(r, rowOf(r, account), 'D0DANA')),
      'write',
    );
    assert.equal(result.choicesIncomplete, true);
  } finally {
    answer.resolve();
    name.resolve();
    await reading;
  }
  assert.equal(asks, 2);
});

for (const [read, method] of [
  ['picker', 'conversations.info'],
  ['inventory', 'users.conversations'],
] as const) {
  test(`daemon.slack_left: ${read} retries after the picker confirms membership`, async (t) => {
    const x = await slackDaemon(t);
    const { d, account, there } = x;
    const room = there.rooms.get('C0TEAM') ?? assert.fail();
    const picker = async (list = false) => {
      const path = `/accounts?choices=${account}${list ? '' : '&conversation=C0TEAM'}`;
      return (await d.phone.call('GET', path)) as unknown as AccountsAnswer;
    };
    await x.sign({ in: room.id }, 'write');

    // Keep the retry timer still until the paired phone has finished the intervening lookup.
    let resume: (() => void) | undefined;
    let attempts = 0;
    const timer = d.host.clock.setTimer.bind(d.host.clock);
    t.mock.method(d.host.clock, 'setTimer', (ms: number, fire: () => void) => {
      if (ms !== 1000 || attempts !== 1 || resume !== undefined) return timer(ms, fire);
      resume = fire;
      return { cancel: () => (resume = undefined) };
    });
    let checked = false;
    there.before = (name) => {
      if (name !== method || (attempts === 1 && !checked)) return;
      if (read !== 'inventory' && there.asked.at(-1)?.args['channel'] !== room.id) return;
      attempts++;
      if (attempts === 1) there.refuse({ error: 'internal_error' });
      else room.members = [DANA];
    };
    const lookup = picker(read === 'inventory');
    try {
      await until('Slack backoff', () => resume !== undefined);
      assert.equal((await picker()).choices?.[0]?.access, 'write');
      checked = true;
    } finally {
      resume?.();
    }
    await lookup;
    assert.equal(attempts, 2);
    there.mends();
    if (!room.members.includes(OWNER)) room.members.push(OWNER);
    assert.equal((await picker()).choices?.[0]?.access, 'read');
  });
}

test('daemon.slack_left: a room whose history Slack refuses holds up no other, and is read again once Slack allows it', async (t) => {
  const x = await watching(t);
  const { d, there, account } = x;
  const fresh = there.say('C0PLAN', DANA, '<@U0SAM> Still here', { at: d.host.clock.now() + 5000 });
  let denied = 0;
  there.before = (method) => {
    if (method !== 'conversations.history' || there.asked.at(-1)?.args['channel'] !== 'C0TEAM') return;
    denied++;
    there.refuse({ error: 'channel_not_found' }, { when: /conversations\.history/ });
  };
  await d.waited(LOOK);
  await until('a surviving mention', () => rows(d)[0]?.['state'] === 'done');
  assert.equal(rows(d)[0]?.['trigger_key'], `slack:${account}:C0PLAN:${fresh.ts}`);
  assert.equal(denied, 1);
  there.mends();
  x.next.push(call('send_card', { op: 'text', markdown: 'A new question.' }), says('Done.'));
  const next = there.say('C0TEAM', DANA, '<@U0SAM> Back again', { at: d.host.clock.now() + 1000 });
  await d.waited(LOOK);
  await until('a fresh mention in the room', () => rows(d)[1]?.['state'] === 'done');
  assert.equal(rows(d)[1]?.['trigger_key'], `slack:${account}:C0TEAM:${next.ts}`);
});

test('daemon.slack_left: an older inventory cannot retire the new membership', async (t) => {
  const x = await watching(t);
  const { d, account, there, web } = x;
  const room = there.rooms.get('C0TEAM') ?? assert.fail();
  const picker = async (suffix = '') =>
    (await d.phone.call('GET', `/accounts?choices=${account}${suffix}`)) as unknown as AccountsAnswer;
  room.members = [DANA];
  assert.deepEqual((await picker('&conversation=C0TEAM')).choices, []);
  const { api } = d.host.port('slack').connector;
  const all = api.all.bind(api);
  const resume = Promise.withResolvers<void>();
  const confirm = Promise.withResolvers<void>();
  let held = false;
  t.mock.method(api, 'all', async (...args: Parameters<typeof all>) => {
    const page = await all(...args);
    if (!held && args[2] === 'users.conversations' && page.isWhole) {
      held = true;
      await resume.promise;
    }
    return page;
  });
  const inventory = picker();
  let checking = false;
  try {
    await until('the old inventory', () => held);
    room.members.push(OWNER);
    assert.equal((await picker('&conversation=C0TEAM')).choices?.[0]?.access, 'read');
    await x.sign({ in: 'C0TEAM' }, 'write');
    web.set('slack.com/api/conversations.info', async () => {
      checking = true;
      await confirm.promise;
      return {
        type: 'application/json',
        body: JSON.stringify({ ok: true, channel: { id: 'C0TEAM', is_member: true } }),
      };
    });
    const fresh = there.say(room.id, DANA, '<@U0SAM> Welcome back', { at: d.host.clock.now() + 1000 });
    await d.waited(LOOK);
    await until('the fresh mention to reach confirmation', () => checking);
    assert.equal(rows(d)[0]?.['trigger_key'], `slack:${account}:C0TEAM:${fresh.ts}`);
    resume.resolve();
    const list = await inventory;
    assert.equal(rows(d)[0]?.['state'], 'due');
    assert.equal(list.choicesIncomplete, true);
  } finally {
    resume.resolve();
    confirm.resolve();
  }
  await until('the fresh mention to run', () => rows(d)[0]?.['state'] === 'done');
  assert.equal((await picker('&conversation=C0TEAM')).choices?.[0]?.access, 'write');
});

test('daemon.slack_left: only rooms on the next page get a newer confirmation', async (t) => {
  const x = await slackDaemon(t);
  const { d, account, there, web } = x;
  await x.sign({ in: 'C0PLAN' }, 'write');
  const room = there.rooms.get('C0TEAM') ?? assert.fail();
  const picker = async (suffix = '') =>
    (await d.phone.call('GET', `/accounts?choices=${account}${suffix}`)) as unknown as AccountsAnswer;
  const resume = Promise.withResolvers<void>();
  let held = false;
  web.set('slack.com/api/users.conversations', async (_, request) => {
    const next = new URL(request.path, 'https://slack.com').searchParams.get('cursor');
    if (next === null) {
      held = true;
      await resume.promise;
    }
    const page =
      next === null
        ? { channels: [{ id: 'D0DANA', is_im: true }], response_metadata: { next_cursor: 'more' } }
        : { channels: [{ id: room.id }] };
    return { type: 'application/json', body: JSON.stringify({ ok: true, ...page }) };
  });
  const inventory = picker();
  try {
    await until('the first page', () => held);
    room.members = [DANA];
    assert.deepEqual((await picker('&conversation=C0TEAM')).choices, []);
    room.members.push(OWNER);
    assert.equal((await picker('&conversation=C0PLAN')).choices?.[0]?.access, 'write');
  } finally {
    resume.resolve();
  }
  const list = await inventory;
  assert.equal(list.choices?.find((item) => item.id === room.id)?.access, 'read');
  assert.equal(list.choicesIncomplete, true);
  assert.equal((await picker('&conversation=C0PLAN')).choices?.[0]?.access, 'write');
});

test('daemon.slack_left: only the rejoined room supersedes its omission from a list', async (t) => {
  const x = await watching(t);
  const { d, account, web } = x;
  const picker = async (suffix = '') =>
    (await d.phone.call('GET', `/accounts?choices=${account}${suffix}`)) as unknown as AccountsAnswer;
  await x.sign({ in: 'C0TEAM' }, 'write');
  await x.sign({ in: 'C0PLAN' }, 'write');
  const resume = Promise.withResolvers<void>();
  let held = false;
  web.set('slack.com/api/users.conversations', async () => {
    held = true;
    await resume.promise;
    return {
      type: 'application/json',
      body: JSON.stringify({ ok: true, channels: [{ id: 'D0DANA', is_im: true }] }),
    };
  });
  const inventory = picker();
  try {
    await until('the incomplete picture of both rooms', () => held);
    assert.equal((await picker('&conversation=C0TEAM')).choices?.[0]?.access, 'write');
  } finally {
    resume.resolve();
  }
  assert.equal((await inventory).choicesIncomplete, true);
  assert.equal((await picker('&conversation=C0TEAM')).choices?.[0]?.access, 'write');
  assert.equal((await picker('&conversation=C0PLAN')).choices?.[0]?.access, 'read');
});
