import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject, PrepareAnswer } from '@xinu/proto';
import { slackConversationKey } from '../../src/policy/slack-items.ts';
import { automationApp } from '../support/automation-app.ts';
import { automation, every } from '../support/automations.ts';
import { signed } from '../support/engine-start.ts';
import { DANA, OWNER } from '../support/fake-slack/index.ts';
import { until } from '../support/model-lab.ts';
import { UNDO_MS, WROTE, call, says, slackCall, slackDaemon } from '../support/slack-daemon.ts';
import { randomFrom } from '../support/temp-store.ts';

const HOUR = 60 * 60_000;

test('slack.first_post: a no to the first post posts nothing and opens nothing, and the next one asks for it again', async (t) => {
  const x = await slackDaemon(t);
  const { d, there } = x;
  await x.mayPost();
  const said = there.say('C0TEAM', DANA, 'Where is the key?');
  const s = await x.draft('C0TEAM', { ts: said.ts });
  const { actionId } = (await d.phone.change('POST', `/drafts/${s.draftId}/prepare`, {
    ...{ rev: s.rev, text: s.text, target: s.target as unknown as JsonObject },
  })) as unknown as PrepareAnswer;
  await d.phone.change('POST', `/actions/${actionId}/decision`, { decision: 'deny' });
  await d.waited(HOUR);
  assert.deepEqual(there.writes(), []);
  assert.equal(d.rows('SELECT state FROM actions WHERE id = ?', actionId)[0]?.['state'], 'refused');
  const config = (): JsonObject =>
    JSON.parse(
      String(d.rows('SELECT config FROM accounts WHERE id = ?', x.account)[0]?.['config']),
    ) as JsonObject;
  assert.ok(!JSON.stringify(config()['conversations'] ?? []).includes('C0TEAM'), 'bots only read there');

  const next = await x.draft('C0TEAM', { ts: said.ts });
  assert.ok(next.facts?.some((f) => f.kind === 'first_post'));
  await x.send(next);
  assert.deepEqual(
    there.posted.map((p) => p.post.text),
    [WROTE],
  );
});

test('slack.same_people: a conversation that is archived after the yes gets no post, and the owner is told why', async (t) => {
  const x = await slackDaemon(t);
  const { d, there } = x;
  await x.mayPost();
  const said = there.say('C0TEAM', DANA, 'Where is the key?');
  const s = await x.draft('C0TEAM', { ts: said.ts });
  await x.tap(s);
  Object.assign(there.rooms.get('C0TEAM') ?? assert.fail(), { archived: true });
  await d.waited(UNDO_MS + 500);
  await until('the owner is told', () => x.notices('slack_audience_changed').length === 1);
  assert.match(x.notices('slack_audience_changed')[0] ?? '', /It is archived now\./);
  const [notice] = d.rows(
    "SELECT labels FROM cards WHERE kind = 'notice' AND body ->> '$.code' = 'slack_audience_changed'",
  );
  assert.equal((JSON.parse(String(notice?.['labels'])) as JsonObject)['untrusted'], true);
  await until('it is the owner’s again', () => x.now(s).state === 'open');
  // Another yes does not help, and the card says that it cannot go.
  await assert.rejects(x.tap(x.now(s)));
  assert.equal(x.now(s).canSend, 'no_right');
  await d.waited(HOUR);
  assert.deepEqual(there.writes(), []);
});

test('slack.post_once: over broken lines a post whose answer was lost is never sent a second time', async (t) => {
  const x = await slackDaemon(t);
  const { d, there } = x;
  await x.mayPost();
  const said = there.say('D0DANA', DANA, 'Where is the key?');
  const random = randomFrom(5);
  const ways: string[] = [];
  for (let n = 0; n < 12; n += 1) {
    // The line is cut before Slack has done anything, after it, or not at all. Nobody here can tell the first two apart.
    const way = (['before', 'after', 'whole'] as const)[n < 3 ? n : random(3)] ?? 'whole';
    ways.push(way);
    if (way === 'before') there.refuse({ stall: 'cut' }, { when: /postMessage/ });
    if (way === 'after') there.thenSays.push({ stall: 'cut' });
    const s = await x.draft('D0DANA', { ts: said.ts });
    await x.tap(s, `${WROTE} (${n})`);
    await d.waited(UNDO_MS + 500);
    await until(`number ${n} was asked for`, () => there.writes().length === n + 1);
    await until(`number ${n} rests`, () => (way === 'before' ? 'sending' : 'sent') === x.now(s).state);
  }
  // However long it waits, nobody asks for one again.
  await d.waited(HOUR);
  await d.waited(HOUR);
  assert.equal(there.writes().length, ways.length);
  assert.deepEqual(
    there.posted.map((p) => p.post.text),
    ways.flatMap((way, n) => (way === 'before' ? [] : [`${WROTE} (${n})`])),
  );
});

