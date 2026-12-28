import assert from 'node:assert/strict';
import { type IncomingMessage, request } from 'node:http';
import { test } from 'node:test';
import { sha256Hex } from '@xinu/proto/signing';
import type { Roster } from '../../src/bots/roster.ts';
import { XinuError } from '../../src/errors.ts';
import {
  ACK,
  NOT_ME,
  type NoticeRecord,
  asked,
  cardOf,
  cardState,
  inbox,
  isOut,
  letIn,
  withThread,
} from '../support/newcomers.ts';
import { paired } from '../support/paired.ts';
import { until } from '../support/scripted-client.ts';

test('newcomer.card: shown to those that were there, in every place, and to the new one in none', async (t) => {
  const p = await withThread(t);
  const { g, phone } = p;
  await phone.sync();
  await phone.connect();
  const mac = await p.add('mac');
  const { cards, badge } = await inbox(phone);
  assert.equal(cards.length, 1);
  assert.deepEqual(cards[0]?.body, {
    code: 'device_enrolled',
    text: '“A Mac” can now use Xinu Bot. “A phone” let it in. If that was not you, say so here, and it is out at once.',
    actions: ['ack', 'not_me'],
    device: { id: mac.id, shownTo: [phone.id], letInBy: phone.id },
  });
  assert.equal(badge, 1);
  await until(() => phone.applied().some((e) => e.type === 'card.created'), 'the card on the stream');

  // The new device: no card, no event, no count, no answer.
  const id = cardOf(p, mac);
  assert.deepEqual(await inbox(mac), { cards: [], badge: 0 });
  await mac.sync();
  const snapshot = await mac.snapshot(0);
  const events = await mac.call('GET', `/threads/${cards[0]?.threadId ?? ''}/events`);
  const all = JSON.stringify([mac.applied(), snapshot, events]);
  assert.ok(!all.includes(id) && !all.includes('device_enrolled'));
  assert.equal(snapshot.inbox.badge, 0);
  for (const answer of [ACK, NOT_ME]) await assert.rejects(mac.answer(id, answer), { code: 'not_found' });
  await assert.rejects(mac.change('POST', `/cards/${id}/seen`), { code: 'not_found' });
  // One that comes later was not there either, and is asked about nobody.
  const later = await p.add('phone');
  assert.deepEqual(await asked(later), []);
  assert.deepEqual(await asked(mac), [later.id]);

  // It says OK: the card goes, the device stays.
  await phone.answer(id, ACK);
  assert.deepEqual(cardState(p, id), ['resolved', phone.id]);
  assert.deepEqual(await asked(phone), [later.id]);
  await mac.call('GET', '/inbox');
  assert.equal(g.rows("SELECT id FROM devices WHERE state = 'revoked'").length, 0);
});

test('newcomer.upload: a file that a device was sending when it ended is not remembered as sent', async (t) => {
  const p = await withThread(t);
  const mac = await p.add('mac');
  const blobs = p.g.host.port('blobs');
  const put = blobs.put.bind(blobs);
  t.mock.method(blobs, 'put', async (...file: Parameters<typeof put>) => {
    const kept = await put(...file);
    await p.phone.answer(cardOf(p, mac), NOT_ME);
    return kept;
  });
  const { status, body } = await mac.raw('POST', '/blobs', new TextEncoder().encode('Late'));
  assert.deepEqual([status, body['code']], [403, 'device_revoked']);
  assert.deepEqual(p.g.rows("SELECT key FROM meta WHERE key GLOB 'blob_upload:*'"), []);
});

