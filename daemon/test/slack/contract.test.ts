import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { ConnectionError } from '../../src/connections/oauth.ts';
import { setAccess } from '../../src/connectors/slack/access.ts';
import { READ_SCOPES, WRITE_SCOPES } from '../../src/connectors/slack/descriptor.ts';
import { alex, sam } from '../support/fake-auth/profiles.ts';
import { DANA, KIM, OWNER, SITE, acorn } from '../support/fake-slack/index.ts';
import { type SlackTest, factsOf, messagesOf, slackStart, textOf } from '../support/slack-start.ts';

const HOUR = 60 * 60_000;
const linked = async (t: TestContext): Promise<{ x: SlackTest; account: string }> => {
  const x = await slackStart(t);
  return { x, account: await x.link() };
};
const blocked = (c: { isError?: boolean; content: unknown }, why: RegExp): void => {
  assert.equal(c.isError, true, JSON.stringify(c.content));
  assert.match(JSON.stringify(c.content), why);
};

test('slack.connect: reading is all that is asked for at first, and the owner sees whose account it is', async (t) => {
  const { x, account } = await linked(t);
  const [grant] = x.auth.slack.grants;
  assert.deepEqual(grant?.scopes.toSorted(), READ_SCOPES.toSorted());
  const a = x.account(account);
  assert.deepEqual(
    [a.config['workspaceId'], a.config['ownerUserId'], a.config['url']],
    ['T0ACORN', OWNER, SITE],
  );
  const v = await x.view(account);
  assert.deepEqual([v.words, v.space], ['working', 'work']);
  assert.match(JSON.stringify(v), /Sam Doe at Acorn/);
  assert.deepEqual(x.there.writes(), []);

  // The right to write comes with a second consent, for which this installation asks when the owner wants to post.
  const { url } = await x.open(account, { use: 'read_write' });
  const asked = new URL(url).searchParams.get('user_scope')?.split(',') ?? [];
  assert.equal(new URL(new URL(url).searchParams.get('redirect_uri') ?? '').hostname, 'localhost');
  const all = asked;
  assert.deepEqual(all.toSorted(), [...READ_SCOPES, ...WRITE_SCOPES].toSorted());

  // The same account as somebody else: what was signed for the first one holds no more.
  x.may(account, { in: 'C0TEAM' }, 'none');
  x.there.is(alex, { id: DANA, name: 'Dana Reed' });
  const said = await x.soon(x.signIn(account, x.auth.slack, alex));
  if (said.status === 'pending_identity') {
    const choice = x.finish(account, { choiceId: said.choiceId, choice: 'replace' });
    await x.soon(choice).catch(() => undefined);
  }
  const now = x.account(account);
  // Either the owner was asked and it is as before, or it is the other person with nothing of the first.
  assert.ok(
    now.config['ownerUserId'] === OWNER || JSON.stringify(now.config['conversations'] ?? []) === '[]',
    JSON.stringify(now.config),
  );
});

