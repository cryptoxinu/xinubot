import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BotRecord } from '@xinu/proto';
import { validatePushBody, validatePushSealed } from '@xinu/proto/validators';
import { writeRow } from '../../src/computers/rows.ts';
import { Apns, MAX_PAYLOAD } from '../../src/gateway/push/apns.ts';
import { guestStep } from '../../src/store/guests.ts';
import { putCard, question } from '../support/cards.ts';
import { pushLab } from '../support/push-lab.ts';
import { until } from '../support/scripted-client.ts';

const picture = 'ab'.repeat(32);
const bot: BotRecord = {
  slug: 'primary',
  name: 'Meadow',
  state: 'active',
  primary: true,
  spaces: ['work'],
  look: { shape: 'egg', colour: 'leaf', picture },
};

test('push: only the box names the bot and its current picture, even on a retry', async (t) => {
  let current = bot;
  const x = await pushLab(t, { wire: (h) => h.provide('botList', { list: () => [current] }) });
  x.apple.next.push({ status: 500, reason: 'InternalServerError' });
  const thread = x.g.thread();
  const card = putCard(x.g, thread, question('Which one?'));
  const [first] = await x.told(1);
  assert.ok(validatePushBody(first));
  assert.deepEqual([first.title, first.bot, first.picture], ['Meadow has a question', 'primary', picture]);
  const out = x.apple.alerts[0] ?? assert.fail();
  assert.deepEqual(Object.keys(out.payload).sort(), ['aps', 'x']);
  assert.ok(validatePushSealed(out.payload['x']));
  assert.deepEqual(out.payload['aps'], {
    alert: { title: 'Xinu Bot', body: 'Open the app to see it' },
    'mutable-content': 1,
    sound: 'default',
    'interruption-level': 'time-sensitive',
  });
  assert.doesNotMatch(JSON.stringify(out.headers), /Meadow|primary/);
  assert.ok(!JSON.stringify(out.headers).includes(picture));

  const replacement = 'cd'.repeat(32);
  // Where there is a small copy the notice takes that.
  current = { ...bot, look: { shape: 'egg', colour: 'leaf', picture, small: replacement } };
  await x.g.clock.advance(5000);
  assert.equal((await x.told(2))[1]?.picture, replacement);
  current = { ...bot, look: { shape: 'egg', colour: 'leaf' } };
  await x.g.host.port('notify').cardAgain(card, 'another-delivery');
  const again = (await x.told(3))[2] ?? assert.fail();
  assert.equal(again.bot, bot.slug);
  assert.ok(!('picture' in again));
  const log = x.g.f.lines.join('\n');
  assert.ok(!log.includes(picture) && !log.includes(replacement));
});

test('push: only a successful answer shows the done pose, even when a stopped run has words', async (t) => {
  const x = await pushLab(t, { wire: (h) => h.provide('botList', { list: () => [bot] }) });
  const outcomes = [
    ['failed', 'I could not finish.'],
    ['out_of_budget', undefined],
    ['outcome_unknown', undefined],
    ['succeeded', 'Finished.'],
  ] as const;
  for (const [i, [state, words]] of outcomes.entries()) {
    const thread = x.g.thread();
    x.ends(x.run(thread), words, state);
    const answer = (await x.told(i + 1))[i];
    assert.ok(validatePushBody(answer));
    assert.deepEqual(
      [answer.kind, answer.bot, answer.url],
      ['answer', bot.slug, `xinubot://thread/${thread}`],
    );
    assert.equal(answer.body, words ?? 'It stopped before it was done.');
    if (state === 'succeeded') assert.equal(answer.picture, picture);
    else assert.ok(!('picture' in answer), state);
  }
});

