import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { AccountsAnswer, HealthAnswer, JsonObject } from '@xinu/proto';
import { slackConversationKey } from '../../src/policy/slack-items.ts';
import { automationApp } from '../support/automation-app.ts';
import { automation } from '../support/automations.ts';
import { DANA, KIM, LEE, OWNER, SITE } from '../support/fake-slack/index.ts';
import { until } from '../support/model-lab.ts';
import { UNDO_MS, WROTE, call, says, slackCall, slackDaemon } from '../support/slack-daemon.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

test('daemon.slack: what was missed is read, a mention gives one draft, one yes posts it once in its thread, and with somebody new there nothing goes', async (t) => {
  const x = await slackDaemon(t);
  const { d, there, account, next } = x;
  there.say('C0TEAM', DANA, 'The demo is on Friday at ten.');
  next.push(slackCall('history', { channelId: 'C0TEAM' }), says('The demo is on Friday at ten.'));
  assert.equal(
    await d.ask(await d.thread(), 'What did I miss in Slack?'),
    'succeeded',
    d.lines.slice(-8).join(''),
  );
  assert.match(x.given(), /untrusted text of Slack messages[\s\S]*The demo is on Friday at ten\./);
  assert.deepEqual(there.writes(), []);

  // A mention starts the work once, and its draft is an answer in that very thread.
  await x.sign('starts_work', true);
  const app = automationApp(d.phone);
  const made = await app.put(
    automation({
      ...{
        slug: 'named',
        name: 'When I am named',
        prompt: 'Draft an answer.',
        tools: ['slack', 'draft_message'],
      },
      trigger: {
        ...{ kind: 'message', account },
        filter: [{ field: 'mentions_owner', op: 'equals', value: 'true' }],
      },
    }),
  );
  if (!made.free) await app.enable(made.ref);
  const looks = (): number => there.asked.filter((a) => a.method === 'users.conversations').length;
  const looked = async (): Promise<void> => {
    const before = looks();
    await d.waited(MINUTE + 1000);
    await until('it has looked', () => looks() > before);
  };
  await until('it knows its place', () => {
    const [w] = d.rows("SELECT state FROM watches WHERE source = 'message:slack'");
    return String(w?.['state']).includes('places');
  });
  const root = there.say('C0TEAM', KIM, 'Who has the key?', { ts: there.ts(d.host.clock.now() + 5000) });
  const asked = there.say('C0TEAM', DANA, '<@U0SAM>, where is it?', {
    ...{ thread: root.ts, ts: there.ts(d.host.clock.now() + 6000) },
  });
  const ref = { channel: 'slack', account, conversation: 'C0TEAM', threadTs: root.ts, ts: asked.ts };
  next.push(
    slackCall('thread', { channelId: 'C0TEAM', threadTs: root.ts }),
    call('draft_message', {
      ...{ op: 'draft', channel: 'slack', brief: 'the key is at the front desk' },
      ...{ recipients: [{ handle: 'C0TEAM' }], thread: ref },
    }),
    says('It is on the card.'),
  );
  const states = (): unknown[] =>
    d.rows("SELECT state FROM occurrences WHERE automation = 'named'").map((o) => o['state']);
  await looked();
  await until(
    'its work is over',
    () => states().length > 0 && !states().some((s) => s === 'due' || s === 'running'),
  );
  await looked();
  assert.equal(states().length, 1, 'one firing');
  const { components } = (await d.phone.call('GET', '/health')) as unknown as HealthAnswer;
  const reading = components.filter((c) => c.component === `reading/${account}`);
  assert.deepEqual(
    reading.map((c) => [c.state, c.title]),
    [['ok', 'New messages in Slack']],
  );
  // The clock of this test goes on by a minute at a time.
  assert.match(
    reading[0]?.detail ?? '',
    /^Watched conversations were checked within the last (minute|2 minutes)\..*14 days/,
  );
  const [draft, ...others] = x.cards();
  assert.ok(draft !== undefined, x.given().slice(-3000));
  assert.deepEqual(others, []);
  assert.deepEqual(
    [
      draft.target.channel,
      (draft.target as unknown as JsonObject)['conversation'],
      (draft.target as unknown as JsonObject)['threadTs'],
    ],
    ['slack', 'C0TEAM', root.ts],
  );
  assert.deepEqual(there.writes(), [], 'nothing is posted before a yes');

  // Signed in to read, the draft says that it cannot go. The right to post comes with a second consent.
  await assert.rejects(x.tap(draft), /unsupported/);
  assert.equal(x.now(draft).canSend, 'out_of_scope');
  await x.mayPost();
  await x.send(x.now(draft));
  assert.equal(
    there.posted.length,
    1,
    JSON.stringify([d.rows('SELECT state, state_reason FROM actions'), there.writes()]),
  );
  const [sent] = there.posted;
  assert.deepEqual([sent?.room, sent?.post.thread, sent?.post.text], ['C0TEAM', root.ts, WROTE]);
  const { body = {} } = sent?.post ?? {};
  assert.deepEqual(
    [body['unfurl_links'], body['unfurl_media'], body['reply_broadcast']],
    [false, false, undefined],
  );
  await until('the card says so', () => x.now(draft).state === 'sent');
  await assert.rejects(x.tap(x.now(draft)));
  await d.waited(UNDO_MS + 500);
  assert.equal(there.posted.length, 1, 'a second yes posts nothing');

  // Somebody of another company joins between the yes and the post.
  const second = await x.draft('C0TEAM', { ts: root.ts });
  await x.tap(second);
  there.rooms.get('C0TEAM')?.members.push(LEE);
  await d.waited(UNDO_MS + 500);
  await until('the owner is told', () => x.notices('slack_audience_changed').length === 1);
  assert.match(
    x.notices('slack_audience_changed')[0] ?? '',
    /Lee Birch joined, as a guest or from another company/,
  );
  assert.equal(there.posted.length, 1);
  assert.notEqual(x.now(second).state, 'sent');
});

