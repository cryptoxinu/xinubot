import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { SlackTarget } from '@xinu/proto';
import { setAccess } from '../../src/connectors/slack/access.ts';
import { accountRow } from '../../src/outbound/effect.ts';
import { factsOf } from '../../src/outbound/facts.ts';
import type { Draft } from '../../src/voices/types.ts';
import type { AtWork } from '../support/engine-start.ts';
import { ANN, DANA, KIM, LEE, OWNER, PAT } from '../support/fake-slack/index.ts';
import { type SlackTest, slackStart } from '../support/slack-start.ts';

const HOUR = 60 * 60_000;

interface At {
  x: SlackTest;
  account: string;
  /** What a draft for this conversation is bound to. */
  written: (id: string, threadTs?: string) => Promise<SlackTarget>;
  /** What it is bound to now, as whoever sends it asks. */
  live: (target: SlackTarget) => Promise<SlackTarget>;
  /** A yes of the owner for each post in this conversation, also after a text from outside. */
  allow: (id: string) => string;
  /** What the policy makes of a post, with the facts that the real way out hands it. */
  asks: (w: AtWork, target: SlackTarget, text: string) => Promise<{ answer: string; rules: string }>;
}
async function at(t: TestContext): Promise<At> {
  const x = await slackStart(t);
  const account = await x.link();
  const { targets, sender } = x.slackPort;
  const voice = { id: account, kind: 'slack', label: 'Acorn' };
  return {
    ...{ x, account },
    async written(id, threadTs) {
      const thread = threadTs && { channel: 'slack', account, conversation: id, threadTs, ts: threadTs };
      const target = targets.build(voice, [{ handle: id }] as never, undefined, thread || undefined);
      return (await x.soon(target)) as unknown as SlackTarget;
    },
    live: async (target) => (await x.soon(sender.liveTarget(target))) as unknown as SlackTarget,
    allow: (conversation) =>
      x.grant({
        ...{ tool: 'draft_message', operation: 'send', coversTainted: true },
        subject: { kind: 'conversation', account, conversation },
      }),
    async asks(w, target, text) {
      const payload = new TextEncoder().encode(text);
      const draft = { context: { untouched: false }, lint: { rough: false } } as unknown as Draft;
      const sending = x.tx((tx) => accountRow(tx, account));
      const facts = await factsOf(draft, sending, target, payload);
      assert.equal(facts.sendSignIn, sending.signIn);
      const judged = await x.judge(w.ctx, { ...facts, payload });
      return { answer: judged.answer, rules: JSON.stringify(judged) };
    },
  };
}
/** A conversation of the owner and so many others, whom Slack knows. */
function crowd(x: SlackTest, id: string, size: number): string[] {
  const others = Array.from({ length: size - 1 }, (_, n) => `U0P${n}`);
  x.there.add(...others.map((o, n) => ({ id: o, name: `Person ${n}` })));
  x.there.room(id, id.toLowerCase(), [OWNER, ...others]);
  return others;
}

test('slack.audience: a draft is bound to the name, the people and the state of its conversation', async (t) => {
  const { x, written, live } = await at(t);
  const { rooms } = x.there;
  const room = rooms.get('C0TEAM') ?? assert.fail('the team has a room');
  const target = await written('C0TEAM');
  // A draft, its yes and its post come within a minute, and Slack answers only so many questions about people in one.
  const people = (): number => x.there.asked.filter((q) => q.method === 'users.info').length;
  const members = (): number => x.there.asked.filter((q) => q.method === 'conversations.members').length;
  const [asked, listed] = [people(), members()];
  assert.equal((await live(target)).audienceDigest, target.audienceDigest);
  assert.deepEqual([people() - asked, members() - listed], [0, 1], 'who is there is asked each time');
  const was = { ...room, members: [...room.members] };
  const changes: [string, () => void][] = [
    ['a new name', () => (room.name = 'crew')],
    ['somebody new', () => room.members.push(ANN)],
    ['somebody gone', () => room.members.pop()],
    ['a guest', () => room.members.push(PAT)],
    ['somebody of another company', () => room.members.push(LEE)],
  ];
  const seen = new Set([target.audienceDigest]);
  for (const [what, change] of changes) {
    change();
    const now = await live(target);
    assert.ok(!seen.has(now.audienceDigest), what);
    seen.add(now.audienceDigest);
    Object.assign(room, { ...was, members: [...was.members] });
  }
  assert.equal((await live(target)).audienceDigest, target.audienceDigest, 'as it was, it is the same again');

  // Whoever cannot be named in full makes it unknown, and what is unknown is not sent to.
  x.there.refuse({ error: 'internal_error' }, { times: 9, when: /conversations\.members/ });
  await assert.rejects(live(target));
});

