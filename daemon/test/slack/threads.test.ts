import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { tsAt } from '../../src/connectors/slack/types.ts';
import type { Post } from '../support/fake-slack/index.ts';
import { DANA, KIM, OWNER } from '../support/fake-slack/index.ts';
import { slackDaemon } from '../support/slack-daemon.ts';
import { type SlackTest, factsOf, messagesOf, slackStart } from '../support/slack-start.ts';

// Of a long thread whoever reads it has the first message and the newest replies, and hears what lies between them.

const [MINUTE, HOUR, DAY] = [60_000, 60 * 60_000, 24 * 60 * 60_000];
const TOKENS = 1500;
function words(value: unknown): string {
  assert.ok(typeof value === 'string');
  return value;
}

const linked = async (t: TestContext): Promise<{ x: SlackTest; account: string }> => {
  const x = await slackStart(t);
  return { x, account: await x.link() };
};
/** 900 replies within an hour of last week, and 600 within the last ten minutes. */
function longThread(there: SlackTest['there'], now: number): { root: Post; replies: Post[] } {
  const root = there.say('C0TEAM', DANA, 'Where shall we meet?', { at: now - 8 * DAY });
  const at = (n: number): number =>
    n < 900 ? now - 7 * DAY + n * 4000 : now - 10 * MINUTE + (n - 900) * 1000;
  const replies = Array.from({ length: 1500 }, (_, n) =>
    there.say('C0TEAM', KIM, `Reply ${n}.`, { thread: root.ts, at: at(n) }),
  );
  return { root, replies };
}
const repliesAsked = (x: SlackTest): number =>
  x.there.asked.filter((a) => a.method === 'conversations.replies').length;

test('slack.long_thread: of 1,500 replies the bot has the first message and the newest ones, and hears how many lie between', async (t) => {
  const { x, account } = await linked(t);
  const { root } = longThread(x.there, x.clock.now());
  const before = repliesAsked(x);
  const got = await x.alone('thread', { account, channelId: 'C0TEAM', threadTs: root.ts });
  const [first, ...rest] = messagesOf(got).map((m) => m.text);
  assert.equal(first, 'Where shall we meet?');
  assert.deepEqual(
    rest,
    Array.from({ length: 49 }, (_, n) => `Reply ${1451 + n}.`),
  );
  const { leftOut } = factsOf(got);
  assert.match(words(leftOut), /^1451 replies after the first message are left out/);
  assert.doesNotMatch(words(leftOut), /with before/, 'the thread has no such argument');
  assert.ok(repliesAsked(x) - before <= 20, `${repliesAsked(x) - before} questions for one thread`);
});

test('slack.long_thread: what is read of a thread of 250 is whole, and only the limit leaves something out', async (t) => {
  const { x, account } = await linked(t);
  const now = x.clock.now();
  const root = x.there.say('C0TEAM', DANA, 'Where shall we meet?', { at: now - 2 * HOUR });
  for (let n = 0; n < 250; n += 1)
    x.there.say('C0TEAM', KIM, `Reply ${n}.`, { thread: root.ts, at: now - HOUR + n * 1000 });
  const ask = (more: { limit?: number }) =>
    x.alone('thread', { account, channelId: 'C0TEAM', threadTs: root.ts, ...more });
  const got = await ask({ limit: 100 });
  assert.equal(messagesOf(got).at(-1)?.text, 'Reply 249.');
  assert.match(words(factsOf(got)['leftOut']), /^151 replies after the first message are left out/);
  const { posts } = x.there.rooms.get('C0TEAM') ?? assert.fail();
  posts.splice(20);
  const short = await ask({});
  assert.equal(messagesOf(short).length, 20);
  assert.equal(factsOf(short)['leftOut'], undefined, 'nothing is missing, so nothing is said');
});