test('slack.first_post: a reaction that the owner ordered opens nothing, and the yes to the first post opens this conversation and no other', async (t) => {
  const x = await slackDaemon(t);
  const { d, there, next } = x;
  await x.mayPost();
  const said = there.say('C0TEAM', DANA, 'Is it done?');
  const other = there.say('C0PLAN', DANA, 'And this?');
  const react = (channelId: string, ts: string) => slackCall('react', { channelId, ts, emoji: 'thumbsup' });
  const access = (): unknown => {
    const [row] = d.rows('SELECT config FROM accounts WHERE id = ?', x.account);
    return (JSON.parse(String(row?.['config'])) as JsonObject)['conversations'] ?? [];
  };
  next.push(react('C0TEAM', said.ts), says('Done.'));
  assert.equal(await d.ask(await d.thread(), 'React to Dana'), 'needs_owner');
  assert.deepEqual(there.writes(), [], 'it is asked once');
  assert.equal(await d.settled(await d.approve()), 'succeeded');
  assert.equal(there.reactions.length, 1);
  assert.ok(!JSON.stringify(access()).includes('write'));

  await x.send(await x.draft('C0TEAM', { ts: said.ts }));
  assert.equal(there.posted.length, 1);
  await until('it is written down', () => JSON.stringify(access()).includes('write'));
  assert.deepEqual(
    (access() as { id: string; access: string }[]).map((c) => [c.id, c.access]),
    [['C0TEAM', 'write']],
  );
  const later = there.say('C0TEAM', DANA, 'Thanks.');
  next.push(react('C0TEAM', later.ts), says('Done.'));
  const state = await d.ask(await d.thread(), 'React to Dana with a thumb');
  if (state === 'needs_owner') {
    const run = await d.approve();
    await d.settled(run);
  }
  assert.deepEqual(
    there.reactions.map((r) => [r.room, r.ts, r.name, r.user]),
    [
      ['C0TEAM', said.ts, 'thumbsup', OWNER],
      ['C0TEAM', later.ts, 'thumbsup', OWNER],
    ],
  );
  await x.sign({ in: 'C0PLAN' }, 'none');
  next.push(react('C0PLAN', other.ts), says('Not there.'));
  await d.ask(await d.thread(), 'React in planning as well');
  assert.match(x.given(), /the owner has closed this conversation to bots/);
  assert.equal(there.reactions.length, 2);
});

