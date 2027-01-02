import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { DeviceEnrolled } from '@xinu/proto';
import { keyHashOf, newKey } from '@xinu/proto/keys';
import { canonicalJson } from '@xinu/proto/signing';
import { buildBundles } from '../../../tools/src/build.ts';
import type { Pairing } from '../../src/gateway/pairing.ts';
import { type FakeGateway, type GatewayOptions, fakeGateway } from '../support/fake-gateway.ts';
import { fakeModule } from '../support/fake-start.ts';
import { paired } from '../support/paired.ts';
import { ALL } from '../support/routes.ts';
import { type Answer, ScriptedClients, type ScriptedDevice, until } from '../support/scripted-client.ts';
import { settle } from '../support/fake-clock.ts';

const code = (a: Answer): unknown => a.body['code'];
const complete = (d: ScriptedDevice, body: { body: string; signature: string }): Promise<Answer> =>
  d.raw('POST', '/pair/complete', body, { unsigned: true });

async function unpaired(
  t: TestContext,
  o: GatewayOptions = {},
): Promise<{ g: FakeGateway; phone: ScriptedDevice }> {
  const g = await fakeGateway(t, o);
  const phone = new ScriptedClients(t, g).device('phone');
  phone.daemonPub = g.identity.publicKey;
  return { g, phone };
}
const nothingLeft = (g: FakeGateway): void => {
  assert.deepEqual(g.rows('SELECT id FROM devices'), []);
  assert.deepEqual(g.rows('SELECT key_id FROM approval_keys'), []);
  assert.ok([...g.mac.keys.values()].every((state) => state === 'retired'));
};

test('pairing.states: from the code to enrolled, by the documented answers alone', async (t) => {
  const { g, phone } = await unpaired(t);
  const early = phone.claim(
    JSON.stringify({ code: 'AAAAAAAAAAAAAAAAAAAAAA', daemonKeyHash: keyHashOf(g.identity.publicKey) }),
  );
  assert.equal(code(await complete(phone, early)), 'not_found');
  assert.equal(code(await phone.status()), 'pairing_pending');
  // An answer before any claim is nothing.
  assert.equal(
    code(await complete(phone, phone.answerPairing('dev_00000000000000000000000000', true))),
    'not_found',
  );

  g.mac.owner = 'silent';
  const { qr, expiresAt } = g.host.port('pairing').begin();
  assert.equal(expiresAt, g.clock.now() + 300_000);
  assert.deepEqual(Object.keys(JSON.parse(qr) as object).sort(), ['code', 'daemonKeyHash', 'host', 'v']);
  const claim = phone.claim(qr);
  const claimed = await complete(phone, claim);
  assert.equal(claimed.status, 200);
  assert.deepEqual(Object.keys(claimed.body).sort(), ['daemonPub', 'deviceId', 'sixDigits']);
  const [asked] = g.mac.asked;
  assert.equal(asked?.sixDigits, claimed.body['sixDigits']);
  assert.deepEqual(asked?.request, claim, 'the helper gets the whole signed body');

  const deviceId = claimed.body['deviceId'] as string;
  const waiting = await phone.status();
  assert.equal(code(waiting), 'pairing_pending');
  assert.equal(waiting.signed, true);
  assert.equal(code(await complete(phone, claim)), 'not_found', 'the code works once');
  assert.equal((await complete(phone, phone.answerPairing(deviceId, true))).status, 200);
  assert.equal(
    code(await complete(phone, phone.answerPairing(deviceId, true))),
    'conflict',
    'an answer counts once',
  );
  assert.equal(code(await phone.status()), 'pairing_pending');
  nothingLeft(g);

  const said = g.host.port('pairing').hostSaidYes(asked?.pairingId ?? '', phone.approve?.keyId);
  assert.equal(await said, 'active');
});

