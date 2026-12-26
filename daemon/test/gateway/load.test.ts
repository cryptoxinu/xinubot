import assert from 'node:assert/strict';
import { type ClientRequest, request } from 'node:http';
import { connect } from 'node:net';
import { type TestContext, test } from 'node:test';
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

test('load.next: the next request on a connection is answered while the answer before it still leaves', async (t) => {
  const { g, phone } = await paired(t);
  g.host.store.tx((x) => g.audit.append(x, { kind: 'large', body: { text: 'z'.repeat(16 * 1024 * 1024) } }));
  const asks = (path: string, more: Record<string, string> = {}): string => {
    const headers = { host: `127.0.0.1:${g.port}`, ...phone.headers('GET', path, ''), ...more };
    const lines = Object.entries(headers).map(([k, v]) => `${k}: ${v}`);
    return [`GET ${path} HTTP/1.1`, ...lines, '', ''].join('\r\n');
  };
  const parts: Buffer[] = [];
  await new Promise<void>((resolve, reject) => {
    // Nothing is read for a while, so the first answer is still on its way when the second is asked for.
    const socket = connect(g.port, '127.0.0.1', () => {
      socket.write(asks('/v1/audit') + asks('/v1/inbox', { connection: 'close' }));
      setTimeout(() => socket.on('data', (part) => parts.push(part)), 200);
    });
    socket.on('error', reject);
    socket.on('close', () => resolve());
  });
  assert.equal(Buffer.concat(parts).toString().split('HTTP/1.1 200 ').length - 1, 2);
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
