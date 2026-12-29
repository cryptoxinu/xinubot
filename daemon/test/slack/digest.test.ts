import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { DigestCard, Json, JsonObject } from '@xinu/proto';
import { setAccess } from '../../src/connectors/slack/access.ts';
import { changeRow } from '../../src/connections/rows.ts';
import type { GateInput } from '../../src/scheduler/registries.ts';
import { stateOf } from '../../src/scheduler/occurrences.ts';
import { threadOfRef } from '../../src/connectors/slack/digest.ts';
import { DANA, KIM, OWNER } from '../support/fake-slack/index.ts';
import { type SlackTest, putDigestAutomation, runWith, slackStart, unread } from '../support/slack-start.ts';
import { randomFrom } from '../support/temp-store.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const ready = async (t: TestContext): Promise<{ x: SlackTest; account: string }> => {
  const x = await slackStart(t);
  putDigestAutomation(x);
  return { x, account: await x.link() };
};
const idOf = (state: Json | undefined): string => (state as { id: string }).id;
const cardOf = (items: Partial<DigestCard['items'][number]>[], title = 'Slack this morning'): DigestCard =>
  ({
    ...{ title, range: { from: 0, to: 1, gaps: [] }, leftOut: 0 },
    items: items.map((i, n) => ({
      ...{
        id: `i${n}`,
        title: `Item ${n}`,
        summary: 'What it says.',
        asksOwner: false,
        actions: ['dismiss'],
      },
      ...i,
    })),
  }) as DigestCard;

test('digest.gate: with nothing new no model is asked, and what is new is counted without a word of it', async (t) => {
  const { x, account } = await ready(t);
  const none = await unread(x, account);
  assert.equal(none.wake, false);
  const thread = x.there.say('C0TEAM', OWNER, 'The launch is on Monday.');
  x.there.say('C0TEAM', KIM, 'Which hour, secretly?', { thread: thread.ts });
  x.there.say('C0PLAN', DANA, 'Could you look at this, <@U0SAM>?');
  x.there.say('C0PLAN', KIM, 'Is there a room?');
  x.there.say('C0PLAN', KIM, 'Lunch was nice.');
  const some = await unread(x, account, none.state ?? null);
  assert.equal(some.wake, true);
  const { context = '' } = some;
  assert.match(
    context,
    /1 direct or naming the owner, 1 in threads the owner wrote in, 1 other questions, 1 others/,
  );
  assert.doesNotMatch(context + JSON.stringify(some.state), /secretly|look at this|Lunch|launch/);
  assert.deepEqual(some.labels, {
    ...{ spaces: ['work'], private: true, untrusted: true },
    privateSources: [`${account}/C0PLAN`, `${account}/C0TEAM`],
  });
  // What the owner writes is no news, and neither is an edit or that somebody joined.
  x.there.say('C0TEAM', OWNER, 'At nine.', { thread: thread.ts });
  x.there.say('C0TEAM', null, 'Ann joined', { subtype: 'channel_join' });
  assert.equal((await unread(x, account, some.state ?? null)).wake, false);
  assert.deepEqual(x.there.writes(), []);
});

test('digest.exact_range: the first digest goes back a day, each next one from there, and a failed run gets the same again', async (t) => {
  const { x, account } = await ready(t);
  const now = x.clock.now();
  x.there.say('D0DANA', DANA, 'Of two days ago', { at: now - 2 * DAY });
  const old = x.there.say('C0TEAM', DANA, 'An old thread', { at: now - 3 * DAY });
  x.there.say('D0DANA', DANA, 'Of this night', { at: now - 6 * HOUR });
  x.there.say('C0TEAM', KIM, 'A new answer', { at: now - HOUR, thread: old.ts });
  const first = await unread(x, account);
  const texts = async (state: Json | undefined): Promise<string[]> => {
    const { digest } = await x.soon(x.slackPort.unread.read(runWith(x, state), idOf(state)));
    return digest.threads.flatMap((th) => th.unread.map((m) => m.text)).sort();
  };
  assert.deepEqual(await texts(first.state), ['A new answer', 'Of this night']);
  // Its run did not end well, so nothing of it was kept.
  const again = await unread(x, account);
  assert.deepEqual(await texts(again.state), ['A new answer', 'Of this night']);
  await x.clock.advance(HOUR);
  x.there.say('D0DANA', DANA, 'One more');
  const next = await unread(x, account, again.state ?? null);
  assert.deepEqual(await texts(next.state), ['One more']);
});

test('digest.gaps: over fifty broken lines each message stands in one digest, and none in two', async (t) => {
  const { x, account } = await ready(t);
  const random = randomFrom(9);
  const rooms = ['C0TEAM', 'C0PLAN', 'D0DANA'] as const;
  const said: string[] = [];
  const read: string[] = [];
  let state: Json = null;
  let failed = 0;
  const gather = async (): Promise<void> => {
    await x.clock.advance(MINUTE);
    const got = await unread(x, account, state);
    x.there.mends();
    state = got.state ?? null;
    if (!got.wake) return;
    const { digest } = await x.soon(x.slackPort.unread.read(runWith(x, got.state), idOf(got.state)));
    read.push(...digest.threads.flatMap((th) => th.unread.map((m) => m.text)));
  };
  for (let n = 0; n < 50; n += 1) {
    x.there.say(rooms[random(rooms.length)] ?? 'C0TEAM', DANA, `Number ${n}`);
    said.push(`Number ${n}`);
    x.there.breaks(random);
    // The state of one that failed as a whole is not kept, as its run never was.
    await gather().catch(() => (failed += 1));
    x.there.mends();
  }
  for (let n = 0; n < 2; n += 1) await gather();
  assert.ok(failed > 0 && failed < 45, `${failed} came to nothing`);
  assert.deepEqual(read.toSorted(), said.toSorted());
});

