import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Credentials } from '../../src/connections/types.ts';
import { appLinks, resultText } from '../../src/connectors/more/results.ts';
import { datesOf } from '../../src/connectors/more/day.ts';
import { NO_LABELS } from '../support/temp-store.ts';
import { macCommand, macError } from '../../src/connectors/more/mac.ts';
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
      return Promise.resolve({ status: 200, headers: {}, body: Buffer.from('{"id":"card","cards":[]}') });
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

test('Things observes the notes limit and writes exact owner-local dates', async () => {
  const dates = datesOf(
    'things',
    { when: 'today', deadline: 'tomorrow' },
    Date.parse('2027-03-14T03:00:00Z'),
    'America/New_York',
  );
  assert.deepEqual(dates, { when: '2027-03-13', deadline: '2027-03-14' });
  let called = 0;
  const take = (q: Record<string, unknown>) => {
    called++;
    const url = new URL(String(q['url']));
    assert.equal(url.searchParams.get('deadline'), '2027-03-14');
    return Promise.resolve({ done: true });
  };
  await macCommand(take, 'things', 'change', { id: 'item', text: 'a'.repeat(10000), ...dates }, c);
  assert.throws(
    () => macCommand(take, 'things', 'add', { title: 'Note', text: 'a'.repeat(10001) }, c),
    /10,000/,
  );
  assert.equal(called, 1);
  assert.match(macError('updateRejected').message, /token/);
  assert.match(macError('permission').message, /Automation/);
  assert.match(macError('original').message, /original message/);
  assert.match(macError('account').message, /one Mail account/);
});
test('Trello card dates, attachment list and second search page', async () => {
  const calls: Ask[] = [];
  const api = trello({
    ask: (q) => {
      calls.push(q);
      const count = q.url.searchParams.get('cards_page') === '0' ? 40 : 1;
      return Promise.resolve({
        status: 200,
        headers: {},
        body: Buffer.from(
          JSON.stringify({ id: 'one', cards: Array.from({ length: count }, (_, i) => ({ id: String(i) })) }),
        ),
      });
    },
  });
  const id = 'b'.repeat(24);
  assert.match(JSON.stringify(await api.call('find', { query: 'meeting' }, c, 'run')), /"nextPage":"1"/);
  assert.match(
    JSON.stringify(await api.call('find', { query: 'meeting', page: '1' }, c, 'run')),
    /"nextPage":null/,
  );
  assert.equal(calls[1]?.url.searchParams.get('cards_page'), '1');
  await api.call('attachments', { id }, c, 'run');
  assert.equal(calls[2]?.url.pathname, '/1/cards/' + id + '/attachments');
  const a = datesOf('trello', { id, due: '2027-03-14' }, 0, 'America/New_York');
  await api.call('change', a, c, 'run');
  assert.equal(String(calls[3]?.body), '{"due":"2027-03-14T21:00:00Z"}');
  await api.call('change', { id, due: 'none' }, c, 'run');
  assert.equal(String(calls[4]?.body), '{"due":null}');
});
test('long reads flag omissions, preserve complete records and copy addresses from content alone', () => {
  const items = Array.from({ length: 50 }, () => ({ title: 'Note', note: 'x'.repeat(1024) }));
  const short = resultText({ items }, (value) => ({ text: value, codes: 0, links: 0, all: 0 }));
  const data = JSON.parse(short) as { items: typeof items; truncated: boolean; omitted: number };
  assert.equal(data.truncated, true);
  assert.equal(data.items.length + data.omitted, 50);
  assert.deepEqual(data.items, items.slice(0, data.items.length));
  const links = appLinks({
    args: {},
    tool: 'bear',
    operation: 'read',
    result: {
      isError: false,
      labels: NO_LABELS,
      origin: 'untrusted',
      content: [
        { type: 'text', text: '{"account":"one"}' },
        { type: 'text', text: '{"note":"See https://example.org/notes"}' },
      ],
    },
  });
  assert.deepEqual(links, [{ url: 'https://example.org/notes', from: 'bear:one' }]);
});
