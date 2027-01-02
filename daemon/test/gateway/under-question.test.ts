import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject, RouteId, TextWorkOrder } from '@xinu/proto';
import { mountOrders } from '../../src/connectors/apple-messages/order-routes.ts';
import type { Helper } from '../../src/helper/client.ts';
import { WHILE_ASKED, type Way, wayOf } from '../../src/gateway/under-question.ts';
import { ACK, NOT_ME, cardOf, inbox, letIn, withThread } from '../support/newcomers.ts';
import { ALL, sample } from '../support/routes.ts';
import type { ScriptedDevice } from '../support/scripted-client.ts';

/** Before a device is known, or from a service. */
const UNPAIRED: ReadonlySet<string> = new Set<RouteId>([
  'POST /pair/complete',
  'POST /hello',
  'POST /pair/successor',
  'POST /recovery/proof',
  'POST /hooks/{hook}',
]);
const CHANGING = ALL.filter(({ id, route }) => route.method !== 'GET' && !UNPAIRED.has(id));

test('under_question.table: each route that changes something has its way while its device is asked about (R-530)', () => {
  // A route that is new in the inventory has to be decided here: taken back, named on the card, or refused.
  assert.deepEqual(Object.keys(WHILE_ASKED).sort(), CHANGING.map((r) => r.id).sort());
  const of = (way: Way): string[] => CHANGING.flatMap(({ id }) => (wayOf(id) === way ? [id] : []));
  assert.deepEqual(of('back').sort(), [
    'POST /blobs',
    'POST /blobs/join',
    'POST /blobs/parts',
    'POST /devices/enrol',
    'POST /memory/audience',
    'POST /models/agent',
    'POST /models/choice',
    'POST /models/everyone/apply',
    'POST /policy/pending',
    'POST /runs/{id}/steer',
    'POST /threads/{id}/messages',
  ]);
  // What every talk reads later, and what holds for every answer. Of one from Xinu Host, which waits for nothing, the card names it.
  assert.deepEqual(of('kept').sort(), [
    'POST /bots/{slug}/files',
    'POST /home/file',
    'POST /memory/facts',
    'POST /models/automatic',
    'POST /reminders/{bot}/{slug}/state',
    'POST /rules/{bot}/apply',
    'POST /runtime/install/{runtime}',
  ]);
  for (const id of [
    'POST /text-orders/{id}/sign',
    'POST /limits/raise',
    'POST /policy/confirm',
    'POST /mandates/pending',
    'POST /mandates/confirm',
    'PUT /automations/{bot}/{slug}',
    'POST /automations/enable',
    'POST /automations/ready/{id}',
    'POST /reminders',
    'POST /folders/{id}/close',
    'POST /memory/purge',
    'POST /resume',
    'DELETE /bots/{slug}',
    'POST /backup/run',
    'POST /restore/seen',
  ])
    assert.equal(wayOf(id as RouteId), 'refused', id);
  // One that nobody has decided waits, and what only reads never does.
  assert.equal(wayOf('POST /something/new' as RouteId), 'refused');
  assert.equal(wayOf('GET /inbox'), null);
  // But for what a set held, of which an unknown device is told nothing (R-564).
  assert.equal(wayOf('GET /restore'), 'refused');
  for (const { id } of ALL.filter(({ id }) => id.includes(' /exports')))
    assert.equal(wayOf(id), 'refused', id);
});