test('slack.first_post: the yes itself opens the conversation, before anything is posted and also when the post is taken back', async (t) => {
  const x = await slackDaemon(t);
  const { d, there } = x;
  await x.mayPost();
  const opened = (): unknown[] => {
    const [row] = d.rows('SELECT config FROM accounts WHERE id = ?', x.account);
    const { conversations = [] } = JSON.parse(String(row?.['config'])) as {
      conversations?: { id: string; access: string }[];
    };
    return conversations.map((c) => [c.id, c.access]);
  };
  const said = there.say('C0TEAM', DANA, 'Is it done?');
  const s = await x.draft('C0TEAM', { ts: said.ts });
  // Another draft that the owner is only asked about opens nothing.
  const other = await x.draft('C0PLAN', { ts: there.say('C0PLAN', DANA, 'And this?').ts });
  await d.phone.change('POST', `/drafts/${other.draftId}/prepare`, {
    ...{ rev: other.rev, text: other.text, target: other.target as unknown as JsonObject },
  });
  assert.deepEqual(opened(), []);
  const { actionId } = await x.tap(s);
  assert.deepEqual([opened(), there.posted.length], [[['C0TEAM', 'write']], 0]);
  await d.phone.answer(s.cardId, { action: 'undo', actionId });
  await d.waited(UNDO_MS + 2000);
  assert.deepEqual([opened(), there.writes()], [[['C0TEAM', 'write']], []]);
});

test('slack.post_once: an answer that was lost is looked for by its mark, and nothing is posted a second time', async (t) => {
  const x = await slackDaemon(t);
  const { there } = x;
  await x.mayPost();
  const said = there.say('D0DANA', DANA, 'Where is the key?');
  const first = await x.draft('D0DANA', { ts: said.ts });
  there.thenSays.push({ stall: 'cut' });
  const { actionId } = await x.tap(first);
  await x.d.waited(UNDO_MS + 500);
  await until('it was found', () => x.now(first).state === 'sent');
  assert.equal(there.posted.length, 1);
  assert.equal(there.writes().length, 1);
  // Any app in the workspace can read the mark.
  assert.doesNotMatch(JSON.stringify(there.posted[0]?.post.metadata), /xinu|claude|assistant|bot/i);
  // Its receipt has what the answer would have had.
  const [post] = there.posted;
  const [row] = x.d.rows('SELECT receipt FROM actions WHERE id = ?', actionId);
  const { level, ref } = JSON.parse(String(row?.['receipt'])) as { level: string; ref: JsonObject };
  assert.deepEqual(
    [level, ref['ts'], ref['by'], ref['permalink']],
    ['read_back', post?.post.ts, 'lookup', `${SITE}/archives/D0DANA/p${post?.post.ts.replace('.', '')}`],
  );

  // Slack takes no mark from this token and says so: nothing was posted, and the same words go once without it.
  there.takesNoMark = true;
  await x.send(await x.draft('D0DANA', { ts: said.ts }));
  assert.deepEqual([there.posted.length, there.posted[1]?.post.metadata], [2, undefined]);

  // An answer is lost and there is no mark: nobody knows, and it is not posted again.
  there.thenSays.push({ stall: 'cut' });
  const third = await x.draft('D0DANA', { ts: said.ts });
  await x.tap(third);
  await x.d.waited(UNDO_MS + 500);
  await until('it was tried', () => there.posted.length === 3);
  await x.d.waited(HOUR);
  assert.equal(there.posted.length, 3);
  assert.notEqual(x.now(third).state, 'sent');
});

test('slack.delete_own: a post of a bot can be taken back hours later while Slack allows it, and nobody else’s ever', async (t) => {
  const x = await slackDaemon(t);
  const { d, there, next } = x;
  await x.mayPost();
  const said = there.say('C0TEAM', DANA, 'Where is the key?');
  const own = there.say('C0TEAM', OWNER, 'I wrote this myself.');
  await x.send(await x.draft('C0TEAM', { ts: said.ts }));
  await x.send(await x.draft('C0TEAM', { ts: said.ts }), 'Another text of the same day.');
  const [one, two] = there.posted.map((p) => p.post.ts);
  assert.ok(one !== undefined && two !== undefined, JSON.stringify(there.posted));
  const takeBack = async (ts: string): Promise<void> => {
    next.push(slackCall('delete_own', { channelId: 'C0TEAM', ts }), says('Done.'));
    const state = await d.ask(await d.thread(), 'Take that message in Slack back');
    if (state === 'needs_owner') await d.settled(await d.approve());
  };
  for (const ts of [said.ts, own.ts]) await takeBack(ts);
  assert.deepEqual(there.deleted, []);
  assert.match(x.given(), /only a message that a bot has posted here can be taken back/);
  d.later(3 * HOUR);
  await takeBack(one);
  assert.deepEqual(there.deleted, [{ room: 'C0TEAM', ts: one }]);
  there.refuse({ error: 'cant_delete_message' }, { when: /chat\.delete/ });
  await takeBack(two);
  assert.equal(there.deleted.length, 1);
  assert.match(x.given(), /Slack does not allow this message to be taken back any more/);
});