test('pairing.states: the rows, the event and the audit entry come together', async (t) => {
  const { g, phone } = await paired(t);
  assert.match(phone.id, /^dev_[0-9A-Z]{26}$/);
  const [row] = g.rows('SELECT * FROM devices');
  assert.equal(row?.['sign_key_id'], phone.sign.keyId);
  assert.equal(row?.['state'], 'enrolled');
  const [key] = g.rows('SELECT * FROM approval_keys');
  assert.equal(key?.['state'], 'active');
  assert.equal(key?.['key_id'], phone.approve?.keyId);
  await phone.sync();
  const [event] = phone.applied();
  assert.ok(event?.type === 'device.changed');
  assert.equal(event.payload.change, 'paired');
  // Paired at the host, so no key of another device signed it. The device itself is not told of itself.
  const [stored] = g.rows("SELECT payload FROM events WHERE type = 'device.enrolled'");
  const { device, signedBy } = JSON.parse(String(stored?.['payload'])) as DeviceEnrolled;
  assert.deepEqual([device.id, signedBy], [phone.id, undefined]);
  assert.equal(phone.applied()[1]?.type, 'withheld');
  assert.deepEqual(
    g.audit.entries.map((e) => e.kind),
    ['pairing'],
  );
  // One that missed the answer can still ask.
  const again = await phone.status();
  assert.equal(again.body['deviceId'], phone.id);
  assert.deepEqual(g.rows("SELECT value FROM meta WHERE key = 'enrol_notes'"), [{ value: '[]' }]);
});

test('pairing.both_answers: a no, a silence, a cancel or a restart leaves no row and no key', async (t) => {
  const ends: [
    string,
    (g: FakeGateway, p: ScriptedDevice, id: string, pairingId: string) => Promise<void>,
  ][] = [
    ['no on the phone', async (_g, p, id) => void (await complete(p, p.answerPairing(id, false)))],
    [
      'no at the Mac',
      async (g, p, id, pairingId) => {
        await complete(p, p.answerPairing(id, true));
        g.host.port('pairing').cancel(pairingId);
      },
    ],
    ['silence of the phone', (g) => g.clock.advance(300_001)],
    [
      'silence at the Mac',
      async (g, p, id) => {
        await complete(p, p.answerPairing(id, true));
        await g.clock.advance(300_001);
      },
    ],
  ];
  for (const [name, end] of ends) {
    const { g, phone } = await unpaired(t);
    g.mac.owner = 'silent';
    const { pairingId, qr } = g.host.port('pairing').begin();
    const claimed = await complete(phone, phone.claim(qr));
    const id = claimed.body['deviceId'] as string;
    await end(g, phone, id, pairingId);
    await settle();
    assert.equal(code(await phone.status()), 'not_found', name);
    nothingLeft(g);
    const late = g.host.port('pairing').hostSaidYes(pairingId, phone.approve?.keyId);
    assert.equal(await late, 'declined', name);
    assert.equal(code(await complete(phone, phone.answerPairing(id, true))), 'not_found', name);
    const [failure] = g.rows("SELECT payload FROM events WHERE type = 'health.changed'");
    assert.match(String(failure?.['payload']), /"component":"pairing"/, name);
    assert.equal(g.audit.entries.at(-1)?.kind, 'pairing');
  }
});

test('pairing.cancel_by_id: a cancel ends the attempt it names and no other', async (t) => {
  const { g, phone } = await unpaired(t);
  g.mac.owner = 'silent';
  const pairing = g.host.port('pairing');
  const offered = pairing.openOffer(new ScriptedClients(t, g).device('mac').offer({ hostInstalled: true }));
  const old = pairing.begin();
  const now = pairing.begin();
  assert.notEqual(now.pairingId, old.pairingId);
  // Neither one that is over nor one that never was ends the code on the screen.
  pairing.cancel(old.pairingId);
  pairing.cancel('never-was');
  await complete(phone, phone.claim(now.qr));
  assert.equal(g.mac.asked[0]?.pairingId, now.pairingId, 'the code and its claim are one attempt');
  pairing.cancel(old.pairingId);
  assert.equal(code(await phone.status()), 'pairing_pending');
  const failures = (): number => g.rows("SELECT 1 FROM events WHERE type = 'health.changed'").length;
  assert.equal(failures(), 0);

  pairing.cancel(now.pairingId);
  assert.equal(code(await phone.status()), 'not_found');
  assert.equal(failures(), 1);
  pairing.cancel(now.pairingId);
  assert.equal(failures(), 1, 'a repeat changes nothing');

  // The offer of the Mac was open all the time.
  let ended = false;
  const answer = pairing.confirmOffer(offered.pairingId, 'tag').then((a) => ((ended = true), a));
  await settle();
  assert.equal(ended, false);
  pairing.cancel(offered.pairingId);
  assert.equal(await answer, 'declined');
  nothingLeft(g);
});

