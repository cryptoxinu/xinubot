import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ApprovalCard } from '@xinu/proto';
import { putCard, question } from '../support/cards.ts';
import { type PushLab, pushLab } from '../support/push-lab.ts';
import { sample } from '../support/routes.ts';
import { type ScriptedDevice, until } from '../support/scripted-client.ts';

test('cardAgain: under one delivery id it goes out once, and a late repeat has the first receivers and times', async (t) => {
  const x = await pushLab(t);
  const second = await x.add('phone');
  await x.register(second);
  await x.told(1);
  const card = putCard(x.g, x.g.thread(), question());
  await x.told(3);
  const notify = x.g.host.port('notify');
  const first = await notify.cardAgain(card, 'delivery-1');
  assert.deepEqual(new Set(first.map((f) => f.deviceId)), new Set([x.phone.id, second.id]));
  assert.deepEqual(new Set(first.map((f) => f.at)), new Set([x.g.clock.now()]));
  assert.equal(x.apple.alerts.length, 5);
  await x.g.clock.advance(3_600_000);
  await x.phone.change('POST', `/devices/${second.id}/revoke`);
  await x.told(6);
  assert.deepEqual(await notify.cardAgain(card, 'delivery-1'), first);
  await x.g.restart();
  await x.g.host.need('push');
  assert.deepEqual(await x.g.host.port('notify').cardAgain(card, 'delivery-1'), first);
  assert.equal(x.apple.alerts.length, 6);
  assert.deepEqual(
    (await x.g.host.port('notify').cardAgain(card, 'delivery-2')).map((f) => f.deviceId),
    [x.phone.id],
  );
});

test('cardAgain: an approval goes only to a phone that can approve, and one that Apple refused is no receiver', async (t) => {
  const x = await pushLab(t);
  const body = { ...sample<ApprovalCard>('ApprovalCard'), expiresAt: x.g.clock.now() + 3_600_000 };
  const card = putCard(x.g, x.g.thread(), { kind: 'approval', body });
  await x.told(1);
  x.apple.next.push({ status: 400, reason: 'BadTopic' });
  assert.deepEqual(await x.g.host.port('notify').cardAgain(card, 'd1'), []);
  assert.deepEqual(await x.g.host.port('notify').cardAgain(card, 'd1'), []);
  assert.equal(x.apple.alerts.length, 2);
  assert.equal((await x.g.host.port('notify').cardAgain(card, 'd2')).length, 1);
});

/** Each with how many pushes without a sound go out before the notice is there: a forgotten one does not wait. */
const ENDS: [string, number, (x: PushLab, card: string, by: ScriptedDevice) => Promise<unknown>][] = [
  ['answered', 1, (_x, card, by) => by.answer(card, { option: 'the red one' })],
  [
    'forgotten',
    2,
    (x, card) => {
      x.forgets([card]);
      return Promise.resolve();
    },
  ],
];
for (const [how, before, ends] of ENDS)
  test(`cardAgain: what is ${how} while Apple is slow is taken back when it arrived`, async (t) => {
    const x = await pushLab(t);
    const cli = await x.add('cli');
    await x.told(1);
    const card = putCard(x.g, x.g.thread(), question());
    await x.told(2);
    await cli.change('POST', `/cards/${card}/seen`);
    await x.g.clock.advance(1000);
    await until(() => x.apple.quiet.length === 1);
    const { promise, resolve } = Promise.withResolvers<void>();
    x.apple.next.push({ later: promise });
    const going = x.g.host.port('notify').cardAgain(card, 'd1');
    await until(() => x.apple.alerts.length === 3);
    // The app is open: its stream tells it of the end, before the notice is there.
    await x.phone.sync();
    await x.phone.resume();
    await until(() => x.g.host.port('presence').connected(x.phone.id));
    await ends(x, card, cli);
    await x.g.clock.advance(1000);
    await until(() => x.apple.quiet.length === before);
    resolve();
    assert.equal((await going).length, 1);
    await x.g.clock.advance(1000);
    await until(() => x.apple.quiet.length === before + 1);
    const last = x.apple.quiet.at(-1);
    assert.ok(last !== undefined);
    assert.deepEqual((await x.open(last)).ids, [card]);
    assert.deepEqual(x.g.rows('SELECT state FROM pushes WHERE subject = ?', `card:${card}`), [
      { state: 'taken_back' },
    ]);
  });

test('cardAgain: one that was answered before it goes out does not go, and a refused one leaves all as it was', async (t) => {
  const x = await pushLab(t);
  const thread = x.g.thread();
  const [card, other] = [putCard(x.g, thread, question('A?')), putCard(x.g, thread, question('B?'))];
  await x.told(2);
  const states = (): unknown[] =>
    x.g.rows("SELECT state FROM pushes WHERE subject LIKE 'card:%' ORDER BY rowid").map((r) => r['state']);
  x.apple.next.push({ status: 400, reason: 'BadTopic' });
  assert.deepEqual(await x.g.host.port('notify').cardAgain(card, 'd1'), []);
  assert.deepEqual(states(), ['sent', 'sent']);
  // It has its claim, and the key was not there yet.
  const going = x.g.host.port('notify').cardAgain(other, 'd2');
  x.g.host.store.tx((t2) => t2.updateCard(other, { state: 'superseded' }));
  assert.deepEqual(await going, []);
  assert.equal(x.apple.alerts.length, 3);
  assert.deepEqual(states(), ['sent', 'taken_back']);
});