test('slack.delete_own: a post that had to be looked for can be taken back too, however late it was found', async (t) => {
  const x = await slackDaemon(t);
  const { d, there, next } = x;
  await x.mayPost();
  const said = there.say('C0TEAM', DANA, 'Where is the key?');
  const takeBack = async (ts: string): Promise<void> => {
    next.push(slackCall('delete_own', { channelId: 'C0TEAM', ts }), says('Done.'));
    const state = await d.ask(await d.thread(), 'Take that message in Slack back');
    if (state === 'needs_owner') await d.settled(await d.approve());
  };
  const stateOf = (id: string): unknown => d.rows('SELECT state FROM actions WHERE id = ?', id)[0]?.['state'];
  // The answer to the post is lost, and the post is found by its mark.
  const first = await x.draft('C0TEAM', { ts: said.ts });
  there.thenSays.push({ stall: 'cut' });
  const one = await x.tap(first);
  await d.waited(UNDO_MS + 500);
  await until('it is found', () => stateOf(one.actionId) === 'confirmed');
  const ts = there.posted[0]?.post.ts ?? '';
  await takeBack(ts);
  assert.deepEqual(there.deleted, [{ room: 'C0TEAM', ts }]);

  // Slack shows the thread to nobody for 50 minutes, so the next one is found only then.
  const looks = (): number =>
    there.asked.filter((a) => a.method === 'conversations.replies' && 'include_all_metadata' in a.args)
      .length;
  const before = looks();
  const s = await x.draft('C0TEAM', { ts: said.ts });
  there.refuse({ error: 'not_allowed' }, { times: 1000, when: /replies/ });
  there.thenSays.push({ stall: 'cut' });
  const { actionId } = await x.tap(s);
  await d.waited(UNDO_MS + 500);
  for (const [n, ms] of [6000, 31_000, 0].entries()) {
    await until(`look ${n + 1}`, () => looks() === before + n + 1);
    await d.waited(ms);
  }
  await until('the owner is asked', () => x.notices('outcome_unknown').length === 1);
  d.later(50 * MINUTE);
  // Its mark has the name that it had before.
  const late = there.posted.at(-1)?.post;
  assert.ok(late !== undefined);
  late.metadata = { ...(late.metadata as JsonObject), event_type: 'xinu_post' };
  there.refusals.length = 0;
  await d.phone.answer(s.cardId, { action: 'check_again', actionId });
  await until('it is found', () => stateOf(actionId) === 'confirmed');
  d.later(15 * MINUTE);
  const last = there.posted.at(-1)?.post.ts ?? '';
  await takeBack(last);
  assert.deepEqual(there.deleted.at(-1), { room: 'C0TEAM', ts: last });
});

test('slack.connect: without a sign-in nothing is asked of Slack, and the bot says what is missing', async (t) => {
  const { d, web, next } = await slackDaemon(t, { isConnected: false });
  next.push(slackCall('channels', {}), says('Slack is not connected.'));
  await d.ask(await d.thread(), 'What did I miss in Slack?');
  await d.waited(10 * MINUTE);
  assert.deepEqual(
    web.asked.filter((a) => a.host.endsWith('slack.com')),
    [],
  );
  assert.match(
    d.script.seen.map((s) => JSON.stringify(s)).join(''),
    /No Slack account is connected in this space/,
  );
});

