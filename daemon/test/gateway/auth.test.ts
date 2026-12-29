import assert from 'node:assert/strict';
import { connect } from 'node:net';
import { test } from 'node:test';
import { newKey } from '@xinu/proto/keys';
import { sha256Hex } from '@xinu/proto/signing';
import { HEADERS, PROTOCOL } from '@xinu/proto/wire';
import { fakeGateway } from '../support/fake-gateway.ts';
import { paired } from '../support/paired.ts';
import { ALL } from '../support/routes.ts';
import { type Forged, ScriptedClients, until } from '../support/scripted-client.ts';
import { typed } from '../support/temp-store.ts';

const message = (): { clientOpId: string; blocks: never[] } => ({
  clientOpId: 'op-forged',
  blocks: typed('hello') as never[],
});

test('auth.request_table: a changed, late or repeated request is refused and does nothing', async (t) => {
  const { g, phone } = await paired(t);
  const thread = g.thread();
  const path = `/threads/${thread}/messages`;
  await g.clock.advance(120_000);
  const now = g.clock.now();
  const cases: [string, string, Forged][] = [
    ['unsigned', 'unauthenticated', { unsigned: true }],
    ['a key of somebody else', 'bad_signature', { key: newKey() }],
    ['the approval key', 'bad_signature', { key: phone.approve ?? newKey() }],
    ['another method', 'bad_signature', { signedMethod: 'PUT' }],
    ['another path', 'bad_signature', { signedPath: `/v1/threads/${g.thread()}/messages` }],
    ['another body', 'bad_signature', { signedBody: sha256Hex('{}') }],
    ['61 seconds late', 'unauthenticated', { time: now - 61_000 }],
    ['61 seconds early', 'unauthenticated', { time: now + 61_000 }],
    ['an unknown device', 'unauthenticated', { device: 'dev_00000000000000000000000000' }],
    ['a short nonce', 'unauthenticated', { nonce: 'abc' }],
    ['a time with a zero in front', 'unauthenticated', { headers: { [HEADERS.time]: `0${now}` } }],
    ['another epoch than signed', 'bad_signature', { headers: { [HEADERS.epoch]: '2' } }],
  ];
  for (const [name, code, forged] of cases) {
    const answer = await phone.raw('POST', path, message(), forged);
    assert.equal(answer.body['code'], code, name);
    assert.equal(answer.status, 401, name);
  }
  const late = await phone.raw('GET', '/inbox', null, { time: now - 61_000 });
  assert.deepEqual(late.body['details'], { now });

  // The time is right each time: only the nonce is old.
  const nonce = phone.nonce();
  assert.equal((await phone.raw('GET', '/inbox', null, { nonce })).status, 200);
  for (const wait of [0, 100_000, 190_000]) {
    await g.clock.advance(wait);
    assert.equal((await phone.raw('GET', '/inbox', null, { nonce })).body['code'], 'unauthenticated');
  }
  await g.clock.advance(20_000);
  assert.equal((await phone.raw('GET', '/inbox', null, { nonce })).status, 200);

  assert.deepEqual(g.rows('SELECT id FROM messages'), []);
  const answer = await phone.raw('POST', path, message());
  assert.equal(answer.status, 202);
  assert.equal(answer.signed, true);
});

test('auth.request_table: a request from before the start is refused after it', async (t) => {
  const { g, phone } = await paired(t);
  await g.clock.advance(10_000);
  const nonce = phone.nonce();
  const time = g.clock.now();
  assert.equal((await phone.raw('GET', '/inbox', null, { nonce, time })).status, 200);
  await g.clock.advance(5000);
  await g.restart();
  // Its nonce is forgotten, so the time is what refuses it.
  assert.equal((await phone.raw('GET', '/inbox', null, { nonce, time })).body['code'], 'unauthenticated');
  assert.equal((await phone.raw('GET', '/inbox')).status, 200);
});

test('auth.before_body: a refusal comes before the body is read', async (t) => {
  const { g, phone } = await paired(t);
  const path = `/threads/${g.thread()}/messages`;
  // The client goes on writing and never ends its body.
  const answer = await phone.raw('POST', path, null, { key: newKey(), endless: true });
  assert.equal(answer.body['code'], 'bad_signature');
  assert.equal(answer.headers.connection, 'close');
  const large = { 'content-length': String(2 * 1024 * 1024) };
  const refused = await phone.raw('POST', path, null, { endless: true, headers: large });
  assert.equal(refused.status, 413);
  assert.deepEqual(refused.body['details'], { maxBytes: 1024 * 1024 });
  assert.equal(refused.signed, true);
  const claim = await phone.raw('POST', '/pair/complete', null, {
    ...{ unsigned: true, endless: true, headers: { 'content-length': '5000' } },
  });
  assert.deepEqual(claim.body['details'], { maxBytes: 4096 });
  // The daemon is as well as before.
  assert.equal((await phone.raw('GET', '/inbox')).status, 200);
});