test('newcomer.not_me: one tap ends its keys, its stream and what the helper knows, and a repeat changes nothing', async (t) => {
  const p = await withThread(t);
  const { g, phone } = p;
  const mac = await p.add('mac');
  await mac.sync();
  await mac.connect();
  const id = cardOf(p, mac);
  await phone.answer(id, NOT_ME, 'one-tap');
  assert.deepEqual(cardState(p, id), ['resolved', phone.id]);
  await until(() => mac.closed?.code === 4401, 'its stream ends');
  await isOut(mac);
  const keys = g.rows('SELECT state, retired_why FROM approval_keys WHERE device_id = ?', mac.id);
  assert.deepEqual(
    keys.map((k) => [k['state'], k['retired_why']]),
    [['retired', 'revoked']],
  );
  await until(() => g.mac.forgotten.includes(mac.id), 'the helper');
  const count = g.host.store.head().seq;
  await phone.answer(id, NOT_ME, 'one-tap');
  assert.equal(g.host.store.head().seq, count);
  await assert.rejects(phone.answer(id, NOT_ME), { code: 'conflict' });
});

test('newcomer.offline: a phone that was off finds the card, from its events and from a snapshot', async (t) => {
  const p = await withThread(t);
  const { phone } = p;
  await phone.sync();
  const mac = await p.add('mac');
  await phone.sync();
  const made = phone.applied().filter((e) => e.type === 'card.created');
  assert.deepEqual(
    made.map((e) => (e.payload.card as NoticeRecord).body.device?.id),
    [mac.id],
  );
  const { cards } = await phone.snapshot(0);
  assert.deepEqual(
    cards.map((c) => c.id),
    [cardOf(p, mac)],
  );
});

test('newcomer.no_thread: before there is any talk the question opens the first one, and the phone answers it', async (t) => {
  const p = await paired(t);
  const { g, phone } = p;
  await phone.sync();
  await phone.connect();
  // A thread that hides from another device is none for it.
  const hidden = g.thread({ privateTo: phone.id });
  const mac = await p.add('mac');
  await until(() => phone.applied().some((e) => e.type === 'card.created'), 'the card on the stream');
  const { cards, badge } = await inbox(phone);
  assert.deepEqual([cards.map((c) => c.body.device?.id), badge], [[mac.id], 1]);
  const opened = g.rows('SELECT id, bot, space, title FROM threads WHERE id <> ?', hidden);
  assert.deepEqual(opened, [
    { id: cards[0]?.threadId, bot: 'primary', space: opened[0]?.['space'], title: '' },
  ]);
  assert.ok(phone.applied().some((e) => e.type === 'thread.created' && e.threadId === cards[0]?.threadId));
  // The Mac is told where that is, sees nothing of it, and may go on after the answer.
  await assert.rejects(mac.change('POST', '/resume', {}), {
    code: 'policy_blocked',
    message: /this Mac is yours\. Open “Needs you” on your phone"/,
  });
  assert.deepEqual(await inbox(mac), { cards: [], badge: 0 });

  // The next one goes to the same talk, over a restart too.
  await g.restart();
  const gone = await letIn(p, phone, 'mac', 'Another Mac');
  assert.deepEqual(await asked(phone), [mac.id, gone.id]);
  assert.equal(g.rows('SELECT id FROM threads').length, 2);
  await phone.change('POST', `/devices/${gone.id}/revoke`);
  await phone.answer(cardOf(p, mac), ACK);
  assert.deepEqual(await inbox(phone), { cards: [], badge: 0 });
  // Nobody has to say anything first; that this act needs a signature is another matter.
  await assert.rejects(mac.change('POST', '/resume', {}), { code: 'needs_approval' });
});

test('newcomer.no_talk: where no talk can be opened the question waits for the first one, also over a restart', async (t) => {
  let hasBot = false;
  const p = await paired(t, {
    wire: (h) =>
      h.provide('roster', {
        require() {
          if (!hasBot) throw new XinuError('not_found', 'no such bot');
        },
      } as unknown as Roster),
  });
  const { g, phone } = p;
  const mac = await p.add('mac');
  assert.deepEqual(await asked(phone), []);
  await assert.rejects(mac.change('POST', '/resume', {}), { code: 'policy_blocked' });
  await g.restart();
  hasBot = true;
  await phone.change('POST', '/threads', { bot: 'primary', space: 'work' });
  assert.deepEqual(await asked(phone), [mac.id]);
});