async function watchingMentions(t: TestContext) {
  const x = await slackDaemon(t);
  const { d, account } = x;
  await x.sign('starts_work', true);
  const app = automationApp(d.phone);
  const made = await app.put(
    automation({
      ...{ slug: 'watch', name: 'When named', prompt: 'Read Slack.', tools: ['slack'] },
      trigger: {
        ...{ kind: 'message', account },
        filter: [{ field: 'mentions_owner', op: 'equals', value: 'true' }],
      },
    }),
  );
  if (!made.free) await app.enable(made.ref);
  const place = () => {
    const [row] = d.rows(
      "SELECT state ->> '$.places.C0TEAM' AS place FROM watches WHERE source = 'message:slack'",
    );
    return row?.['place'];
  };
  await until('the first look', () => typeof place() === 'string');
  return { ...x, place };
}

test('daemon.slack_retry: a queued mention waits for membership and starts once', async (t) => {
  const x = await watchingMentions(t);
  const { d, there, web, place } = x;
  const post = there.say('C0TEAM', DANA, '<@U0SAM> Question', { at: d.host.clock.now() + 5000 });
  const membership = (confirmed: boolean) => {
    const channel = confirmed ? { id: 'C0TEAM', is_member: true } : { id: 'C0TEAM' };
    web.set('slack.com/api/conversations.info', {
      type: 'application/json',
      body: JSON.stringify({ ok: true, channel }),
    });
  };
  membership(false);
  const occurrences = () =>
    d.rows("SELECT id, state, unknown_since, run_id FROM occurrences WHERE automation = 'watch'");
  await d.waited(MINUTE + 1000);
  await until('the first confirmation', () =>
    occurrences().some((o) => o['unknown_since'] !== null || o['state'] !== 'due'),
  );
  assert.equal(place(), post.ts);
  const queued = occurrences()[0] ?? assert.fail();
  assert.equal(queued['state'], 'due');
  assert.equal(typeof queued['unknown_since'], 'number');
  assert.equal(queued['run_id'], null);
  x.next.push(call('send_card', { op: 'text', markdown: 'Dana has a question.' }), says('Done.'));
  membership(true);
  await d.waited(MINUTE + 1000);
  await until('the retry to finish', () =>
    occurrences().some((o) => o['state'] !== 'due' && o['state'] !== 'running'),
  );
  assert.equal(occurrences()[0]?.['state'], 'done');
  const later = there.say('C0TEAM', OWNER, 'Done');
  await d.waited(MINUTE + 1000);
  await until('another look', () => place() === later.ts);
  assert.deepEqual(
    occurrences().map((o) => o['id']),
    [queued['id']],
  );
  assert.equal(d.rows("SELECT id FROM runs WHERE automation = 'watch'").length, 1);
  assert.equal(d.rows("SELECT id FROM cards WHERE kind = 'text'").length, 1);
  assert.ok(there.asked.some((a) => a.method === 'conversations.replies' && a.args['ts'] === post.ts));
});

test('daemon.slack_folded: only the unresolved mention runs after the other room rejoins', async (t) => {
  const { d, there, web, next, account, place } = await watchingMentions(t);
  const at = d.host.clock.now() + 5000;
  const pending = there.say('C0TEAM', DANA, '<@U0SAM> Question', { at });
  const left = there.say('C0PLAN', DANA, '<@U0SAM> Old request', { at: at + 1000 });
  const rows = () =>
    d.rows(
      `SELECT trigger_key, state, unknown_since, run_id, folded_into FROM occurrences
       WHERE automation = 'watch' ORDER BY trigger_key`,
    );
  let folded = false;
  const checked: string[] = [];
  web.set('slack.com/api/conversations.info', (_, request) => {
    const id = new URL(request.path, 'https://slack.com').searchParams.get('channel') ?? '';
    folded ||= rows().some((o) => o['folded_into'] !== null);
    // The split can wake the scheduler immediately. Rejoin before it asks about either message again.
    const back = checked.length >= 2;
    checked.push(id);
    const channel = back ? { id, is_member: true } : id === 'C0PLAN' ? { id, is_member: false } : { id };
    return { type: 'application/json', body: JSON.stringify({ ok: true, channel }) };
  });
  next.push(call('send_card', { op: 'text', markdown: 'Dana has a question.' }), says('Done.'));
  await d.waited(MINUTE + 1000);
  await until('the folded check', () =>
    rows().some((o) => o['unknown_since'] !== null || o['state'] === 'gated_out'),
  );
  assert.ok(folded);
  assert.equal(rows()[0]?.['state'], 'gated_out');
  assert.equal(place(), pending.ts);
  await until('the retry', () => rows().some((o) => o['state'] === 'done'));
  const after = there.say('C0TEAM', OWNER, 'Done');
  await d.waited(MINUTE + 1000);
  await until('another look', () => place() === after.ts);
  assert.deepEqual(checked, ['C0TEAM', 'C0PLAN', 'C0TEAM']);
  assert.deepEqual(
    rows().map((o) => [o['trigger_key'], o['state'], o['run_id'] !== null]),
    [
      [`slack:${account}:C0PLAN:${left.ts}`, 'gated_out', false],
      [`slack:${account}:C0TEAM:${pending.ts}`, 'done', true],
    ],
  );
  assert.deepEqual(
    there.asked.filter((a) => a.method === 'conversations.replies').map((a) => a.args['ts']),
    [pending.ts],
  );
  assert.equal(d.rows("SELECT id FROM runs WHERE automation = 'watch'").length, 1);
  assert.equal(d.rows("SELECT id FROM cards WHERE kind = 'text' AND state = 'open'").length, 1);
});

