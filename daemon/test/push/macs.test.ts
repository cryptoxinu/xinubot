import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ApprovalCard, NoticeGone, NoticeShow } from '@xinu/proto';
import { GOT_MS } from '../../src/gateway/push/macs.ts';
import type { Sender } from '../../src/gateway/push/sender.ts';
import { noticeOf } from '../../src/gateway/push/words.ts';
import { cardRecord } from '../../src/store/index.ts';
import { putCard, question } from '../support/cards.ts';
import { type PushLab, pushLab } from '../support/push-lab.ts';
import { sample } from '../support/routes.ts';
import { type ScriptedDevice, until } from '../support/scripted-client.ts';

const HOUR = 3_600_000;

/** The app of this Mac runs. `isDeaf`: what comes is never confirmed, as on a Mac whose lid has just closed. */
async function listen(mac: ScriptedDevice, isDeaf = false): Promise<void> {
  mac.loses = (frame) => {
    if (frame['type'] === 'show' && !isDeaf)
      mac.ws?.send(JSON.stringify({ type: 'got', id: frame['id'] ?? '' }));
    return false;
  };
  const before = mac.frames('ping').length;
  await mac.connect({ path: '/notices' });
  await until(() => mac.frames('ping').length > before, 'the first word');
}
/** It returns when the daemon has noticed. */
async function sleeps(x: PushLab, mac: ScriptedDevice): Promise<void> {
  const { macs } = x.g.host.port('push') as Sender;
  mac.drop();
  await until(() => !macs.isOpen(mac.id), 'the end of the line');
}
const shown = (mac: ScriptedDevice): NoticeShow[] =>
  mac.frames('show').map((f) => f.frame as unknown as NoticeShow);
const gone = (mac: ScriptedDevice): string[] =>
  mac.frames('gone').flatMap((f) => (f.frame as unknown as NoticeGone).notices);
const badge = (mac: ScriptedDevice): unknown => mac.frames('badge').at(-1)?.frame['badge'];
const states = (x: PushLab, mac: ScriptedDevice): unknown[] =>
  x.g.rows('SELECT state FROM pushes WHERE device_id = ? ORDER BY rowid', mac.id).map((r) => r['state']);

test('push.macs: a Mac whose app runs is told once, takes away what ended, and has the number', async (t) => {
  const x = await pushLab(t);
  const mac = await x.add('mac');
  await x.told(1);
  await listen(mac);
  const thread = x.g.thread();
  const card = putCard(x.g, thread, question('Which hotel in Porto?'));
  await until(() => shown(mac).length === 1);
  const [one] = shown(mac);
  assert.deepEqual(
    [one?.notice, one?.level, one?.body.kind, one?.body.body, one?.body.cardId, one?.body.badge],
    [card, 'time_sensitive', 'question', 'Which hotel in Porto?', card, 1],
  );
  assert.equal(one?.body.url, `xinubot://thread/${thread}/card/${card}`);
  await until(() => states(x, mac)[0] === 'sent');
  // The phone hears of it as before.
  await x.told(2);
  await x.phone.answer(card, { option: 'the red one' });
  await until(() => badge(mac) === 0);
  await x.g.clock.advance(1000);
  await until(() => gone(mac).includes(card));

  await x.g.restart();
  await x.g.host.need('push');
  await listen(mac);
  await x.calm();
  assert.equal(shown(mac).length, 1);
  assert.doesNotMatch(x.g.f.lines.join('\n'), /Porto/);
});