test('push: a bot waiting for its computer keeps its name without the needs pose', async (t) => {
  const x = await pushLab(t, { wire: (h) => h.provide('botList', { list: () => [bot] }) });
  const computer = 'cmp_scripted_work';
  const run = x.run(x.g.thread());
  x.g.host.store.tx((tx) =>
    writeRow(
      tx,
      computer,
      { gen: 1, since: 0, barred: true, closed: true, runs: [run], name: 'Work browser', bot: bot.slug },
      x.g.clock.now(),
    ),
  );
  x.g.host.port('notify').askBack({ computer, gen: 1, space: 'work', bot: bot.slug });
  const [notice] = await x.told(1);
  assert.ok(validatePushBody(notice));
  assert.deepEqual(
    [notice.kind, notice.bot, notice.title, notice.url],
    ['hand_back', bot.slug, 'Hand back to Meadow?', `xinubot://computer/${computer}`],
  );
  assert.ok(!('picture' in notice));
});
for (const change of ['hidden', 'replaced', 'removed'])
  test(`push: picture ${change} while the queue and a resend wait for the key`, async (t) => {
    let current = bot;
    const x = await pushLab(t, { wire: (h) => h.provide('botList', { list: () => [current] }) });
    const thread = x.g.thread();
    const first = putCard(x.g, thread, question());
    assert.equal((await x.told(1))[0]?.picture, picture);

    const key = Promise.withResolvers<void>();
    const ready = t.mock.method(Apns.prototype, 'ready', () => key.promise);
    const queued = putCard(x.g, thread, question('Which day?'));
    const row = x.g.rows(
      "SELECT id FROM pushes WHERE subject = ? AND state = 'waiting'",
      `card:${queued}`,
    )[0];
    const notify = x.g.host.port('notify');
    const again = notify.cardAgain(first, 'resend');
    const replacement = 'cd'.repeat(32);
    try {
      assert.equal(ready.mock.callCount(), 2);
      if (change === 'hidden')
        await x.phone.putState('roster', { sections: [], pinned: [], hidden: [bot.slug] });
      else {
        const look = { shape: 'egg', colour: 'leaf' };
        current = { ...bot, look: change === 'removed' ? look : { ...look, picture: replacement } };
      }
    } finally {
      key.resolve();
    }

    assert.deepEqual(await again, []);
    assert.deepEqual(await notify.cardAgain(first, 'resend'), []);
    const [, said] = await x.told(2);
    assert.ok(validatePushBody(said));
    assert.deepEqual([said.cardId, said.body], [queued, 'Which day?']);
    if (change === 'hidden') {
      assert.equal(said.title, 'Xinu Bot has a question');
      assert.ok(!('bot' in said) && !('picture' in said));
    } else {
      assert.equal(said.bot, bot.slug);
      assert.equal(said.picture, change === 'removed' ? undefined : replacement);
    }
    await until(() => x.g.rows("SELECT 1 FROM pushes WHERE state = 'sent' AND tries = 0").length === 2);
    assert.deepEqual(
      x.apple.alerts.map((p) => p.headers['apns-collapse-id']),
      [first, queued],
    );
    assert.equal(x.apple.alerts[1]?.headers['apns-id'], row?.['id']);
  });

for (const path of ['queue', 'resend'])
  for (const change of ['hidden', 'replaced', 'removed', 'ended'])
    test(`push: ${path} checks the notice again after a provider refresh (${change})`, async (t) => {
      let current = bot;
      const x = await pushLab(t, { wire: (h) => h.provide('botList', { list: () => [current] }) });
      const thread = x.g.thread();
      const first = putCard(x.g, thread, question());
      await x.told(1);
      await until(() => x.g.rows("SELECT 1 FROM pushes WHERE state = 'sent'").length === 1);
      const notify = x.g.host.port('notify');
      // Hold the refresh itself so a check before the wait would still see the old picture.
      const source = x.g.host.port('secretSource');
      const get = source.get.bind(source);
      const wait = Promise.withResolvers<void>();
      const refresh = t.mock.method(source, 'get', async (name: string) => {
        if (name === 'push.apns') await wait.promise;
        return get(name);
      });
      x.apple.next.push({ status: 403, reason: 'ExpiredProviderToken' });
      const card = path === 'queue' ? putCard(x.g, thread, question()) : first;
      const again = path === 'resend' ? notify.cardAgain(card, 'retry') : null;
      const row = () => x.g.rows('SELECT id, state, tries FROM pushes WHERE subject = ?', `card:${card}`)[0];
      const id = row()?.['id'];
      const replacement = 'cd'.repeat(32);
      try {
        await until(() => refresh.mock.calls.some((c) => c.arguments[0] === 'push.apns'), 'provider refresh');
        assert.equal(row()?.['state'], 'sending');
        if (change === 'ended') x.g.host.store.tx((tx) => tx.updateCard(card, { state: 'superseded' }));
        else if (change === 'hidden')
          await x.phone.putState('roster', { sections: [], pinned: [], hidden: [bot.slug] });
        else {
          const look = { shape: 'egg', colour: 'leaf' };
          current = { ...bot, look: change === 'removed' ? look : { ...look, picture: replacement } };
        }
      } finally {
        wait.resolve();
      }
      if (again !== null) {
        const sent = await again;
        assert.deepEqual(
          sent.map((d) => d.deviceId),
          change === 'ended' ? [] : [x.phone.id],
        );
        assert.deepEqual(await notify.cardAgain(card, 'retry'), sent);
      }
      if (change === 'ended') {
        await x.calm();
        assert.equal(x.apple.alerts.length, 2);
        assert.equal(row()?.['state'], path === 'queue' ? 'ended' : 'taken_back');
        return;
      }
      const [, original, retry] = await x.told(3);
      assert.equal(original?.picture, picture);
      assert.ok(validatePushBody(retry));
      assert.equal(retry.cardId, card);
      if (change === 'hidden') {
        assert.equal(retry.title, 'Xinu Bot has a question');
        assert.ok(!('bot' in retry) && !('picture' in retry));
      } else {
        assert.equal(retry.bot, bot.slug);
        assert.equal(retry.picture, change === 'removed' ? undefined : replacement);
      }
      await until(() => row()?.['state'] === 'sent');
      assert.deepEqual(row(), { id, state: 'sent', tries: 0 });
      const requests = x.apple.alerts.slice(1);
      const sentId = requests[0]?.headers['apns-id'];
      if (path === 'queue') assert.equal(sentId, id);
      assert.deepEqual(
        requests.map((p) => [p.headers['apns-id'], p.headers['apns-collapse-id']]),
        [
          [sentId, card],
          [sentId, card],
        ],
      );
    });

