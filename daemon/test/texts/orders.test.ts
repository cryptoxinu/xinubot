import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { TextTarget, TextWorkList, TextWorkOrder } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { membersDigest } from '../../src/connectors/apple-messages/members.ts';
import { mountOrders } from '../../src/connectors/apple-messages/order-routes.ts';
import { DAY, offer, renew, resolved } from '../../src/connectors/apple-messages/orders.ts';
import { TextSender } from '../../src/connectors/apple-messages/send.ts';
import type { Action } from '../../src/engine/types.ts';
import { holdBytes } from '../../src/outbound/senders.ts';
import type { Host } from '../../src/host.ts';
import { TEXT_WORK, installedText } from '../../src/policy/text-work.ts';
import { registeringAs } from '../../src/registry.ts';
import { LOCK } from '../../src/unlock/open.ts';
import { onEnd } from '../support/on-end.ts';
import { textParts } from '../support/text-parts.ts';

const handle = '+12125550101';
const words = 'Text Sam the score';
async function setup(t: TestContext) {
  const x = await textParts(t);
  const { clock, p, connector, account, texts } = x;
  const w = await p.atWork({ words, proof: 'session:ses_1' });
  onEnd(t, async () => {
    TEXT_WORK.open = false;
    LOCK.open = false;
    await w.end();
  });
  const messageId = p.read((r) =>
    String(r.prepare("SELECT id FROM messages WHERE run_id=? AND role='owner'").get([w.run.id])?.['id']),
  );
  const chat = texts.chat([handle]);
  const target: TextTarget = {
    channel: 'text',
    account,
    chat: chat.chat,
    participants: [handle],
    membersDigest: membersDigest([handle]),
    attachments: [],
  };
  const calls: string[] = [];
  let available = true;
  const h = {
    clock,
    store: x.store(),
    port: (name: string) =>
      name === 'ownerOrder'
        ? { of: () => Promise.resolve({ answer: 'ordered', message: messageId }) }
        : {
            call: (method: string) => {
              calls.push(method);
              if (!available) throw new Error('offline');
              return Promise.resolve(
                method === 'apple.messages.send_ordered'
                  ? { level: 'read_back', at: clock.now(), ref: {} }
                  : {},
              );
            },
          },
  } as unknown as Host;
  registeringAs('test-orders', () => {
    mountOrders(h);
  });
  const read = async () => (await p.route<TextWorkList>('GET /text-orders')).orders;
  const ask = () => resolved(h, connector, target, { runId: w.run.id, stepId: p.newId('stp') }, words, []);
  const sign = (o: TextWorkOrder) =>
    p.route('POST /text-orders/{id}/sign', { params: { id: o.orderId }, body: { signed: p.phone.sign(o) } });
  const revoke = (id: string) =>
    p.route('POST /text-orders/{id}/revoke', { params: { id }, body: { clientOpId: 'take-back' } });
  const use = (to = target) =>
    p.read((r) => installedText(r, w.run.id, to, messageId, new TextEncoder().encode('Two'), clock.now()));
  const send = () => {
    const sender = new TextSender({
      store: x.store,
      helper: () => h.port('helper'),
      clock,
      texts: connector,
    });
    const a = {
      id: p.newId('act'),
      runId: w.run.id,
      bot: w.run.bot,
      space: w.run.space,
      account,
      binding: 1,
      machine: 'host',
      tool: 'draft_message',
      operation: 'send',
      target,
      authorisedBy: 'policy',
      payloadBlob: sha256Hex('Two'),
      facts: { own: { message: messageId, signedText: true } },
    } as unknown as Action;
    holdBytes(a, new TextEncoder().encode('Two'));
    return sender.send(a, 'key', null, new AbortController().signal);
  };
  LOCK.open = true;
  return {
    p,
    ask,
    send,
    read,
    sign,
    revoke,
    use,
    clock,
    calls,
    target,
    run: w.run.id,
    messageId,
    online: (on: boolean) => {
      available = on;
    },
  };
}

