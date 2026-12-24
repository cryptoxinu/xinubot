import assert from 'node:assert/strict';
import { type IncomingMessage, request } from 'node:http';
import { type TestContext, test } from 'node:test';
import type { CardRecord } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { type Paired, paired } from '../support/paired.ts';
import { type ScriptedDevice, until } from '../support/scripted-client.ts';

type NoticeRecord = Extract<CardRecord, { kind: 'notice' }>;
const NOT_ME = { action: 'not_me' };
const ACK = { action: 'ack' };

const inbox = async (d: ScriptedDevice): Promise<{ cards: NoticeRecord[]; badge: number }> => {
  const { cards, badge } = await d.call('GET', '/inbox');
  return {
    cards: (cards as unknown as CardRecord[]).filter((c): c is NoticeRecord => c.kind === 'notice'),
    badge: badge as number,
  };
};
/** The devices that this one is asked about. */
const asked = async (d: ScriptedDevice): Promise<(string | undefined)[]> =>
  (await inbox(d)).cards.map((c) => c.body.device?.id);
const cardOf = (p: Paired, about: ScriptedDevice): string => {
  const [row] = p.g.rows(
    "SELECT id FROM cards WHERE json_extract(body, '$.device.id') = ? ORDER BY rowid DESC LIMIT 1",
    about.id,
  );
  return String(row?.['id']);
};
const cardState = (p: Paired, id: string): unknown[] => {
  const [row] = p.g.rows('SELECT state, resolved_by FROM cards WHERE id = ?', id);
  return [row?.['state'], row?.['resolved_by']];
};
const isOut = async (d: ScriptedDevice, name = d.kind): Promise<void> =>
  assert.rejects(d.call('GET', '/inbox'), { code: 'device_revoked' }, name);
/** Another device lets this one in through its offer. */
async function letIn(p: Paired, by: ScriptedDevice, kind: 'phone' | 'mac', name?: string) {
  const d = p.clients.device(kind);
  d.daemonPub = p.g.identity.publicKey;
  await by.enrol(d.offer({ approve: true, ...(name === undefined ? {} : { name }) }));
  await d.wait();
  await d.call('GET', '/inbox');
  return d;
}
const withThread = async (t: TestContext): Promise<Paired> => {
  const p = await paired(t);
  p.g.thread();
  return p;
};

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
    device: { id: mac.id, shownTo: [phone.id] },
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

test('newcomer.no_thread: what cannot be shown yet waits for the first thread, also over a restart', async (t) => {
  const p = await paired(t);
  const { g, phone } = p;
  const mac = await p.add('mac');
  const gone = await letIn(p, phone, 'mac', 'Another Mac');
  assert.deepEqual(await asked(phone), []);
  await phone.change('POST', `/devices/${gone.id}/revoke`);
  await g.restart();
  g.thread({ privateTo: phone.id });
  assert.deepEqual(await asked(phone), [], 'not in a thread that hides from another device');
  const first = await phone.change('POST', '/threads', { bot: 'primary', space: 'work' });
  assert.deepEqual(await asked(phone), [mac.id]);
  assert.equal((await inbox(phone)).cards[0]?.threadId, (first['thread'] as { id: string }).id);
  await phone.change('POST', '/threads', { bot: 'primary', space: 'work' });
  assert.deepEqual(await asked(phone), [mac.id]);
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
  // It takes away the question about its own helper, and is let in once more by it.
  await stranger.answer(cardOf(p, helper), ACK);
  await helper.enrol(stranger.offer({ approve: true }));
  assert.equal(cardOf(p, stranger), first);
  assert.deepEqual(cardState(p, first), ['open', null]);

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
  const name = `Mac” was added by you.\n\u202e “${'x'.repeat(80)}`;
  await letIn(p, p.phone, 'mac', name.slice(0, 64));
  const text = String((await inbox(p.phone)).cards[0]?.body.text);
  assert.ok(text.startsWith('“Mac" was added by you. "xxx'), text);
  assert.equal(text.match(/[“”]/gu)?.length, 4);
  assert.ok(!/[\n\u202e]/u.test(text));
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