test('pairing.sheet: an end on this side closes the window at the Mac, once, and only one that is open', async (t) => {
  const open = async (): Promise<{
    g: FakeGateway;
    phone: ScriptedDevice;
    id: string;
    pairingId: string;
  }> => {
    const { g, phone } = await unpaired(t);
    g.mac.owner = 'silent';
    const { pairingId, qr } = g.host.port('pairing').begin();
    const claimed = await complete(phone, phone.claim(qr));
    return { g, phone, id: claimed.body['deviceId'] as string, pairingId };
  };
  // The phone says no while the Mac still asks.
  const no = await open();
  assert.deepEqual(no.g.mac.cancelled, []);
  no.g.mac.fails = true;
  await complete(no.phone, no.phone.answerPairing(no.id, false));
  await settle();
  assert.deepEqual(no.g.mac.cancelled, [no.pairingId]);
  assert.match(
    no.g.f.lines.join(''),
    /pairing\.sheet/,
    'a helper that fails is in the log and harms nothing',
  );
  assert.equal(code(await no.phone.status()), 'not_found');

  const late = await open();
  await late.g.clock.advance(300_001);
  assert.deepEqual(late.g.mac.cancelled, [late.pairingId], 'the time ran out');

  const next = await open();
  next.g.host.port('pairing').begin();
  await settle();
  assert.deepEqual(next.g.mac.cancelled, [next.pairingId], 'a new code took its place');

  // The Mac has answered, or ended it itself: its window is not there any more.
  const answered = await open();
  const said = answered.g.host.port('pairing').hostSaidYes(answered.pairingId, answered.phone.approve?.keyId);
  await complete(answered.phone, answered.phone.answerPairing(answered.id, false));
  assert.equal(await said, 'declined');
  const ended = await open();
  ended.g.host.port('pairing').cancel(ended.pairingId);
  await settle();
  for (const { g } of [answered, ended]) assert.deepEqual(g.mac.cancelled, []);
  const { g } = await paired(t);
  assert.deepEqual(g.mac.cancelled, []);

  // The window of an offer closes the same way when the new Mac says no.
  const lone = await unpaired(t);
  const mac = new ScriptedClients(t, lone.g).device('mac');
  mac.daemonPub = lone.g.identity.publicKey;
  const offered = lone.g.host.port('pairing').openOffer(mac.offer());
  await complete(mac, mac.answerPairing(offered.deviceId, false));
  await settle();
  assert.deepEqual(lone.g.mac.cancelled, [offered.pairingId]);
});

test('pairing.attempts: a cancel or an answer for an earlier offer of the same Mac leaves the new one alone', async (t) => {
  const { g } = await unpaired(t);
  const pairing = g.host.port('pairing');
  const mac = new ScriptedClients(t, g).device('mac');
  mac.daemonPub = g.identity.publicKey;
  const first = pairing.openOffer(mac.offer({ hostInstalled: true }));
  const paired = pairing.confirmOffer(first.pairingId, 'tag');
  assert.equal((await complete(mac, mac.answerPairing(first.deviceId, true))).status, 200);
  assert.equal(await paired, 'active');
  const again = pairing.openOffer(mac.offer({ hostInstalled: true }));
  assert.equal(again.deviceId, first.deviceId, 'the Mac keeps its id');
  assert.notEqual(again.pairingId, first.pairingId);
  pairing.cancel(first.pairingId);
  assert.equal(await pairing.confirmOffer(first.pairingId, null), 'declined');
  const answer = pairing.confirmOffer(again.pairingId, 'tag');
  assert.equal((await complete(mac, mac.answerPairing(again.deviceId, true))).status, 200);
  assert.equal(await answer, 'active');
});