test('push.macs: what comes while a Mac sleeps waits for it, and what ended meanwhile goes away first', async (t) => {
  const x = await pushLab(t);
  const mac = await x.add('mac');
  await listen(mac);
  const thread = x.g.thread();
  const seen = putCard(x.g, thread, question('A?'));
  await until(() => shown(mac).length === 1);
  await until(() => states(x, mac)[0] === 'sent');
  await sleeps(x, mac);
  const [answered, open] = [putCard(x.g, thread, question('B?')), putCard(x.g, thread, question('C?'))];
  const run = x.run(thread);
  x.ends(run, 'It is booked.');
  for (const card of [seen, answered]) await x.phone.answer(card, { option: 'the red one' });
  await x.g.clock.advance(HOUR);
  assert.deepEqual(states(x, mac), ['taken_back', 'ended', 'waiting', 'waiting']);

  const before = mac.frames().length;
  await listen(mac);
  await until(() => shown(mac).length === 3);
  const [, ...news] = shown(mac);
  // What waits for the owner still rings after the night. An answer that is an hour old does not.
  assert.deepEqual(
    news.map((n) => [n.notice, n.level]),
    [
      [open, 'time_sensitive'],
      [thread, 'passive'],
    ],
  );
  const order = mac
    .frames()
    .slice(before)
    .map((f) => f.frame['type']);
  assert.deepEqual(gone(mac), [seen]);
  assert.ok(order.indexOf('gone') < order.indexOf('show'), JSON.stringify(order));
});

test('push.macs: without the word of the app that it has one, it comes again', async (t) => {
  const x = await pushLab(t);
  const mac = await x.add('mac');
  await listen(mac, true);
  const thread = x.g.thread();
  const [card, ended] = [putCard(x.g, thread, question('A?')), putCard(x.g, thread, question('B?'))];
  await until(() => shown(mac).length === 2);
  await x.phone.answer(ended, { option: 'the red one' });
  await x.g.clock.advance(GOT_MS);
  await until(() => mac.closed !== null);
  assert.equal(mac.closed?.code, 4408);
  await until(() => !states(x, mac).includes('sending'));
  await listen(mac);
  await x.g.clock.advance(5000);
  await until(() => shown(mac).length === 3);
  assert.equal(shown(mac)[2]?.notice, card);
  // It may stand there, so it goes, though nobody knows that it came.
  assert.deepEqual(gone(mac), [ended]);
  await until(() => states(x, mac)[0] === 'sent');

  // The daemon ended while one was on its way.
  await sleeps(x, mac);
  x.g.host.store.tx((tx) =>
    tx
      .prepare("UPDATE pushes SET state = 'sending' WHERE device_id = ? AND notice_id = ?")
      .run([mac.id, card]),
  );
  await x.g.restart();
  await x.g.host.need('push');
  await listen(mac);
  await until(() => shown(mac).length === 4);
  assert.equal(shown(mac)[3]?.notice, card);
});

test('push.macs: a Mac that sleeps holds up no phone', async (t) => {
  const x = await pushLab(t);
  const mac = await x.add('mac');
  await x.told(1);
  await listen(mac);
  await sleeps(x, mac);
  x.g.host.store.tx((tx) =>
    tx
      .prepare(
        `WITH RECURSIVE many(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM many WHERE n < 300)
         INSERT INTO pushes (id, device_id, subject, notice_id, level, state, due_at, expires_at, created_at)
         SELECT 'old-' || n, ?1, 'card:old-' || n, 'old-' || n, 'active', 'waiting', 0, ?2, 0 FROM many`,
      )
      .run([mac.id, x.g.clock.now() + HOUR]),
  );
  putCard(x.g, x.g.thread(), question());
  await until(() => x.apple.alerts.length === 2);
  assert.deepEqual([...new Set(states(x, mac))], ['waiting']);
});

