import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { NodeSocket } from '../../src/gateway/ports.ts';
import { CLOSE } from '../../src/gateway/stream.ts';
import { NodeHouse } from '../../src/nodes/house.ts';
import { NodeSession } from '../../src/nodes/session.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { codeIs } from '../support/temp-store.ts';

// One line to a further Mac, without a socket and with a clock that stands still.

const HELLO = { protocolVersion: 1, appVersion: '1.0.0', osVersion: '27.0', platform: 'mac' };

function line() {
  const clock = new FakeClock();
  const sent: JsonObject[] = [];
  const heard: unknown[] = [];
  let closed: number | null = null;
  let ends = 0;
  let hears: (text: string) => void = () => undefined;
  const socket: NodeSocket = {
    params: {},
    send: (text) => void sent.push(JSON.parse(text) as JsonObject),
    sendBytes: () => undefined,
    waiting: () => 0,
    onMessage: (fn) => void (hears = fn),
    onClose: () => undefined,
    close: (code) => void (closed = code),
  };
  const ok = (p: unknown) => {
    heard.push(p);
    return { ok: true } as const;
  };
  const session = new NodeSession({
    ...{ deviceId: 'dev_x', socket, clock },
    log: { info: () => undefined, error: () => undefined },
    heard: {
      ...{ 'node.desk_held': ok, 'node.desk_over': ok },
      'node.desk_frame': (p) => {
        heard.push(p);
        return { wanted: false };
      },
      'node.hello': () => ({ epoch: 1, approved: {}, approvers: [] }),
      ...{ 'node.house_said': ok, 'node.house_ended': ok, 'node.house_moved': ok },
    },
    onEnd: () => (ends += 1),
  });
  const says = (m: JsonObject): void => hears(JSON.stringify({ jsonrpc: '2.0', ...m }));
  return {
    ...{ session, clock, sent, heard, says, raw: (text: string) => hears(text) },
    greets: () => says({ id: 1, method: 'node.hello', params: HELLO }),
    closed: () => closed,
    ends: () => ends,
  };
}

test('daemon.nodes: a Mac that does not say who it is loses its line, and nothing is heard before that', async () => {
  const l = line();
  l.says({ id: 5, method: 'node.house_moved', params: {} });
  assert.deepEqual(l.heard, []);
  assert.equal((l.sent[0]?.['error'] as JsonObject)['code'], -32000);
  await l.clock.advance(10_000);
  assert.deepEqual([l.closed(), l.ends()], [CLOSE.refused, 1]);
  const known = line();
  known.greets();
  await known.clock.advance(60_000);
  assert.deepEqual([known.closed(), known.ends()], [null, 0]);
});

test('daemon.nodes: the reply to a frame says whether to send another', () => {
  const l = line();
  l.greets();
  const params = { lend: 1, look: 1, data: 'AA==' };
  l.says({ id: 2, method: 'node.desk_frame', params });
  assert.deepEqual(l.heard, [params]);
  assert.deepEqual(l.sent.at(-1)?.['result'], { wanted: false });
});

test('three_gates: an answer after its time changes nothing, and what it may have done is said to be unknown', async () => {
  const l = line();
  l.greets();
  const read = assert.rejects(l.session.call('node.house_mark', {}), codeIs('timeout'));
  const start = assert.rejects(
    l.session.call('node.house_start', { run: 1, mark: 'm'.repeat(43) }),
    codeIs('outcome_unknown'),
  );
  await l.clock.advance(20_000);
  await Promise.all([read, start]);
  const [mark] = l.sent.filter((m) => m['method'] === 'node.house_mark');
  l.says({ id: mark?.['id'] ?? null, result: {} });
  l.says({ id: 99, result: {} });
  // The line itself lives, and the next question gets its own answer.
  const next = l.session.call('node.house_mark', {});
  l.says({ id: l.sent.at(-1)?.['id'] ?? null, result: { unknown: true } });
  assert.deepEqual(await next, { unknown: true });
});

test('daemon.nodes: a line that ends fails what waits on it, and one that says too much at once ends', async () => {
  const l = line();
  l.greets();
  const waits = assert.rejects(l.session.call('node.house_mark', {}), codeIs('node_offline'));
  l.raw(`"${'x'.repeat(4 * 1024 * 1024)}"`);
  await waits;
  assert.deepEqual([l.closed(), l.ends()], [CLOSE.refused, 1]);
  await assert.rejects(l.session.call('node.house_mark', {}), codeIs('node_offline'));
  l.greets();
  assert.equal(l.ends(), 1);
});

test('never_offered: no operation of the host itself is asked of a further Mac', async () => {
  const l = line();
  l.greets();
  for (const method of ['system.health', 'house.start'] as never[])
    await assert.rejects(l.session.call(method, {} as never), codeIs('invalid_argument'));
  assert.equal(l.sent.length, 1);
});

test('daemon.nodes: withdrawal closes the path even before the program has stopped', async () => {
  const l = line();
  l.greets();
  let signed = true;
  const house = new NodeHouse({
    session: () => l.session,
    isSigned: () => signed,
    log: () => ({ info: () => undefined, error: () => undefined }),
  });
  const mark = 'm'.repeat(43);
  house.moved({ mark: { mark, link: 'wifi', since: 1 } });
  const starting = house.start(mark);
  l.says({ id: l.sent.at(-1)?.['id'] ?? null, result: { ok: true } });
  const { stream } = await starting;
  stream.write('one\n');
  signed = false;
  stream.write('two\n');
  assert.deepEqual(
    l.sent.filter((m) => m['method'] === 'node.house_say').map((m) => (m['params'] as JsonObject)['line']),
    ['one'],
  );
  l.session.end();
});