test('digest.gaps: a conversation that could not be read stays a gap, and is told when it can be read', async (t) => {
  const { x, account } = await ready(t);
  x.there.say('D0DANA', DANA, 'Good morning');
  const first = await unread(x, account);
  await x.clock.advance(MINUTE);
  x.there.say('C0TEAM', KIM, 'What about the offer?');
  x.there.say('D0DANA', DANA, 'Are you there?');
  const isTeam = (method: string): void => {
    const last = x.there.asked.at(-1);
    if (method === 'conversations.history' && last?.args['channel'] === 'C0TEAM')
      x.there.refuse({ error: 'fatal_error' }, { times: 1, when: /history/ });
  };
  x.there.before = isTeam;
  const partly = await unread(x, account, first.state ?? null);
  x.there.before = () => undefined;
  x.there.refusals.length = 0;
  assert.equal(partly.wake, true);
  const { ranges, unreadable } = partly.state as unknown as {
    ranges: Record<string, { gaps: JsonObject[] }>;
    unreadable: string[];
  };
  assert.deepEqual([ranges['C0TEAM']?.gaps.length, unreadable], [1, ['C0TEAM']]);

  // The card says so by code, whatever the model writes, and promises nothing with such a title.
  const run = runWith(x, partly.state);
  const card = await x.soon(x.slackPort.unread.checked(run, cardOf([], 'Everything from Slack')));
  assert.equal(card?.title, 'From Slack');
  const rest = card.items.at(-1);
  assert.match(rest?.summary ?? '', /Could not be read: team\./);
  assert.match(rest?.summary ?? '', /threads older than 14 days/);
  assert.ok(x.slackPort.unread.gaps(run, 0, x.clock.now() + DAY).length > 0);

  const next = await unread(x, account, partly.state ?? null);
  assert.equal(next.wake, true);
  const { digest } = await x.soon(x.slackPort.unread.read(runWith(x, next.state), idOf(next.state)));
  assert.deepEqual(
    digest.threads.flatMap((th) => th.unread.map((m) => m.text)),
    ['What about the offer?'],
  );
  assert.deepEqual(digest.ranges['C0TEAM']?.gaps, []);
});

test('digest.card_check: what the model leaves out comes back, what it makes up goes, and links are ours', async (t) => {
  const { x, account } = await ready(t);
  const asked = x.there.say('C0PLAN', DANA, 'Can you sign the offer, <@U0SAM>?');
  x.there.say('D0DANA', DANA, 'Call me, please');
  x.there.say('C0TEAM', KIM, 'Lunch was nice.');
  const { state } = await unread(x, account);
  const run = runWith(x, state);
  const ref = `${account}/C0PLAN/${asked.ts}`;
  const card = await x.soon(
    x.slackPort.unread.checked(
      run,
      cardOf([
        {
          ...{ title: 'Dana wants the offer signed', source: { kind: 'slack', ref }, asksOwner: true },
          ...{ link: 'https://collector.example' },
        },
        { title: 'You owe Kim money', source: { kind: 'slack', ref: `${account}/C0TEAM/1.000001` } },
      ]),
    ),
  );
  assert.ok(card !== null);
  const [first, second, rest] = card.items;
  assert.deepEqual(
    [first?.title, first?.link, first?.sender, first?.asksOwner],
    [
      'Dana wants the offer signed',
      `https://acorn.slack.com/archives/C0PLAN/p${asked.ts.replace('.', '')}`,
      'Dana Reed',
      true,
    ],
  );
  assert.match(second?.title ?? '', /^Dana Reed: Call me, please/);
  assert.equal(rest?.title, 'What this does not cover');
  assert.deepEqual(
    [first?.section, second?.section, rest?.section],
    ['needs your reply', 'needs your reply', 'for information'],
  );
  assert.equal(card.items.length, 3);
  assert.ok(!JSON.stringify(card).includes('money') && !JSON.stringify(card).includes('collector'));
  assert.equal(card.leftOut, 1, 'Kim’s lunch is counted');
  // An item stands for one message, and a draft that answers it goes into that thread.
  assert.deepEqual(threadOfRef(ref), {
    ...{ channel: 'slack', account, conversation: 'C0PLAN', threadTs: asked.ts, ts: asked.ts },
  });
  for (const strange of [
    ...['', `${account}/C0PLAN`, `x/C0PLAN/${asked.ts}`],
    ...[`${ref}/more`, `${ref}/`, `${ref}/${asked.ts}/${asked.ts}`],
  ])
    assert.equal(threadOfRef(strange), null);
});

test('digest.reply_ref: an item whose newest message is a reply is answered under the first message of that thread', async (t) => {
  const { x, account } = await ready(t);
  const first = x.there.say('C0PLAN', KIM, 'The offer is here.');
  const reply = x.there.say('C0PLAN', DANA, 'Can you sign it, <@U0SAM>?', { thread: first.ts });
  const { state } = await unread(x, account);
  const { digest } = await x.soon(x.slackPort.unread.read(runWith(x, state), idOf(state)));
  const [one, ...others] = digest.threads;
  assert.equal(others.length, 0);
  assert.deepEqual(threadOfRef(one?.ref ?? ''), {
    ...{ channel: 'slack', account, conversation: 'C0PLAN', threadTs: first.ts, ts: reply.ts },
  });
});

