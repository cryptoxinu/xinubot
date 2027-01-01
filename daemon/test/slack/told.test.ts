import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { DigestCard } from '@xinu/proto';
import { slackConversationKey } from '../../src/policy/slack-items.ts';
import { automationApp } from '../support/automation-app.ts';
import { automation, every } from '../support/automations.ts';
import { DANA, OWNER } from '../support/fake-slack/index.ts';
import { until } from '../support/model-lab.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { type SlackDaemon, call, says, slackCall, slackDaemon } from '../support/slack-daemon.ts';

async function digestRun(t: TestContext, channels?: string[]) {
  const x = await slackDaemon(t);
  const { d } = x;
  const app = automationApp(d.phone);
  const made = await app.put(
    automation({
      ...{ slug: 'slack', name: 'Slack', prompt: 'Make the digest.', tools: ['slack'] },
      // Never by itself while this runs: each time is asked for.
      trigger: every('25 7 29 2 *'),
      gate: { builtin: 'slack.unread', params: channels ? { channels } : {} },
      delivery: { space: 'personal', notify: 'inbox' },
    }),
  );
  if (!made.free) await app.enable(made.ref);
  const states = (): unknown[] =>
    d.rows("SELECT state FROM occurrences WHERE automation = 'slack' ORDER BY id").map((o) => o['state']);
  const gathers = async (): Promise<unknown> => {
    const before = states().length;
    await app.run('slack');
    await until('it is over', () => {
      const now = states();
      return now.length === before + 1 && !['due', 'running'].includes(String(now.at(-1)));
    });
    return states().at(-1);
  };
  const reads: Turn = {
    get events() {
      const id = [...x.given().matchAll(/"digest":"(dig_[0-9a-f-]+)"/g)].at(-1)?.[1] ?? 'none';
      return slackCall('history', { digest: id }).events;
    },
  };
  return { ...x, gathers, reads };
}

test('digest.told: a run that ends without its card has told nothing, and the next one is given the same again', async (t) => {
  const { d, there, account, next, gathers, reads } = await digestRun(t);
  const said = there.say('C0TEAM', DANA, '<@U0SAM>, where is the key?');
  // It reads all of it, and says to nobody what stands there.
  next.push(reads, says('Dana asks where the key is.'));
  assert.equal(await gathers(), 'failed', d.lines.slice(-8).join(''));
  assert.equal(d.rows("SELECT id FROM cards WHERE kind = 'digest'").length, 0);

  const later = there.say('C0TEAM', DANA, '<@U0SAM>, and the lamp?');
  next.push(
    reads,
    call('send_card', {
      ...{ op: 'digest', title: 'From Slack', range: { from: 1, to: 2 }, leftOut: 0 },
      items: [
        {
          ...{ title: 'Dana asks for a lamp', summary: 'In one line.', asksOwner: true },
          ...{ source: { kind: 'slack', ref: `${account}/C0TEAM/${later.ts}` } },
          actions: ['open', 'dismiss'],
        },
      ],
    }),
    says('Done.'),
  );
  assert.equal(await gathers(), 'done', d.lines.slice(-8).join(''));
  const cards = d.rows("SELECT body FROM cards WHERE kind = 'digest'");
  const refs = cards.flatMap((c) =>
    (JSON.parse(String(c['body'])) as DigestCard).items.map((i) => i.source.ref),
  );
  for (const { ts } of [said, later]) assert.ok(refs.includes(`${account}/C0TEAM/${ts}`), refs.join());

  // Told, so there is nothing to do, and no model is asked.
  const asked = d.script.seen.length;
  assert.equal(await gathers(), 'gated_out');
  assert.equal(d.script.seen.length, asked);
});

