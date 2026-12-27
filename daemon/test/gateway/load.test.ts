import assert from 'node:assert/strict';
import { type ClientRequest, request } from 'node:http';
import { connect } from 'node:net';
import { type TestContext, test } from 'node:test';
import { sha256Hex } from '@xinu/proto/signing';
import { Turns } from '../../src/gateway/heavy.ts';
import { fakeModule } from '../support/fake-start.ts';
import { paired } from '../support/paired.ts';
import { type ScriptedDevice, until } from '../support/scripted-client.ts';

/** Asks for a page and does not read the answer, as a phone does that has gone out of reach. */
interface Stalled {
  answered: boolean;
  ended: boolean;
  read(): void;
}
function stalled(t: TestContext, d: ScriptedDevice): Stalled {
  const path = '/v1/audit';
  const state: Stalled = { answered: false, ended: false, read: () => undefined };
  const headers = d.headers('GET', path, '');
  const req: ClientRequest = request({ host: '127.0.0.1', port: d.port, path, headers, agent: false });
  req.on('response', (res) => {
    state.answered = true;
    state.read = () => void res.resume();
    res.on('end', () => assert.fail('it was taken in time'));
    res.on('error', () => undefined);
    res.on('close', () => (state.ended = true));
  });
  req.on('error', () => (state.ended = true));
  req.end();
  t.after(() => req.destroy());
  return state;
}

test('load.heavy_reads: few at a time, one device leaves room for the others, and a pause never waits', async (t) => {
  const { g, phone, add } = await paired(t);
  const mac = await add('mac');
  const cli = await add('cli');
  // More than all buffers between the two hold.
  g.host.store.tx((x) => g.audit.append(x, { kind: 'large', body: { text: 'z'.repeat(16 * 1024 * 1024) } }));
  const { seq } = g.host.store.head();
  const old = `/sync?after=${seq}&epoch=1`;
  const reads = Array.from({ length: 5 }, () => stalled(t, phone));
  await until(() => reads.filter((r) => r.answered).length >= 2);
  // The others of the same device wait, and nobody else does.
  await mac.call('GET', old);
  await cli.call('GET', old);
  await phone.change('POST', '/pause');
  assert.equal(reads.filter((r) => r.answered).length, 2);

  // What is not taken in time loses its connection, and the next in line has its turn.
  await g.clock.advance(120_000);
  await until(() => reads.filter((r) => r.answered).length === 4);
  // Only who reads on finds that out.
  for (const r of reads.slice(0, 2)) r.read();
  await until(() => reads.slice(0, 2).every((r) => r.ended));
});

test('load.turns: in the order they came, past a device that has its share, and once each', async () => {
  const turns = new Turns({ most: 3, each: 2 });
  const got: string[] = [];
  const ends = new Map<string, () => void>();
  const take = (name: string): void => {
    void turns.take(name.charAt(0)).then((end) => {
      got.push(name);
      ends.set(name, end);
    });
  };
  const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
  const end = async (name: string): Promise<void> => {
    ends.get(name)?.();
    await settle();
  };
  for (const name of ['a1', 'a2', 'a3', 'b1', 'b2', 'c1']) take(name);
  await settle();
  assert.deepEqual(got, ['a1', 'a2', 'b1']);
  await end('b1');
  assert.deepEqual(got.slice(3), ['b2'], 'a3 waits for its own device');
  await end('a1');
  await end('a1');
  assert.deepEqual(got.slice(4), ['a3'], 'and an end counts once');
  turns.close();
  await settle();
  assert.deepEqual(got.slice(5), ['c1']);
});

test('load.gone: who leaves the line or the wait for a module costs nothing more', async (t) => {
  const turns = new Turns({ most: 1, each: 1 });
  const end = await turns.take('a');
  const left = new AbortController();
  const waits = turns.take('b', left.signal);
  left.abort(new Error('gone'));
  await assert.rejects(waits, /gone/);
  const next = turns.take('c');
  end();
  (await next)();

  let ready = (): void => undefined;
  let lists = 0;
  const bots = fakeModule('bots', {
    work: () => new Promise((resolve) => (ready = resolve)),
    wire: (h) => h.provide('botList', { list: () => (lists++, []) }),
  });
  const { phone } = await paired(t, { modules: [bots] });
  for (let i = 0; i < 4; i++) {
    const gone = phone.call('GET', '/snapshot').catch(() => undefined);
    // Far enough that it waits for the module.
    await new Promise((resolve) => setTimeout(resolve, 50));
    phone.drop();
    await gone;
  }
  const stays = phone.call('GET', '/snapshot');
  await new Promise((resolve) => setTimeout(resolve, 50));
  ready();
  await stays;
  assert.equal(lists, 1);
});

test('load.gone: a read that waits behind the answer before it is made', async (t) => {
  const { phone } = await paired(t);
  const path = '/v1/inbox';
  const asks = (last: string): string => {
    const headers = Object.entries({
      ...{ host: `127.0.0.1:${phone.port}`, connection: last },
      ...phone.headers('GET', path, ''),
    });
    return [`GET ${path} HTTP/1.1`, ...headers.map(([k, v]) => `${k}: ${v}`), '', ''].join('\r\n');
  };
  // Both come at once, as when a phone has read all of a picture and its last answer has not ended here.
  const got = await new Promise<string>((resolve) => {
    let text = '';
    const socket = connect(phone.port, '127.0.0.1', () => socket.write(asks('keep-alive') + asks('close')));
    socket.on('data', (d) => (text += d.toString()));
    socket.on('error', () => undefined);
    socket.on('close', () => resolve(text));
  });
  assert.equal(got.match(/HTTP\/1\.1 200 /g)?.length, 2, got);
});

test('load.behind: a read behind a file gives up its place on disconnect or timeout', async (t) => {
  const { g, phone } = await paired(t);
  const words = Buffer.from('a file of the owner');
  assert.ok((await phone.raw('POST', '/blobs', words)).status < 300);
  const blobs = g.host.port('blobs');
  const open = blobs.open.bind(blobs);
  const held = Promise.withResolvers<void>();
  // The phone knows the length and can reuse the connection before the daemon finishes closing the file.
  t.mock.method(blobs, 'open', async function* (sha: string) {
    yield* open(sha);
    await held.promise;
  });
  const made = (): number =>
    g.f.lines.filter((l) => l.includes('gateway.request') && l.includes('GET /state')).length;
  const read = (): Promise<unknown> => phone.call('GET', '/state?after=0');
  try {
    // More than the two places a device has. No file ends until the last read has succeeded.
    for (const cause of ['drop', 'drop', 'timeout', 'timeout']) {
      const file = await phone.raw('GET', `/blobs/${sha256Hex(words)}`);
      assert.ok(file.bytes.equals(words));
      const before = made();
      const answer = read();
      await Promise.race([answer, until(() => made() > before, 'the state answer behind the file')]);
      const lost = assert.rejects(answer, { code: 'ECONNRESET' });
      if (cause === 'drop') {
        phone.drop();
        await lost;
      } else {
        await Promise.all([lost, g.clock.advance(120_000)]);
      }
    }
    await read();
  } finally {
    held.resolve();
  }
});