test('slack.long_thread: where the texts are too long for one answer, the first message stays', async (t) => {
  const { x, account } = await linked(t);
  const now = x.clock.now();
  const long = 'word '.repeat(300);
  const root = x.there.say('C0TEAM', DANA, `The question. ${long.repeat(6)}`, { at: now - 2 * HOUR });
  for (let n = 0; n < 60; n += 1)
    x.there.say('C0TEAM', KIM, `Reply ${n}. ${long}`, { thread: root.ts, at: now - HOUR + n * 1000 });
  const got = await x.alone('thread', { account, channelId: 'C0TEAM', threadTs: root.ts, limit: 100 });
  const all = messagesOf(got).map((m) => m.text);
  assert.match(all[0] ?? '', /^The question\. /);
  assert.match(all.at(-1) ?? '', /^Reply 59\. /);
  assert.ok(all.join('').length <= 20_500, 'the cap holds');
  const between = 61 - all.length;
  assert.ok(between > 0);
  assert.ok(
    words(factsOf(got)['leftOut']).startsWith(`${between} replies after the first message are left out`),
    words(factsOf(got)['leftOut']),
  );
  // A search has no such argument either.
  const hits = await x.alone('search', { account, query: 'word', limit: 50 });
  assert.match(words(factsOf(hits)['leftOut']), /^\d+ older messages did not fit/);
  assert.doesNotMatch(words(factsOf(hits)['leftOut']), /with before/);
});