test('digest.departure: settling the delivered card cannot carry a former room across a rejoin', async (t) => {
  const { d, there, account, next, gathers, reads } = await digestRun(t);
  const room = there.rooms.get('C0TEAM') ?? assert.fail();
  there.say('C0TEAM', DANA, '<@U0SAM> Former room');
  const direct = there.say('D0DANA', DANA, 'Still here');
  const ref = `${account}/D0DANA/${direct.ts}`;
  next.push(
    {
      get events() {
        room.members = [DANA];
        return reads.events;
      },
    },
    call('send_card', {
      ...{ op: 'digest', title: 'From Slack', range: { from: 1, to: 2 }, leftOut: 0 },
      items: [
        {
          ...{ title: 'Dana wrote', summary: 'Still here', asksOwner: true },
          ...{ source: { kind: 'slack', ref }, actions: ['open', 'dismiss'] },
        },
      ],
    }),
    says('Done.'),
  );
  assert.equal(await gathers(), 'done', d.lines.slice(-8).join(''));
  const cards = d.rows("SELECT body FROM cards WHERE kind = 'digest'");
  assert.equal(cards.length, 1);
  const card = JSON.parse(String(cards[0]?.['body'])) as DigestCard;
  assert.ok(card.items.some((i) => i.source.ref === ref));
  assert.match(JSON.stringify(card), /Could not be read: C0TEAM/);
  assert.doesNotMatch(JSON.stringify(card), /Former room/);

  there.say('C0TEAM', DANA, 'While away');
  await d.waited(1000);
  room.members.push(OWNER);
  const asked = d.script.seen.length;
  assert.equal(await gathers(), 'gated_out', 'the first gate back has nothing new');
  assert.equal(d.script.seen.length, asked);
});

test('digest.unavailable: the daemon delivers a coverage card without asking the model', async (t) => {
  const { d, account } = await slackDaemon(t);
  const app = automationApp(d.phone);
  const made = await app.put(
    automation({
      ...{ slug: 'slack', name: 'Slack', prompt: 'Make the digest.', tools: ['slack'] },
      trigger: every('25 7 29 2 *'),
      gate: { builtin: 'slack.unread', params: { account, channels: ['C0ELSE'] } },
      delivery: { space: 'personal', notify: 'inbox' },
    }),
  );
  if (!made.free) await app.enable(made.ref);
  const asked = d.script.seen.length;
  await app.run('slack');
  const states = () => d.rows("SELECT state FROM occurrences WHERE automation = 'slack'");
  await until('the look has ended', () =>
    states().some((o) => !['due', 'running'].includes(String(o['state']))),
  );
  assert.equal(states()[0]?.['state'], 'done', d.lines.slice(-6).join(''));
  const rows = d.rows("SELECT body FROM cards WHERE kind = 'digest'");
  assert.equal(rows.length, 1);
  assert.match(String(rows[0]?.['body']), /Could not be read: C0ELSE/);
  assert.equal(d.script.seen.length, asked);
});

test('digest.quiet_limit: the daemon reports a gap beyond the owner’s replies without a model', async (t) => {
  const { d, account, there } = await slackDaemon(t);
  const now = d.host.clock.now();
  const root = there.say('C0TEAM', OWNER, 'Question', { at: now - 120_000 });
  for (let n = 0; n < 1001; n += 1)
    there.say('C0TEAM', OWNER, 'Update', { thread: root.ts, at: now - 60_000 + n });
  there.say('C0TEAM', DANA, 'Still unread', { thread: root.ts, at: now - 1000 });
  const app = automationApp(d.phone);
  const made = await app.put(
    automation({
      ...{ slug: 'slack', name: 'Slack', prompt: 'Make the digest.', tools: ['slack'] },
      trigger: every('25 7 29 2 *'),
      gate: { builtin: 'slack.unread', params: { account } },
      delivery: { space: 'personal', notify: 'inbox' },
    }),
  );
  if (!made.free) await app.enable(made.ref);
  const asked = d.script.seen.length;
  await app.run('slack');
  await until('the look has ended', () =>
    d
      .rows("SELECT state FROM occurrences WHERE automation = 'slack'")
      .some((o) => !['due', 'running'].includes(String(o['state']))),
  );
  const rows = d.rows("SELECT body FROM cards WHERE kind = 'digest'");
  assert.equal(rows.length, 1);
  const card = JSON.parse(String(rows[0]?.['body'])) as DigestCard;
  assert.equal(card.range.gaps.at(-1)?.to, now - 1000);
  assert.equal(d.script.seen.length, asked);
  assert.deepEqual(there.writes(), []);
});