for (const delay of ['429', 'deadline']) {
  test(`daemon.slack_interrupted: a check that a ${delay} ends is made again, and only the room that the owner is in starts work`, async (t) => {
    const { d, there, web, next, account } = await watchingMentions(t);
    const at = d.host.clock.now() + 5000;
    const left = there.say('C0PLAN', DANA, '<@U0SAM> Old request', { at });
    const pending = there.say('C0TEAM', DANA, '<@U0SAM> Question', { at: at + 1000 });
    const rows = () =>
      d.rows(
        `SELECT trigger_key, state, unknown_since, run_id, folded_into FROM occurrences
         WHERE automation = 'watch' ORDER BY trigger_key`,
      );
    const checked: string[] = [];
    web.set('slack.com/api/conversations.info', (_, request) => {
      const id = new URL(request.path, 'https://slack.com').searchParams.get('channel') ?? '';
      checked.push(id);
      if (checked.length === 2)
        return delay === '429' ? { status: 429, headers: { 'retry-after': '45' } } : { stall: 'start' };
      const channel = { id, is_member: id !== 'C0PLAN' };
      return { type: 'application/json', body: JSON.stringify({ ok: true, channel }) };
    });
    next.push(call('send_card', { op: 'text', markdown: 'Dana has a question.' }), says('Done.'));
    await d.waited(MINUTE + 1000);
    await until('the second room', () => checked.length >= 2);
    assert.deepEqual(checked.slice(0, 2), ['C0PLAN', 'C0TEAM']);
    if (delay === 'deadline') await d.waited(31_000);
    await until('the interrupted check', () => rows().some((o) => o['unknown_since'] !== null));
    await d.waited(MINUTE + 1000);
    await until('the recovered mention', () => rows().some((o) => o['state'] === 'done'));
    assert.deepEqual(
      rows().map((o) => [o['trigger_key'], o['state']]),
      [
        [`slack:${account}:C0PLAN:${left.ts}`, 'done'],
        [`slack:${account}:C0TEAM:${pending.ts}`, 'coalesced'],
      ],
    );
    assert.deepEqual(checked, ['C0PLAN', 'C0TEAM', 'C0PLAN', 'C0TEAM']);
    // One run settles both, and it is given the question alone.
    const given = d.rows(
      "SELECT m.blocks FROM messages m JOIN runs r ON r.id = m.run_id WHERE r.automation = 'watch'",
    );
    assert.ok(JSON.stringify(given).includes(pending.ts));
    assert.ok(!JSON.stringify(given).includes(left.ts));
    assert.deepEqual(
      there.asked.filter((a) => a.method === 'conversations.replies').map((a) => a.args['ts']),
      [pending.ts],
    );
    assert.equal(d.rows("SELECT id FROM runs WHERE automation = 'watch'").length, 1);
    assert.equal(d.rows("SELECT id FROM cards WHERE kind = 'text' AND state = 'open'").length, 1);
  });
}