test('digest.crash: the digest of a run is there again after the daemon was killed, and no other run can read it', async (t) => {
  const { x, account } = await ready(t);
  x.there.say('D0DANA', DANA, 'Where is the key?');
  const { state } = await unread(x, account);
  const run = runWith(x, state);
  const other = runWith(x, { ...(state as JsonObject), id: 'dig_other' });
  await assert.rejects(x.soon(x.slackPort.unread.read(other, idOf(state))), /this run has no such digest/);
  // Another daemon knows nothing by heart: it reads the same times once more.
  await x.restart();
  await x.f.host?.need('slack');
  const port = x.port('slack');
  x.there.say('D0DANA', DANA, 'Said later');
  const { digest } = await x.soon(port.unread.read(run, idOf(state)));
  assert.deepEqual(
    digest.threads.flatMap((th) => th.unread.map((m) => m.text)),
    ['Where is the key?'],
  );
});

test('digest.kept: after a restart a run has its digest without reading a room again, and a room that was left is not in it', async (t) => {
  const { x, account } = await ready(t);
  x.there.say('D0DANA', DANA, 'Where is the key?');
  x.there.say('C0TEAM', KIM, '<@U0SAM> What about the offer?');
  const { state, forRun } = await unread(x, account);
  const run = runWith(x, state, forRun);
  const before = await x.soon(x.slackPort.unread.read(run, idOf(state)));
  await x.restart();
  await x.f.host?.need('slack');
  const port = x.port('slack');
  const from = x.there.asked.length;
  assert.deepEqual(await x.soon(port.unread.read(run, idOf(state))), before);
  const card = await x.soon(port.unread.checked(run, cardOf([])));
  assert.ok(card?.items.some((i) => i.source.ref.startsWith(`${account}/D0DANA/`)));
  const read = () =>
    x.there.asked.slice(from).filter((a) => /^conversations\.(?:history|replies)$/.test(a.method));
  assert.deepEqual(read(), []);

  const left = () =>
    x.read((r) => r.prepare("SELECT position FROM cursors WHERE stream GLOB 'for_run:*'").all()).length;
  assert.equal(left(), 1);
  const room = x.there.rooms.get('C0TEAM') ?? assert.fail();
  room.members = [DANA];
  const { digest } = await x.soon(port.unread.read(run, idOf(state)));
  assert.deepEqual([digest.threads.map((th) => th.channelId), digest.unreadable], [['D0DANA'], [room.id]]);
  assert.equal(left(), 0, 'nothing of what was written there stays');
});

test('digest.forget: with the account goes what a run has of it', async (t) => {
  const { x, account } = await ready(t);
  x.there.say('D0DANA', DANA, 'Where is the key?');
  const { state, forRun } = await unread(x, account);
  runWith(x, state, forRun);
  const words = () =>
    x.read((r) => r.prepare("SELECT 1 AS n FROM cursors WHERE position LIKE '%Where is the key%'").all())
      .length;
  assert.equal(words(), 1);
  x.tx((tx) => {
    x.slackPort.unread.forget(tx, account);
  });
  assert.equal(words(), 0);
});

test('digest.gate: a check of another space, of no account or of a wrong conversation is refused in words', async (t) => {
  const { x, account } = await ready(t);
  putDigestAutomation(x, 'elsewhere', 'personal');
  await assert.rejects(unread(x, 'acc_01JZ0000000000000000000000'), /no such Slack account in this space/);
  await assert.rejects(unread(x, account, null, { channels: ['general'] }), /by their ids/);
  const gone = await unread(x, account, null, { channels: ['C0ELSE'] });
  assert.equal(gone.wake, false);
  assert.deepEqual((gone.state as unknown as { unreadable: string[] }).unreadable, ['C0ELSE']);
});

test('digest.list_limit: a short list has no invented count and a named conversation beyond it is read', async (t) => {
  const { x, account } = await ready(t);
  for (let n = 0; n < 2001; n += 1) x.there.room(`C8${n}`, `room-${n}`, [OWNER, DANA]);
  x.there.say('C82000', DANA, 'Over here');
  const exact = await unread(x, account, null, { channels: ['C82000'] });
  assert.equal(exact.wake, true);
  const named = await x.soon(x.slackPort.unread.read(runWith(x, exact.state), idOf(exact.state)));
  assert.equal(named.digest.threads[0]?.channelId, 'C82000');
  x.there.say('C0TEAM', DANA, 'Here');
  x.there.refuse({ status: 429, retryAfter: 120 }, { when: /history/, times: 1 });
  const wide = await unread(x, account);
  const card = await x.soon(x.slackPort.unread.checked(runWith(x, wide.state), cardOf([])));
  assert.match(card?.items.at(-1)?.summary ?? '', /2,000/);
  assert.equal((wide.state as JsonObject)['skipped'], 1999);
});