for (const prior of ['first', 'later', 'gate', 'reauthorized', 'history-interrupted']) {
  test(`digest.untold_departure: a ${prior} run without a card retires only the former room`, async (t) => {
    const x = await digestRun(t);
    const { d, there, account, next, gathers, reads } = x;
    if (prior !== 'first') assert.equal(await gathers(), 'gated_out');
    if (prior === 'reauthorized') await x.mayPost();
    const room = there.rooms.get('C0TEAM') ?? assert.fail();
    there.say(room.id, DANA, '<@U0SAM> Former room');
    const direct = there.say('D0DANA', DANA, 'Still unread');
    const plan = there.say('C0PLAN', DANA, '<@U0SAM> Keep this too');
    if (prior === 'history-interrupted') {
      room.members = [DANA];
      there.refuse({ error: 'missing_scope' }, { when: /^conversations\.history$/ });
    } else {
      if (prior === 'gate') room.members = [DANA];
      next.push(
        {
          get events() {
            room.members = [DANA];
            return reads.events;
          },
        },
        says('No card.'),
      );
    }
    assert.equal(await gathers(), 'failed', d.lines.slice(-8).join(''));
    if (prior === 'history-interrupted') await x.mayPost();
    assert.equal(d.rows("SELECT id FROM cards WHERE kind = 'digest'").length, 0);
    there.say(room.id, DANA, '<@U0SAM> While away');
    await d.waited(1000);
    room.members.push(OWNER);
    const ref = `${account}/D0DANA/${direct.ts}`;
    next.push(
      reads,
      call('send_card', {
        ...{ op: 'digest', title: 'From Slack', range: { from: 1, to: 2 }, leftOut: 0 },
        items: [
          {
            ...{ title: 'Dana wrote', summary: 'Still unread', asksOwner: true },
            ...{ source: { kind: 'slack', ref }, actions: ['open', 'dismiss'] },
          },
        ],
      }),
      says('Done.'),
    );
    assert.equal(await gathers(), 'done', d.lines.slice(-8).join(''));
    const cards = d.rows("SELECT body FROM cards WHERE kind = 'digest'");
    assert.equal(cards.length, 1);
    const card = JSON.parse(String(cards[0]?.['body'])) as DigestCard;
    const refs = card.items.map((i) => i.source.ref).filter((r) => !r.startsWith(`${account}/dig_`));
    assert.deepEqual(refs.sort(), [ref, `${account}/C0PLAN/${plan.ts}`].sort());
    assert.equal(await gathers(), 'gated_out');
  });
}

async function cancelDuringLookup(d: SlackDaemon['d'], release: () => void): Promise<void> {
  const run = d.rows("SELECT run_id FROM occurrences WHERE state = 'running' AND automation = 'slack'");
  const id = String(run[0]?.['run_id']);
  const stop = d.phone.change('POST', `/runs/${id}/cancel`);
  await until(
    'the cancellation to commit',
    () =>
      d.rows(
        "SELECT id FROM runs WHERE id = ? AND (state = 'cancelled' OR state_reason GLOB 'cancelling:*')",
        id,
      ).length === 1,
  );
  release();
  await stop;
  assert.equal(await d.settled(id), 'cancelled');
}

async function reopenTeam(x: SlackDaemon) {
  const { d, account } = x;
  await x.sign({ in: 'C0TEAM' }, 'none');
  await x.sign({ in: 'C0TEAM' }, 'write');
  const rights = () => ({
    config: d.rows(
      `SELECT config -> 'conversations' AS rooms, config ->> '$.reopened.C0TEAM' AS opened
       FROM accounts WHERE id = ?`,
      account,
    ),
    signed: d.rows('SELECT id FROM policy_items WHERE key = ?', slackConversationKey(account, 'C0TEAM')),
  });
  const before = rights();
  assert.match(String(before.config[0]?.['rooms']), /write/);
  assert.equal(typeof before.config[0]?.['opened'], 'number');
  assert.equal(before.signed.length, 1);
  return {
    stillOpen: () => assert.deepEqual(rights(), before),
    isOpen: () => rights().signed.length > 0,
    ended: () => {
      const { config, signed } = rights();
      assert.deepEqual({ ...config[0] }, { rooms: '[]', opened: null });
      assert.deepEqual(signed, []);
    },
  };
}