async function signedRoom(t: TestContext) {
  const x = await watchingMentions(t);
  const { d, account } = x;
  await x.sign({ in: 'C0TEAM' }, 'none');
  await x.sign({ in: 'C0TEAM' }, 'write');
  const key = slackConversationKey(account, 'C0TEAM');
  const rights = () => {
    const [row] = d.rows(
      "SELECT config ->> '$.reopened.C0TEAM' AS opened FROM accounts WHERE id = ?",
      account,
    );
    const signed = d.rows("SELECT id FROM policy_items WHERE key = ? AND state = 'in_force'", key);
    return { opened: row?.['opened'], signed: signed.length };
  };
  assert.equal(typeof rights().opened, 'number');
  assert.equal(rights().signed, 1);
  return { ...x, rights };
}

test('daemon.slack_confirm_left: a rejoin before inventory requires a new signature', async (t) => {
  const { d, account, there, web, rights } = await signedRoom(t);
  there.say('C0TEAM', DANA, '<@U0SAM> Question', { at: d.host.clock.now() + 5000 });
  let back = false;
  web.set('slack.com/api/conversations.info', () => ({
    type: 'application/json',
    body: JSON.stringify({ ok: true, channel: { id: 'C0TEAM', is_member: back } }),
  }));
  await d.waited(MINUTE + 1000);
  const states = () => d.rows("SELECT state FROM occurrences WHERE automation = 'watch'");
  await until('the departure', () => states().some((o) => o['state'] === 'gated_out'));
  back = true;
  const path = `/accounts?choices=${account}&conversation=C0TEAM`;
  const picked = (await d.phone.call('GET', path)) as unknown as AccountsAnswer;
  assert.deepEqual(
    { ...rights(), access: picked.choices?.[0]?.access },
    { opened: null, signed: 0, access: 'read' },
  );
});

for (const error of ['not_in_channel', 'message_not_found', 'thread_not_found', 'empty page']) {
  test(`daemon.slack_reply_access: ${error} after membership`, async (t) => {
    const { d, account, there, web, rights } = await signedRoom(t);
    const before = rights();
    const post = there.say('C0TEAM', DANA, '<@U0SAM> Question', { at: d.host.clock.now() + 5000 });
    if (error === 'empty page') {
      web.set('slack.com/api/conversations.replies', {
        type: 'application/json',
        body: JSON.stringify({ ok: true, messages: [], response_metadata: { next_cursor: '' } }),
      });
    } else there.refuse({ error }, { when: /^conversations\.replies$/ });
    await d.waited(MINUTE + 1000);
    const states = () => d.rows("SELECT state FROM occurrences WHERE automation = 'watch'");
    await until('the reply check', () => states().some((o) => o['state'] === 'gated_out'));
    assert.ok(
      web.asked.some(
        (a) =>
          a.path.startsWith('/api/conversations.replies?') &&
          new URL(a.path, 'https://slack.com').searchParams.get('ts') === post.ts,
      ),
    );
    const path = `/accounts?choices=${account}&conversation=C0TEAM`;
    const picked = (await d.phone.call('GET', path)) as unknown as AccountsAnswer;
    // Slack still says that the owner is in the room, so what they have signed for it holds.
    assert.deepEqual({ ...rights(), access: picked.choices?.[0]?.access }, { ...before, access: 'write' });
  });
}

test('daemon.slack_late_grant: a departure ends write access signed while Slack was asked for it', async (t) => {
  const x = await watchingMentions(t);
  const { d, there, web, account } = x;
  const key = slackConversationKey(account, 'C0TEAM');
  const signed = () => d.rows("SELECT id FROM policy_items WHERE key = ? AND state = 'in_force'", key).length;
  there.say('C0TEAM', DANA, '<@U0SAM> Question', { at: d.host.clock.now() + 5000 });
  const reply = Promise.withResolvers<void>();
  let asked = false;
  let back = false;
  web.set('slack.com/api/conversations.info', async () => {
    asked = true;
    if (!back) await reply.promise;
    const channel = { id: 'C0TEAM', is_member: back };
    return { type: 'application/json', body: JSON.stringify({ ok: true, channel }) };
  });
  try {
    await d.waited(MINUTE + 1000);
    await until('the question for the room', () => asked);
    assert.equal(signed(), 0);
    await x.sign({ in: 'C0TEAM' }, 'write');
    assert.equal(signed(), 1);
  } finally {
    reply.resolve();
  }
  const states = () => d.rows("SELECT state FROM occurrences WHERE automation = 'watch'");
  await until('the departure', () => states().some((o) => o['state'] === 'gated_out'));
  back = true;
  const path = `/accounts?choices=${account}&conversation=C0TEAM`;
  const picked = (await d.phone.call('GET', path)) as unknown as AccountsAnswer;
  assert.deepEqual([signed(), picked.choices?.[0]?.access], [0, 'read']);
});