test('slack.long_thread: a draft of an answer has the first message, the one it answers and the newest, with a mark for each hole', async (t) => {
  const { x, account } = await linked(t);
  const { root, replies } = longThread(x.there, x.clock.now());
  const { threads } = x.slackPort;
  const ref = (ts: string) => ({
    ...{ channel: 'slack', account, conversation: 'C0TEAM', threadTs: root.ts, ts },
  });
  const e = await x.soon(threads.excerpt(ref(replies.at(-1)?.ts ?? ''), TOKENS));
  assert.match(
    e.text,
    /^\[[^\n]*, Dana Reed\]\nWhere shall we meet\?\n\n\[\d+ messages are left out here\]\n\n\[/,
  );
  assert.match(e.text, /Reply 1498\.\n\n\[[^\n]*, Kim Lee\]\nReply 1499\.$/);
  const shown = [...e.text.matchAll(/^Reply (\d+)\.$/gm)].map(([, n]) => Number(n));
  assert.deepEqual(
    shown,
    shown.map((_, n) => 1500 - shown.length + n),
    'the newest, without a hole',
  );
  assert.ok(e.text.includes(`[${1500 - shown.length} messages are left out here]`));
  assert.ok(e.text.length <= TOKENS * 3 + 200, `${e.text.length}`);
  assert.equal(e.newest.id, replies.at(-1)?.ts, 'the newest is the newest that stands in Slack');
  // An answer goes into the same thread, whichever message was named.
  assert.deepEqual(e.answer, {
    ref: ref(replies.at(-1)?.ts ?? ''),
    people: [{ handle: 'C0TEAM', kind: 'to' }],
  });
  assert.equal(e.unanswered.length, 1501, 'the question check reads past the gap in the excerpt');

  // One in the middle, which neither the first page nor the newest have.
  const named = replies[700];
  const before = repliesAsked(x);
  const answer = await x.soon(threads.excerpt(ref(named?.ts ?? ''), TOKENS));
  assert.equal(answer.unanswered.length, 1501);
  assert.ok(repliesAsked(x) - before <= 2, 'the first and newest pages suffice for an unchanged thread');
  assert.match(
    answer.text,
    /meet\?\n\n\[[^\n]*left out here\]\n\n\[[^\n]*\]\nReply 700\.\n\n\[[^\n]*left out here\]\n\n/,
  );
  assert.match(answer.text, /Reply 1499\.$/);
  const other = x.there.say('C0TEAM', DANA, 'Something else', { at: x.clock.now() - DAY });
  await assert.rejects(x.soon(threads.excerpt(ref(other.ts), TOKENS)), /no such message/);
  const mine = x.there.say('C0TEAM', OWNER, 'Here is my answer.', { thread: root.ts, at: x.clock.now() });
  const fresh = await x.soon(threads.excerpt(ref(mine.ts), TOKENS));
  assert.equal(fresh.newest.id, mine.ts);
  assert.deepEqual(fresh.unanswered, []);
});

test('slack.long_thread: without its first message, which was deleted, a draft still has what it answers and the newest', async (t) => {
  const { x, account } = await linked(t);
  const { root, replies } = longThread(x.there, x.clock.now());
  Object.assign(root, { user: null, text: 'This message was deleted.', subtype: 'tombstone' });
  const read = async (ts = '') => {
    const ref = { channel: 'slack', account, conversation: 'C0TEAM', threadTs: root.ts, ts };
    return (await x.soon(x.slackPort.threads.excerpt(ref, 20 * TOKENS))).text;
  };
  assert.match(
    await read(replies.at(-1)?.ts),
    /^\[\d+ messages are left out here\]\n\n\[[^]*\nReply 1499\.$/,
  );
  assert.match(
    await read(replies[700]?.ts),
    /^\[messages are left out here\]\n\n\[[^\n]*\]\nReply 700\.\n\n\[messages are left out here\]\n\n[^]*\nReply 1499\.$/,
  );
});

test('slack.long_thread: a first message that is long gives way to the newest replies, but only as far as it must', async (t) => {
  const { x, account } = await linked(t);
  const now = x.clock.now();
  const root = x.there.say('C0TEAM', DANA, `The question. ${'word '.repeat(2000)}`, { at: now - HOUR });
  const excerpt = (ts: string) =>
    x.soon(
      x.slackPort.threads.excerpt(
        { ...{ channel: 'slack', account, conversation: 'C0TEAM', threadTs: root.ts, ts } },
        TOKENS,
      ),
    );
  const one = x.there.say('C0TEAM', KIM, 'At noon?', { thread: root.ts, at: now - MINUTE });
  const short = await excerpt(one.ts);
  assert.match(short.text, /The question\. [\s\S]*At noon\?$/);
  assert.ok(short.text.length > TOKENS * 2.5, `the room is used: ${short.text.length}`);
  for (let n = 0; n < 30; n += 1)
    x.there.say('C0TEAM', OWNER, `Reply ${n}. ${'word '.repeat(40)}`, {
      ...{ thread: root.ts, at: now - MINUTE + 1000 * (n + 1) },
    });
  const full = await excerpt(one.ts);
  assert.match(full.text, /The question\. [\s\S]*At noon\?[\s\S]*left out here[\s\S]*Reply 29\. [\s\S]*$/);
  assert.ok(full.text.length <= TOKENS * 3 + 400, `${full.text.length}`);
});

test('slack.long_thread: the whole daemon drafts an answer to a long thread from how it began and how it stands', async (t) => {
  const x = await slackDaemon(t);
  const { d, there } = x;
  const now = d.host.clock.now();
  const root = there.say('C0TEAM', DANA, 'Where is the key kept?', { at: now - 2 * DAY });
  for (let n = 0; n < 1200; n += 1)
    there.say('C0TEAM', KIM, `Guess ${n}.`, { thread: root.ts, at: now - DAY + n * 1000 });
  const last = there.say('C0TEAM', DANA, 'So nobody knows?', { thread: root.ts, at: now - MINUTE });
  const s = await x.draft('C0TEAM', { ts: last.ts, threadTs: root.ts });
  assert.equal(s.text, 'The key is at the front desk.');
  const written = d.script.seen.map((seen) => JSON.stringify(seen)).filter((text) => text.includes('BRIEF '));
  assert.ok(
    written.some((text) =>
      /Where is the key kept\?[\s\S]*messages are left out here[\s\S]*So nobody knows\?/.test(text),
    ),
    'the writer had both ends of the thread',
  );
});

test('slack.waiting_pages: older messages and replies beyond ten threads still count', async (t) => {
  const { x, account } = await linked(t);
  const now = x.clock.now();
  x.there.say('D0DANA', DANA, 'A question on the previous page.', { at: now - 2 * HOUR });
  for (let n = 0; n < 102; n += 1) x.there.say('D0DANA', DANA, 'Message ' + n, { at: now - HOUR + n * 1000 });
  for (let n = 0; n < 12; n += 1) {
    const at = now - MINUTE + n * 2000;
    const root = x.there.say('D0DANA', DANA, 'Thread ' + n, { at });
    x.there.say('D0DANA', DANA, n === 0 ? 'Are you a bot?' : 'A reply.', { at: at + 1000, thread: root.ts });
  }
  const of = { id: account, kind: 'slack', label: 'Slack' };
  const waiting = async () =>
    (await x.soon(Promise.resolve(x.slackPort.threads.waiting?.(of, ['D0DANA'])))) ?? [];
  const all = await waiting();
  assert.equal(all.length, 127);
  assert.equal(all[0]?.text, 'A question on the previous page.');
  assert.equal(all.filter((m) => m.text === 'Are you a bot?').length, 1);
  x.there.say('D0DANA', OWNER, 'It is me.', { at: now });
  assert.deepEqual(await waiting(), []);
});

test('slack.waiting_window: twenty thousand messages take only a few requests', async (t) => {
  const { x, account } = await linked(t);
  const now = x.clock.now();
  const posts = x.there.rooms.get('D0DANA')?.posts ?? assert.fail();
  for (let n = 0; n < 19799; n += 1)
    posts.push({ ts: tsAt(now - 120 * DAY + n * 1000), user: DANA, text: 'Old.' });
  posts.push({ ts: tsAt(now - 60 * DAY), user: DANA, text: 'Are you a bot?' });
  for (let n = 0; n < 200; n += 1)
    posts.push({ ts: tsAt(now - HOUR + n * 1000), user: DANA, text: 'Recent.' });
  const of = { id: account, kind: 'slack', label: 'Slack' };
  const waiting = async () =>
    (await x.soon(Promise.resolve(x.slackPort.threads.waiting?.(of, ['D0DANA'])))) ?? [];
  const before = x.there.asked.length;
  const all = await waiting();
  assert.equal(all.length, 201);
  assert.equal(all[0]?.text, 'Are you a bot?');
  const asked = x.there.asked.slice(before);
  assert.ok(asked.length <= 6);
  assert.ok(asked.some((r) => r.method === 'conversations.history' && r.args['oldest'] !== undefined));
  const again = x.there.asked.length;
  assert.deepEqual(await waiting(), all);
  assert.equal(x.there.asked.length - again, 1);
});

test('slack.waiting_limit: in a busy room the newest reply survives the cutoff', async (t) => {
  const { x, account } = await linked(t);
  const now = x.clock.now();
  for (let n = 0; n < 80; n += 1) {
    const at = now - HOUR + n * 2000;
    const root = x.there.say('D0DANA', DANA, 'A note.', { at });
    x.there.say('D0DANA', DANA, n === 79 ? 'Are you a bot?' : 'Thanks.', { at: at + 1000, thread: root.ts });
  }
  const of = { id: account, kind: 'slack', label: 'Slack' };
  const before = x.there.asked.length;
  const found = await x.soon(Promise.resolve(x.slackPort.threads.waiting?.(of, ['D0DANA'])));
  assert.equal(found?.at(-1)?.text, 'Are you a bot?');
  assert.ok(x.there.asked.length - before <= 32);
});

test('slack.one_reading: all that a draft asks of its thread costs one reading, and whatever comes after is seen', async (t) => {
  const { x, account } = await linked(t);
  const { threads } = x.slackPort;
  const now = x.clock.now();
  const root = x.there.say('D0DANA', DANA, 'Where is the key?', { at: now - HOUR });
  const last = x.there.say('D0DANA', DANA, 'Are you a bot?', { thread: root.ts, at: now - MINUTE });
  const ref = { channel: 'slack', account, conversation: 'D0DANA', threadTs: root.ts, ts: last.ts };
  const of = { id: account, kind: 'slack', label: 'Slack' };
  const waiting = async (): Promise<string[]> =>
    ((await x.soon(Promise.resolve(threads.waiting?.(of, ['D0DANA'], ref)))) ?? []).map((w) => w.text);
  const opened = (): number => x.there.asked.filter((a) => a.method === 'conversations.info').length;
  const [before, openedBefore] = [repliesAsked(x), opened()];
  await x.soon(threads.excerpt(ref, TOKENS));
  await x.soon(threads.ownLast(of, ['D0DANA'], ref));
  assert.deepEqual(await waiting(), ['Where is the key?', 'Are you a bot?']);
  assert.deepEqual([repliesAsked(x) - before, opened() - openedBefore], [1, 1]);
  x.there.say('D0DANA', DANA, 'Hello?', { thread: root.ts });
  assert.deepEqual(await waiting(), ['Where is the key?', 'Are you a bot?', 'Hello?']);
  assert.equal(repliesAsked(x) - before, 2);
  x.there.say('D0DANA', OWNER, 'It is me.', { thread: root.ts });
  assert.deepEqual(await waiting(), []);
});
