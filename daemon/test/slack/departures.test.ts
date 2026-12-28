import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { AccountsAnswer } from '@xinu/proto';
import { rowOf } from '../../src/connections/rows.ts';
import { accessOf, endLeft } from '../../src/connectors/slack/access.ts';
import type { Trigger } from '../../src/scheduler/automation.ts';
import { findSource } from '../../src/scheduler/triggers/port.ts';
import type { Tx } from '../../src/store/index.ts';
import { automationApp } from '../support/automation-app.ts';
import { automation } from '../support/automations.ts';
import { DANA, KIM, OWNER } from '../support/fake-slack/index.ts';
import { mayConnect } from '../support/mail-daemon.ts';
import { until } from '../support/model-lab.ts';
import { type SlackDaemon, call, says, slackCall, slackDaemon } from '../support/slack-daemon.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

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
    test(`daemon.slack_answer: ${check} sees ${answer} before immediate rejoin`, async (t) => {
      const x = await slackDaemon(t);
      const { d, account, there, next } = x;
      await x.mayPost();
      const draft = check === 'canSend' ? await x.draft('C0TEAM') : undefined;
      await watch(x);
      await queued(x);
      const room = there.rooms.get('C0TEAM') ?? assert.fail();
      const start = there.asked.length;
      if (answer === 'is_member false') room.members = [DANA];
      else there.refuse({ error: 'channel_not_found' }, { when: /conversations\.info/, times: 1 });
      if (draft) {
        assert.equal(await d.host.port('slack').sender.canSend(draft.target), 'no_right');
      } else {
        next.unshift(slackCall('history', { channelId: room.id }), says('I cannot read it.'));
        assert.equal(await d.ask(await d.thread(), 'Read the team channel.'), 'succeeded');
      }
      assert.deepEqual(
        there.asked.slice(start).map((a) => a.method),
        ['conversations.info'],
      );
      if (!room.members.includes(OWNER)) room.members.push(OWNER);
      const path = `/accounts?choices=${account}&conversation=C0TEAM`;
      const back = (await d.phone.call('GET', path)) as unknown as AccountsAnswer;
      assert.deepEqual([back.choices?.[0]?.access, rows(d)[0]?.['state']], ['read', 'gated_out']);
      await d.waited(3 * LOOK);
      assert.deepEqual(
        rows(d).map((r) => r['run_id']),
        [null],
      );
    });
  }
}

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
    assert.deepEqual(
      items.map((item) => item.id).sort(),
      left ? ['C0TEAM'] : ['C0TEAM', 'D0DANA'],
    );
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

async function restarted(t: TestContext, { d, web, next }: SlackDaemon) {
  const live = await wholeDaemon(t, () => next.shift() ?? says('Done.'), {
    again: { root: d.root, secrets: Object.fromEntries(d.mac.secrets), mac: d.mac },
    ...{ web, rules: mayConnect, clockOff: 3 * LOOK, spaces: ['personal', 'work'] },
  });
  for (const part of ['scheduler', 'triggers', 'slack', 'connections'])
    assert.equal(await live.host.need(part), 'ready', live.lines.slice(-8).join('\n'));
  return live;
}

for (const [kind, id, restart] of [
  ['DM', 'D0KIM', false],
  ['DM', 'D0KIM', true],
  ['channel', 'C0NEW', false],
] as const) {
  const when = restart ? 'after restart' : 'after rejoin';
  test(`daemon.slack_left: picker precedes the first ${kind} position ${when}`, async (t) => {
    const x = await watching(t);
    const { d, there, account } = x;
    const room = there.room(id, kind === 'DM' ? '' : 'new', [OWNER, KIM]);
    let old = '';
    const post = () => {
      old = there.say(id, KIM, '<@U0SAM> Old question').ts;
    };
    if (kind === 'DM') {
      d.later(5000);
      post();
    } else {
      // Channels start at discovery. The message arrives while Slack reads the first page.
      there.before = (method) => {
        if (method !== 'conversations.history' || there.asked.at(-1)?.args['channel'] !== id) return;
        there.mends();
        d.later(1000);
        post();
      };
    }
    const source = findSource('message:slack') ?? assert.fail();
    const poll = source.poll.bind(source);
    const resume = Promise.withResolvers<void>();
    let held = false;
    t.mock.method(source, 'poll', async (...args: Parameters<typeof poll>) => {
      const look = await poll(...args);
      if (!held && look.firings.some((f) => f.key === `slack:${account}:${id}:${old}`)) {
        held = true;
        await resume.promise;
      }
      return look;
    });
    const picker = async () =>
      (await d.phone.call(
        'GET',
        `/accounts?choices=${account}&conversation=${id}`,
      )) as unknown as AccountsAnswer;
    try {
      await d.waited(LOOK);
      await until('the first poll of the room', () => held);
      assert.deepEqual(rows(d), []);
      room.members = [KIM];
      assert.deepEqual((await picker()).choices, []);
      room.members.push(OWNER);
      assert.equal((await picker()).choices?.[0]?.access, 'read');
      if (restart) await d.stop();
    } finally {
      resume.resolve();
    }
    if (!restart) {
      await until(
        'the watch to finish',
        () =>
          d.rows("SELECT member FROM watches WHERE automation = 'watch' AND next_at > ?", d.host.clock.now())
            .length === 1,
      );
      assert.deepEqual(rows(d), []);
    }
    const fresh = there.say(room.id, KIM, '<@U0SAM> New question', { at: d.host.clock.now() + 1000 });
    const live = restart ? await restarted(t, x) : d;
    if (!restart) await d.waited(LOOK);
    await until('a new answer', () => rows(live).some((r) => r['state'] === 'done'));
    assert.deepEqual(
      rows(live).map((r) => r['trigger_key']),
      [`slack:${account}:${id}:${fresh.ts}`],
    );
  });
}