test('pairing.at_host: the app on this Mac answers through Xinu Host, and only its own key counts', async (t) => {
  const { g, phone } = await unpaired(t);
  const pairing = g.host.port('pairing');
  const clients = new ScriptedClients(t, g);
  const [mac, other] = [clients.device('mac'), clients.device('mac')];
  mac.daemonPub = other.daemonPub = g.identity.publicKey;
  const opened = pairing.openOffer(mac.offer({ hostInstalled: true }));
  let isOver = false;
  const said = pairing.confirmOffer(opened.pairingId, 'tag').then((a) => ((isOver = true), a));
  assert.throws(() => pairing.answer(other.answerPairing(opened.deviceId, true)), { code: 'bad_signature' });
  assert.throws(() => pairing.answer({ body: '{}', signature: 's' }), { code: 'invalid_argument' });
  const { qr } = pairing.begin();
  assert.throws(() => pairing.answer(phone.claim(qr)), { code: 'invalid_argument' });
  await settle();
  assert.equal(isOver, false, 'the word of the Mac alone lets nobody in');
  pairing.answer(mac.answerPairing(opened.deviceId, true));
  assert.equal(await said, 'active');
  assert.throws(() => pairing.answer(mac.answerPairing(opened.deviceId, false)), { code: 'not_found' });

  // A no in the app ends it, whatever is said at the Mac afterwards.
  const second = pairing.openOffer(mac.offer({ hostInstalled: true }));
  pairing.answer(mac.answerPairing(second.deviceId, false));
  assert.equal(await pairing.confirmOffer(second.pairingId, 'tag'), 'declined');
});

test('pairing.cancel_by_id: nobody is asked at the Mac for an attempt that ended before', async (t) => {
  let ready = (): void => undefined;
  const asked: unknown[] = [];
  const host = fakeModule('helper', {
    work: () => new Promise((resolve) => (ready = resolve)),
    wire: (h) =>
      h.provide('pairingHost', {
        confirm: (p) => (asked.push(p), Promise.resolve(false)),
        cancel: () => Promise.resolve(),
        enrol: () => Promise.resolve(false),
        forget: () => Promise.resolve(),
        retire: () => Promise.resolve(),
      }),
  });
  const g = await fakeGateway(t, { without: ['pairingHost'], modules: [host] });
  const { pairingId, qr } = g.host.port('pairing').begin();
  g.port = Number((JSON.parse(qr) as { host: string }).host.split(':')[1]);
  const phone = new ScriptedClients(t, g).device('phone');
  assert.equal((await complete(phone, phone.claim(qr))).status, 200);
  g.host.port('pairing').cancel(pairingId);
  ready();
  await settle();
  assert.deepEqual(asked, []);
});

test('pairing.both_answers: the Mac says no, or names another key', async (t) => {
  const { g, phone } = await unpaired(t);
  g.mac.owner = 'no';
  await assert.rejects(phone.pair(g.host.port('pairing').begin().qr), { code: 'not_found' });
  nothingLeft(g);
  g.mac.owner = 'silent';
  const { pairingId, qr } = g.host.port('pairing').begin();
  const claimed = await complete(phone, phone.claim(qr));
  const id = claimed.body['deviceId'] as string;
  await complete(phone, phone.answerPairing(id, true));
  assert.equal(await g.host.port('pairing').hostSaidYes(pairingId, newKey().keyId), 'declined');
  nothingLeft(g);
});

