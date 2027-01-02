import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { IncomingMessage } from 'node:http';
import { request } from 'node:https';
import { test } from 'node:test';
import { startFixtureWeb } from '../support/fixture-web.ts';

// The pages of real Chrome are tried on a Mac alone. What they need of the played web is held here, on every machine.

test('fixture.lines: where nobody takes the sockets of a host, one is answered as any other request is', async (t) => {
  const web = await startFixtureWeb(t);
  web.onSocket('www.example.org', () => undefined);
  const host = 'www.example.com';
  web.set(`${host}/line`, { status: 503, body: 'no lines today' });
  const asks = request({
    ...{ host: '127.0.0.1', port: web.port, path: '/line', servername: host, ca: web.ca, agent: false },
    headers: { host, connection: 'Upgrade', upgrade: 'websocket' },
  });
  asks.end();
  // A line that is cut at once rejects here. Then no page could have one that stays open (`stall`).
  const [answer] = (await once(asks, 'response')) as [IncomingMessage];
  answer.resume();
  assert.deepEqual([answer.statusCode, web.hits(`${host}/line`)], [503, 1]);
});