for (const [read, answer] of [
  ['history', 'departure'],
  ['history', 'late departure'],
  ['history', 'temporary refusal'],
  ['reply page two', 'departure'],
  ['reply page two', 'late departure'],
  ['reply page two', 'temporary refusal'],
  ['reply catch-up', 'departure'],
] as const) {
  test(`daemon.slack_left: ${read} reports a ${answer} during a retry`, async (t) => {
    const x = await watching(t);
    const { d, account, there } = x;
    const picker = async (id: string) => {
      const path = `/accounts?choices=${account}&conversation=${id}`;
      return ((await d.phone.call('GET', path)) as unknown as AccountsAnswer).choices?.[0]?.access;
    };
    await x.sign({ in: 'C0TEAM' }, 'write');
    await x.sign({ in: 'C0PLAN' }, 'write');
    const old = there.say('C0TEAM', DANA, '<@U0SAM> Old question', { at: d.host.clock.now() + 5000 });
    there.refuse({ error: 'access_denied' }, { when: /conversations\.info/, times: 2 });
    await d.waited(LOOK);
    await until('a deferred confirmation', () => typeof rows(d)[0]?.['unknown_since'] === 'number');
    // The root takes one place on the first page. After five full pages Slack is
    // asked again for just the replies since the watch position.
    const count = { history: 0, 'reply page two': 200, 'reply catch-up': 1000 }[read];
    for (let i = 0; i < count; i++) there.say('C0TEAM', KIM, 'Reply', { thread: old.ts });
    const lookup = read === 'history' ? 'conversations.history' : 'conversations.replies';
    let held = false;
    let refused = false;
    const resume = Promise.withResolvers<void>();
    there.before = async (method) => {
      const args = there.asked.at(-1)?.args;
      if (refused || method !== lookup || args?.['channel'] !== 'C0TEAM') return;
      const field = read === 'reply page two' ? 'cursor' : 'oldest';
      const target = read === 'history' || args[field] !== undefined;
      // Finish the picker while the preceding page is outstanding. For a late
      // departure, let the refusing request start before the picker instead.
      if (!held && (answer !== 'late departure' || target)) {
        held = true;
        await resume.promise;
      }
      if (!target) return;
      refused = true;
      const error = answer === 'temporary refusal' ? 'channel_is_limited_access' : 'not_in_channel';
      there.refuse({ error }, { when: /conversations\.(history|replies)/ });
    };
    try {
      await d.waited(LOOK);
      await until(`${read} after the inventory`, () => held);
      await until('the second unresolved confirmation', () => there.refusals[0]?.times === 0);
      if (read !== 'history' || answer === 'late departure') assert.equal(await picker('C0TEAM'), 'write');
    } finally {
      resume.resolve();
    }
    await until(
      'the poll to finish',
      () =>
        d.rows("SELECT member FROM watches WHERE automation = 'watch' AND next_at > ?", d.host.clock.now())
          .length === 1,
    );
    assert.ok(refused);
    there.mends();
    const left = answer === 'departure';
    assert.deepEqual(
      [rows(d)[0]?.['state'], await picker('C0TEAM')],
      [left ? 'gated_out' : 'due', left ? 'read' : 'write'],
    );
    assert.equal(await picker('C0PLAN'), 'write');
    await d.waited(3 * LOOK);
    if (!left) await until('the question to run', () => rows(d)[0]?.['state'] === 'done');
    assert.deepEqual(
      rows(d).map((r) => [r['trigger_key'], r['state'], r['run_id'] !== null]),
      [[`slack:${account}:C0TEAM:${old.ts}`, left ? 'gated_out' : 'done', !left]],
    );
  });
}