test('pairing.both_answers: a restart while it waits, and a crash after both answers, leave nothing', async (t) => {
  const { g, phone } = await unpaired(t);
  g.mac.owner = 'silent';
  const { pairingId, qr } = g.host.port('pairing').begin();
  const claimed = await complete(phone, phone.claim(qr));
  const id = claimed.body['deviceId'] as string;
  await complete(phone, phone.answerPairing(id, true));
  // The helper is told `active` and stores the key, but the daemon ends before it writes its rows.
  assert.equal(await g.host.port('pairing').hostSaidYes(pairingId, phone.approve?.keyId), 'active');
  g.mac.keys.set(phone.approve?.keyId ?? '', 'active');
  await g.restart();
  await until(() => g.mac.forgotten.includes(id));
  nothingLeft(g);
  assert.equal(code(await phone.status()), 'pairing_pending', 'the claim is forgotten');
});

test('pairing.both_answers: when the audit entry cannot be saved the pairing fails', async (t) => {
  const { g, phone } = await unpaired(t);
  g.audit.fails = true;
  await assert.rejects(phone.pair(g.host.port('pairing').begin().qr), { code: 'not_found' });
  await until(() => g.mac.forgotten.length === 1);
  nothingLeft(g);
});

test('pairing.attacks: reuse, time, a restart, a cancel, other keys and other claims', async (t) => {
  const { g, phone } = await unpaired(t);
  const pairing = (): ReturnType<typeof g.host.port<'pairing'>> => g.host.port('pairing');
  const old = pairing().begin().qr;
  await g.clock.advance(301_000);
  assert.equal(code(await complete(phone, phone.claim(old))), 'not_found');
  const lost = pairing().begin().qr;
  await g.restart();
  assert.equal(code(await complete(phone, phone.claim(lost))), 'not_found');
  const cancelled = pairing().begin();
  pairing().cancel(cancelled.pairingId);
  assert.equal(code(await complete(phone, phone.claim(cancelled.qr))), 'not_found');
  const first = pairing().begin().qr;
  const { qr } = pairing().begin();
  assert.equal(code(await complete(phone, phone.claim(first))), 'unauthenticated', 'the newest code counts');

  const claim = phone.claim(qr);
  assert.equal(
    code(await complete(phone, { ...claim, signature: newKey().sign(claim.body) })),
    'bad_signature',
  );
  assert.equal(code(await complete(phone, { ...claim, body: `${claim.body} ` })), 'invalid_argument');
  const elsewhere = phone.claim(qr, { daemonKeyHash: keyHashOf(newKey().publicKey) });
  assert.equal(code(await complete(phone, elsewhere)), 'unauthenticated');
  assert.equal(code(await complete(phone, phone.claim(qr, { deviceKind: 'mac' }))), 'policy_blocked');
  assert.equal(code(await complete(phone, phone.claim(qr, { deviceKind: 'node' }))), 'policy_blocked');
  assert.equal(code(await complete(phone, phone.claim(qr, { deviceKind: 'cli' }))), 'policy_blocked');
  assert.equal(
    code(await complete(phone, phone.claim(qr, { approvePub: phone.sign.publicKey }))),
    'invalid_argument',
  );
  assert.equal(code(await complete(phone, phone.claim(qr, { approvePub: 'AAAA' }))), 'invalid_argument');

  g.mac.owner = 'silent';
  const claimed = await complete(phone, claim);
  const id = claimed.body['deviceId'] as string;
  phone.id = id;
  assert.equal(code(await phone.raw('GET', '/inbox')), 'unauthenticated', 'a claim is no device yet');
  phone.id = phone.sign.keyId;
  assert.equal(code(await phone.raw('GET', '/inbox')), 'unauthenticated');

  // Somebody else answers for the phone, or the phone's answer is brought for another claim.
  const { body } = phone.answerPairing(id, true);
  assert.equal(code(await complete(phone, { body, signature: newKey().sign(body) })), 'bad_signature');
  const forOther = canonicalJson({
    ...{ v: 1, kind: 'pairing_answer', deviceId: id, match: true },
    daemonKeyHash: keyHashOf(newKey().publicKey),
  });
  assert.equal(
    code(await complete(phone, { body: forOther, signature: phone.sign.sign(forOther) })),
    'unauthenticated',
  );
  nothingLeft(g);
});

