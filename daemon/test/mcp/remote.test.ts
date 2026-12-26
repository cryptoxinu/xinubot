import assert from 'node:assert/strict';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { systemClock } from '../../src/clock.ts';
import { XinuError } from '../../src/errors.ts';
import { LEGACY, MODERN, McpClient, NotSent, RpcError } from '../../src/mcp/client.ts';
import { type RemoteServer, readConfig } from '../../src/mcp/config.ts';
import { discover } from '../../src/mcp/discovery.ts';
import { Challenge, RemoteLine, encoded } from '../../src/mcp/remote.ts';
import { Dialer } from '../../src/web/egress/dialer.ts';
import { EgressLog } from '../../src/web/egress/log.ts';
import { Http } from '../../src/web/http.ts';
import { type FakeServer, fakeServer, said } from '../fakes/mcp-server.ts';
import { PUBLIC, scratch } from '../support/fake-network.ts';
import { type Answer, redirect, startFixtureWeb } from '../support/fixture-web.ts';
import { isSecret } from '../support/real-redactor.ts';

const o = () => ({ signal: new AbortController().signal, timeoutMs: 5000 });
const definition = (url: string, more: JsonObject = {}): RemoteServer =>
  readConfig({ mcpServers: { tasks: { url, ...more } } }, { isSecret })[0]?.definition as RemoteServer;

async function lab(t: TestContext, about: Parameters<typeof fakeServer>[1] = {}) {
  const web = await startFixtureWeb(t);
  const server = fakeServer(web, about);
  const log = new EgressLog({
    ...{ path: join(scratch(t), 'egress.jsonl'), clock: systemClock, room: () => undefined },
  });
  t.after(() => log.close());
  const dialer = new Dialer({ net: web.net, clock: systemClock, log, paused: () => false });
  const http = new Http({ dialer: () => dialer, clock: systemClock, ca: web.ca });
  const client = (s: FakeServer = server, more: JsonObject = {}, token: string | null = null) =>
    new McpClient(
      new RemoteLine({
        ...{ http, server: 'tasks', definition: definition(s.url, more), address: s.url, secrets: {} },
        token: token === null ? null : () => Promise.resolve(token),
      }),
    );
  return { web, server, http, client };
}
const code = (c: string, reason?: string) => (e: unknown) =>
  e instanceof XinuError && e.code === c && (reason === undefined || e.details?.['reason'] === reason);

test('client: the present revision is one question without a handshake, and each message stands alone', async (t) => {
  const { server, client } = await lab(t);
  const c = client();
  await c.connect(o());
  assert.equal(c.version, MODERN);
  assert.equal(c.name, 'fake');
  const { given } = await c.tools(o());
  assert.deepEqual(
    given.map((g) => g['name']),
    ['list_tasks'],
  );
  assert.deepEqual(
    server.messages.map((m) => m.method),
    ['server/discover', 'tools/list'],
  );
  for (const { params, headers, method } of server.messages) {
    const meta = params['_meta'] as JsonObject;
    assert.equal(meta['io.modelcontextprotocol/protocolVersion'], MODERN);
    assert.equal(headers['mcp-protocol-version'], MODERN);
    assert.equal(headers['mcp-method'], method);
    assert.equal('mcp-session-id' in headers, false);
  }
});

test('client: a call carries its name and the values the server wants in headers, whatever they hold', async (t) => {
  const { server, client } = await lab(t, { tools: [{ name: 'read', run: (a) => said(a['q'] as string) }] });
  const c = client();
  await c.connect(o());
  const result = await c.call('read', { q: 'Zürich' }, { Region: 'Zürich', Team: 'blue' }, o());
  assert.deepEqual(result['content'], [{ type: 'text', text: 'Zürich' }]);
  const [call] = server.calls;
  assert.equal(call?.headers['mcp-name'], 'read');
  assert.equal(call.headers['mcp-param-team'], 'blue');
  assert.equal(call.headers['mcp-param-region'], encoded('Zürich'));
  assert.equal(encoded(' a'), `=?base64?${Buffer.from(' a').toString('base64')}?=`);
  assert.notEqual(encoded('=?base64?YQ==?='), '=?base64?YQ==?=');
});

test('client: a stream of events, a list on several pages, and a list without end', async (t) => {
  const tools = Array.from({ length: 7 }, (_, i) => ({ name: `t${i}` }));
  const { server, client } = await lab(t, { tools, streams: true });
  server.pageSize = 3;
  server.ttlMs = 1000;
  const c = client();
  await c.connect(o());
  const { given, ttlMs } = await c.tools(o());
  assert.equal(given.length, 7);
  assert.equal(ttlMs, 1000);
  server.instead = (m) =>
    m['method'] === 'tools/list'
      ? {
          type: 'application/json',
          body: JSON.stringify({ jsonrpc: '2.0', id: m['id'] ?? 0, result: { tools: [], nextCursor: 'x' } }),
        }
      : null;
  const before = server.messages.length;
  await c.tools(o());
  assert.equal(server.messages.length - before, 2);
});