test('under_question.refused: what waits for the word of the owner is refused through the gateway, and nothing else is', async (t) => {
  const p = await withThread(t);
  const mac = await letIn(p, p.phone, 'mac', 'S');
  /** The routes that say to this device that the owner has to speak first. */
  const waiting = async (d: ScriptedDevice): Promise<string[]> => {
    const all: string[] = [];
    for (const { id, route, path } of CHANGING) {
      if (route.method === 'WS') continue;
      // No body fits any schema, so what is let through does nothing.
      const { body } = await d.raw(route.method, path, route.method === 'DELETE' ? null : { isWrong: true });
      if (!JSON.stringify(body).includes('First say on your other device')) continue;
      assert.equal(body['code'], 'policy_blocked', id);
      assert.equal(
        body['message'],
        'First say on your other device that this Mac is yours. Open “Needs you” on your phone',
      );
      all.push(id);
    }
    return all;
  };
  const refused = CHANGING.filter(
    ({ id, route }) => route.method !== 'WS' && ['refused', 'kept'].includes(wayOf(id) ?? ''),
  );
  assert.deepEqual(
    await waiting(mac),
    refused.map((r) => r.id),
  );
  // The device that let it in is the owner's own, and so is one whose code was read from Xinu Host itself.
  const told = await mac.raw('GET', '/restore');
  assert.equal(told.body['code'], 'policy_blocked');
  assert.match(JSON.stringify(told.body), /"message":"First say on your other device/);
  assert.deepEqual(await waiting(p.phone), []);
  const own = await p.add('phone');
  assert.deepEqual(await waiting(own), []);
  const screen = ALL.find((r) => r.id === 'WS /computer/{id}');
  await assert.rejects(mac.connect({ path: screen?.path ?? '' }), { code: 'policy_blocked' });

  await p.phone.answer(cardOf(p, mac), ACK);
  assert.deepEqual(await waiting(mac), []);
});

test('under_question.deeds: what a device did meanwhile is noted without its words, and forgotten with the OK', async (t) => {
  const p = await withThread(t);
  const mac = await letIn(p, p.phone, 'mac', 'S');
  const deeds = (): unknown[] => p.g.rows('SELECT device_id, route, what FROM device_deeds ORDER BY n');
  const opened = await mac.change('POST', '/threads', { bot: 'primary', space: 'work' });
  const { id } = opened['thread'] as JsonObject;
  // The owner's own phone is asked about by nobody.
  await p.phone.change('POST', '/threads', { bot: 'primary', space: 'work' });
  assert.deepEqual(deeds(), [{ device_id: mac.id, route: 'POST /threads', what: id }]);
  await p.phone.answer(cardOf(p, mac), ACK);
  assert.deepEqual(deeds(), []);
  await mac.change('POST', '/threads', { bot: 'primary', space: 'work' });
  assert.deepEqual(deeds(), []);
});

test('under_question.texts: the phone can stop a Mac order and an unconfirmed Mac can only stop a known order', async (t) => {
  const calls: unknown[] = [];
  const p = await withThread(t, {
    wire(h) {
      const call = (method: string, params: unknown) => {
        calls.push({ method, params });
        return Promise.resolve({});
      };
      h.provide('helper', { call } as unknown as Helper);
      mountOrders(h);
    },
  });
  const mac = await letIn(p, p.phone, 'mac');
  await p.phone.answer(cardOf(p, mac), ACK);
  const newcomer = await letIn(p, p.phone, 'mac', 'New Mac');
  const expiresAt = p.g.host.clock.now() + 60_000;
  const orders = [
    { ...sample<TextWorkOrder>('TextWorkOrder'), orderId: 'scores', deviceId: mac.id, expiresAt },
    { ...sample<TextWorkOrder>('TextWorkOrder'), orderId: 'news', deviceId: p.phone.id, expiresAt },
  ];
  p.g.host.store.tx((tx) => {
    const add = tx.prepare(
      `INSERT INTO text_orders(id,work,revision,account,space,device_id,message_id,body,state,renewal,expires_at,created_at)
       VALUES (?,?,1,'a','work',?,?,?,'active',0,?,?)`,
    );
    orders.forEach((o, i) =>
      add.run([o.orderId, o.orderId, o.deviceId, o.messageId, JSON.stringify(o), expiresAt, i]),
    );
  });
  await p.phone.change('POST', '/pause');
  const list = {
    orders: orders.map((order) => ({ order, state: 'active', ordered: false, renewal: false })),
  };
  assert.deepEqual(await p.phone.call('GET', '/text-orders'), list);
  assert.deepEqual(await mac.call('GET', '/text-orders'), list);
  assert.deepEqual(await newcomer.call('GET', '/text-orders'), { orders: [] });
  const scores = '/text-orders/scores/revoke';
  const news = '/text-orders/news/revoke';
  await assert.rejects(p.phone.change('POST', scores, {}, { epoch: 0 }), { code: 'stale_epoch' });
  await assert.rejects(newcomer.change('POST', '/text-orders/news/sign'), { code: 'policy_blocked' });
  assert.deepEqual(calls, []);
  assert.deepEqual(await p.phone.change('POST', scores), { active: false });
  assert.deepEqual(p.g.rows('SELECT id, state FROM text_orders ORDER BY id'), [
    { id: 'news', state: 'active' },
    { id: 'scores', state: 'ended' },
  ]);
  assert.deepEqual(await newcomer.change('POST', news), { active: false });
  assert.deepEqual(calls, [
    { method: 'apple.messages.end_order', params: { orderId: 'scores', all: false } },
    { method: 'apple.messages.end_order', params: { orderId: 'news', all: false } },
  ]);
  await p.phone.answer(cardOf(p, newcomer), NOT_ME);
  assert.match(JSON.stringify(await inbox(p.phone)), /It stopped one text order/);
  await assert.rejects(newcomer.change('POST', news), { code: 'device_revoked' });
});