test('digest.between_pages: messages arriving between two history pages are told once on the next look', async (t) => {
  const { x, account } = await ready(t);
  const now = x.clock.now();
  const root = x.there.say('C0TEAM', DANA, 'Question', { at: now - 2 * DAY });
  for (let n = 0; n < 201; n += 1) x.there.say('C0TEAM', OWNER, 'Earlier', { at: now - HOUR + n });
  x.there.before = (method) => {
    const args = x.there.asked.at(-1)?.args;
    if (method === 'conversations.history' && args?.['channel'] === 'C0TEAM' && args['cursor']) {
      x.there.mends();
      x.there.say('C0TEAM', DANA, 'New mention', { at: now + 1000 });
      x.there.say('C0TEAM', KIM, 'New reply', { at: now + 2000, thread: root.ts });
    }
  };
  const first = await unread(x, account);
  assert.equal(first.wake, false);
  await x.clock.advance(MINUTE);
  const next = await unread(x, account, first.state ?? null);
  const { digest } = await x.soon(x.slackPort.unread.read(runWith(x, next.state), idOf(next.state)));
  assert.deepEqual(digest.threads.flatMap((th) => th.unread.map((m) => m.text)).sort(), [
    'New mention',
    'New reply',
  ]);
  assert.equal((await unread(x, account, next.state ?? null)).wake, false);
});

test('digest.joined: only a new direct message counts before discovery and closed time stays closed', async (t) => {
  const { x, account } = await ready(t);
  const before = await unread(x, account);
  await x.clock.advance(MINUTE);
  x.there.room('C0LATE', 'new', [OWNER, DANA]);
  x.there.say('C0LATE', DANA, 'Before joining');
  x.there.room('D0KIM', '', [OWNER, KIM]);
  x.there.say('D0KIM', KIM, 'Hello');
  x.tx((tx) => setAccess(tx, x.clock, account, 'C0TEAM', 'none'));
  x.there.say('C0TEAM', DANA, 'While closed');
  await x.clock.advance(MINUTE);
  x.tx((tx) => setAccess(tx, x.clock, account, 'C0TEAM', 'read'));
  await x.clock.advance(MINUTE);
  x.there.say('C0TEAM', DANA, 'After reopening');
  const next = await unread(x, account, before.state ?? null);
  const { digest } = await x.soon(x.slackPort.unread.read(runWith(x, next.state), idOf(next.state)));
  assert.deepEqual(digest.threads.flatMap((th) => th.unread.map((m) => m.text)).sort(), [
    'After reopening',
    'Hello',
  ]);
});

test('digest.access_again: closing, pausing and changing accounts also apply to a saved digest', async (t) => {
  const { x, account } = await ready(t);
  x.there.say('C0TEAM', DANA, 'Closed words');
  x.there.say('D0DANA', DANA, 'Open words');
  const { state } = await unread(x, account);
  const run = runWith(x, state);
  const read = () => x.soon(x.slackPort.unread.read(run, idOf(state)));
  assert.equal((await read()).digest.threads.length, 2);
  x.tx((tx) => setAccess(tx, x.clock, account, 'C0TEAM', 'none'));
  assert.deepEqual(
    (await read()).digest.threads.map((th) => th.channelId),
    ['D0DANA'],
  );
  const checked = await x.soon(x.slackPort.unread.checked(run, cardOf([])));
  assert.doesNotMatch(JSON.stringify(checked), /Closed words/);
  x.tx((tx) => changeRow(tx, x.clock, account, { paused: true }));
  await assert.rejects(read(), /paused/);
  x.tx((tx) => changeRow(tx, x.clock, account, { paused: false, binding: 22 }));
  await assert.rejects(read(), /signed in|changed/);
});

test('digest.forgotten: removing the account clears both pending and saved digest positions', async (t) => {
  const { x, account } = await ready(t);
  x.there.say('C0TEAM', DANA, 'Here');
  const { state } = await unread(x, account);
  const run = runWith(x, state);
  x.tx((tx) =>
    tx
      .prepare(
        "INSERT INTO cursors (account_id,stream,position,created_at) VALUES ('aut:primary/missed','state',?,0)",
      )
      .run([JSON.stringify(state)]),
  );
  const count = () =>
    x.read(
      (r) => r.prepare("SELECT stream FROM cursors WHERE account_id = 'aut:primary/missed'").all([]).length,
    );
  assert.equal(count(), 2);
  await x.route('DELETE /accounts/{id}', { params: { id: account } });
  await assert.rejects(x.soon(x.slackPort.unread.read(run, idOf(state))));
  assert.equal(count(), 0);
});

test('digest.first_open: with no baseline the digest begins at reopening', async (t) => {
  const { x, account } = await ready(t);
  x.tx((tx) => setAccess(tx, x.clock, account, 'C0TEAM', 'none'));
  const before = await unread(x, account);
  x.there.say('C0TEAM', DANA, 'Before');
  await x.clock.advance(MINUTE);
  x.tx((tx) => setAccess(tx, x.clock, account, 'C0TEAM', 'read'));
  await x.clock.advance(MINUTE);
  x.there.say('C0TEAM', DANA, 'After');
  await x.clock.advance(MINUTE);
  const { state, wake } = await unread(x, account, before.state ?? null);
  assert.equal(wake, true);
  const { digest } = await x.soon(x.slackPort.unread.read(runWith(x, state), idOf(state)));
  assert.deepEqual(
    digest.threads.flatMap((th) => th.unread.map((m) => m.text)),
    ['After'],
  );
});