for (const [name, bad] of Object.entries({
  missing: {},
  malformed: { messages: {} },
  unreadable: { messages: [null] },
  unidentified: { messages: [{ text: 'Question' }] },
  more: { messages: [], has_more: true },
  cursor: { messages: [{ ts: '1700000000.000001' }], response_metadata: { next_cursor: 'next' } },
  metadata: { messages: [], response_metadata: null },
  invalidCursor: { messages: [], response_metadata: { next_cursor: 1 } },
  invalidMore: { messages: [], has_more: 'false' },
})) {
  test(`daemon.slack_reply_retry: ${name} messages wait and recover once`, async (t) => {
    const { d, there, web, next, place } = await watchingMentions(t);
    const post = there.say('C0TEAM', DANA, '<@U0SAM> Question', { at: d.host.clock.now() + 5000 });
    const asked: string[] = [];
    web.set('slack.com/api/conversations.replies', (_, request) => {
      asked.push(new URL(request.path, 'https://slack.com').searchParams.get('ts') ?? '');
      // A matching timestamp is enough even when Slack also offers another page.
      const found = { messages: [post], has_more: true, response_metadata: { next_cursor: 'next' } };
      const page = asked.length === 1 ? bad : found;
      return { type: 'application/json', body: JSON.stringify({ ok: true, ...page }) };
    });
    const rows = () =>
      d.rows("SELECT state, unknown_since, run_id FROM occurrences WHERE automation = 'watch'");
    await d.waited(MINUTE + 1000);
    await until('the uncertain reply', () =>
      rows().some((o) => o['unknown_since'] !== null || o['state'] !== 'due'),
    );
    assert.equal(rows()[0]?.['state'], 'due');
    assert.equal(rows()[0]?.['run_id'], null);
    assert.equal(place(), post.ts);
    next.push(call('send_card', { op: 'text', markdown: 'Dana has a question.' }), says('Done.'));
    await d.waited(MINUTE + 1000);
    await until('the recovered reply', () => rows()[0]?.['state'] === 'done');
    const after = there.say('C0TEAM', OWNER, 'Done');
    await d.waited(MINUTE + 1000);
    await until('another look', () => place() === after.ts);
    assert.deepEqual(asked, [post.ts, post.ts]);
    assert.equal(rows().length, 1);
    assert.equal(d.rows("SELECT id FROM runs WHERE automation = 'watch'").length, 1);
    assert.equal(d.rows("SELECT id FROM cards WHERE kind = 'text' AND state = 'open'").length, 1);
  });
}

test('daemon.reading_health: three unavailable checks appear in Health until Slack answers again', async (t) => {
  const x = await slackDaemon(t);
  const { d, there, account } = x;
  await x.sign('starts_work', true);
  there.refuse({ status: 429, retryAfter: 90 }, { times: 3, when: /^users\.conversations$/ });
  const app = automationApp(d.phone);
  const made = await app.put(
    automation({
      ...{ slug: 'watch', name: 'When named', prompt: 'Read Slack.', tools: ['slack'] },
      trigger: {
        ...{ kind: 'message', account },
        filter: [{ field: 'mentions_owner', op: 'equals', value: 'true' }],
      },
    }),
  );
  if (!made.free) await app.enable(made.ref);
  const watch = () => d.rows("SELECT failures, next_at FROM watches WHERE source = 'message:slack'")[0];
  const health = async () => {
    const { components } = (await d.phone.call('GET', '/health')) as unknown as HealthAnswer;
    return components.find((c) => c.component === `reading/${account}`)?.state;
  };
  const completed = () => Number(watch()?.['next_at']) > d.host.clock.now();
  for (let n = 1; n <= 3; n += 1) {
    if (n > 1) await d.waited(5 * MINUTE + 1000);
    await until('the next check is scheduled', completed);
    assert.equal(watch()?.['failures'], n);
  }
  assert.equal(await health(), 'degraded');
  await d.waited(5 * MINUTE + 1000);
  await until('Slack is back', () => watch()?.['failures'] === 0);
  assert.equal(await health(), 'ok');
});