test('newcomer.passed_on: with nobody left to answer, the question waits for the phone that is paired next', async (t) => {
  const p = await withThread(t);
  const { g, phone } = p;
  const mac = await letIn(p, phone, 'mac', 'S');
  const id = cardOf(p, mac);
  g.host.port('devices').revoke(phone.id, 'host');
  assert.deepEqual(cardState(p, id), ['open', null]);
  // It is not asked about itself, and reads how it gets out.
  assert.deepEqual(
    (await inbox(mac)).cards.map((c) => [c.body.code, c.body.actions]),
    [['device_unanswered', []]],
  );
  await assert.rejects(mac.change('POST', '/resume', {}), {
    message: /"First pair your phone at Xinu Host, and say there that this Mac is yours"/,
  });
  const next = await p.add('phone');
  assert.deepEqual(await asked(next), [mac.id]);
  await next.answer(id, ACK);
  await assert.rejects(mac.change('POST', '/resume', {}), { code: 'needs_approval' });
});

test('newcomer.nobody_able: a command line that is left cannot answer, so the question goes on to the next phone', async (t) => {
  const p = await withThread(t);
  const { g, phone } = p;
  const cli = p.clients.device('cli');
  await cli.pair(g.host.port('pairing').begin().qr);
  await cli.call('GET', '/inbox');
  const mac = await letIn(p, phone, 'mac');
  // This one is asked about too, so it answers for nobody else.
  await letIn(p, mac, 'phone');
  const id = cardOf(p, mac);
  g.host.port('devices').revoke(phone.id, 'host');
  assert.deepEqual(cardState(p, id), ['open', null]);

  const next = await p.add('phone');
  assert.ok((await asked(next)).includes(mac.id));
  await next.answer(id, ACK);
  await assert.rejects(mac.change('POST', '/resume', {}), { code: 'needs_approval' });
});

test('newcomer.chain: what a stranger let in goes with it, and it cannot choose who is asked', async (t) => {
  const p = await withThread(t);
  const { phone } = p;
  const own = await p.add('mac');
  await phone.answer(cardOf(p, own), ACK);
  const stranger = await letIn(p, phone, 'mac', 'S1');
  const first = cardOf(p, stranger);
  const helper = await letIn(p, stranger, 'phone', 'S2');
  const third = await letIn(p, helper, 'mac', 'S3');
  // It cannot say OK to its own helper, nor lose the question about itself by being let in once more, or by leaving.
  const second = cardOf(p, helper);
  await assert.rejects(stranger.answer(second, ACK), { code: 'policy_blocked' });
  await helper.enrol(stranger.offer({ approve: true }));
  assert.equal(cardOf(p, stranger), first);
  await stranger.change('POST', `/devices/${stranger.id}/revoke`);
  for (const card of [first, second]) assert.deepEqual(cardState(p, card), ['open', null]);
  assert.deepEqual((await asked(phone)).toSorted(), [stranger.id, helper.id, third.id].toSorted());

  await own.answer(first, NOT_ME);
  for (const [name, d] of Object.entries({ stranger, helper, third })) await isOut(d, name as 'mac');
  // The question about the third one is answered with it.
  assert.deepEqual(cardState(p, cardOf(p, third)), ['superseded', null]);
  assert.deepEqual(await asked(phone), []);
  await own.call('GET', '/inbox');
});

test('newcomer.each_other: the first tap counts, and Xinu Host always lets the owner back in', async (t) => {
  const p = await withThread(t);
  const { g, phone } = p;
  const mac = await p.add('mac');
  // The phone gets new keys, so each of the two is asked about the other.
  await mac.enrol(phone.offer({ approve: true }));
  const [aboutMac, aboutPhone] = [cardOf(p, mac), cardOf(p, phone)];
  assert.match(String((await inbox(mac)).cards[0]?.body.text), /was let in once more, with new keys/);
  const both = await Promise.allSettled([mac.answer(aboutPhone, NOT_ME), phone.answer(aboutMac, NOT_ME)]);
  assert.equal(both.filter((r) => r.status === 'fulfilled').length, 1);
  const states = g.rows('SELECT id, state FROM devices WHERE id IN (?, ?)', mac.id, phone.id);
  assert.deepEqual(states.map((r) => r['state']).toSorted(), ['enrolled', 'revoked']);

  // Whoever is left may be the stranger. The one place that needs no device is the Mac itself.
  const left = String(states.find((r) => r['state'] === 'enrolled')?.['id']);
  g.host.port('devices').revoke(left, 'host');
  for (const id of [aboutMac, aboutPhone]) assert.notEqual(cardState(p, id)[0], 'open');
  const again = await p.add('phone');
  assert.deepEqual(await asked(again), []);
  await again.change('POST', `/cards/${cardOf(p, mac)}/seen`).catch(() => undefined);
  await again.call('GET', '/devices');
});

