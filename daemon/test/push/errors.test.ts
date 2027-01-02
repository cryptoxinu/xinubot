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
  x.apple.next.push({ status: 403, reason: 'InvalidProviderToken' });
  putCard(x.g, thread, question());
  await x.told(4);
  assert.match(JSON.stringify(await x.phone.call('GET', '/health')), /Apple does not accept the push key/);
});

for (const change of ['token', 'key', 'revoked', 'unregistered', 'private', 'expired', 'refused again'])
  test(`PushRegistration: the phone registers during a provider refresh (${change})`, async (t) => {
    const x = await pushLab(t);
    const other = await x.add('cli');
    await x.told(1);
    const source = x.g.host.port('secretSource');
    const get = source.get.bind(source);
    const wait = Promise.withResolvers<void>();
    const refresh = t.mock.method(source, 'get', async (name: string) => {
      if (name === 'push.apns') await wait.promise;
      return get(name);
    });
    const refused = { status: 403, reason: 'ExpiredProviderToken' };
    x.apple.next.push(refused);
    const thread = x.g.thread();
    const expiresAt = x.g.clock.now() + (change === 'refused again' ? 60 : 1) * SECOND;
    const body = { ...sample<ApprovalCard>('ApprovalCard'), expiresAt };
    const card = putCard(x.g, thread, { kind: 'approval', body });
    const row = () => x.g.rows('SELECT id, state, tries FROM pushes WHERE subject = ?', `card:${card}`)[0];
    const id = row()?.['id'];
    const original = `token-of-${x.phone.id}`;
    const token = change === 'key' ? original : 'replacement-token';
    try {
      await until(() => refresh.mock.calls.some((c) => c.arguments[0] === 'push.apns'), 'provider refresh');
      assert.equal(row()?.['state'], 'sending');
      if (change === 'key') x.boxes.delete(x.phone.id);
      await x.register(x.phone, token);
      x.g.host.store.tx((tx) => {
        tx.updateCard(card, { body: { ...body, summary: 'The current request' } });
        if (change === 'revoked')
          tx.prepare("UPDATE devices SET state = 'revoked' WHERE id = ?").run([x.phone.id]);
        if (change === 'unregistered')
          tx.prepare('DELETE FROM push_tokens WHERE device_id = ?').run([x.phone.id]);
        if (change === 'private')
          tx.prepare('UPDATE threads SET private_to = ? WHERE id = ?').run([other.id, thread]);
      });
      if (change === 'expired') await x.g.clock.advance(SECOND);
      if (change === 'refused again') x.apple.next.push(refused);
    } finally {
      wait.resolve();
    }
    if (change === 'refused again') {
      await until(() => row()?.['state'] === 'waiting' && row()?.['tries'] === 2);
      assert.equal(x.apple.alerts.length, 3);
      await x.g.clock.advance(10 * SECOND);
    }
    const sent = change === 'token' || change === 'key' || change === 'refused again';
    await until(() => row()?.['state'] === (sent ? 'sent' : 'ended'));
    await x.calm();
    const requests = x.apple.alerts.slice(1);
    const tokens =
      change === 'refused again' ? [original, token, token] : sent ? [original, token] : [original];
    assert.deepEqual(
      requests.map((p) => [p.token, p.headers['apns-id'], p.headers['apns-collapse-id']]),
      tokens.map((address) => [address, id, card]),
    );
    if (sent) assert.equal((await x.open(requests.at(-1) ?? assert.fail())).body, 'The current request');
    else assert.equal(row()?.['tries'], 0);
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
  // Less than a request may take, so that no time limit passes while Apple is at work.
  for (let i = 0; i < 80; i++) {
    await x.g.clock.advance(15 * SECOND);
    await x.calm();
  }
  const tries = x.apple.alerts.length;
  assert.ok(tries >= 6 && tries <= 10, `${String(tries)} tries in 20 minutes`);
  assert.deepEqual(x.g.rows('SELECT state, reason FROM pushes'), [{ state: 'ended', reason: 'expired' }]);
  assert.equal(new Set(x.apple.alerts.map((a) => a.headers['apns-id'])).size, 1);
});