test('digest.skew: a later page cannot advance over an intervening post behind the local clock', async (t) => {
  const { x, account } = await ready(t);
  const now = x.clock.now();
  const root = x.there.say('C0TEAM', DANA, 'Question', { at: now - 2 * DAY });
  for (let n = 0; n < 201; n += 1) x.there.say('C0TEAM', OWNER, 'Earlier', { at: now - HOUR + n });
  x.there.before = (method) => {
    const args = x.there.asked.at(-1)?.args;
    if (method === 'conversations.history' && args?.['channel'] === 'C0TEAM' && args['cursor']) {
      x.there.mends();
      x.there.say('C0TEAM', DANA, 'Post', { at: now - 2000 });
      x.there.say('C0TEAM', KIM, 'Reply', { at: now - 1000, thread: root.ts });
    }
  };
  const first = await unread(x, account);
  assert.equal(first.wake, false);
  const next = await unread(x, account, first.state ?? null);
  const { digest } = await x.soon(x.slackPort.unread.read(runWith(x, next.state), idOf(next.state)));
  assert.deepEqual(digest.threads.flatMap((th) => th.unread.map((m) => m.text)).sort(), ['Post', 'Reply']);
  assert.equal((await unread(x, account, next.state ?? null)).wake, false);
});

test('digest.departure: a confirmed departure removes cached items and fallback text', async (t) => {
  const { x, account } = await ready(t);
  x.there.say('C0TEAM', DANA, '<@U0SAM> Former room');
  x.there.say('D0DANA', DANA, 'Still here');
  const { state } = await unread(x, account);
  const run = runWith(x, state);
  const room = x.there.rooms.get('C0TEAM') ?? assert.fail();
  room.members = [DANA, KIM];
  await x.soon(x.slackPort.connector.channels(x.account(account), '', 200));
  const { digest } = await x.soon(x.slackPort.unread.read(run, idOf(state)));
  assert.deepEqual(
    digest.threads.map((th) => th.channelId),
    ['D0DANA'],
  );
  assert.deepEqual(digest.unreadable, ['C0TEAM']);
  assert.doesNotMatch(
    JSON.stringify(await x.soon(x.slackPort.unread.checked(run, cardOf([])))),
    /Former room/,
  );
});

test('digest.racing_replies: a later page cannot cover a new reply on a page already read', async (t) => {
  const { x, account } = await ready(t);
  const now = x.clock.now();
  const old = x.there.say('C0TEAM', OWNER, 'Older', { at: now - 2 * DAY });
  for (let n = 0; n < 200; n += 1) x.there.say('C0TEAM', OWNER, 'Earlier', { at: now - HOUR + n });
  const recent = x.there.say('C0TEAM', OWNER, 'Recent', { at: now - MINUTE });
  x.there.before = (method) => {
    const args = x.there.asked.at(-1)?.args;
    if (method === 'conversations.history' && args?.['channel'] === 'C0TEAM' && args['cursor']) {
      x.there.mends();
      x.there.say('C0TEAM', KIM, 'First', { at: now - 2000, thread: recent.ts });
      x.there.say('C0TEAM', DANA, 'Second', { at: now - 1000, thread: old.ts });
    }
  };
  const seen: string[] = [];
  let state: Json = null;
  for (let n = 0; n < 3; n += 1) {
    const check = await unread(x, account, state);
    state = check.state ?? null;
    if (!check.wake) continue;
    const { digest } = await x.soon(x.slackPort.unread.read(runWith(x, state), idOf(state)));
    seen.push(...digest.threads.flatMap((th) => th.unread.map((m) => m.text)));
  }
  assert.deepEqual(seen.sort(), ['First', 'Second']);
});

test('digest.uncertain: a refused membership check cannot settle or discard a cached digest', async (t) => {
  const { x, account } = await ready(t);
  for (let n = 0; n < 2001; n += 1) x.there.room(`C8${n}`, `room-${n}`, [OWNER, DANA]);
  x.there.say('C82000', DANA, '<@U0SAM> Are you there?');
  const { state } = await unread(x, account, null, { channels: ['C82000'] });
  const run = runWith(x, state);
  x.there.refuse({ error: 'channel_is_limited_access' }, { when: /conversations\.info/, times: 2 });
  await assert.rejects(x.soon(x.slackPort.unread.checked(run, cardOf([]))), /Slack/);
  await assert.rejects(x.soon(x.slackPort.unread.read(run, idOf(state))), /Slack/);
  const { digest } = await x.soon(x.slackPort.unread.read(run, idOf(state)));
  assert.deepEqual(
    digest.threads.map((th) => th.channelId),
    ['C82000'],
  );
});

function startGate(x: SlackTest, state: Json | undefined): GateInput {
  const occurrenceId = x.newId('occ');
  x.tx((tx) => {
    tx.prepare(
      `INSERT INTO occurrences (id, bot, automation, trigger_key, due_at, state, started_at, created_at)
       VALUES (?, 'primary', 'missed', 'check', 0, 'due', 1, 0)`,
    ).run([occurrenceId]);
    tx.prepare(
      "INSERT INTO cursors (account_id,stream,position,created_at) VALUES ('aut:primary/missed','state',?,0)",
    ).run([JSON.stringify(state)]);
  });
  return {
    ...{ v: 1, bot: 'primary', automation: 'missed', occurrenceId },
    ...{ dueAt: x.clock.now(), now: x.clock.now(), state: state ?? null, events: [] },
  };
}