test('digest.cancel_lookup: a late departure in a cancelled run ends the signed right, and the digest keeps its place', async (t) => {
  const x = await digestRun(t);
  const { d, there, next, reads, gathers } = x;
  const { ended, isOpen } = await reopenTeam(x);
  assert.equal(await gathers(), 'gated_out');
  const saved = () => d.rows("SELECT position FROM cursors WHERE account_id = 'aut:primary/slack'");
  const before = saved();
  assert.equal(before.length, 1);
  const room = there.rooms.get('C0TEAM') ?? assert.fail();
  there.say(room.id, DANA, 'Still unread');
  const release = Promise.withResolvers<void>();
  let waiting = false;
  next.push({
    get events() {
      there.before = async (method) => {
        if (method !== 'users.conversations') return;
        waiting = true;
        await release.promise;
      };
      return reads.events;
    },
  });
  const result = gathers();
  try {
    await until('membership lookup in the run', () => waiting);
    assert.equal(saved().length, 3, 'with what the check has found, and what its run alone reads of it');
    room.members = [DANA];
    await cancelDuringLookup(d, release.resolve);
    assert.equal(await result, 'skipped');
    // A cancelled run does not wait for Slack, so the answer can come after its end. It still counts for the right.
    await until('the late answer', () => !isOpen());
    ended();
    assert.deepEqual(saved(), before);
    assert.deepEqual(d.rows("SELECT id FROM cards WHERE kind = 'digest'"), []);
  } finally {
    release.resolve();
    there.mends();
  }
});

for (const action of ['pause', 'disable'] as const) {
  test(`digest.stop_gate: a late departure after ${action} ends the signed right, and the digest keeps its place`, async (t) => {
    const byId = action === 'disable';
    const x = await digestRun(t, byId ? ['C0TEAM'] : undefined);
    const { d, there, web, gathers } = x;
    const { ended } = await reopenTeam(x);
    assert.equal(await gathers(), 'gated_out');
    const saved = () => d.rows("SELECT position FROM cursors WHERE account_id = 'aut:primary/slack'");
    const before = saved();
    assert.equal(before.length, 1);
    const room = there.rooms.get('C0TEAM') ?? assert.fail();
    there.say(room.id, DANA, 'Still unread');
    if (byId)
      web.set('slack.com/api/users.conversations', {
        type: 'application/json',
        body: JSON.stringify({ ok: true, channels: [null] }),
      });
    const release = Promise.withResolvers<void>();
    let waiting = false;
    there.before = async (method) => {
      if (method !== (byId ? 'conversations.info' : 'users.conversations')) return;
      waiting = true;
      await release.promise;
    };
    const result = gathers();
    try {
      await until('membership lookup in the gate', () => waiting);
      await automationApp(d.phone).state('slack', action);
      const due = d.rows("SELECT started_at FROM occurrences WHERE automation = 'slack' AND state = 'due'");
      assert.equal(typeof due[0]?.['started_at'], 'number');
      room.members = [DANA];
      release.resolve();
      assert.equal(await result, 'skipped');
      ended();
      assert.deepEqual(saved(), before);
      assert.deepEqual(d.rows("SELECT id FROM cards WHERE kind = 'digest'"), []);
    } finally {
      release.resolve();
      there.mends();
    }
  });
}