test('digest.provider: only a provider that is signed not to train reads a digest, and until then nothing of it is passed over', async (t) => {
  const x = await slackDaemon(t);
  const { d, there, account, next } = x;
  const app = automationApp(d.phone);
  const made = await app.put(
    automation({
      ...{ slug: 'slack', name: 'Slack', prompt: 'Make the digest.', tools: ['slack'] },
      ...{ trigger: every('25 7 29 2 *'), gate: { builtin: 'slack.unread', params: {} } },
      delivery: { space: 'personal', notify: 'inbox' },
    }),
  );
  if (!made.free) await app.enable(made.ref);
  const [entry] = d.rows("SELECT value FROM policy_items WHERE key = 'personal/fake'");
  const was = JSON.parse(String(entry?.['value'])) as JsonObject;
  const trains = (how: string, version: number): void =>
    d.store.tx((tx) =>
      signed(tx, {
        ...{ kind: 'provider_entry', key: 'personal/fake', value: { ...was, trains: how } },
        ...{ at: d.host.clock.now(), version },
      }),
    );
  const last = () => d.rows("SELECT state FROM occurrences WHERE automation = 'slack' ORDER BY id").at(-1);
  const over = (): Promise<void> =>
    until('it is over', () => ![undefined, 'due', 'running'].includes(last()?.['state'] as string));
  const asked = there.say('C0TEAM', DANA, 'Where is the key, <@U0SAM>?', { at: d.host.clock.now() - 60_000 });

  for (const [n, how] of ['yes', 'unknown'].entries()) {
    trains(how, n + 1);
    const before = d.script.seen.length;
    await app.run('slack');
    await over();
    assert.notEqual(last()?.['state'], 'done', how);
    assert.equal(d.script.seen.length, before, `${how}: nobody was asked`);
    assert.deepEqual(d.rows("SELECT id FROM cards WHERE kind = 'digest'"), []);
  }

  trains('no', 3);
  next.push(
    {
      get events() {
        const id = [...x.given().matchAll(/"digest":"(dig_[0-9a-f-]+)"/g)].at(-1)?.[1] ?? 'none';
        return slackCall('history', { digest: id }).events;
      },
    },
    call('send_card', {
      ...{ op: 'digest', title: 'From Slack', range: { from: 1, to: 2 }, leftOut: 0 },
      items: [
        {
          ...{ title: 'Dana asks for the key', summary: 'In one line.', asksOwner: true },
          source: { kind: 'slack', ref: `${account}/C0TEAM/${asked.ts}` },
          actions: ['open', 'dismiss'],
        },
      ],
    }),
    says('Done.'),
  );
  await app.run('slack');
  await over();
  assert.equal(last()?.['state'], 'done', d.lines.slice(-8).join(''));
  const [card] = d.rows("SELECT body FROM cards WHERE kind = 'digest'");
  assert.match(String(card?.['body']), /Dana asks for the key/);
});

test('slack.plain_post: the escaped text fits one post and the words stay literal', async (t) => {
  const x = await slackDaemon(t);
  await x.mayPost();
  const s = await x.draft('C0TEAM');
  const target = s.target;
  const sender = x.d.host.port('slack').sender;
  const encode = (text: string) => new TextEncoder().encode(text);
  assert.equal(await sender.canSend(target, encode('&'.repeat(801))), 'too_large');
  assert.equal(await sender.canSend(target, encode('&'.repeat(800))), 'ok');
  await x.send(s, '*literal* and _plain_');
  assert.equal(x.there.posted[0]?.post.body?.['mrkdwn'], false);
  assert.equal(x.there.writes().length, 1);
});

test('slack.partial_post: a split or truncated response remains unconfirmed and is never repeated', async (t) => {
  const x = await slackDaemon(t);
  await x.mayPost();
  const { api } = x.d.host.port('slack').connector;
  const post = api.post.bind(api);
  for (const warning of [
    { warning: 'message_truncated' },
    { split_message_timestamps: ['1.000001', '1.000002'] },
  ]) {
    api.post = async (...args) => ({ ...(await post(...args)), ...warning });
    const s = await x.draft('C0TEAM');
    const answer = await x.send(s);
    const row = x.d.rows('SELECT state FROM actions WHERE id = ?', answer.actionId)[0];
    assert.equal(row?.['state'], 'unconfirmed');
  }
  await x.d.waited(HOUR);
  assert.equal(x.there.writes().length, 2);
});

for (const [who, minutes, ends] of [
  [OWNER, 60, true],
  [DANA, 60, false],
  // The clocks of Slack and of this Mac can differ by so much.
  [OWNER, 2, false],
] as const) {
  const what = `${who === OWNER ? 'the owner' : 'somebody else'} who came in ${minutes} minutes after the yes`;
  test(`slack.unseen_rejoin: ${what} ${ends ? 'has to say it again' : 'changes nothing'}`, async (t) => {
    const x = await slackDaemon(t);
    const { d, there } = x;
    const post = there.say('C0TEAM', DANA, 'Where is the key?');
    await x.sign({ in: 'C0TEAM' }, 'write');
    const at = d.host.clock.now() + minutes * 60_000;
    await d.waited(2 * HOUR);
    // Nobody has looked while they were away. Slack says only that somebody has come in.
    there.say('C0TEAM', who, 'has joined the channel', { at, subtype: 'channel_join' });
    const { facts } = await x.draft('C0TEAM', { ts: post.ts });
    assert.equal(facts?.some((f) => f.kind === 'first_post') === true, ends);
    const key = slackConversationKey(x.account, 'C0TEAM');
    const inForce = d.rows("SELECT id FROM policy_items WHERE key = ? AND state = 'in_force'", key);
    assert.equal(inForce.length, ends ? 0 : 1);
  });
}