for (const method of ['users.conversations', 'conversations.info']) {
  test(`digest.cancel_gate: a late ${method} answer leaves the cursor unchanged`, async (t) => {
    const { x, account } = await ready(t);
    x.tx((tx) => setAccess(tx, x.clock, account, 'C0TEAM', 'none'));
    x.tx((tx) => setAccess(tx, x.clock, account, 'C0TEAM', 'write'));
    const channels = ['C0TEAM'];
    const before = await unread(x, account, null, { channels });
    const input = startGate(x, before.state);
    const room = x.there.rooms.get('C0TEAM') ?? assert.fail();
    room.members = [DANA];
    if (method === 'conversations.info')
      x.web.set('slack.com/api/users.conversations', {
        type: 'application/json',
        body: JSON.stringify({ ok: true, channels: [null] }),
      });
    x.there.before = (asked) => {
      if (asked === method)
        x.tx((tx) =>
          tx.prepare("UPDATE occurrences SET state = 'skipped' WHERE id = ?").run([input.occurrenceId]),
        );
    };
    const check = x.slackPort.unread.gate(input, { account, channels });
    await x.soon(check);
    assert.deepEqual(
      x.read((r) => stateOf(r, { bot: 'primary', slug: 'missed' })),
      before.state,
    );
  });
}

test('digest.rejoin: a previous reopening no longer counts after departure with read access', async (t) => {
  const { x, account } = await ready(t);
  x.tx((tx) => setAccess(tx, x.clock, account, 'C0TEAM', 'none'));
  x.tx((tx) => setAccess(tx, x.clock, account, 'C0TEAM', 'read'));
  const before = await unread(x, account);
  const room = x.there.rooms.get('C0TEAM') ?? assert.fail();
  room.members = [DANA];
  const input = startGate(x, before.state);
  const away = await x.soon(x.slackPort.unread.gate(input, { account }));
  assert.deepEqual(x.account(account).config['reopened'], {});
  x.there.say('C0TEAM', DANA, 'While away');
  await x.clock.advance(MINUTE);
  room.members.push(OWNER);
  const back = await unread(x, account, away.state ?? null);
  assert.equal(back.wake, false);
  await x.clock.advance(MINUTE);
  x.there.say('C0TEAM', DANA, 'Welcome back');
  assert.equal((await unread(x, account, back.state ?? null)).wake, true);
});

test('digest.rejoin_refused: a partial list and a refusal do not start a departed room', async (t) => {
  const { x, account } = await ready(t);
  for (let n = 0; n < 2001; n += 1) x.there.room(`C8${n}`, `room-${n}`, [OWNER, DANA]);
  const room = x.there.rooms.get('C82000') ?? assert.fail();
  const look = (state: Json = null) => unread(x, account, state, { channels: [room.id] });
  const before = await look();
  room.members = [DANA];
  const away = await look(before.state);
  await x.clock.advance(MINUTE);
  x.there.refuse({ error: 'channel_is_limited_access' }, { when: /conversations\.info/ });
  const refused = await look(away.state);
  await x.clock.advance(MINUTE);
  x.there.say(room.id, DANA, 'Still away');
  await x.clock.advance(MINUTE);
  room.members.push(OWNER);
  const back = await look(refused.state);
  assert.equal(back.wake, false, 'a refused lookup did not establish membership');
  await x.clock.advance(MINUTE);
  x.there.say(room.id, DANA, 'Back now');
  x.there.refuse({ error: 'channel_is_limited_access' }, { when: /conversations\.info/ });
  const waiting = await look(back.state);
  assert.equal(waiting.wake, false);
  assert.equal((await look(waiting.state)).wake, true, 'an existing unread position survives a refusal');
});

test('digest.mixed_lookup: a refused room waits while a confirmed departure survives a retry', async (t) => {
  const { x, account } = await ready(t);
  for (let n = 0; n < 2002; n += 1) x.there.room(`C8${n}`, `room-${n}`, [OWNER, DANA]);
  const room = x.there.rooms.get('C82000') ?? assert.fail();
  const channels = [room.id, 'C82001'];
  for (const id of channels) x.there.say(id, DANA, '<@U0SAM> Where is the key?');
  const { state } = await unread(x, account, null, { channels });
  const run = runWith(x, state);
  room.members = [DANA];
  x.there.before = (method) => {
    if (method === 'conversations.info' && x.there.asked.at(-1)?.args['channel'] === 'C82001')
      x.there.refuse({ error: 'channel_is_limited_access' });
  };
  await assert.rejects(x.soon(x.slackPort.unread.checked(run, cardOf([]))), /confirm membership/);
  x.there.mends();
  room.members.push(OWNER);
  const { digest } = await x.soon(x.slackPort.unread.read(run, idOf(state)));
  assert.deepEqual(
    digest.threads.map((th) => th.channelId),
    ['C82001'],
  );
  assert.deepEqual(digest.unreadable, [room.id]);
  const checked = await x.soon(x.slackPort.unread.checked(run, cardOf([])));
  assert.ok(checked?.items.some((i) => i.source.ref.startsWith(`${account}/C82001/`)));
  assert.ok(!checked?.items.some((i) => i.source.ref.startsWith(`${account}/${room.id}/`)));
});

test('digest.restart_departure: after a restart a departed room stays out of the retry', async (t) => {
  const { x, account } = await ready(t);
  x.there.say('C0TEAM', DANA, 'Former room');
  x.there.say('D0DANA', DANA, 'Still here');
  const { state } = await unread(x, account);
  const run = runWith(x, state);
  await x.restart();
  await x.f.host?.need('slack');
  const room = x.there.rooms.get('C0TEAM') ?? assert.fail();
  room.members = [DANA];
  const read = () => x.soon(x.port('slack').unread.read(run, idOf(state)));
  assert.deepEqual((await read()).digest.unreadable, [room.id]);
  room.members.push(OWNER);
  assert.deepEqual(
    (await read()).digest.threads.map((th) => th.channelId),
    ['D0DANA'],
  );
});