for (const [read, method] of [
  ['history', 'conversations.history'],
  ['thread', 'conversations.replies'],
  ['confirmation', 'conversations.replies'],
  ['picker', 'conversations.info'],
  ['inventory', 'users.conversations'],
] as const) {
  test(`daemon.slack_left: ${read} retries after the picker confirms membership`, async (t) => {
    const x = await watching(t);
    const { d, account, there } = x;
    const room = there.rooms.get('C0TEAM') ?? assert.fail();
    const picker = async (list = false) => {
      const path = `/accounts?choices=${account}${list ? '' : '&conversation=C0TEAM'}`;
      return (await d.phone.call('GET', path)) as unknown as AccountsAnswer;
    };
    await x.sign({ in: room.id }, 'write');
    const old = there.say(room.id, DANA, '<@U0SAM> Old question', { at: d.host.clock.now() + 5000 });
    const polling = read === 'history' || read === 'thread';
    if (read !== 'confirmation') {
      there.refuse({ error: 'access_denied' }, { when: /conversations\.info/, times: polling ? 2 : 1 });
      await d.waited(LOOK);
      await until('a deferred confirmation', () => typeof rows(d)[0]?.['unknown_since'] === 'number');
    }
    if (read === 'thread') there.say(room.id, KIM, 'Reply', { thread: old.ts });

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
      else if (read === 'inventory' || read === 'picker') room.members = [DANA];
      else there.refuse({ error: 'not_in_channel' });
    };
    const lookup = read === 'inventory' || read === 'picker' ? picker(read === 'inventory') : d.waited(LOOK);
    try {
      await until('Slack backoff', () => resume !== undefined);
      if (polling) await until('the other confirmation', () => there.refusals[0]?.times === 0);
      assert.equal((await picker()).choices?.[0]?.access, 'write');
      checked = true;
    } finally {
      resume?.();
    }
    await lookup;
    if (polling) {
      await until('the poll to finish', () => {
        const sql = "SELECT member FROM watches WHERE automation = 'watch' AND next_at > ?";
        return d.rows(sql, d.host.clock.now()).length === 1;
      });
    }
    if (read === 'confirmation')
      await until('the decision', () => {
        const [row] = rows(d);
        return row?.['state'] === 'gated_out' || typeof row?.['unknown_since'] === 'number';
      });
    assert.equal(attempts, 2);
    there.mends();
    if (!room.members.includes(OWNER)) room.members.push(OWNER);
    assert.deepEqual([rows(d)[0]?.['state'], (await picker()).choices?.[0]?.access], ['gated_out', 'read']);
    await d.waited(3 * LOOK);
    assert.deepEqual(
      rows(d).map((r) => [r['trigger_key'], r['state'], r['run_id']]),
      [[`slack:${account}:${room.id}:${old.ts}`, 'gated_out', null]],
    );
  });
}

test('daemon.slack_left: a room still listed after a history departure lets other mentions run', async (t) => {
  const x = await watching(t);
  const { d, there, account } = x;
  await x.sign({ in: 'C0TEAM' }, 'write');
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
  const path = `/accounts?choices=${account}&conversation=C0TEAM`;
  const back = (await d.phone.call('GET', path)) as unknown as AccountsAnswer;
  assert.equal(back.choices?.[0]?.access, 'read');
  there.mends();
  x.next.push(call('send_card', { op: 'text', markdown: 'A new question.' }), says('Done.'));
  const next = there.say('C0TEAM', DANA, '<@U0SAM> Back again', { at: d.host.clock.now() + 1000 });
  await d.waited(LOOK);
  await until('a fresh mention in the rejoined room', () => {
    const state = rows(d)[1]?.['state'];
    return state !== undefined && state !== 'due' && state !== 'running';
  });
  assert.deepEqual(
    rows(d).map((r) => [r['trigger_key'], r['state']]),
    [
      [`slack:${account}:C0PLAN:${fresh.ts}`, 'done'],
      [`slack:${account}:C0TEAM:${next.ts}`, 'done'],
    ],
  );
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
    const x = await watching(t, room);
    const { d, there, web, account } = x;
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
      live = await restarted(t, x);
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