test('pairing.attacks: guesses are answered five times a second and do not close the window', async (t) => {
  const { g, phone } = await unpaired(t);
  const { qr } = g.host.port('pairing').begin();
  const guess = (): Promise<string> => {
    const claim = phone.claim(qr, { code: phone.nonce() });
    return complete(phone, claim).then(
      (a) => String(code(a)),
      () => 'dropped',
    );
  };
  const answers = await Promise.all(Array.from({ length: 40 }, guess));
  assert.equal(answers.filter((a) => a === 'unauthenticated').length, 5);
  assert.equal(answers.filter((a) => a === 'dropped').length, 35);
  await g.clock.advance(1001);
  assert.equal(await guess(), 'unauthenticated');
  const health = () => (g.host.port('pairing') as unknown as Pairing).health();
  assert.match(health()[0]?.detail ?? '', /with a wrong code\. It was not added\./);
  await phone.pair(qr);
  assert.deepEqual(health(), [], 'a device that was added ends it');
  // One line of the audit log for them, not one for each.
  assert.equal(g.audit.entries.filter((e) => e.body['result'] === 'wrong_code').length, 1);
});

test('pairing.health: a wrong code is told for a day, and the owner who says no is no fault', async (t) => {
  const { g, phone } = await unpaired(t);
  const health = () => (g.host.port('pairing') as unknown as Pairing).health().map((c) => c.state);
  g.mac.owner = 'silent';
  const { qr } = g.host.port('pairing').begin();
  const { deviceId } = (await complete(phone, phone.claim(qr))).body as { deviceId: string };
  assert.equal((await complete(phone, phone.answerPairing(deviceId, false))).status, 200);
  assert.equal(g.audit.entries.filter((e) => e.body['result'] === 'declined').length, 1);
  assert.deepEqual(health(), []);
  const other = g.host.port('pairing').begin();
  await complete(phone, phone.claim(other.qr, { code: phone.nonce() }));
  assert.deepEqual(health(), ['failed']);
  await g.clock.advance(24 * 60 * 60 * 1000);
  assert.deepEqual(health(), []);
});

test('pairing.attacks: a paired key does not pair twice, a revoked one not at all, a used approval key never', async (t) => {
  const { g, phone, add } = await paired(t);
  const begin = (): string => g.host.port('pairing').begin().qr;
  assert.equal(code(await complete(phone, phone.claim(begin()))), 'conflict');
  const cli = await add('cli');
  await phone.change('POST', `/devices/${phone.id}/revoke`);
  assert.equal(code(await complete(phone, phone.claim(begin()))), 'device_revoked');
  const { approve } = phone;
  phone.sign = newKey();
  assert.equal(
    code(await complete(phone, phone.claim(begin()))),
    'conflict',
    'the approval key had its time',
  );
  phone.approve = newKey();
  await phone.pair(begin());
  assert.notEqual(phone.approve.keyId, approve?.keyId);
  await cli.call('GET', '/inbox');
});

test('pairing.release_bundle: a release refuses software keys and holds no host that confirms itself', async (t) => {
  const { g, phone } = await unpaired(t, { release: true });
  const { qr } = g.host.port('pairing').begin();
  assert.equal(code(await complete(phone, phone.claim(qr))), 'policy_blocked');
  assert.equal((await complete(phone, phone.claim(qr, { approveKeyKind: 'enclave' }))).status, 200);

  const without = await fakeGateway(t, { release: true, without: ['pairingHost'] });
  assert.throws(() => without.host.port('pairing').begin(), { code: 'unsupported' });

  const outDir = mkdtempSync(join(tmpdir(), 'xinu-bundle-'));
  t.after(() => rmSync(outDir, { recursive: true, force: true }));
  await Promise.all(
    (['release', 'development'] as const).map((kind) => buildBundles({ kind, outDir: join(outDir, kind) })),
  );
  // No build holds one any more: Xinu Host alone gives the key, the answer of the owner and the secrets.
  const marks = ['SelfConfirmingHost', 'development-identity.key', 'development-stand-ins', 'dev-secrets'];
  const bundle = (kind: string): string => readFileSync(join(outDir, kind, 'xinud.mjs'), 'utf8');
  for (const kind of ['development', 'release'])
    for (const mark of marks) assert.ok(!bundle(kind).includes(mark), `${kind}: ${mark}`);
});

