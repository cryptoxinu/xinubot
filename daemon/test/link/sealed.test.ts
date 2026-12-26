import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { networkInterfaces } from 'node:os';
import { dirname } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { linkKeyOf, linkSecretOfCode } from '@xinu/proto/keys';
import { sha256Hex } from '@xinu/proto/signing';
import { systemClock } from '../../src/clock.ts';
import { putNotice } from '../../src/engine/health.ts';
import { HOST_LINK } from '../support/link-way.ts';
import { found, packed, plainWords, readableHandshakes, unpacked } from '../support/readable.ts';
import { Doors, RealLink, programs } from '../support/real-link.ts';
import { type Passing, carried, readdressed } from '../support/relay-operator.ts';
import { Refused, ScriptedClients, type ScriptedDevice, until } from '../support/scripted-client.ts';
import { tempRoot } from '../support/temp-store.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';
import { byCommand } from '../../../tools/src/skips.ts';

// The proof of R-357 with nothing played but the phone and the Mac: the real daemon, the library that seals, our relay
// as Railway runs it, and between the relay and everybody its operator, who records and changes what they like.
// `sh relay/test/sealed.sh` builds what this needs, on a Mac, and runs it.

const p = programs();
const o = { skip: p === null && byCommand('its programs are not built', 'daemon/test/link/sealed.test.ts') };
/** Nobody writes such a word by chance. */
const word = (of: string): string => `${of}-${randomBytes(12).toString('hex')}`;

interface Way {
  d: WholeDaemon;
  link: RealLink;
  phone: ScriptedDevice;
  /** Where the phone calls; another end of the link can take its place. */
  at: { port: number };
  /** The phone's own link key. */
  mine: Uint8Array;
  code: string;
  thread: string;
  /** The end of the link that the phone uses now. */
  end: Awaited<ReturnType<RealLink['dial']>>;
}

/** A phone that has paired through the relay, by the way of the code and then by its own. */
async function through(
  t: TestContext,
  says: string[],
  name = 'A phone',
  title = 'New',
): Promise<Way & { secret: Uint8Array }> {
  assert.ok(p);
  const d = await wholeDaemon(
    t,
    says.map((text) => ({ events: [{ text }, { stop: 'end' as const }] })),
  );
  const secret = randomBytes(32);
  const link = await RealLink.open(t, p, { root: d.root, mac: d.mac, secret });
  const at = { port: 0 };
  const clients = new ScriptedClients(t, {
    ...{ clock: systemClock, named: 'xinu' },
    get port() {
      return at.port;
    },
  });
  const phone = clients.device('phone');
  const { code, qr } = d.host.port('pairing').begin({ ...HOST_LINK, id: link.host });
  const ofCode = linkSecretOfCode(Buffer.from(code, 'base64url'));
  await link.listed(linkKeyOf(ofCode));
  const first = await link.dial(ofCode);
  at.port = first.port;
  const mine = randomBytes(32);
  const claim = phone.claim(qr, { linkPub: linkKeyOf(mine), name });
  const claimed = await phone.raw('POST', '/pair/complete', claim, { unsigned: true });
  assert.equal(claimed.status, 200, claimed.bytes.toString());
  const { deviceId = '', daemonPub = '' } = claimed.body as Record<string, string>;
  phone.daemonPub = daemonPub;
  await phone.raw('POST', '/pair/complete', phone.answerPairing(deviceId, true), { unsigned: true });
  await link.listed(linkKeyOf(mine));
  const end = await link.dial(mine);
  at.port = end.port;
  await phone.wait();
  first.end();
  await phone.connect();
  const { thread } = await phone.change('POST', '/threads', { bot: 'primary', space: 'personal', title });
  return { d, link, phone, at, mine, code, thread: (thread as { id: string }).id, end, secret };
}