test('slack.audience: with somebody new among 20 people what was allowed there waits, among 21 only a stranger is news', async (t) => {
  const { x, written, allow } = await at(t);
  crowd(x, 'C0SMALL', 20);
  crowd(x, 'C0LARGE', 21);
  crowd(x, 'C0GUEST', 30);
  crowd(x, 'C0OTHER', 30);
  const stateAfter = async (id: string, change: (members: string[]) => void): Promise<string> => {
    await written(id);
    const grant = allow(id);
    change(x.there.rooms.get(id)?.members ?? []);
    await written(id);
    return x.grantRow(grant).state;
  };
  assert.equal(await stateAfter('C0SMALL', () => undefined), 'in_force', 'nobody has come or gone');
  // One leaves and another comes, so there are 20 still.
  assert.equal(await stateAfter('C0SMALL', (m) => m.splice(-1, 1, KIM)), 'suspended');
  assert.equal(await stateAfter('C0LARGE', (m) => m.splice(-1, 1, KIM)), 'in_force');
  assert.equal(await stateAfter('C0GUEST', (m) => m.push(PAT)), 'suspended');
  assert.equal(await stateAfter('C0OTHER', (m) => m.push(LEE)), 'suspended');
});

test('slack.asks: a yes for one conversation is for that one, and for no call to everybody in it', async (t) => {
  const { x, account, written, allow, asks } = await at(t);
  const w = await x.atWork();
  x.known(account, 'C0TEAM', 'C0PLAN');
  const [team, plan] = [await written('C0TEAM'), await written('C0PLAN')];
  allow('C0TEAM');
  // The first post there takes a signature of its own, whatever else was allowed.
  const first = await asks(w, team, 'It is done.');
  assert.equal(first.answer, 'ask');
  assert.match(first.rules, /more_authority/);

  for (const id of ['C0TEAM', 'C0PLAN']) x.tx((tx) => setAccess(tx, x.clock, account, id, 'write'));
  assert.equal((await asks(w, team, 'It is done.')).answer, 'allow');
  assert.equal((await asks(w, plan, 'It is done.')).answer, 'ask');
  // slack.broadcast: such a post has no subject that a permission could name.
  for (const text of ['@channel it is done', 'It is done, @here', '@everyone: done'])
    assert.equal((await asks(w, team, text)).answer, 'ask', text);
  assert.equal((await asks(w, team, 'Write to me@channel.example')).answer, 'allow');
});

test('slack.reply_grant: an answer goes where it was asked, and after another conversation was read the owner is asked', async (t) => {
  const { x, account, written, allow, asks } = await at(t);
  const [asked, other] = [
    x.there.say('C0TEAM', DANA, 'Which room is it?'),
    x.there.say('C0PLAN', DANA, 'Nobody else may know of the merger.'),
  ];
  x.known(account, 'C0TEAM');
  x.tx((tx) => setAccess(tx, x.clock, account, 'C0TEAM', 'write'));
  const target = await written('C0TEAM', asked.ts);
  allow('C0TEAM');
  const w = await x.atWork();
  const read = async (channelId: string, threadTs: string): Promise<void> => {
    const got = await x.tool(w, 'thread', { account, channelId, threadTs });
    assert.notEqual(got.isError, true, JSON.stringify(got.content));
  };
  await read('C0TEAM', asked.ts);
  assert.equal((await asks(w, target, 'The small one.')).answer, 'allow');
  await read('C0PLAN', other.ts);
  assert.equal((await asks(w, target, 'The small one.')).answer, 'ask');
});