test('headers.forged: what a proxy says, another host and any origin give nothing', async (t) => {
  const { g, phone } = await paired(t);
  const forged = {
    ...{ 'x-forwarded-for': '127.0.0.1', 'x-forwarded-user': 'owner', 'tailscale-user-login': 'owner' },
    ...{ 'x-real-ip': '127.0.0.1', forwarded: 'for=127.0.0.1' },
  };
  const unsigned = await phone.raw('GET', '/inbox', null, { unsigned: true, headers: forged });
  assert.equal(unsigned.body['code'], 'unauthenticated');
  assert.equal((await phone.raw('GET', '/inbox', null, { headers: forged })).status, 200);
  for (const headers of [
    ...['evil.example', 'evil.example:80', '127.0.0.1', `[::1]:${g.port}`].map((host) => ({ host })),
    ...['null', 'http://localhost', `http://127.0.0.1:${g.port}`].map((origin) => ({ origin })),
  ]) {
    const answer = await phone.raw('GET', '/inbox', null, { headers });
    assert.equal(answer.status, 401, JSON.stringify(headers));
    assert.equal(answer.signed, false);
  }
  const localhost = { headers: { host: `localhost:${g.port}` } };
  assert.equal((await phone.raw('GET', '/inbox', null, localhost)).status, 200);
});

test('auth.every_route: an unsigned call of any route is refused, but for the six', async (t) => {
  const { g, phone } = await paired(t);
  const before = g.host.store.head().seq;
  const open: string[] = [];
  for (const { id, route, path } of ALL) {
    if (route.method === 'WS') {
      const refused = (e: { code: string }): boolean => e.code === 'unauthenticated';
      await assert.rejects(phone.connect({ path, forged: { unsigned: true } }), refused, id);
      continue;
    }
    const answer = await phone.raw(route.method, path, null, { unsigned: true });
    assert.ok(answer.status >= 400, id);
    if (route.auth === 'none') open.push(id);
    else assert.equal(answer.body['code'], 'unauthenticated', id);
  }
  assert.deepEqual(open.sort(), [
    'GET /pair/status',
    'POST /hello',
    'POST /hooks/{hook}',
    'POST /pair/complete',
    'POST /pair/successor',
    'POST /recovery/proof',
  ]);
  assert.equal(g.host.store.head().seq, before);
});

test('auth.hello: signs a nonce, tells nothing else, and at most twenty times a second', async (t) => {
  const g = await fakeGateway(t);
  const client = new ScriptedClients(t, g).device('cli');
  const hello = (): ReturnType<typeof client.raw> =>
    client.raw('POST', '/hello', { nonce: client.nonce(), protocol: { ...PROTOCOL } }, { unsigned: true });
  const first = await hello();
  assert.deepEqual(Object.keys(first.body).sort(), ['daemonPub', 'protocol', 'signature']);
  assert.equal(first.body['daemonPub'], g.identity.publicKey);
  for (let i = 1; i < 20; i++) assert.equal((await hello()).status, 200);
  assert.equal((await hello()).status, 429);
  await g.clock.advance(1001);
  assert.equal((await hello()).status, 200);
});

test('auth.fill: whoever tries a way gets as much back as it sent, up to two full packets', async (t) => {
  const g = await fakeGateway(t);
  const client = new ScriptedClients(t, g).device('cli');
  const back = async (fill: string): Promise<unknown> =>
    (await client.raw('GET', '/hello', null, { unsigned: true, headers: { [HEADERS.fill]: fill } })).headers[
      HEADERS.fill
    ];
  assert.equal(await back('x'.repeat(2400)), 'x'.repeat(2400));
  for (const other of ['x'.repeat(2401), 'a word']) assert.equal(await back(other), undefined);
});

test('auth.slow_stranger: a body that does not come is cut off after ten seconds', async (t) => {
  const g = await fakeGateway(t);
  const client = new ScriptedClients(t, g).device('cli');
  let ended = false;
  const call = client.raw('POST', '/hello', null, { unsigned: true, endless: true }).then(
    () => 'answered',
    () => 'cut off',
  );
  void call.then(() => (ended = true));
  await until(() => g.clock.waiting > 0);
  await g.clock.advance(9_900);
  assert.equal(ended, false);
  await g.clock.advance(200);
  assert.equal(await call, 'cut off');
});

test('auth.malformed: what is no request gets a short answer and a closed connection', async (t) => {
  const g = await fakeGateway(t);
  const say = (text: string): Promise<string> =>
    new Promise((resolve) => {
      let got = '';
      const socket = connect(g.port, '127.0.0.1', () => socket.write(text));
      socket.on('data', (d) => (got += d.toString()));
      socket.on('error', () => undefined);
      socket.on('close', () => resolve(got));
    });
  assert.match(await say('nonsense\r\n\r\n'), /^HTTP\/1\.1 400 /);
  assert.match(
    await say(`GET /v1/inbox HTTP/1.1\r\nhost: x\r\nx-much: ${'a'.repeat(20_000)}\r\n\r\n`),
    /^HTTP\/1\.1 400 /,
  );
  await g.clock.advance(10_000);
  const lines = g.f.lines.filter((l) => l.includes('gateway.refused'));
  assert.equal(lines.length, 1);
  assert.match(lines[0] ?? '', /"malformed":2/);
});