test('texts.work: only the originating device can sign the resolved chat, and take-back waits for Host', async (t) => {
  const x = await setup(t);
  await x.ask();
  assert.deepEqual(await x.read(), []);
  TEXT_WORK.open = true;
  const events: string[] = [];
  const stop = x.p.f.store?.onCommit((rows) => {
    events.push(...rows.map((e) => e.type));
  });
  await x.ask();
  stop?.();
  assert.ok(events.includes('thread.updated'));
  const [card] = await x.read();
  assert.ok(card?.ordered);
  const { order } = card;
  assert.equal(order.workId, x.run);
  assert.equal(order.messageId, x.messageId);
  assert.equal(order.workDigest, sha256Hex(words));
  assert.equal(order.expiresAt - order.issuedAt, DAY);
  assert.deepEqual(await x.p.route('GET /text-orders', {}, x.p.context(x.p.device('another'))), {
    orders: [],
  });
  await assert.rejects(x.sign({ ...order, perDay: 2 }));
  assert.equal(x.use(), null);
  assert.deepEqual(x.calls, []);
  x.online(false);
  await assert.rejects(x.sign(order), /offline/);
  assert.equal((await x.read())[0]?.state, 'pending');
  x.online(true);
  assert.deepEqual(await x.sign(order), { active: true });
  assert.equal(x.use()?.runId, x.run);
  assert.equal(x.use({ ...x.target, chat: 'other' }), null);
  assert.equal((await x.send()).level, 'read_back');
  x.online(false);
  await assert.rejects(x.revoke(order.orderId), /offline/);
  assert.equal(x.use(), null);
  assert.equal((await x.read())[0]?.state, 'ending');
  await assert.rejects(x.send());
  x.online(true);
  assert.deepEqual(await x.revoke(order.orderId), { active: false });
  assert.deepEqual(await x.read(), []);
  await x.ask();
  assert.deepEqual(await x.read(), []);
  assert.deepEqual(x.calls, [
    'apple.messages.order',
    'apple.messages.order',
    'apple.messages.send_ordered',
    'apple.messages.end_order',
    'apple.messages.end_order',
  ]);
});

async function renewal(t: TestContext) {
  const x = await setup(t);
  TEXT_WORK.open = true;
  const now = x.clock.now();
  const order: TextWorkOrder = {
    v: 1,
    kind: 'text_work',
    orderId: 'initial',
    scope: 'routine',
    workId: 'scores',
    revision: 1,
    workDigest: sha256Hex('scores'),
    deviceId: x.p.phone.deviceId,
    epoch: x.p.context().epoch,
    bot: 'primary',
    space: 'work',
    purpose: words,
    messageId: x.messageId,
    account: x.target.account,
    binding: 1,
    participants: [handle],
    chat: x.target.chat,
    group: false,
    perRun: 1,
    perDay: 1,
    issuedAt: now - 179 * DAY,
    expiresAt: now + DAY,
  };
  x.p.tx((t) => {
    offer(t, order, 'first');
  });
  await x.sign(order);
  x.p.tx((t) => {
    renew(t, now);
    renew(t, now);
  });
  const [active, pending, ...rest] = await x.read();
  assert.equal(active?.state, 'active');
  assert.equal(pending?.state, 'pending');
  assert.equal(pending?.ordered, false);
  assert.equal(pending?.renewal, true);
  assert.equal(rest.length, 0);
  assert.equal(x.use(), null, 'a routine cannot sign an unrelated run');
  return { x, order, pending: pending.order, now };
}

test('texts.work: a missed renewal is still signable and expiry is reported exactly once', async (t) => {
  const { x, pending } = await renewal(t);
  const notices = () =>
    x.p.read((r) =>
      r
        .prepare(
          "SELECT body ->> '$.code' AS code FROM cards WHERE kind='notice' AND body ->> '$.code' GLOB 'text_order_expir*' ORDER BY rowid",
        )
        .all()
        .map((row) => row['code']),
    );
  assert.deepEqual(notices(), ['text_order_expiring']);
  await x.clock.advance(DAY + 1);
  x.p.tx((tx) => {
    renew(tx, x.clock.now());
    renew(tx, x.clock.now());
  });
  assert.deepEqual(notices(), ['text_order_expiring', 'text_order_expired']);
  assert.deepEqual(
    (await x.read()).map((c) => c.state),
    ['pending'],
  );
  assert.deepEqual(await x.sign(pending), { active: true });
  assert.deepEqual(
    (await x.read()).map((c) => c.state),
    ['active'],
  );
});

test('texts.work: a routine keeps its signed day during renewal and a brake ends both', async (t) => {
  const { x, order, now } = await renewal(t);
  x.p.tx((t) => {
    t.prepare("INSERT INTO meta(key,value,created_at) VALUES('paused_by.owner','host',?)").run([now]);
  });
  assert.deepEqual(
    (await x.read()).map((x) => x.state),
    ['ending', 'ending'],
  );
  await x.revoke(order.orderId);
  assert.deepEqual(await x.read(), []);
});

test('texts.work: pending confirmation hides orders but the originating app can end both through the renewal', async (t) => {
  const { x, pending } = await renewal(t);
  x.p.tx((tx) => {
    tx.prepare("UPDATE devices SET let_in_by='dev_other', vouched_at=NULL WHERE id=?").run([
      x.p.phone.deviceId,
    ]);
  });
  assert.deepEqual(await x.read(), []);
  await assert.rejects(x.sign(pending), { code: 'not_found' });
  assert.deepEqual(await x.revoke(pending.orderId), { active: false });
  assert.deepEqual(x.calls, ['apple.messages.order', 'apple.messages.end_order', 'apple.messages.end_order']);
});