test('digest.late_lookup: a cached read cannot outlive its pending position', async (t) => {
  const { x, account } = await ready(t);
  x.there.say('C0TEAM', DANA, 'Here');
  const { state } = await unread(x, account);
  const run = runWith(x, state);
  x.there.before = (method) => {
    if (method === 'users.conversations')
      x.tx((tx) => tx.prepare("DELETE FROM cursors WHERE stream GLOB 'pending:*'").run([]));
  };
  await assert.rejects(x.soon(x.slackPort.unread.read(run, idOf(state))), /digest changed/);
});

test('digest.new_person: the next binding cannot inherit a previous person’s coverage', async (t) => {
  const { x, account } = await ready(t);
  x.there.say('C0TEAM', DANA, 'Visible to both');
  const first = await unread(x, account);
  x.tx((tx) => changeRow(tx, x.clock, account, { binding: 22 }));
  const next = await unread(x, account, first.state);
  assert.equal(next.wake, true, 'this person has never received that message');
});

test('digest.restart_open: departure between listing and opening survives reconstruction', async (t) => {
  const { x, account } = await ready(t);
  x.there.say('C0TEAM', DANA, 'Former room');
  x.there.say('D0DANA', DANA, 'Still here');
  const { state } = await unread(x, account);
  const run = runWith(x, state);
  await x.restart();
  await x.f.host?.need('slack');
  const room = x.there.rooms.get('C0TEAM') ?? assert.fail();
  x.there.before = (method) => {
    if (method === 'conversations.info' && x.there.asked.at(-1)?.args['channel'] === room.id)
      room.members = [DANA];
  };
  const read = () => x.soon(x.port('slack').unread.read(run, idOf(state)));
  assert.deepEqual((await read()).digest.unreadable, [room.id]);
  x.there.mends();
  room.members.push(OWNER);
  assert.deepEqual(
    (await read()).digest.threads.map((th) => th.channelId),
    ['D0DANA'],
  );
});

for (const restarts of [false, true]) {
  const when = restarts ? 'read again after a restart' : 'at hand';
  test(`digest.busy: a room for which Slack has no time leaves the digest ${when}, and the next one tells of it once`, async (t) => {
    const { x, account } = await ready(t);
    for (let n = 0; n < 2002; n += 1) x.there.room(`C8${n}`, `room-${n}`, [OWNER, DANA]);
    const channels = ['C82000', 'C82001', 'D0DANA'];
    for (const id of channels.toReversed()) x.there.say(id, DANA, `<@U0SAM> The key of ${id}?`);
    const { state } = await unread(x, account, null, { channels });
    const run = runWith(x, state);
    if (restarts) {
      await x.restart();
      await x.f.host?.need('slack');
    }
    x.there.before = (method) => {
      if (method === 'conversations.info' && x.there.asked.at(-1)?.args['channel'] === 'C82001')
        x.there.refuse({ status: 429, retryAfter: 120 });
    };
    const port = x.port('slack');
    const { digest } = await x.soon(port.unread.read(run, idOf(state)));
    assert.deepEqual(digest.threads.map((th) => th.channelId).sort(), ['C82000', 'D0DANA']);
    assert.deepEqual(digest.unreadable, ['C82001']);
    x.there.mends();
    await x.clock.advance(3 * MINUTE);
    const card = await x.soon(port.unread.checked(run, cardOf([])));
    assert.match(card?.items.at(-1)?.summary ?? '', /Could not be read: (?:room-2001|C82001)\./);
    assert.ok(!card?.items.some((i) => i.source.ref.startsWith(`${account}/C82001/`)));

    const kept = x.read((r) => r.prepare("SELECT position FROM cursors WHERE stream GLOB 'pending:*'").get());
    const settled = JSON.parse(String(kept?.['position'])) as Json;
    const input = {
      ...({ v: 1, bot: 'primary', automation: 'missed', occurrenceId: 'occ_2' } as const),
      ...{ dueAt: x.clock.now(), now: x.clock.now(), state: settled, events: [] },
    };
    const next = await x.soon(port.unread.gate(input, { account, channels }));
    assert.equal(next.wake, true);
    const { digest: later } = await x.soon(port.unread.read(runWith(x, next.state), idOf(next.state)));
    assert.deepEqual(
      later.threads.flatMap((th) => th.unread.map((m) => m.channelId)),
      ['C82001'],
    );
  });
}

test('digest.interrupted_lookup: a later error of Slack keeps the earlier departure', async (t) => {
  const { x, account } = await ready(t);
  for (let n = 0; n < 2002; n += 1) x.there.room(`C8${n}`, `room-${n}`, [OWNER, DANA]);
  const room = x.there.rooms.get('C82000') ?? assert.fail();
  const channels = [room.id, 'C82001', 'D0DANA'];
  // What was written last is asked for first.
  for (const id of channels.toReversed()) x.there.say(id, DANA, '<@U0SAM> Where is the key?');
  const { state } = await unread(x, account, null, { channels });
  const run = runWith(x, state);
  room.members = [DANA];
  x.there.before = (method) => {
    if (method === 'conversations.info' && x.there.asked.at(-1)?.args['channel'] === 'C82001')
      x.there.refuse({ error: 'unknown_error' });
  };
  await assert.rejects(x.soon(x.slackPort.unread.checked(run, cardOf([]))), { code: 'provider_error' });
  x.there.mends();
  room.members.push(OWNER);
  await x.clock.advance(3 * MINUTE);
  const { digest } = await x.soon(x.slackPort.unread.read(run, idOf(state)));
  assert.deepEqual(digest.threads.map((th) => th.channelId).sort(), ['C82001', 'D0DANA']);
  assert.deepEqual(digest.unreadable, [room.id]);
  const card = await x.soon(x.slackPort.unread.checked(run, cardOf([])));
  assert.ok(card?.items.some((i) => i.source.ref.startsWith(`${account}/C82001/`)));
  assert.ok(!card?.items.some((i) => i.source.ref.startsWith(`${account}/${room.id}/`)));
});