test('ledger.pending: after a restore each device waits for its own ledger call', async (t) => {
  const { g, phone, add, clients } = await paired(t, { ledger: true });
  const cli = await add('cli');
  const former = phone.id;
  g.host.store.bumpEpoch('restore', 2);
  g.host.store.tx((tx) => tx.prepare("UPDATE devices SET state = 'revoked'").run([]));
  const begin = (): string => g.host.port('pairing').begin().qr;
  const rePair = { deviceId: former, epoch: 1 };
  assert.equal(
    code(await complete(phone, phone.claim(begin(), { rePair: { ...rePair, epoch: 2 } }))),
    'conflict',
  );
  assert.equal(
    code(await complete(phone, phone.claim(begin(), { rePair }))),
    'conflict',
    'the old approval key',
  );

  // The same signing key, a new approval key and a new id.
  phone.approve = newKey();
  await phone.pair(begin(), { rePair });
  assert.notEqual(phone.id, former);
  assert.equal(phone.epoch, 2);
  g.ledger.waits.add(phone.id);
  for (const { id, route, path } of ALL.filter(
    (r) => r.route.auth === 'device' && r.id !== 'POST /sync/ledger',
  )) {
    if (id === 'WS /node') continue;
    const refused =
      route.method === 'WS'
        ? await phone.connect({ path }).then(
            () => null,
            (e: { code: string }) => e.code,
          )
        : code(await phone.raw(route.method, path, route.method === 'GET' ? null : {}));
    assert.equal(refused, 'conflict', id);
  }
  // Another device pairs later and waits on its own.
  cli.sign = newKey();
  await cli.pair(begin(), { rePair: { deviceId: cli.id, epoch: 1 } });
  g.ledger.waits.add(cli.id);

  const good = { kind: 'purge', id: 'tmb_1', refs: ['fct_1'] };
  const proof = g.ledger.add('purge', good.id, good.refs);
  const entries = [
    { ...good, proof },
    { ...good, id: 'tmb_2', proof },
    { ...good, id: 'tmb_3', proof: { ...proof, keyId: 'x' } },
  ];
  const answer = await phone.call('POST', '/sync/ledger', {
    entries: entries.map((e) => ({ ...e, proof: { ...e.proof } })),
  });
  assert.deepEqual(answer, { applied: ['tmb_1'], open: ['tmb_2', 'tmb_3'] });
  assert.deepEqual(
    g.ledger.applied.map((e) => e.id),
    ['tmb_1'],
    'what is not proven never reaches the ledger',
  );
  await phone.call('GET', '/inbox');
  assert.equal(code(await cli.raw('GET', '/inbox')), 'conflict');
  await cli.call('POST', '/sync/ledger', { entries: [] });
  await cli.call('GET', '/inbox');

  // A device that the ledger names as revoked stays out, under any id.
  const lost = clients.device('phone');
  lost.sign = newKey();
  g.ledger.add('device', 'dev_lost', []);
  assert.equal(
    code(await complete(lost, lost.claim(begin(), { rePair: { deviceId: 'dev_lost', epoch: 1 } }))),
    'device_revoked',
  );
});

