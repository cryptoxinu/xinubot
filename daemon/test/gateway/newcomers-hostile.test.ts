import assert from 'node:assert/strict';
import { Agent, request } from 'node:http';
import type { Socket } from 'node:net';
import { test } from 'node:test';
import type { DeviceChanged, JsonObject } from '@xinu/proto';
import { beforeEachRequest } from '../../src/gateway/mount.ts';
import {
  ACK,
  NOT_ME,
  asked,
  cardOf,
  cardState,
  held,
  isOut,
  letIn,
  withThread,
} from '../support/newcomers.ts';
import type { Paired } from '../support/paired.ts';
import { type ScriptedDevice, until } from '../support/scripted-client.ts';
import {
  SAY_FIRST,
  cardAbout,
  notMe,
  posting,
  purges,
  says,
  setting,
  signs,
  withStranger as wholeWithStranger,
} from '../support/strangers.ts';

const BLOCKED = { code: 'policy_blocked' };
const SEND = '*/*/post.send';
/** The owner's phone and Mac, and a Mac that somebody let in with the phone. */
async function withStranger(p: Paired) {
  const own = await p.add('mac');
  await p.phone.answer(cardOf(p, own), ACK);
  return { own, stranger: await letIn(p, p.phone, 'mac', 'S') };
}

test('newcomer.vouch: the device that let the new one in says OK for nobody else, and may always say no', async (t) => {
  const p = await withThread(t);
  const { phone } = p;
  const { own, stranger } = await withStranger(p);
  const card = cardOf(p, stranger);
  await assert.rejects(phone.answer(card, ACK), BLOCKED);
  await assert.rejects(phone.answer(card, { text: 'ack' }), BLOCKED);
  assert.deepEqual([await asked(phone), await asked(own)], [[stranger.id], [stranger.id]]);
  await own.answer(card, ACK);
  assert.deepEqual(cardState(p, card), ['resolved', own.id]);

  const next = await letIn(p, phone, 'mac', 'T');
  await phone.answer(cardOf(p, next), NOT_ME);
  await isOut(next);

  // Nobody else is left who could say it: a device that is asked about itself is no other one.
  const last = await letIn(p, phone, 'phone', 'U');
  await phone.change('POST', `/devices/${own.id}/revoke`);
  await phone.change('POST', `/devices/${stranger.id}/revoke`);
  const helper = await letIn(p, phone, 'mac', 'V');
  await phone.answer(cardOf(p, helper), ACK);
  await phone.answer(cardOf(p, last), ACK);
  assert.deepEqual(await asked(phone), []);
});

test('newcomer.what_waits: an app hears which OK would be refused, and a new device where the owner answers', async (t) => {
  const p = await withThread(t);
  const { phone } = p;
  const { own, stranger } = await withStranger(p);
  const waits = async (d: ScriptedDevice): Promise<JsonObject> => {
    const { devices, ...rest } = await d.call('GET', '/devices');
    assert.ok(Array.isArray(devices));
    return rest;
  };
  const why = 'It came in through this device, so say on another one that this was you';
  assert.deepEqual(await waits(phone), { notByYou: [{ deviceId: stranger.id, why }] });
  assert.deepEqual(await waits(own), {});
  // It hears of itself what a refusal would say, and of no question that is put to others.
  assert.deepEqual(await waits(stranger), {
    sayFirst: 'First say on your other device that this Mac is yours. Open “Needs you” on your phone',
  });
  await assert.rejects(phone.answer(cardOf(p, stranger), ACK), {
    ...BLOCKED,
    message: new RegExp(`"message":"${why}".*"reason":"not_yours_yet"`),
  });
  await stranger.sync();
  await own.answer(cardOf(p, stranger), ACK);
  assert.deepEqual([await waits(phone), await waits(stranger)], [{}, {}]);
  await stranger.sync();
  const told = stranger
    .applied()
    .map((e) => e.payload as unknown as DeviceChanged)
    .filter((c) => c.change === 'vouched')
    .map((c) => c.device.id);
  // The Mac that came in before it was called the owner's first.
  assert.deepEqual(told, [own.id, stranger.id]);
});