const upload = async (phone: ScriptedDevice, bytes: Buffer): Promise<string> => {
  const headers = { 'content-type': 'application/octet-stream' };
  const { status } = await phone.raw('POST', '/blobs', new Uint8Array(bytes), { headers });
  assert.ok(status === 200 || status === 201, `the upload was answered with ${status}`);
  return sha256Hex(bytes);
};
const attached = (blob: string, bytes: Buffer, name: string): JsonObject => ({
  ...{ type: 'attachment', blob, name, mediaType: 'application/octet-stream' },
  ...{ size: bytes.length, inputKind: 'attached' },
});
const ofOwner = (w: Way): number =>
  w.d.rows('SELECT id FROM messages WHERE thread_id = ? AND role = ?', w.thread, 'owner').length;

void test(
  'link.nothing_readable: a pairing, a chat, a file and a notice pass our relay, and none of it can be read there',
  o,
  async (t) => {
    const texts = {
      device: word('phone'),
      title: word('title'),
      chat: word('chat'),
      answer: word('answer'),
      file: word('file'),
      fileName: word('name'),
      notice: word('notice'),
    };
    const w = await through(t, [texts.answer, 'A fine file.'], texts.device, texts.title);
    const { d, link, phone, thread, code } = w;

    assert.equal(
      await d.settled((await phone.send(thread, texts.chat))['runId'] as string),
      'succeeded',
      d.lines.slice(-8).join(''),
    );
    // One text over and over is what would show best: written down anyhow it packs to almost nothing, and packed before
    // it was sealed it would be tiny on the way.
    const file = Buffer.from(`${texts.file}\n`.repeat(30_000));
    const blob = await upload(phone, file);
    const { runId } = await phone.change('POST', `/threads/${thread}/messages`, {
      blocks: [attached(blob, file, texts.fileName)],
    });
    await d.settled(runId as string);
    assert.equal(sha256Hex((await phone.raw('GET', `/blobs/${blob}`)).bytes), blob);
    d.store.tx((tx) => putNotice(tx, { code: 'relay_spent', text: texts.notice, threadId: thread }));
    const heard = (text: string) => (): boolean =>
      phone.frames().some(({ frame }) => JSON.stringify(frame).includes(text));
    await until(heard(texts.notice), 'the notice on the phone');
    assert.ok(heard(texts.answer)(), 'the answer on the phone');

    const inTheClear = [Buffer.concat(link.doors.seen)];
    const { operator } = link;
    assert.deepEqual(operator.unread, [], 'every message was read');
    const packets = operator.packets();
    const sealed = Buffer.concat(packets);
    const handshakes = readableHandshakes(packets);
    const everything = [
      Buffer.concat(operator.wire),
      Buffer.concat(operator.messages.map((m) => m.bytes)),
      sealed,
      Buffer.concat(operator.requests),
      ...handshakes,
    ];

    // Each packet comes to the relay and leaves it again. A second copy says nothing new, and it would pack well.
    const once = Buffer.concat(
      operator.messages.filter((m) => m.side === 'up').flatMap((m) => carried(m.bytes)?.packets ?? []),
    );
    const share = packed(once).length / once.length;

    // What there is to see. Each line of it stands in "What whoever runs a relay can see", docs/operations/relay.md.
    const kinds = [...new Set(operator.messages.map((m) => `${m.side} ${m.bytes[0]}`))].sort();
    const homes = Object.values(networkInterfaces()).flatMap((all) => all ?? []);
    const home = homes.filter((i) => !i.internal && i.family === 'IPv4').map((i) => i.address);
    const seen = {
      bytes: { wire: everything[0]?.length, sealed: once.length, packets: packets.length, share },
      kinds,
      handshakes: handshakes.map((h) => ({ bytes: h.length, words: plainWords(h) })),
      requests: [
        ...new Set(operator.requests.map((r) => r.toString('latin1').replaceAll(/[0-9a-f]{64}/g, '<key>'))),
      ],
      homeAddress: home.map((a) =>
        found(everything, { text: a, raw: Buffer.from(a.split('.').map(Number)) }),
      ),
    };
    t.diagnostic(JSON.stringify(seen, null, 1));

    // The search is right: before the daemon it finds each of them.
    for (const [name, text] of Object.entries({ ...texts, code, blob, thread }))
      assert.ok(found(inTheClear, { [name]: text }).length > 0, `${name} is there before the daemon`);
    // The record is right: it holds the public keys, which a relay has to know.
    const keys = { host: link.host, phone: linkKeyOf(w.mine) };
    for (const [name, key] of Object.entries(keys))
      assert.ok(found(everything, { [name]: Buffer.from(key, 'hex') }).length > 0, `the key: ${name}`);

    const secrets = {
      ...{ code, codeBytes: Buffer.from(code, 'base64url'), hostLink: w.secret, phoneLink: w.mine },
      codeLink: linkSecretOfCode(Buffer.from(code, 'base64url')),
    };
    const ours = {
      ...{
        deviceId: phone.id,
        thread,
        blob,
        daemonKey: phone.daemonPub,
        route: '/v1/',
        signed: 'x-xinu-sig',
      },
      ...{ device: 'x-xinu-device', answer200: 'HTTP/1.1 200', shape: '"clientOpId"', event: '"seq"' },
    };
    const ofPackets = [sealed, ...handshakes];
    assert.deepEqual(found(everything, { ...texts, ...secrets }), []);
    assert.deepEqual(found(ofPackets, ours), []);
    const others = operator.messages.map((m) => m.bytes).filter((b) => carried(b) === null);
    assert.deepEqual(found([...unpacked([...others, ...packets])], { ...texts, ...secrets, ...ours }), []);
    // The Mac's own requests to the relay are open to it. Their header `x-xinu-signature` is another than the daemon's.
    assert.deepEqual(found([...unpacked(operator.requests)], { ...texts, ...secrets }), []);

    // The file went by here twice, as large as it is, and what went by cannot be made smaller.
    assert.ok(once.length > 2 * file.length, `${once.length} bytes of ${file.length} up and down`);
    assert.ok(share > 0.97, `it packs to ${share}`);

    assert.ok(handshakes.length > 0, 'the first packets were opened');
  },
);

