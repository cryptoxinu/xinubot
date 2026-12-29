import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Credentials } from '../../src/connections/types.ts';
import { macCommand } from '../../src/connectors/more/mac.ts';
import { trello } from '../../src/connectors/more/trello.ts';
import type { Ask } from '../../src/web/http.ts';
const c: Credentials = { entry: (k) => 'fake-' + k, claims: () => null, token: () => assert.fail() };
const text = 'Send & add?x-success=other:// β + /';
test('Things and Bear take text as one value and keep the callback theirs', async () => {
  const calls: URL[] = [];
  const ask = (q: Record<string, unknown>) => {
    calls.push(new URL(String(q['url'])));
    return Promise.resolve({ identifier: 'made' });
  };
  for (const service of ['bear', 'things'] as const) {
    for (const op of ['add', 'change']) {
      await macCommand(ask, service, op, { title: 'New', text, id: 'item' }, c);
      const url = calls.at(-1)!;
      assert.equal(url.protocol, service + ':');
      assert.equal(url.searchParams.get(service === 'bear' ? 'text' : 'notes'), text);
      assert.equal(url.searchParams.has('x-success'), false);
      assert.equal(url.searchParams.has('auth-token'), service === 'things' && op === 'change');
    }
  }
  await macCommand(ask, 'bear', 'find', { query: text }, c);
  assert.equal(calls.at(-1)?.searchParams.get('token'), 'fake-token');
  const result = await macCommand(
    (q) => {
      assert.equal(q['kind'], 'things');
      return Promise.resolve({ items: ['first'] });
    },
    'things',
    'read',
    { id: 'item' },
    c,
  );
  assert.deepEqual(result, { items: ['first'] });
});
test('Trello uses its own cards interface with credentials in the header alone', async () => {
  const calls: Ask[] = [];
  const api = trello({
    ask(q) {
      calls.push(q);
      return Promise.resolve({ status: 200, headers: {}, body: Buffer.from('{"id":"card"}') });
    },
  });
  const id = 'a'.repeat(24);
  for (const op of ['find', 'read', 'add', 'change'])
    await api.call(op, { query: text, id, title: text, list: id }, c, 'run');
  assert.deepEqual(
    calls.map((q) => q.method),
    ['GET', 'GET', 'POST', 'PUT'],
  );
  assert.equal(calls[0]?.url.searchParams.get('query'), text);
  for (const q of calls) {
    assert.equal(q.url.origin, 'https://api.trello.com');
    assert.ok(!q.url.href.includes('fake-'));
    assert.match(String(q.headers?.['authorization']), /^OAuth oauth_consumer_key=/);
  }
  assert.equal(calls.at(-1)?.url.pathname, '/1/cards/' + id);
});