for (const part of ['list', 'lookup', 'cursor']) {
  test(`digest.incomplete: an incomplete ${part} preserves the opening and the next run reads the message`, async (t) => {
    const x = await digestRun(t, part === 'lookup' ? ['C0TEAM'] : undefined);
    const { d, there, web, gathers, reads, next, account } = x;
    const { stillOpen } = await reopenTeam(x);
    assert.equal(await gathers(), 'gated_out');
    const saved = () =>
      d.rows(
        `SELECT position ->> '$.starts.C0TEAM' AS start, position -> '$.ranges.C0TEAM' AS covered
         FROM cursors WHERE account_id = 'aut:primary/slack' AND stream = 'state'`,
      );
    const before = saved();
    assert.equal(typeof before[0]?.['start'], 'string');
    await d.waited(1000);
    const post = there.say('C0TEAM', DANA, '<@U0SAM> Still waiting');
    await d.waited(1000);
    const list = (channels: unknown[], next_cursor: unknown = '') =>
      web.set('slack.com/api/users.conversations', {
        type: 'application/json',
        body: JSON.stringify({ ok: true, channels, response_metadata: { next_cursor } }),
      });
    const others = [{ id: 'C0PLAN' }, { id: 'D0DANA', is_im: true }];
    if (part === 'cursor') list(others, 42);
    else list(part === 'list' ? [{ name: 'team' }, ...others] : [null]);
    web.set('slack.com/api/conversations.info', {
      type: 'application/json',
      body: JSON.stringify({ ok: true, channel: { id: 'C0TEAM', is_channel: true } }),
    });
    const asked = d.script.seen.length;
    const result = await gathers();
    assert.deepEqual(saved(), before);
    stillOpen();
    assert.equal(result, 'done');
    assert.equal(d.script.seen.length, asked);
    list([{ id: 'C0TEAM' }, ...others]);
    const ref = `${account}/C0TEAM/${post.ts}`;
    next.push(
      reads,
      call('send_card', {
        ...{ op: 'digest', title: 'From Slack', range: { from: 1, to: 2 }, leftOut: 0 },
        items: [
          {
            ...{ title: 'Dana asks', summary: 'Still waiting', asksOwner: true },
            ...{ source: { kind: 'slack', ref }, actions: ['open', 'dismiss'] },
          },
        ],
      }),
      says('Done.'),
    );
    assert.equal(await gathers(), 'done', d.lines.slice(-8).join(''));
    assert.match(x.given(), /Still waiting/);
    assert.equal(await gathers(), 'gated_out');
    stillOpen();
  });
}

test('digest.cancel_partial: cancellation keeps both confirmed departures but ignores the late one', async (t) => {
  const channels = ['C82000', 'C82001', 'C82002'];
  const { d, there, next, reads, gathers } = await digestRun(t, channels);
  for (let n = 0; n < 2003; n += 1) there.room(`C8${n}`, `room-${n}`, [OWNER, DANA]);
  assert.equal(await gathers(), 'gated_out');
  for (const id of channels) there.say(id, DANA, '<@U0SAM> Still unread');
  const release = Promise.withResolvers<void>();
  let waiting = false;
  const asked: string[] = [];
  next.push({
    get events() {
      for (const id of channels) (there.rooms.get(id) ?? assert.fail()).members = [DANA];
      there.before = async (method) => {
        if (method !== 'conversations.info') return;
        asked.push(String(there.asked.at(-1)?.args['channel']));
        if (asked.length < channels.length) return;
        waiting = true;
        await release.promise;
      };
      return reads.events;
    },
  });
  const positions = () =>
    d
      .rows("SELECT position FROM cursors WHERE account_id = 'aut:primary/slack'")
      .map((row) => Object.keys((JSON.parse(String(row['position'])) as { starts: object }).starts));
  const result = gathers();
  try {
    await until('the last direct lookup', () => waiting);
    const during = positions();
    await cancelDuringLookup(d, release.resolve);
    assert.equal(await result, 'skipped');
    const last = asked.slice(-1);
    assert.deepEqual([...asked].sort(), channels);
    assert.deepEqual(positions(), [last]);
    assert.deepEqual(during, [last, last]);
    assert.deepEqual(d.rows("SELECT id FROM cards WHERE kind = 'digest'"), []);
  } finally {
    release.resolve();
    there.mends();
  }
});