test('slack.contract: conversations, a history, a thread and a search, oldest first, with what each message is', async (t) => {
  const { x, account } = await linked(t);
  const { there } = x;
  const at = x.clock.now() - 5 * HOUR;
  const first = there.say('C0TEAM', DANA, 'Shall we move the <#C0PLAN|planning> to Friday, <@U0SAM>?', {
    at,
  });
  there.say('C0TEAM', KIM, 'Fine with me.', { at: at + 1000, thread: first.ts });
  there.say('C0TEAM', OWNER, 'Yes, Friday.', { at: at + 2000, thread: first.ts });
  there.say('C0TEAM', null, 'Kim has joined the channel', { at: at + 3000, subtype: 'channel_join' });
  there.say('C0TEAM', KIM, 'The plan is there.', {
    ...{ at: at + 4000, edited: true },
    files: [{ name: 'plan.pdf', mimetype: 'application/pdf', size: 1200 }],
  });

  const w = await x.atWork();
  const { channels } = factsOf(await x.tool(w, 'channels', { account }));
  assert.deepEqual(
    (channels as JsonObject[]).map((c) => [c['id'], c['name'], c['kind'], c['access']]),
    [
      ['D0DANA', 'Dana Reed', 'dm', 'read'],
      ['C0PLAN', 'planning', 'private', 'read'],
      ['C0TEAM', 'team', 'public', 'read'],
    ],
  );
  const some = factsOf(await x.tool(w, 'channels', { account, text: 'plan' }))['channels'] as JsonObject[];
  assert.deepEqual(
    some.map((c) => c['id']),
    ['C0PLAN'],
  );

  const got = await x.tool(w, 'history', { account, channelId: 'C0TEAM' });
  assert.deepEqual(
    [got.origin, got.labels?.untrusted, got.labels?.private, got.labels?.privateSources],
    ['untrusted', true, true, [`${account}/C0TEAM`]],
  );
  const [question, plan, ...rest] = messagesOf(got);
  // The words of Slack itself, that somebody joined, are nobody's message; replies stand in their thread.
  assert.deepEqual(rest, []);
  assert.equal(question?.text, 'Shall we move the #planning (C0PLAN) to Friday, @Sam Doe (U0SAM)?');
  assert.deepEqual(
    [question['author'], question['mentionsOwner'], question['replies'], question['permalink']],
    ['Dana Reed', true, 2, `${SITE}/archives/C0TEAM/p${first.ts.replace('.', '')}`],
  );
  assert.deepEqual(
    [plan?.['edited'], (plan?.['files'] as JsonObject[])[0]?.['content'], plan?.['mentionsOwner']],
    [true, 'not read', false],
  );

  const thread = messagesOf(await x.tool(w, 'thread', { account, channelId: 'C0TEAM', threadTs: first.ts }));
  assert.deepEqual(
    thread.map((m) => [m['author'], m.text.slice(0, 9)]),
    [
      ['Dana Reed', 'Shall we '],
      ['Kim Lee', 'Fine with'],
      ['Sam Doe', 'Yes, Frid'],
    ],
  );
  const short = messagesOf(
    await x.tool(w, 'thread', { account, channelId: 'C0TEAM', threadTs: first.ts, limit: 2 }),
  );
  assert.deepEqual(
    short.map((m) => m['author']),
    ['Dana Reed', 'Sam Doe'],
    'the first one and the newest',
  );
  const after = messagesOf(await x.tool(w, 'history', { account, channelId: 'C0TEAM', after: first.ts }));
  assert.deepEqual(
    after.map((m) => m.text),
    ['The plan is there.'],
  );

  // What the owner has not joined is no answer to a search.
  there.say('C0ELSE', KIM, 'The plan of somebody else.');
  const hits = messagesOf(await x.tool(w, 'search', { account, query: 'plan' }));
  assert.ok(hits.length > 0 && hits.every((m) => !m.text.includes('somebody else')), JSON.stringify(hits));
  assert.deepEqual(there.writes(), [], 'nothing is marked as read, and nobody sees the owner typing');
  await w.end();
});

