import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { DigestCard, Json } from '@xinu/proto';
import type { Coverage, SlackDigest } from '../../src/connectors/slack/types.ts';
import type { GateOutput } from '../../src/scheduler/registries.ts';
import { DANA, KIM, OWNER } from '../support/fake-slack/index.ts';
import { type SlackTest, putDigestAutomation, runWith, slackStart, unread } from '../support/slack-start.ts';

// More than one digest can read: whatever it does not reach is not passed over, and the owner hears of it.

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

const ready = async (t: TestContext): Promise<{ x: SlackTest; account: string }> => {
  const x = await slackStart(t);
  putDigestAutomation(x);
  return { x, account: await x.link() };
};
const digestOf = async (
  x: SlackTest,
  state: Json | undefined,
): Promise<{ run: string; digest: SlackDigest }> => {
  const run = runWith(x, state);
  const { digest } = await x.soon(x.slackPort.unread.read(run, (state as { id: string }).id));
  return { run, digest };
};
/** So many messages of each conversation, given to the model or counted as left out. */
function toldOf(digest: SlackDigest): Map<string, number> {
  const told = new Map(Object.entries(digest.omittedBy));
  for (const { channelId, unread: all } of digest.threads)
    told.set(channelId, (told.get(channelId) ?? 0) + all.length);
  return told;
}
const rangesOf = (state: Json | undefined): Record<string, Coverage> =>
  (state as unknown as { ranges: Record<string, Coverage> }).ranges;
const EMPTY = { title: 'Slack', range: { from: 0, to: 1, gaps: [] }, leftOut: 0, items: [] } as DigestCard;
const summaryOf = async (x: SlackTest, run: string): Promise<string> =>
  (await x.soon(x.slackPort.unread.checked(run, EMPTY)))?.items.at(-1)?.summary ?? '';

test('digest.long_thread: of 1,500 new replies in one thread each is told once, and until then the rest is a gap', async (t) => {
  const { x, account } = await ready(t);
  const now = x.clock.now();
  const root = x.there.say('C0TEAM', DANA, 'A long talk', { at: now - 3 * HOUR });
  for (let n = 0; n < 1500; n += 1)
    x.there.say('C0TEAM', KIM, `Reply ${n}`, { thread: root.ts, at: now - 2 * HOUR + n * 1000 });
  const first = await unread(x, account);
  const one = await digestOf(x, first.state);
  const told = toldOf(one.digest).get('C0TEAM') ?? 0;
  assert.ok(told > 500 && told < 1501, `${told} are told at first`);
  assert.deepEqual(
    rangesOf(first.state)['C0TEAM']?.gaps.map((g) => g.why),
    ['limit'],
  );
  assert.equal(x.slackPort.unread.gaps(one.run, 0, now + DAY).length, 1, 'the card shows the times');

  await x.clock.advance(HOUR);
  const second = await unread(x, account, first.state ?? null);
  const two = await digestOf(x, second.state);
  assert.equal(told + (toldOf(two.digest).get('C0TEAM') ?? 0), 1501);
  assert.deepEqual(rangesOf(second.state)['C0TEAM']?.gaps, []);
  await x.clock.advance(HOUR);
  assert.equal((await unread(x, account, second.state ?? null)).wake, false);
});

test('digest.older_threads: where too much was written to look at each thread, the next card says of which nothing is known', async (t) => {
  const { x, account } = await ready(t);
  const now = x.clock.now();
  const old = x.there.say('C0TEAM', DANA, 'Who has the key?', { at: now - 5 * DAY });
  for (let n = 0; n < 2100; n += 1)
    x.there.say('C0TEAM', KIM, `Number ${n}`, { at: now - 4 * DAY + n * 60_000 });
  x.there.say('C0TEAM', DANA, 'Still nobody?', { thread: old.ts, at: now - HOUR });
  const quiet = await unread(x, account);
  assert.equal(quiet.wake, false, 'of the reply nobody can know');

  // By the next digest the conversation is small again, but what could not be known then is still said.
  const { posts } = x.there.rooms.get('C0TEAM') ?? assert.fail();
  posts.splice(0, posts.length, old);
  await x.clock.advance(HOUR);
  x.there.say('D0DANA', DANA, 'Good morning');
  const woken = await unread(x, account, quiet.state ?? null);
  assert.equal(woken.wake, true);
  assert.match(
    await summaryOf(x, runWith(x, woken.state)),
    /older threads of: team \(threads that began before \d{4}-\d\d-\d\d \d\d:\d\d UTC\)/,
  );
  // Once a card has said it, the one after it does not say it again.
  await x.clock.advance(HOUR);
  x.there.say('D0DANA', DANA, 'Are you there?');
  const last = await unread(x, account, woken.state ?? null);
  assert.doesNotMatch(await summaryOf(x, runWith(x, last.state)), /older threads of/);
});

/** As `soon`, by larger steps: Slack takes 50 questions in a minute, and there are several hundred. */
async function quickly<T>(x: SlackTest, call: Promise<T>): Promise<T> {
  const over = { is: false };
  const mark = (): void => void (over.is = true);
  call.then(mark, mark);
  while (!over.is) {
    await new Promise((r) => setTimeout(r, 20));
    await x.clock.advance(1000);
  }
  return call;
}