test('PushErrors: many refusals of one token make one new token, and no third within 20 minutes', async (t) => {
  const x = await pushLab(t);
  const thread = x.g.thread();
  const token = { status: 403, reason: 'ExpiredProviderToken' };
  x.apple.next.push(...Array.from({ length: 8 }, () => token));
  for (let i = 0; i < 8; i++) putCard(x.g, thread, question(`${String(i)}?`));
  await x.told(16);
  const used = (): number => new Set(x.apple.alerts.map((a) => a.headers.authorization)).size;
  assert.equal(used(), 2);
  x.apple.next.push(token);
  putCard(x.g, thread, question('Again?'));
  await x.calm();
  await x.g.clock.advance(5 * SECOND);
  await x.told(18);
  assert.equal(used(), 2);
});

test('PushErrors: a build that Apple takes no notices for is said on the health page, until one goes out', async (t) => {
  const x = await pushLab(t);
  const thread = x.g.thread();
  const health = async (): Promise<string> => JSON.stringify(await x.phone.call('GET', '/health'));
  assert.doesNotMatch(await health(), /push.key/);
  x.apple.next.push({ status: 400, reason: 'TopicDisallowed' });
  putCard(x.g, thread, question());
  await x.told(1);
  assert.match(await health(), /Apple takes no notices for this build of the app/);
  putCard(x.g, thread, question());
  await x.told(2);
  assert.doesNotMatch(await health(), /push.key/);
});

test('PushErrors: that there is no push key is known when a phone gives its address, and at the start', async (t) => {
  const x = await pushLab(t);
  const health = async (): Promise<string> => JSON.stringify(await x.phone.call('GET', '/health'));
  assert.doesNotMatch(await health(), /push.key/);
  x.secret.text = null;
  await x.g.restart();
  await x.g.host.need('push');
  await x.calm();
  assert.match(await health(), /there is no push key yet/);
  // The key that the owner adds is found without a notice.
  x.secret.text = PUSH_SECRET;
  await x.g.clock.advance(60 * SECOND);
  await x.calm();
  assert.doesNotMatch(await health(), /push.key/);
  x.secret.text = 'no key at all';
  await x.g.restart();
  await x.register(x.phone);
  await x.calm();
  assert.match(await health(), /the push key is not in the form/);
  assert.equal(x.apple.got.length, 0);
});

test('PushErrors: an open page hears that the push key is missing, and that it is there', async (t) => {
  const x = await pushLab(t);
  x.g.host.store.tx((t2) => t2.prepare('DELETE FROM push_tokens').run([]));
  x.secret.text = null;
  await x.g.restart();
  await x.g.host.need('push');
  const said = (): unknown[] =>
    x.g
      .rows("SELECT payload FROM events WHERE type = 'health.changed' ORDER BY seq")
      .map((r) => JSON.parse(String(r['payload'])) as { component: string; state: string })
      .filter((p) => p.component === 'push.key')
      .map((p) => p.state);
  // Without a phone nothing is missing. The first one gives its address after the page was read.
  await x.calm();
  assert.deepEqual(said(), []);
  await x.register(x.phone);
  await x.calm();
  assert.deepEqual(said(), ['degraded']);
  await x.g.clock.advance(60 * SECOND);
  await x.calm();
  assert.deepEqual(said(), ['degraded'], 'said once');
  x.secret.text = PUSH_SECRET;
  await x.g.clock.advance(60 * SECOND);
  await x.calm();
  assert.deepEqual(said(), ['degraded', 'ok']);
});

test('PushErrors: a key that is no point of the curve is no address', async (t) => {
  const x = await pushLab(t);
  for (const pushKey of ['key', Buffer.alloc(65, 4).toString('base64url')])
    await assert.rejects(x.register(x.phone, 'another', { pushKey }), /push key/);
  assert.equal(x.g.rows("SELECT 1 FROM push_tokens WHERE token = 'another'").length, 0);
});

test('PushErrors: without a push key it waits, says so, and goes out once there is one', async (t) => {
  const x = await pushLab(t);
  x.secret.text = null;
  await x.g.restart();
  await x.g.host.need('push');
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