void test(
  'link.lying_relay: what a relay changes, turns aside or says again reaches nobody (SEC-349)',
  o,
  async (t) => {
    const w = await through(t, ['One.', 'Two.']);
    const { d, link, phone, thread, at } = w;
    const { operator } = link;
    const [phoneKey, hostKey] = [linkKeyOf(w.mine), link.host];

    await t.test('changed bytes are thrown away and sent again', async () => {
      let [seen, changed] = [0, 0];
      operator.lie = ({ bytes }) => {
        const copy = Buffer.from(bytes);
        for (const packet of carried(copy)?.packets ?? []) {
          if (packet.length < 60 || ++seen % 11 !== 0) continue;
          // Now in the head of a packet, now in the middle, now in its seal.
          const where = [1, packet.length >> 1, packet.length - 3][changed % 3] ?? 0;
          packet[where] = (packet[where] ?? 0) ^ (1 << (changed % 8));
          changed += 1;
        }
        return [copy];
      };
      const file = randomBytes(300_000);
      const blob = await upload(phone, file);
      assert.equal(sha256Hex((await phone.raw('GET', `/blobs/${blob}`)).bytes), blob, 'whole, both ways');
      const runId = (await phone.send(thread, 'One?'))['runId'] as string;
      assert.equal(await d.settled(runId), 'succeeded', d.lines.slice(-8).join(''));
      operator.lie = (m) => [m.bytes];
      assert.ok(changed >= 40, `${changed} packets were changed`);
      assert.equal(ofOwner(w), 1);
      t.diagnostic(`changed: ${changed} of ${seen} packets`);
    });

    await t.test('packets that are said again count once, also after the phone has gone', async () => {
      const toHost: Buffer[] = [];
      let twice = 0;
      operator.lie = (m) => {
        if (carried(m.bytes) === null) return [m.bytes];
        twice += 1;
        if (m.side === 'down' && m.caller === hostKey) toHost.push(m.bytes);
        return [m.bytes, Buffer.from(m.bytes)];
      };
      // A whole life of a connection, from its first packet: the phone calls anew.
      w.end.end();
      phone.drop();
      const again = await link.dial(w.mine);
      at.port = again.port;
      const runId = (await phone.send(thread, 'Two?'))['runId'] as string;
      assert.equal(await d.settled(runId), 'succeeded', d.lines.slice(-8).join(''));
      assert.equal(ofOwner(w), 2, 'there once');
      operator.lie = (m) => [m.bytes];

      phone.drop();
      again.end();
      const spoken = (): number => toHost.flatMap((b) => carried(b)?.packets ?? []).length;
      const [joined, count] = [link.doors.joined, link.doors.seen.length];
      const rows = (): unknown[] =>
        ['messages', 'runs', 'devices'].map((x) => d.rows(`SELECT * FROM ${x}`).length);
      const before = rows();
      for (const bytes of toHost) operator.say(hostKey, bytes);
      // The host reads in order, so what comes later on the same line comes behind all of it.
      w.end = await link.dial(w.mine);
      at.port = w.end.port;
      await phone.call('GET', '/inbox');
      assert.deepEqual(rows(), before, 'nothing was written');
      assert.equal(link.doors.joined, joined + 1, 'the daemon heard of the new caller alone');
      const newer = Buffer.concat(link.doors.seen.slice(count)).toString('latin1');
      assert.equal(newer.includes('Two?'), false);
      assert.ok(twice > 20 && spoken() > 10, `${twice} said twice, ${spoken()} said again`);
      t.diagnostic(`said twice: ${twice} messages; said again to the host: ${spoken()} packets`);
    });

    await t.test('another host in the place of ours gets no byte', async () => {
      const theirs = randomBytes(32);
      const falseKey = linkKeyOf(theirs);
      link.friends.push(falseKey);
      await link.listAgain();
      const spy = new Doors(t, dirname(tempRoot(t)), 'spy.sock', () => null);
      await link.serve(theirs, 'false-host', spy.path);
      let [asked, answered] = [0, 0];
      operator.lie = (m: Passing) => {
        const way = carried(m.bytes);
        if (way === null || m.caller !== phoneKey) return [m.bytes];
        if (m.side === 'up' && way.other === hostKey) {
          asked += 1;
          return [readdressed(m.bytes, falseKey)];
        }
        if (m.side === 'down' && way.other === falseKey) {
          answered += 1;
          return [readdressed(m.bytes, hostKey)];
        }
        return [m.bytes];
      };
      phone.drop();
      w.end.end();
      const joined = link.doors.joined;
      const turned = await link.dial(w.mine);
      at.port = turned.port;
      await assert.rejects(
        phone.raw('POST', '/blobs', new Uint8Array(randomBytes(64))),
        (e) => !(e instanceof Refused),
      );
      assert.ok(
        asked > 0 && answered > 0,
        `the false host was asked ${asked} times and answered ${answered} times`,
      );
      assert.deepEqual([spy.joined, spy.seen.length, link.doors.joined], [0, 0, joined]);
      t.diagnostic(
        `turned aside: ${asked} up, ${answered} down; the phone said: ${turned.failures().join(' | ')}`,
      );
      turned.end();
      phone.drop();

      // Under its own key the false host works, so it was the key that kept the phone from it.
      operator.lie = (m) => [m.bytes];
      const known = await link.dial(w.mine, falseKey);
      at.port = known.port;
      const call = phone.raw('GET', '/inbox').catch(() => undefined);
      await until(() => spy.joined === 1 && spy.seen.length > 0, 'a call at the false host');
      known.end();
      await call;
      phone.drop();

      // And the honest way is open again.
      at.port = (await link.dial(w.mine)).port;
      await phone.call('GET', '/inbox');
    });
  },
);

void test('link.nothing_readable: the record of a relay without a seal is read by the same search', () => {
  // The same shape as at the relay, with nothing sealed: every search above would have found it.
  const text = word('open');
  const packet = Buffer.concat([randomBytes(20), Buffer.from(`GET /v1/${text} HTTP/1.1\r\n`)]);
  const head = Buffer.concat([Buffer.from([4]), randomBytes(32), Buffer.from([0])]);
  const [read] = carried(Buffer.concat([head, packet]))?.packets ?? [];
  assert.ok(read);
  assert.deepEqual(found([read], { text, route: '/v1/' }), ['text, as it is', 'route, as it is']);
  assert.ok(packed(Buffer.from(text.repeat(5000))).length < 5000);
});