test('digest.takes_turns: of 450 conversations each is read within a few digests, once, and none loses its place', async (t) => {
  const { x, account } = await ready(t);
  const ids = Array.from({ length: 450 }, (_, n) => `C2${String(n).padStart(3, '0')}`);
  for (const id of ids) {
    x.there.room(id, `room-${id}`, [OWNER, DANA]);
    x.there.say(id, DANA, `In ${id}`, { at: x.clock.now() - HOUR });
  }
  const look = (state: Json): Promise<GateOutput> =>
    quickly(
      x,
      x.slackPort.unread.gate(
        {
          ...{ v: 1, bot: 'primary', automation: 'missed', occurrenceId: 'occ_1' },
          ...{ dueAt: x.clock.now(), now: x.clock.now(), state, events: [] },
        },
        { account },
      ),
    );
  const told = new Map<string, number>();
  const counts = (): number => ids.filter((id) => told.has(id)).length;
  let state: Json = null;
  for (let n = 0; n < 4 && counts() < ids.length; n += 1) {
    x.there.say('D0DANA', DANA, `Morning ${n}`);
    const found = await look(state);
    const known: string[] = Object.keys(state === null ? {} : rangesOf(state));
    state = found.state ?? null;
    assert.equal(found.wake, true);
    const current = toldOf((await digestOf(x, found.state)).digest);
    assert.equal(current.get('D0DANA'), 1, 'direct messages count every morning');
    for (const [id, times] of current) if (id !== 'D0DANA') told.set(id, (told.get(id) ?? 0) + times);
    const ranges = rangesOf(state);
    assert.deepEqual(
      known.filter((id) => ranges[id] === undefined),
      [],
      'whatever was not reached keeps its place',
    );
    await x.clock.advance(HOUR);
  }
  assert.equal(counts(), ids.length);
  assert.ok([...told.values()].every((times) => times === 1));
});

test('digest.capacity: four hundred direct messages still leave a turn for a channel', async (t) => {
  const { x, account } = await ready(t);
  const lookedAt: Record<string, number> = { D0DANA: x.clock.now() };
  for (let n = 0; n < 400; n += 1) {
    const id = `D7${n}`;
    x.there.room(id, '', [OWNER, DANA]);
    lookedAt[id] = x.clock.now();
  }
  const state = {
    ...{ id: 'dig_previous', account, first: '1.000000', ranges: {}, made: {}, skipped: 3, lookedAt },
    starts: { C0TEAM: '1.000000' },
  };
  x.there.say('C0TEAM', DANA, 'Channel news');
  x.there.before = (method) => {
    if (method === 'conversations.history' && x.there.asked.at(-1)?.args['channel']?.startsWith('D'))
      x.there.refuse({ status: 429, retryAfter: 120 });
  };
  const got = await unread(x, account, state);
  assert.equal(got.wake, true);
  assert.equal(toldOf((await digestOf(x, got.state)).digest).get('C0TEAM'), 1);
});

test('digest.quiet_gap: a quiet look reports once the older threads it could not check, and then beside real news', async (t) => {
  const { x, account } = await ready(t);
  for (let n = 0; n < 2001; n += 1)
    x.there.say('C0TEAM', OWNER, 'Earlier', { at: x.clock.now() - 2 * DAY + n });
  const quiet = await unread(x, account);
  assert.equal(quiet.wake, false);
  assert.match(JSON.stringify(quiet.card) ?? '', /older threads of: team/);

  await x.clock.advance(HOUR);
  const second = await unread(x, account, quiet.state ?? null);
  assert.deepEqual([second.wake, second.card], [false, undefined]);
  await x.clock.advance(HOUR);
  x.there.say('D0DANA', DANA, 'Good morning');
  const news = await unread(x, account, second.state ?? null);
  assert.equal(news.wake, true);
  assert.match(await summaryOf(x, runWith(x, news.state)), /older threads of: team/);
});

test('digest.quiet_limit: a named channel that the owner is not in is told once, and another one is news', async (t) => {
  const { x, account } = await ready(t);
  let state: Json = null;
  const look = async (...channels: string[]): Promise<string> => {
    await x.clock.advance(HOUR);
    const got = await unread(x, account, state, { channels });
    assert.equal(got.wake, false);
    state = got.state ?? null;
    return JSON.stringify(got.card ?? null);
  };
  assert.match(await look('C0TEAM', 'C0GONE'), /Could not be read: C0GONE\./);
  assert.equal(await look('C0TEAM', 'C0GONE'), 'null');
  assert.match(await look('C0TEAM', 'C0GONE', 'C0OTHER'), /Could not be read: C0GONE, C0OTHER\./);
  assert.equal(await look('C0TEAM', 'C0GONE', 'C0OTHER'), 'null');
});

test('digest.short_budget: ten slow direct messages leave a turn for a skipped channel', async (t) => {
  const { x, account } = await ready(t);
  for (let n = 0; n < 9; n += 1) x.there.room(`D7${n}`, '', [OWNER, DANA]);
  x.there.say('C0TEAM', DANA, 'Channel news', { at: x.clock.now() - HOUR });
  x.there.before = async (method) => {
    if (method === 'conversations.history' && x.there.asked.at(-1)?.args['channel']?.startsWith('D'))
      await x.clock.advance(25_000);
  };
  const look = (state: Json) =>
    x.slackPort.unread.gate(
      {
        ...{ v: 1, bot: 'primary', automation: 'missed', occurrenceId: 'occ_1' },
        ...{ dueAt: x.clock.now(), now: x.clock.now(), state, events: [] },
      },
      { account },
    );
  let got = await look(null);
  assert.equal(got.wake, false);
  for (let n = 0; n < 2 && !got.wake; n += 1) got = await look(got.state ?? null);
  assert.equal(got.wake, true);
  assert.equal(toldOf((await digestOf(x, got.state)).digest).get('C0TEAM'), 1);
});