test('newcomer.first_strike: a device that the owner is still asked about ends none of those that are asked', async (t) => {
  const p = await withThread(t);
  const { phone } = p;
  const { own, stranger } = await withStranger(p);
  const helper = await letIn(p, stranger, 'phone', 'H');
  const keyOf = (id: string): string =>
    String(p.g.rows('SELECT key_id FROM approval_keys WHERE device_id = ?', id)[0]?.['key_id']);
  for (const by of [stranger, helper])
    for (const old of [phone, own]) {
      await assert.rejects(by.change('POST', `/devices/${old.id}/revoke`), BLOCKED);
      await assert.rejects(
        by.change('POST', `/devices/${old.id}/drop-approval`, { keyId: keyOf(old.id) }),
        BLOCKED,
      );
    }
  // Nor with the question about new keys of one of them.
  await phone.enrol(own.offer({ approve: true }));
  await assert.rejects(stranger.answer(cardOf(p, own), NOT_ME), BLOCKED);
  await own.call('GET', '/inbox');
  // Its own keys are new as well, so its word counts only once the phone has said that they are right.
  await assert.rejects(own.answer(cardOf(p, stranger), ACK), BLOCKED);
  await phone.answer(cardOf(p, own), ACK);

  // What it let in itself, and itself, it may end.
  await stranger.change('POST', `/devices/${helper.id}/revoke`);
  await isOut(helper);
  // Once the owner has said that it is theirs, it is a device like the others.
  await own.answer(cardOf(p, stranger), ACK);
  await stranger.change('POST', `/devices/${own.id}/revoke`);
  await isOut(own);
});

test('newcomer.lost_phone: one that was paired at Xinu Host ends the lost one, also while it is asked about', async (t) => {
  const p = await withThread(t);
  const next = await p.add('phone');
  assert.deepEqual(await asked(p.phone), [next.id]);
  await next.change('POST', `/devices/${p.phone.id}/revoke`);
  await isOut(p.phone);
  await next.call('GET', '/inbox');
});

test('newcomer.held: a request that was begun before the tap does nothing after it', async (t) => {
  const kept: string[] = [];
  const seen: string[] = [];
  const p = await withThread(t, {
    wire(h) {
      const keep = (name: string) => (kept.push(name), Promise.resolve());
      h.provide('secretCarrier', { put: keep, aside: keep });
      beforeEachRequest('a test', (id) => void seen.push(id));
    },
  });
  const { g, phone } = p;
  const mac = await p.add('mac');
  const thread = String(g.rows('SELECT id FROM threads')[0]?.['id']);
  const json = (o: object): Buffer => Buffer.from(JSON.stringify(o));
  const begun = [
    ['PUT', `/state/unsent:${thread}`, json({ baseRev: 0, value: { text: 'Not yours' } })],
    ['POST', '/secrets/provider.x', json({ clientOpId: 'late', value: 'another key' })],
    ['POST', '/blobs', Buffer.from('Not your file')],
  ].map(([method, path, body]) => {
    const h = held(mac, method as string, path as string, body as Buffer);
    h.req.write((body as Buffer).subarray(0, 4));
    return { h, rest: (body as Buffer).subarray(4) };
  });
  await until(() =>
    ['PUT /state/{key}', 'POST /secrets/{name}', 'POST /blobs'].every((id) => seen.includes(id)),
  );
  await phone.answer(cardOf(p, mac), NOT_ME);
  for (const { h, rest } of begun) h.req.end(rest);
  for (const { h } of begun) assert.ok([null, 403].includes(await h.answer));
  assert.deepEqual(kept, []);
  assert.ok(!JSON.stringify(await phone.call('GET', '/state?after=0')).includes('Not yours'));
  assert.deepEqual(g.rows("SELECT key FROM meta WHERE key GLOB 'blob_upload:*'"), []);
  assert.deepEqual(g.rows('SELECT sha256 FROM blobs'), []);
});