test('push: a guest speaks for itself in the original talk, within the size Apple takes', async (t) => {
  const guest = { ...bot, slug: 'g'.repeat(64), primary: false, name: '🌱'.repeat(80) };
  const hostBot = { ...bot, look: { shape: 'egg', colour: 'leaf' } };
  const x = await pushLab(t, { wire: (h) => h.provide('botList', { list: () => [hostBot, guest] }) });
  const talk = x.g.thread();
  const host = x.run(talk);
  const run = x.run(x.g.thread(), { source: 'bot', parent: host, link: 'consult' });
  x.g.host.store.tx((tx) =>
    tx
      .prepare('UPDATE runs SET bot = ?, link_step = ? WHERE id = ?')
      .run([guest.slug, guestStep(`msg_${'0'.repeat(26)}`, guest.slug), run]),
  );
  // Each of these takes six bytes in JSON, so even a single line has to be cut to fit.
  x.ends(run, '\u0001'.repeat(400));
  const [answer] = await x.told(1);
  assert.ok(validatePushBody(answer));
  assert.deepEqual(
    [answer.bot, answer.picture, answer.url],
    [guest.slug, picture, `xinubot://thread/${talk}`],
  );
  assert.match(answer.body, /…$/);
  assert.ok(Buffer.byteLength(JSON.stringify(x.apple.alerts[0]?.payload)) <= MAX_PAYLOAD);
});

test('push: a visible talk does not expose a guest in a thread private to another device', async (t) => {
  const x = await pushLab(t, { wire: (h) => h.provide('botList', { list: () => [bot] }) });
  const other = await x.add('cli');
  const [joined] = await x.told(1);
  assert.ok(joined && !('bot' in joined) && !('picture' in joined));
  const host = x.run(x.g.thread());
  const own = x.g.thread({ privateTo: other.id });
  const run = x.run(own, { source: 'bot', parent: host, link: 'consult' });
  x.g.host.store.tx((tx) =>
    tx
      .prepare('UPDATE runs SET link_step = ? WHERE id = ?')
      .run([guestStep(`msg_${'0'.repeat(26)}`, bot.slug), run]),
  );
  x.ends(run, 'Only there.');
  await x.calm();
  assert.equal(x.apple.alerts.length, 1);
});

test('push: system notices and bots absent, archived or hidden carry no identity', async (t) => {
  let roster = [bot];
  const x = await pushLab(t, { wire: (h) => h.provide('botList', { list: () => roster }) });
  const thread = x.g.thread();
  putCard(x.g, thread, {
    kind: 'notice',
    body: { code: 'audit_broken', text: 'Check the record.', actions: ['ack'] },
  });
  await x.told(1);
  roster = [];
  x.ends(x.run(thread), 'Done.');
  await x.told(2);
  roster = [{ ...bot, state: 'archived' }];
  putCard(x.g, thread, question());
  await x.told(3);
  roster = [bot];
  await x.phone.putState('roster', { sections: [], pinned: [], hidden: [bot.slug] });
  putCard(x.g, thread, question());
  const said = await x.told(4);
  for (const body of said) {
    assert.ok(validatePushBody(body));
    assert.ok(!('bot' in body) && !('picture' in body));
    assert.doesNotMatch(body.title, /Meadow|primary/);
  }
});

test('push: a direct caller cannot supply a bot or picture', async (t) => {
  const x = await pushLab(t, { wire: (h) => h.provide('botList', { list: () => [bot] }) });
  const message = { kind: 'notice', title: 'Xinu Bot', body: 'Look here.', url: 'xinubot://mac' };
  for (const fields of [{ bot: bot.slug }, { picture }]) {
    await assert.rejects(
      x.g.host.port('push').send(
        x.phone.id,
        { ...message, ...fields },
        {
          level: 'active',
          expiresAt: x.g.clock.now() + 60_000,
        },
      ),
      { code: 'invalid_argument' },
    );
  }
  assert.equal(x.apple.got.length, 0);
});