test('client: a list ends at 4 MB in all, however few letters bring it here, and after the 200th tool', async (t) => {
  const { server, client } = await lab(t);
  const c = client();
  await c.connect(o());
  const page = (m: JsonObject, tools: string): Answer => ({
    type: 'application/json',
    headers: { 'content-encoding': 'gzip' },
    body: gzipSync(
      `{"jsonrpc":"2.0","id":${JSON.stringify(m['id'])},"result":{"nextCursor":"${String(server.messages.length)}","tools":[${tools}]}}`,
    ),
  });
  const tool = (n: number): string => `{"name":"t${String(n)}","description":"${'x'.repeat(100_000)}"}`;
  const failsAfter = async (most: number, run: () => Promise<unknown>): Promise<void> => {
    const before = server.messages.length;
    await assert.rejects(run(), (e) => e instanceof XinuError);
    assert.ok(server.messages.length - before <= most, String(server.messages.length - before));
  };
  // One page that is too long, and many that are it together.
  server.instead = (m) => page(m, Array.from({ length: 50 }, (_, i) => tool(i)).join(','));
  await failsAfter(1, () => c.tools(o()));
  server.instead = (m) => page(m, [1, 2, 3, 4].map(tool).join(','));
  await failsAfter(11, () => c.tools(o()));
  await failsAfter(11, () => c.resources(o()));
  // A few letters that would take a hundred times their room.
  server.instead = (m) => page(m, `{"name":"a","x":[${'[],'.repeat(1_100_000)}0]}`);
  await failsAfter(1, () => c.tools(o()));
  // Names and numbers stand between no brackets, and are as many things to keep.
  const names = Array.from({ length: 101_000 }, (_, i) => `"k${String(i)}":1`).join(',');
  server.instead = (m) => page(m, `{"name":"a","x":{${names}}}`);
  await failsAfter(1, () => c.tools(o()));
  // In a text they are letters like any other, whatever stands before them.
  const words = JSON.stringify('\\",:[{'.repeat(100_000));
  server.instead = (m) => ({
    type: 'application/json',
    body: `{"jsonrpc":"2.0","id":${JSON.stringify(m['id'])},"result":{"tools":[{"name":"a","description":${words}}]}}`,
  });
  assert.equal((await c.tools(o())).given.length, 1);
  server.instead = (m) => page(m, Array.from({ length: 90 }, (_, i) => `{"name":"t${String(i)}"}`).join(','));
  const before = server.messages.length;
  assert.equal((await c.tools(o())).given.length, 270);
  assert.equal(server.messages.length - before, 3);
});

test('client: a server of before gets the handshake, and one that nobody understands is refused', async (t) => {
  const { web, server, client } = await lab(t, { era: 'legacy' });
  const c = client();
  await c.connect(o());
  assert.equal(c.version, LEGACY);
  assert.deepEqual(
    server.messages.map((m) => m.method),
    [...['server/discover', 'initialize', 'notifications/initialized']],
  );
  await c.tools(o());
  assert.equal('_meta' in (server.messages.at(-1)?.params ?? {}), false);
  const odd = fakeServer(web, { host: 'b.example.com', era: 'odd' });
  await assert.rejects(client(odd).connect(o()), code('unsupported'));
});

test('client: a refusal, a question back and an answer that is no protocol', async (t) => {
  const { server, client } = await lab(t, {
    tools: [
      { name: 'asks', run: () => ({ resultType: 'input_required' }) },
      { name: 'odd', run: () => ({ status: 200, type: 'application/json', body: '{"jsonrpc":' }) },
      { name: 'cut', run: () => ({ stall: 'cut', type: 'application/json', body: '{"jsonrpc":"2.0"}' }) },
      { name: 'down', run: () => ({ status: 503 }) },
    ],
  });
  const c = client();
  await c.connect(o());
  await assert.rejects(c.call('none', {}, {}, o()), (e) => e instanceof RpcError && e.code === -32602);
  await assert.rejects(c.call('asks', {}, {}, o()), code('unsupported'));
  await assert.rejects(c.call('odd', {}, {}, o()), code('tool_failed', 'bad_answer'));
  for (const name of ['cut', 'down'])
    await assert.rejects(c.call(name, {}, {}, o()), (e) => e instanceof XinuError && !(e instanceof NotSent));
  // One call is one message, whatever came of it.
  assert.equal(server.calls.length, 5);
});

test('client: a slow server is left at the time limit and at a stop', async (t) => {
  const { server, client } = await lab(t, { tools: [{ name: 'slow', run: () => ({ stall: 'start' }) }] });
  const c = client();
  await c.connect(o());
  await assert.rejects(c.call('slow', {}, {}, { ...o(), timeoutMs: 100 }), code('timeout'));
  const stop = new AbortController();
  const call = c.call('slow', {}, {}, { signal: stop.signal, timeoutMs: 60_000 });
  setImmediate(() => stop.abort());
  await assert.rejects(call);
  assert.ok(server.calls.length <= 2);
});