test('push.macs: a reminder that a Mac holds rings there by itself, and goes when it is over', async (t) => {
  const held = new Set<string>();
  const x = await pushLab(t, {
    wire: (h) =>
      h.provide('heldFirings', {
        speaks: (deviceId) => held.has(deviceId),
        distrust: (_, deviceId) => void held.delete(deviceId),
        ...{ outdated: () => [], waits: () => null, knows: () => undefined, instead: () => null },
      }),
  });
  const mac = await x.add('mac');
  await listen(mac);
  held.add(mac.id);
  const body = {
    ...{ bot: 'atlas', slug: 'r-water', firingId: 'rem:atlas/r-water:t:1', text: 'Water the plants' },
    dueAt: x.g.clock.now(),
  };
  const thread = x.g.thread();
  const card = putCard(x.g, thread, { kind: 'reminder', body });
  // The new Mac, and the reminder on the phone, which holds none.
  await x.told(2);
  assert.deepEqual([shown(mac), states(x, mac)], [[], ['waiting']]);
  await x.phone.change('POST', `/cards/${card}/seen`);
  await x.g.clock.advance(1000);
  await until(() => gone(mac).length === 1);
  const id = x.g.host.store.readTx((r) =>
    noticeOf(cardRecord(r.prepare('SELECT * FROM cards WHERE id = ?').get([card]) ?? assert.fail(card))),
  );
  assert.deepEqual(gone(mac), [id]);
  assert.deepEqual(states(x, mac), ['ended'], 'nothing is made up for once it is seen');

  // Whether it rang there nobody knows, so it is told after a while, and makes no sound where it stands.
  const cat = { ...body, slug: 'r-cat', firingId: 'rem:atlas/r-cat:t:1', dueAt: x.g.clock.now() };
  putCard(x.g, thread, { kind: 'reminder', body: cat });
  await x.told(3);
  assert.deepEqual(shown(mac), []);
  await x.g.clock.advance(2 * 60_000);
  await until(() => shown(mac).length === 1);
  assert.equal(shown(mac)[0]?.body.once, true);
});

test('push.macs: only a Mac listens, one that never did gets no rows, and none hears of a private talk', async (t) => {
  const x = await pushLab(t);
  await x.phone.connect({ path: '/notices' });
  await until(() => x.phone.closed !== null);
  assert.equal(x.phone.closed?.code, 1008);
  const [never, mac] = [await x.add('mac'), await x.add('mac')];
  await listen(mac);
  putCard(x.g, x.g.thread({ privateTo: x.phone.id }), question('Private?'));
  const card = putCard(x.g, x.g.thread(), question('For all?'));
  await until(() => shown(mac).length === 1);
  assert.equal(shown(mac)[0]?.notice, card);
  // The private one counts on the phone alone.
  assert.deepEqual([states(x, never), badge(mac)], [[], 1]);

  // Asked for once more, an approval goes to each device that can give it. A question may have been asked for here.
  const body = { ...sample<ApprovalCard>('ApprovalCard'), expiresAt: x.g.clock.now() + HOUR };
  const asks = putCard(x.g, x.g.thread(), { kind: 'approval', body });
  await until(() => shown(mac).length === 2);
  const notify = x.g.host.port('notify');
  const to = async (id: string, delivery: string): Promise<string[]> =>
    (await notify.cardAgain(id, delivery)).map((f) => f.deviceId).sort();
  assert.deepEqual(await to(asks, 'delivery-1'), [x.phone.id, mac.id].sort());
  assert.deepEqual(await to(card, 'delivery-2'), [x.phone.id]);
  assert.equal(shown(mac).length, 3);

  // A second line of the same Mac takes the place of the first.
  const first = mac.ws;
  let code = 0;
  first?.on('close', (c) => (code = c));
  await listen(mac);
  await until(() => code === 1001);
  // It ran for longer than the days for which one is told that does not listen, and those begin at its end.
  x.g.host.store.tx((tx) =>
    tx.prepare("UPDATE meta SET value = '1' WHERE key GLOB 'notices_heard:*'").run([]),
  );
  await sleeps(x, mac);
  const late = putCard(x.g, x.g.thread(), question('Late?'));
  await listen(mac);
  await until(() => shown(mac).at(-1)?.notice === late);
  // One that is revoked hears nothing more.
  await x.phone.change('POST', `/devices/${mac.id}/revoke`);
  await until(() => mac.closed !== null);
  assert.equal(mac.closed?.code, 4401);
});