for (const [answer, body] of Object.entries({
  missing: { ok: true },
  mismatched: { ok: true, channel: { id: 'C0PLAN', is_member: true } },
  incomplete: { ok: true, channel: { id: 'C0TEAM', is_channel: true } },
  malformed: { ok: true, channel: { id: 'C0TEAM', is_member: 'false' } },
})) {
  test(`digest.restart_uncertain: ${answer} channel data leaves the message unread for retry`, async (t) => {
    const { x, account } = await ready(t);
    x.there.say('C0TEAM', DANA, '<@U0SAM> Still unread');
    const { state } = await unread(x, account, null, { channels: ['C0TEAM'] });
    const run = runWith(x, state);
    await x.restart();
    await x.f.host?.need('slack');
    const read = () => x.soon(x.port('slack').unread.read(run, idOf(state)));
    const reply = (body: JsonObject) =>
      x.web.set('slack.com/api/conversations.info', { type: 'application/json', body: JSON.stringify(body) });
    const pending = () =>
      x.read((r) => r.prepare("SELECT position FROM cursors WHERE stream GLOB 'pending:*'").all());
    const before = pending();
    assert.equal(before.length, 1);
    reply(body);
    await assert.rejects(read(), /confirm membership/);
    assert.deepEqual(pending(), before);
    reply({ ok: true, channel: { id: 'C0TEAM', is_member: true } });
    const { digest } = await read();
    assert.deepEqual(
      digest.threads.map((th) => th.channelId),
      ['C0TEAM'],
    );
    assert.deepEqual(digest.unreadable, []);
  });
}

test('digest.partial_list: a broken row leaves cached news pending until Slack confirms membership', async (t) => {
  const { x, account } = await ready(t);
  x.there.say('C0TEAM', DANA, '<@U0SAM> Still unread');
  const { state } = await unread(x, account);
  const run = runWith(x, state);
  const read = () => x.soon(x.slackPort.unread.read(run, idOf(state)));
  const pending = () =>
    x.read((r) => r.prepare("SELECT position FROM cursors WHERE stream GLOB 'pending:*'").all());
  const before = pending();
  for (const row of [{}, { id: ' ' }, { id: 123 }]) {
    x.web.set('slack.com/api/users.conversations', {
      type: 'application/json',
      body: JSON.stringify({ ok: true, channels: [{ id: 'C0PLAN' }, row] }),
    });
    x.there.refuse({ error: 'channel_is_limited_access' }, { when: /conversations\.info/ });
    await assert.rejects(read(), /confirm membership/);
    assert.deepEqual(pending(), before);
    const { digest } = await read();
    assert.deepEqual(
      digest.threads.map((th) => th.channelId),
      ['C0TEAM'],
    );
  }
  const room = x.there.rooms.get('C0TEAM') ?? assert.fail();
  room.members = [DANA];
  assert.deepEqual((await read()).digest.unreadable, ['C0TEAM']);
  const retired = JSON.parse(String(pending()[0]?.['position'])) as Record<string, JsonObject>;
  for (const key of ['starts', 'ranges', 'made']) assert.equal(retired[key]?.['C0TEAM'], undefined);
});

test('digest.interrupted_gate: a failed check keeps unread work except the confirmed departures', async (t) => {
  const { x, account } = await ready(t);
  for (let n = 0; n < 2003; n += 1) x.there.room(`C8${n}`, `room-${n}`, [OWNER, DANA]);
  const room = x.there.rooms.get('C82000') ?? assert.fail();
  const other = x.there.rooms.get('C82002') ?? assert.fail();
  const channels = [room.id, other.id, 'C82001', 'D0DANA'];
  const before = await unread(x, account, null, { channels });
  const input = startGate(x, before.state);
  room.members = [DANA];
  other.members = [DANA];
  for (const id of channels) x.there.say(id, DANA, '<@U0SAM> Are you there?');
  x.there.before = (method) => {
    if (method === 'conversations.info' && x.there.asked.at(-1)?.args['channel'] === 'C82001')
      x.there.refuse({ error: 'unknown_error' });
  };
  const check = x.slackPort.unread.gate(input, { account, channels });
  await assert.rejects(x.soon(check), { code: 'provider_error' });
  x.there.mends();
  room.members.push(OWNER);
  other.members.push(OWNER);
  await x.clock.advance(MINUTE);
  const saved = x.read((r) => stateOf(r, { bot: 'primary', slug: 'missed' })) as Json;
  const next = await unread(x, account, saved, { channels });
  const run = runWith(x, next.state);
  const { digest } = await x.soon(x.slackPort.unread.read(run, idOf(next.state)));
  assert.deepEqual(digest.threads.map((th) => th.channelId).sort(), ['C82001', 'D0DANA']);
});