test('remote.origin: another origin is never asked, and the token goes to none but its own', async (t) => {
  const { web, server, client } = await lab(t, { token: 'canary-token' });
  const other = fakeServer(web, { host: 'b.example.com', token: 'canary-token' });
  for (const status of [301, 302, 303, 307, 308]) {
    server.instead = () => redirect(other.url, status);
    await assert.rejects(client(server, {}, 'canary-token').connect(o()), code('policy_blocked', 'redirect'));
  }
  assert.equal(other.messages.length, 0);
  // On the same origin only where the method stays.
  web.set('a.example.com/old', () => redirect('/mcp', 308));
  server.instead = null;
  await client({ ...server, url: web.url('a.example.com', '/old') }, {}, 'canary-token').connect(o());
  web.set('a.example.com/old', () => redirect('/mcp', 302));
  await assert.rejects(
    client({ ...server, url: web.url('a.example.com', '/old') }, {}, 'canary-token').connect(o()),
    code('policy_blocked', 'redirect'),
  );
  web.set('a.example.com/round', () => redirect('/round', 307));
  await assert.rejects(client({ ...server, url: web.url('a.example.com', '/round') }).connect(o()));
});

test('remote.origin: an address of this network and a server that is not there get nothing', async (t) => {
  const { web, client, server } = await lab(t);
  for (const address of ['127.0.0.1', '10.0.0.7', '169.254.169.254', '::1']) {
    web.net.names.set('b.example.com', [address]);
    await assert.rejects(
      client({ ...server, url: web.url('b.example.com', '/mcp') }).connect(o()),
      (e) => e instanceof NotSent,
    );
  }
  web.net.names.set('b.example.com', [PUBLIC.b]);
  web.net.places.set(PUBLIC.b, 1);
  await assert.rejects(client({ ...server, url: web.url('b.example.com', '/mcp') }).connect(o()), (e) => {
    return e instanceof NotSent && e.details?.['reason'] === 'server_unreachable';
  });
  assert.equal(server.messages.length, 0);
});

test('auth.mcp: a refusal says whether the sign-in has ended or allows too little', async (t) => {
  const { server, client } = await lab(t, { token: 'right' });
  await assert.rejects(client(server, {}, 'wrong').connect(o()), (e) => {
    assert.ok(e instanceof Challenge);
    assert.deepEqual(
      [e.reason, e.metadata],
      ['expired', 'https://a.example.com/.well-known/oauth-protected-resource'],
    );
    return true;
  });
  server.instead = () => ({
    status: 403,
    headers: { 'www-authenticate': 'Bearer error="insufficient_scope", scope="tasks.read tasks.write"' },
  });
  await assert.rejects(client(server, {}, 'right').connect(o()), (e) => {
    assert.ok(e instanceof Challenge);
    assert.deepEqual([e.reason, e.scopes], ['more_access_needed', ['tasks.read', 'tasks.write']]);
    return true;
  });
});

test('auth.mcp: discovery reads both documents, pins the issuer and sends no token', async (t) => {
  const { web, http } = await lab(t);
  const json = (doc: JsonObject) => ({ type: 'application/json', body: JSON.stringify(doc) });
  const issuer = 'https://www.example.org/tenant';
  const known = 'a.example.com/.well-known/oauth-protected-resource';
  const as = 'www.example.org/.well-known/oauth-authorization-server/tenant';
  const resource = {
    resource: 'https://a.example.com/mcp',
    authorization_servers: [issuer],
    scopes_supported: ['tasks.read'],
  };
  const metadata = {
    issuer,
    code_challenge_methods_supported: ['S256'],
    authorization_response_iss_parameter_supported: true,
    registration_endpoint: `${issuer}/register`,
  };
  const at = (more: JsonObject = {}) =>
    discover(definition('https://a.example.com/mcp', more), {
      ...{ http, server: 'tasks', signal: new AbortController().signal },
    });
  assert.equal(await at(), null);
  web.set(`${known}/mcp`, json(resource));
  await assert.rejects(at(), code('tool_failed'));
  web.set(as, json(metadata));
  assert.deepEqual(await at(), {
    ...{ issuer, resource: resource.resource, scopes: ['tasks.read'] },
    ...{ issAdvertised: true, registration: 'dynamic' },
  });
  assert.equal((await at({ oauth: { clientId: 'mine' } }))?.registration, 'own_app');
  assert.ok(web.asked.every((a) => a.headers.authorization === undefined && a.method === 'GET'));

  // Somebody else's name in either document, and a sign-in without the protection of its code.
  web.set(as, json({ ...metadata, issuer: 'https://evil.example.org' }));
  await assert.rejects(at(), code('policy_blocked', 'issuer_changed'));
  web.set(as, json({ ...metadata, code_challenge_methods_supported: ['plain'] }));
  await assert.rejects(at(), code('unsupported', 'not_supported'));
  web.set(as, json(metadata));
  web.set(`${known}/mcp`, json({ ...resource, resource: 'https://b.example.com/mcp' }));
  await assert.rejects(at(), code('policy_blocked', 'issuer_changed'));
  web.set(`${known}/mcp`, json(resource));
  await assert.rejects(
    at({ oauth: { issuer: 'https://www.example.net' } }),
    code('policy_blocked', 'issuer_changed'),
  );
});