test('slack.sampler: only what the owner wrote themselves within the time, where bots may read, by an audience that they confirmed', async (t) => {
  const { x, account } = await at(t);
  const { there } = x;
  const now = x.clock.now();
  const [day, year] = [24 * HOUR, 365 * 24 * HOUR];
  there.say('C0TEAM', OWNER, 'Looks good to me, <@U0DANA>.', { at: now - 3 * day });
  there.say('C0TEAM', DANA, 'Somebody else wrote this.', { at: now - 2 * day });
  there.say('C0TEAM', OWNER, 'Older than a year.', { at: now - year - day });
  there.say('C0PLAN', OWNER, 'In a conversation that is closed to bots.', { at: now - day });
  there.say('D0DANA', OWNER, 'To somebody of whom the owner has said nothing.', { at: now - day });
  x.tx((tx) => setAccess(tx, x.clock, account, 'C0PLAN', 'none'));
  for (const [handle, isConfirmed] of [
    ['C0TEAM', 1],
    ['C0PLAN', 1],
    [DANA, 0],
  ] as const)
    x.tx((tx) =>
      tx
        .prepare(
          `INSERT INTO entities (id, space, kind, name, handles, audience, audience_confirmed, origin, labels, created_at)
           VALUES (?, 'work', 'person', ?, ?, 'colleagues', ?, 'owner', '{}', ?)`,
        )
        .run([x.newId('ent'), handle, JSON.stringify([handle]), isConfirmed, now]),
    );
  const [writes, tables] = [
    there.writes().length,
    x.read((r) => JSON.stringify(r.prepare('SELECT * FROM proposals ORDER BY rowid').all())),
  ];
  const samples = x.slackPort.samples;
  const got = await x.soon(
    samples({ id: account, kind: 'slack', label: 'Acorn' }, { since: now - year, limit: 500 }),
  );
  assert.deepEqual(
    got.map((b) => [b.space, b.channel, b.audience, b.items.map((i) => i.text)]),
    [['work', 'slack', 'colleagues', ['Looks good to me, @Dana Reed.']]],
  );
  // Reading them asks no model and changes nothing, here or at Slack.
  assert.equal(there.writes().length, writes);
  assert.equal(
    x.read((r) => JSON.stringify(r.prepare('SELECT * FROM proposals ORDER BY rowid').all())),
    tables,
  );
  assert.deepEqual(x.service.done, []);
});

test('slack.directory: three audience checks in a large workspace read membership each time', async (t) => {
  const { x, written, live } = await at(t);
  for (let n = 0; n < 5000; n += 1) x.there.add({ id: `U7${n}`, name: `Person ${n}` });
  crowd(x, 'C0MANY', 120);
  const target = await written('C0MANY');
  assert.equal((await live(target)).audienceDigest, target.audienceDigest);
  x.there.rooms.get('C0MANY')?.members.push(PAT);
  assert.notEqual((await live(target)).audienceDigest, target.audienceDigest);
  const calls = (method: string) => x.there.asked.filter((q) => q.method === method).length;
  assert.equal(calls('conversations.members'), 3);
  assert.ok(calls('users.list') <= 7);
  assert.ok(calls('users.info') <= 1);
});

test('slack.thread_target: neither a reply as the root nor a message from another thread is a target', async (t) => {
  const { x, account, written } = await at(t);
  const root = x.there.say('C0TEAM', DANA, 'Question');
  const other = x.there.say('C0TEAM', KIM, 'Another question');
  const answer = x.there.say('C0TEAM', KIM, 'Answer', { thread: root.ts });
  await assert.rejects(written('C0TEAM', answer.ts), /thread/);
  const voice = { id: account, kind: 'slack', label: 'Acorn' };
  const ref = { channel: 'slack', account, conversation: 'C0TEAM', threadTs: other.ts, ts: answer.ts };
  await assert.rejects(
    x.soon(x.slackPort.targets.build(voice, [{ handle: 'C0TEAM' }] as never, undefined, ref)),
    /thread/,
  );
  await assert.rejects(x.soon(x.slackPort.threads.excerpt({ ...ref, threadTs: answer.ts }, 200)), /thread/);
});

test('slack.thread_target: a thread whose first message was deleted is answered through a reply that stands in it', async (t) => {
  const { x, account, written } = await at(t);
  const root = x.there.say('C0TEAM', DANA, 'Question');
  const answer = x.there.say('C0TEAM', KIM, 'Answer', { thread: root.ts });
  const other = x.there.say('C0TEAM', KIM, 'Another question');
  // This is what Slack leaves in the place of a first message that has replies.
  Object.assign(root, { user: null, text: 'This message was deleted.', subtype: 'tombstone' });
  const voice = { id: account, kind: 'slack', label: 'Acorn' };
  const to = (ts: string) =>
    x.soon(
      x.slackPort.targets.build(voice, [{ handle: 'C0TEAM' }] as never, undefined, {
        ...{ channel: 'slack', account, conversation: 'C0TEAM', threadTs: root.ts, ts },
      }),
    );
  assert.equal(((await to(answer.ts)) as unknown as SlackTarget).threadTs, root.ts);
  await assert.rejects(to(other.ts), /thread/);
  await assert.rejects(written('C0TEAM', root.ts), /thread/, 'nobody answers what is not there any more');
});