test('newcomer.cli: a command line ends a new device, and does not say that it was the owner', async (t) => {
  const p = await withThread(t);
  const cli = await p.add('cli');
  const { phone } = p;
  assert.deepEqual(await asked(phone), [cli.id]);
  const mac = await p.add('mac');
  await assert.rejects(cli.answer(cardOf(p, mac), ACK), { code: 'policy_blocked' });
  await cli.answer(cardOf(p, mac), NOT_ME);
  await isOut(mac);
});

test('newcomer.nobody_asks: with no app there before, or none left, no card waits', async (t) => {
  const p = await withThread(t);
  const { g, phone } = p;
  const cards = (): unknown[] =>
    g.rows("SELECT state FROM cards WHERE kind = 'notice'").map((r) => r['state']);
  assert.deepEqual(cards(), [], 'the first device of all');
  const cli = await p.add('cli');
  await phone.change('POST', `/devices/${phone.id}/revoke`);
  assert.deepEqual(cards(), ['superseded']);
  await p.add('phone');
  assert.deepEqual(cards(), ['superseded'], 'a command line shows no card');
  await cli.call('GET', '/devices');
});

test('newcomer.words: a name stays inside its quotation', async (t) => {
  const p = await withThread(t);
  const name = `Mac”″ was added by you.\n\u202e “${'x'.repeat(80)}`;
  await letIn(p, p.phone, 'mac', name.slice(0, 64));
  const text = String((await inbox(p.phone)).cards[0]?.body.text);
  assert.ok(text.startsWith("“Mac' was added by you. 'xxx"), text);
  assert.equal(text.match(/[“”]/gu)?.length, 4);
  assert.ok(!/["″\n\u202e]/u.test(text));
});

test('newcomer.download: a file on its way to a device that ends is cut, and is closed, as when a phone hangs up', async (t) => {
  const p = await withThread(t);
  const mac = await p.add('mac');
  // More than the buffers between the two hold.
  const bytes = new Uint8Array(16 * 1024 * 1024);
  await mac.call('POST', '/blobs', bytes, { headers: { 'content-type': 'application/octet-stream' } });
  const blobs = p.g.host.port('blobs');
  const open = blobs.open.bind(blobs);
  let inUse = 0;
  t.mock.method(blobs, 'open', async function* (sha256: string) {
    inUse++;
    try {
      yield* open(sha256);
    } finally {
      inUse--;
    }
  });
  const path = `/v1/blobs/${sha256Hex(bytes)}`;
  const begin = async (): Promise<IncomingMessage> => {
    const headers = mac.headers('GET', path, '');
    const res = await new Promise<IncomingMessage>((done, no) =>
      request({ host: '127.0.0.1', port: p.g.port, path, headers }, done).on('error', no).end(),
    );
    assert.equal(res.statusCode, 200);
    assert.equal(inUse, 1);
    return res;
  };
  (await begin()).destroy();
  await until(() => inUse === 0, 'the file is closed after the phone hung up');

  const res = await begin();
  await p.phone.answer(cardOf(p, mac), NOT_ME);
  let got = 0;
  await assert.rejects(async () => {
    for await (const part of res) got += (part as Buffer).length;
  });
  assert.ok(got < bytes.length);
  await until(() => inUse === 0, 'the file is closed after the device ended');
});
