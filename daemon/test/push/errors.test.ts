import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ApprovalCard } from '@xinu/proto';
import { putCard, question } from '../support/cards.ts';
import { PUSH_SECRET } from '../support/fake-push.ts';
import { pushLab } from '../support/push-lab.ts';
import { sample } from '../support/routes.ts';
import { until } from '../support/scripted-client.ts';

const SECOND = 1000;

test('PushErrors: an address that Apple gave up is forgotten, and a newer one of the phone stays', async (t) => {
  const x = await pushLab(t);
  const thread = x.g.thread();
  x.apple.next.push({ status: 410, reason: 'Unregistered', timestamp: x.g.clock.now() - 60 * SECOND });
  putCard(x.g, thread, question());
  await x.told(1);
  assert.equal(x.g.rows('SELECT 1 FROM push_tokens').length, 1, 'registered after Apple gave it up');
  x.apple.next.push({ status: 410, reason: 'Unregistered', timestamp: x.g.clock.now() + SECOND });
  putCard(x.g, thread, question());
  await x.told(2);
  assert.deepEqual(x.g.rows('SELECT * FROM push_tokens'), []);
  putCard(x.g, thread, question());
  await x.calm();
  assert.equal(x.apple.alerts.length, 2);
  assert.deepEqual(x.g.rows("SELECT state FROM cards WHERE state <> 'open'"), []);
});

test('PushErrors: a token that Apple no longer takes is made anew once', async (t) => {
  const x = await pushLab(t);
  const thread = x.g.thread();
  putCard(x.g, thread, question());
  await x.told(1);
  await x.g.clock.advance(5 * SECOND);
  x.apple.next.push({ status: 403, reason: 'ExpiredProviderToken' });
  putCard(x.g, thread, question());
  await x.told(3);
  const tokens = x.apple.alerts.map((a) => String(a.headers.authorization));
  assert.equal(tokens[0], tokens[1]);
  assert.notEqual(tokens[1], tokens[2]);
  assert.equal(x.apple.alerts[1]?.headers['apns-id'], x.apple.alerts[2]?.headers['apns-id']);
  x.apple.next.push(
    { status: 403, reason: 'InvalidProviderToken' },
    { status: 403, reason: 'InvalidProviderToken' },
  );
  putCard(x.g, thread, question());
  await x.told(5);
  assert.match(JSON.stringify(await x.phone.call('GET', '/health')), /Apple does not accept the push key/);
});

test('PushErrors: it is tried again after the time Apple names, or later each time, until its end', async (t) => {
  const x = await pushLab(t);
  const thread = x.g.thread();
  x.apple.next.push({ status: 429, reason: 'TooManyRequests', retryAfter: 90 });
  const expiresAt = x.g.clock.now() + 20 * 60 * SECOND;
  putCard(x.g, thread, { kind: 'approval', body: { ...sample<ApprovalCard>('ApprovalCard'), expiresAt } });
  await x.told(1);
  await x.g.clock.advance(89 * SECOND);
  await x.calm();
  assert.equal(x.apple.alerts.length, 1);
  x.apple.next.push(...Array.from({ length: 50 }, () => ({ status: 503, reason: 'ServiceUnavailable' })));
  await x.g.clock.advance(SECOND);
  await x.told(2);
  for (let i = 0; i < 40; i++) {
    await x.g.clock.advance(30 * SECOND);
    await x.calm();
  }
  const tries = x.apple.alerts.length;
  assert.ok(tries >= 6 && tries <= 10, `${String(tries)} tries in 20 minutes`);
  assert.deepEqual(x.g.rows('SELECT state, reason FROM pushes'), [{ state: 'ended', reason: 'expired' }]);
  assert.equal(new Set(x.apple.alerts.map((a) => a.headers['apns-id'])).size, 1);
});

test('PushErrors: one that broke off goes again in the same place on the screen', async (t) => {
  const x = await pushLab(t);
  x.apple.next.push('drop');
  const card = putCard(x.g, x.g.thread(), question());
  await x.told(1);
  await x.g.clock.advance(10 * SECOND);
  await x.told(2);
  assert.deepEqual(
    x.apple.alerts.map((a) => a.headers['apns-collapse-id']),
    [card, card],
  );
  assert.deepEqual(x.g.rows('SELECT state, tries FROM pushes'), [{ state: 'sent', tries: 1 }]);
});

test('PushErrors: without a push key it waits, says so, and goes out once there is one', async (t) => {
  const x = await pushLab(t);
  x.secret.text = null;
  putCard(x.g, x.g.thread(), question());
  await x.calm();
  assert.equal(x.apple.got.length, 0);
  assert.match(JSON.stringify(await x.phone.call('GET', '/health')), /there is no push key yet/);
  x.secret.text = PUSH_SECRET;
  await x.g.clock.advance(60 * SECOND);
  await x.told(1);
  assert.doesNotMatch(JSON.stringify(await x.phone.call('GET', '/health')), /push key/);
});

test('PushErrors: an answer that comes while it goes out takes it away again', async (t) => {
  const x = await pushLab(t);
  let go = (): void => undefined;
  x.apple.next.push({ later: new Promise((done) => (go = done)) });
  const card = putCard(x.g, x.g.thread(), question());
  await until(() => x.apple.alerts.length > 0);
  x.g.host.store.tx((t2) => t2.updateCard(card, { state: 'resolved', resolvedBy: null }));
  go();
  await until(() => x.g.rows("SELECT 1 FROM pushes WHERE state = 'taken_back'").length > 0);
  await x.g.clock.advance(SECOND);
  await until(() => x.apple.quiet.length > 0);
  const [quiet] = x.apple.quiet;
  assert.ok(quiet !== undefined);
  assert.deepEqual((await x.open(quiet)).ids, [card]);
});