test('revoke.open_socket: closed at once, the next request refused with a signed answer', async (t) => {
  const revoked: string[] = [];
  const { g, phone, add } = await paired(t, {
    wire: (h) =>
      h.extend('devices', (d) =>
        d.onRevoked((_t, id, o) => revoked.push(`${id} ${o.approvalOnly} ${o.keyIds.join()}`)),
      ),
  });
  const cli = await add('cli');
  await cli.connect();
  await phone.connect();
  await until(() => phone.cursor > 0 && cli.cursor > 0);
  const op = { clientOpId: 'revoke-phone' };
  await cli.call('POST', `/devices/${phone.id}/revoke`, op);
  await until(() => phone.closed !== null);
  assert.equal(phone.closed?.code, 4401);
  const last = phone.applied().findLast((e) => e.type === 'device.changed')?.payload;
  assert.equal(last?.change, 'revoked');
  assert.deepEqual(last?.device.canApprove, false);
  const next = await phone.raw('GET', '/inbox');
  assert.equal(code(next), 'device_revoked');
  assert.equal(next.signed, true);
  await assert.rejects(phone.connect(), { code: 'device_revoked' });
  assert.deepEqual(revoked, [`${phone.id} false ${phone.approve?.keyId}`]);
  await until(() => g.mac.forgotten.includes(phone.id));
  // A repeat changes nothing, and a device may end itself.
  await cli.call('POST', `/devices/${phone.id}/revoke`, op);
  await cli.change('POST', `/devices/${phone.id}/revoke`);
  assert.equal(revoked.length, 1);
  await cli.change('POST', `/devices/${cli.id}/revoke`);
  assert.equal(code(await cli.raw('GET', '/inbox')), 'device_revoked');
  await assert.rejects(
    add('cli').then((c) => c.change('POST', '/devices/dev_x/revoke')),
    { code: 'not_found' },
  );
});

test('revoke.lost: a device that was removed as lost is marked so, and an old one that was put away is not', async (t) => {
  const { g, phone, add } = await paired(t);
  const [old, lost] = [await add('cli'), await add('cli')];
  await phone.change('POST', `/devices/${old.id}/revoke`);
  await phone.change('POST', `/devices/${lost.id}/revoke`, { lost: true });
  const marked = g.rows('SELECT id FROM devices WHERE lost = 1').map((d) => d['id']);
  assert.deepEqual(marked, [lost.id]);
});

test('revoke.repeat: the host sends it again after a restart, and the list says since when', async (t) => {
  const { g, phone, add } = await paired(t);
  const cli = await add('cli');
  const of = (id: string): { state?: string; revokedAt?: number } =>
    g.host
      .port('devices')
      .list()
      .find((d) => d.id === id) ?? {};
  const at = g.clock.now();
  g.host.port('devices').revoke(cli.id, 'host');
  const traces = (): unknown[] => [
    g.rows("SELECT seq FROM events WHERE type = 'device.changed'"),
    g.audit.entries.length,
    of(cli.id),
  ];
  const before = traces();
  assert.deepEqual([of(cli.id).state, of(cli.id).revokedAt], ['revoked', at]);
  assert.ok(of(phone.id).state === 'enrolled' && !('revokedAt' in of(phone.id)));
  const listed = (await phone.raw('GET', '/devices')).body['devices'] as { id: string; revokedAt?: number }[];
  assert.equal(listed.find((d) => d.id === cli.id)?.revokedAt, at);

  await g.clock.advance(5000);
  await g.restart();
  g.host.port('devices').revoke(cli.id, 'host');
  assert.deepEqual(traces(), before, 'done once, and answered as done');
});

test('revoke.open_socket: a change that waits for its work is refused when the device is revoked meanwhile', async (t) => {
  let go = (): void => undefined;
  const { phone, add, g } = await paired(t, {
    wire(h) {
      const waits = (): Promise<void> => new Promise((resolve) => (go = resolve));
      h.provide('secretCarrier', { put: waits, aside: waits });
    },
  });
  const cli = await add('cli');
  const slow = phone.raw('POST', '/secrets/a-key', { clientOpId: 'slow', value: 'x' });
  const known = go;
  await until(() => go !== known);
  await cli.change('POST', `/devices/${phone.id}/revoke`);
  go();
  const answer = await slow;
  assert.equal(code(answer), 'device_revoked');
  assert.equal(answer.signed, true);
  assert.deepEqual(g.rows("SELECT 1 FROM client_ops WHERE client_op_id = 'slow'"), []);
});
