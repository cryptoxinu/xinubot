import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { mkdirSync, symlinkSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { newKey } from '@xinu/proto/keys';
import { PROTOCOL } from '@xinu/proto/wire';
import { WebSocket, WebSocketServer } from 'ws';
import { systemClock } from '../../src/clock.ts';
import { textOf } from '../../src/gateway/stream.ts';
import { Way } from '../../src/try/way.ts';
import { until } from '../support/model-lab.ts';
import { onEnd } from '../support/on-end.ts';
import { tempRoot } from '../support/temp-store.ts';

/** A build that nobody knows yet: what it answers to a question, and with what a stream of it begins. */
async function other(
  t: TestContext,
  o: { snapshot?: string; first?: string },
): Promise<{ way: Way; heard: string[] }> {
  const { snapshot = '{"epoch":1,"seq":4}', first = '{"challenge":"abc"}' } = o;
  const run = join(tempRoot(t), 'run');
  mkdirSync(run, { recursive: true });
  const socket = join(run, 'gateway.sock');
  const heard: string[] = [];
  const http = createServer((_, res) => res.end(snapshot));
  const streams = new WebSocketServer({ server: http });
  streams.on('connection', (ws) => {
    ws.on('message', (data) => heard.push(textOf(data)));
    ws.on('error', () => undefined);
    ws.send(first);
  });
  http.listen(socket);
  await once(http, 'listening');
  const way = new Way({ socket, key: newKey(), clock: systemClock });
  onEnd(t, () => {
    way.close();
    streams.close();
    http.close();
    http.closeAllConnections();
  });
  return { way, heard };
}
/** The side of the app on a stream. */
class App extends EventEmitter {
  readonly bufferedAmount = 0;
  readonly got: string[] = [];
  code: number | null = null;
  send(text: string): void {
    this.got.push(text);
  }
  close(code: number): void {
    this.code = code;
  }
}
const DEVICE = { deviceId: 'dev_1', epoch: 1 };
const WRONG = {
  'no words at all': 'hello',
  'no object': 'null',
  'a list': '[]',
  'another word': '{"nonce":"abc"}',
  'a challenge that is no text': '{"challenge":{"a":1}}',
  'one that does not end': `{"challenge":"${'a'.repeat(4096)}"}`,
};

test('try.way: a build that speaks as this one is understood', async (t) => {
  const { way, heard } = await other(t, {});
  await way.understands(DEVICE);
  const { epoch, after, signature } = JSON.parse(heard[0] ?? '{}') as Record<string, unknown>;
  assert.deepEqual([epoch, after, typeof signature], [1, 4, 'string']);
});

for (const [what, first] of Object.entries(WRONG))
  test(`try.way: a stream that begins with ${what} ends alone, and nobody says that the try-out is there`, async (t) => {
    const { way, heard } = await other(t, { first });
    await assert.rejects(way.understands(DEVICE), { details: { reason: 'not_up' } });
    const app = new App();
    way.join(app as unknown as WebSocket, { ...DEVICE, after: 0, protocol: { ...PROTOCOL } });
    await until('the stream of the app ends', () => app.code !== null);
    // The app tries again, as with every end that is not its fault.
    assert.deepEqual([app.code, app.got, heard], [1001, [], []]);
  });

test('try.way: an answer in another form is none', async (t) => {
  for (const snapshot of ['', 'null', '{}', '{"epoch":"1","seq":4}']) {
    const { way } = await other(t, { snapshot });
    await assert.rejects(way.understands(DEVICE), { details: { reason: 'not_up' } }, snapshot);
  }
});

test('try.way: a link in the place of its socket is not followed', async (t) => {
  const real = join(dirname(tempRoot(t)), 'real.sock');
  let reached = 0;
  const server = createServer().listen(real);
  server.on('connection', () => (reached += 1));
  await once(server, 'listening');
  onEnd(t, () => server.close());
  const run = join(tempRoot(t), 'run');
  mkdirSync(run, { recursive: true });
  const socket = join(run, 'gateway.sock');
  symlinkSync(real, socket);
  const way = new Way({ socket, key: newKey(), clock: systemClock });
  const ask = { deviceId: 'dev_1', method: 'GET', path: '/x', epoch: '1', body: new Uint8Array() };
  await assert.rejects(way.ask(ask), { code: 'not_found' });
  assert.equal(reached, 0);
});