test('newcomer.idle: what is open and still ends a moment later, so that the device can hear what has become of it', async (t) => {
  const p = await withThread(t);
  const mac = await p.add('mac');
  const agent = new Agent({ keepAlive: true });
  t.after(() => agent.destroy());
  const ask = (): Promise<{ status: number | undefined; socket: Socket }> =>
    new Promise((done, no) => {
      const path = '/v1/inbox';
      const headers = mac.headers('GET', path, '');
      const req = request({ host: '127.0.0.1', port: p.g.port, path, headers, agent }, (res) => {
        const { socket, statusCode: status } = res;
        res.resume().on('end', () => done({ status, socket }));
      });
      req.on('error', no).end();
    });
  const before = await ask();
  await p.phone.answer(cardOf(p, mac), NOT_ME);
  const after = await ask();
  assert.deepEqual([before.status, after.status, after.socket === before.socket], [200, 403, true]);
  assert.equal(after.socket.destroyed, false);
  await p.g.clock.advance(1000);
  await until(() => after.socket.destroyed, 'the end of the connection');
});

test('newcomer.behind: a request that waited for another one looks once more before it works', async (t) => {
  const kept: string[] = [];
  const first = Promise.withResolvers<undefined>();
  const p = await withThread(t, {
    wire(h) {
      const keep = async (name: string): Promise<void> => {
        kept.push(name);
        await first.promise;
      };
      h.provide('secretCarrier', { put: keep, aside: keep });
    },
  });
  const mac = await p.add('mac');
  const send = () => mac.raw('POST', '/secrets/one', { clientOpId: 'same', value: 'x' });
  const both = [send(), send()];
  await until(() => kept.length === 1, 'the first is at work');
  await mac.call('GET', '/inbox');
  await p.phone.answer(cardOf(p, mac), NOT_ME);
  first.resolve(undefined);
  const said = await Promise.all(both);
  assert.deepEqual(
    said.map((a) => a.body['code']),
    ['device_revoked', 'device_revoked'],
  );
  assert.equal(kept.length, 1);
});

test('newcomer.purge: a stranger purges neither the card about itself nor the way back of a rule, and finds neither', async (t) => {
  const { d, mac, threadId } = await wholeWithStranger(t, [says('Hello.'), says('Hello.')], {
    tools: [posting()],
  });
  const { phone } = d;
  await signs(d, phone, setting(SEND, 'block'));
  await assert.rejects(signs(d, mac, setting(SEND, null)), SAY_FIRST);
  const card = cardAbout(d, mac);
  const sent: string[] = [];
  // Words of the card that is kept from it: a whole sentence, and a few that anybody could say.
  for (const [list, words] of [
    ['places', 'If that was not you, say so here'],
    ['mayHold', 'Let it in'],
  ] as const) {
    const { messageId, runId } = (await mac.send(threadId, words)) as { messageId: string; runId: string };
    assert.equal(await d.settled(runId), 'succeeded', d.lines.slice(-8).join(''));
    const found = (by: typeof mac): Promise<JsonObject> =>
      by.call('GET', `/memory/search?places=1&refs=${messageId}`);
    assert.ok(JSON.stringify((await found(phone))[list]).includes(card), list);
    const told = JSON.stringify(await found(mac));
    assert.ok(!told.includes(card), list);
    assert.ok(!told.includes('can now use Xinu Bot'), list);
    sent.push(messageId);
  }

  const rules = d.rows('SELECT n FROM rule_changes ORDER BY n').map((r) => `rul:${String(r['n'])}`);
  assert.equal(rules.length, 1);
  await assert.rejects(purges(mac, card), SAY_FIRST);
  await assert.rejects(purges(mac, ...rules), SAY_FIRST);
  // An open question about a device goes with no purge, whoever asks.
  await purges(phone, ...sent, card);
  await d.host.port('purger').idle();
  assert.equal(d.rows('SELECT state FROM cards WHERE id = ?', card)[0]?.['state'], 'open');
  await assert.rejects(purges(phone, card), { code: 'conflict' });
  await assert.rejects(mac.change('POST', `/devices/${phone.id}/revoke`), SAY_FIRST);

  await notMe(d, mac);
  await isOut(mac);
  await phone.call('GET', '/inbox');
  assert.equal(d.rows('SELECT value FROM policy_items WHERE key = ?', SEND)[0]?.['value'], '"block"');
});