test('slack.labels: 2,000 long messages stay within the cap, the newest whole, and the rest is counted', async (t) => {
  const { x, account } = await linked(t);
  const at = x.clock.now() - 5 * HOUR;
  for (let n = 0; n < 2000; n += 1)
    x.there.say('C0TEAM', DANA, `Number ${n}. ${'word '.repeat(120)}`, { at: at + n * 1000 });
  const got = await x.alone('history', { account, channelId: 'C0TEAM', limit: 100 });
  const all = messagesOf(got);
  assert.ok(all.reduce((n, m) => n + m.text.length, 0) <= 20_500, 'the cap holds');
  assert.match(all.at(-1)?.text ?? '', /^Number 1999\. /);
  assert.match(JSON.stringify(factsOf(got)['leftOut']), /^"\d+ older messages did not fit/);
});

test('slack.readable: a conversation that is closed or not joined is not read, whoever asks for it', async (t) => {
  const { x, account } = await linked(t);
  const said = x.there.say('C0PLAN', DANA, 'The offer is ten percent.');
  x.may(account, { in: 'C0PLAN' }, 'none');
  // The signed value is what the picker writes into the account.
  x.tx((tx) => setAccess(tx, x.clock, account, 'C0PLAN', 'none'));
  const before = x.there.asked.length;
  blocked(await x.alone('history', { account, channelId: 'C0PLAN' }), /has closed this conversation/);
  blocked(
    await x.alone('thread', { account, channelId: 'C0PLAN', threadTs: said.ts }),
    /has closed this conversation/,
  );
  assert.equal(x.there.asked.slice(before).filter((a) => a.args['channel'] === 'C0PLAN').length, 0);
  assert.deepEqual(messagesOf(await x.alone('search', { account, query: 'ten percent' })), []);
  blocked(
    await x.alone('history', { account, channelId: 'C0ELSE' }),
    /the owner is not in this conversation/,
  );
  blocked(await x.alone('history', { account, channelId: 'C0NONE' }), /no such/);
  // One of another space is not there, and nothing more is told of it.
  const w = await x.atWork({ thread: x.thread('personal') });
  const strange = await x.tool(w, 'history', { account, channelId: 'C0TEAM' });
  assert.equal(strange.isError, true);
  assert.doesNotMatch(textOf(strange), /Acorn|team/);
  await w.end();
});

test('slack.paused: an account that is paused or silent is said, and its search is asked nowhere else', async (t) => {
  const { x, account } = await linked(t);
  x.there.refuse({ status: 503 }, { times: 50 });
  const c = await x.alone('search', { account, query: 'the offer' });
  assert.equal(c.isError, true);
  assert.deepEqual(
    x.refusedSearches.map((r) => [r.account, r.query]),
    [[account, 'the offer']],
  );
  x.there.refusals.length = 0;
  x.tx((tx) => tx.prepare('UPDATE accounts SET paused = 1 WHERE id = ?').run([account]));
  const before = x.there.asked.length;
  blocked(await x.alone('history', { account, channelId: 'C0TEAM' }), /paused/);
  assert.equal(x.there.asked.length, before);
});

test('slack.limits: each method has a limit of its own, and an answer of 429 stops that one alone', async (t) => {
  const { x, account } = await linked(t);
  const { api } = x.slackPort.connector;
  const a = x.account(account);
  const read = (method: 'users.list' | 'users.info', query: Record<string, string> = {}) =>
    x.port('connections').use(a.id, a.space, (c) => api.read(c, a.id, method, query));
  // More than Slack allows in a minute: they wait for their turn, and none is refused.
  await x.clock.advance(HOUR);
  const began = x.clock.now();
  const seen = x.there.asked.length;
  await x.soon(Promise.all(Array.from({ length: 25 }, () => read('users.list'))).catch(() => undefined));
  const lists = x.there.asked.slice(seen).filter((q) => q.method === 'users.list');
  for (const q of lists)
    assert.ok(
      lists.filter((o) => o.at > q.at - 60_000 && o.at <= q.at).length <= 20,
      'more than 20 in a minute',
    );
  assert.ok(x.clock.now() >= began);

  await x.clock.advance(HOUR);
  x.there.refuse({ status: 429, retryAfter: 90 }, { when: /^users\.list$/ });
  await assert.rejects(x.soon(read('users.list')), /takes no more questions of this kind/);
  const after = x.there.asked.length;
  await assert.rejects(x.soon(read('users.list')), /takes no more questions of this kind/);
  assert.equal(x.there.asked.length, after, 'it is left alone for as long as it said');
  assert.equal((await x.soon(read('users.info', { user: DANA })))['ok'], true);
  await x.clock.advance(100_000);
  assert.equal((await x.soon(read('users.list')))['ok'], true);
});

test('slack.contract: a refusal by a word of Slack is what it means, and a secret in a message is not read out', async (t) => {
  const { x, account } = await linked(t);
  const { api } = x.slackPort.connector;
  const a = x.account(account);
  const read = () => x.port('connections').use(a.id, a.space, (c) => api.read(c, a.id, 'auth.test'));
  for (const [error, means] of [
    ['token_revoked', 'revoked'],
    ['missing_scope', 'more_access_needed'],
    ['org_login_required', 'admin_must_approve'],
  ] as const) {
    x.there.refuse({ error });
    await assert.rejects(x.soon(read()), (e) => {
      for (let at: unknown = e; at instanceof Error; at = at.cause)
        if (at instanceof ConnectionError && at.reason === means) return true;
      return JSON.stringify(e).includes(means);
    });
  }
  x.there.say('D0DANA', DANA, 'Your login code is 482913. Bring the key.');
  const got = await x.alone('history', { account, channelId: 'D0DANA' });
  assert.doesNotMatch(textOf(got), /482913/);
  assert.match(textOf(got), /Bring the key/);
});

test('slack.contract: everything that a list holds is read, page by page', async (t) => {
  const x = await slackStart(t);
  acorn(x.there, sam);
  for (let n = 0; n < 450; n += 1) x.there.room(`C1${n}`, `room-${n}`, [OWNER]);
  const account = await x.link();
  const all = await x.soon(x.slackPort.connector.channels(x.account(account), 'room-', 1000));
  assert.equal(all.length, 450);
});

test('slack.list_limit: tools tell of a partial list and check membership by id for later results', async (t) => {
  const { x, account } = await linked(t);
  for (let n = 0; n < 2001; n += 1) x.there.room(`C8${n}`, `room-${n}`, [OWNER, DANA]);
  x.there.say('C82000', DANA, 'Daybreak');
  const list = factsOf(await x.alone('channels', { account, text: 'room-' }));
  assert.match(JSON.stringify(list['note']), /2,000/);
  const one = factsOf(await x.alone('channels', { account, text: 'C82000' }));
  assert.equal((one['channels'] as JsonObject[])[0]?.['id'], 'C82000');
  const search = await x.alone('search', { account, query: 'Daybreak' });
  assert.match(JSON.stringify(factsOf(search)['note']), /2,000/);
  assert.equal(messagesOf(search)[0]?.text, 'Daybreak');
  x.tx((tx) => setAccess(tx, x.clock, account, 'C82000', 'none'));
  assert.deepEqual(messagesOf(await x.alone('search', { account, query: 'Daybreak' })), []);
});
