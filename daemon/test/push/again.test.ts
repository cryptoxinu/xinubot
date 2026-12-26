import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ApprovalCard } from '@xinu/proto';
import { putCard, question } from '../support/cards.ts';
import { pushLab } from '../support/push-lab.ts';
import { sample } from '../support/routes.ts';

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
