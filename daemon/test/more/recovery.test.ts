import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json } from '@xinu/proto';
import { issuePage, newIssues } from '../../src/connectors/more/issues.ts';
import { nextIssueCheck, resilientLook } from '../../src/connectors/more/recovery.ts';
import { request, Unavailable } from '../../src/connectors/more/request.ts';
import type { Ask } from '../../src/web/http.ts';

const c = { entry: () => 'sample', claims: () => null, token: () => assert.fail() };
const old = '2023-06-16T11:00:00Z';
const began = Date.parse(old) + 1000;
for (const service of ['sentry', 'linear'] as const)
  test(service + ' keeps the existing 101st issue quiet when it moves to the front', async () => {
    let calls = 0;
    const http = {
      ask: ({ url, body }: Ask) => {
        if (url.pathname.includes('/projects/'))
          return Promise.resolve({
            status: 200,
            headers: {},
            body: Buffer.from('{"id":"2","organization":{"id":"1"}}'),
          });
        const second = ++calls === 2;
        const rows = Array.from({ length: second ? 1 : 100 }, (_, i) => ({
          id: String(second ? 101 : i + 1),
          title: 'Old',
          createdAt: old,
          firstSeen: old,
          project: { id: '2' },
          status: 'unresolved',
          assignee: { id: '3' },
          state: { type: 'started' },
        }));
        if (service === 'sentry') {
          assert.equal(url.searchParams.get('limit'), '100');
          assert.equal(url.searchParams.get('cursor'), second ? 'next:100' : null);
          const headers = second
            ? {}
            : { link: '<https://sentry.io/example>; rel="next"; results="true"; cursor="next:100"' };
          return Promise.resolve({ status: 200, headers, body: Buffer.from(JSON.stringify(rows)) });
        }
        const input = JSON.parse(String(body)) as { variables: { cursor: string | null } };
        assert.equal(input.variables.cursor, second ? 'next' : null);
        const assignedIssues = { nodes: rows, pageInfo: { hasNextPage: !second, endCursor: 'next' } };
        return Promise.resolve({
          status: 200,
          headers: {},
          body: Buffer.from(
            JSON.stringify({ data: { viewer: { id: '3', organization: { id: '1' }, assignedIssues } } }),
          ),
        });
      },
    };
    const page = await issuePage(http, service, c);
    assert.equal(page.issues.length, 101);
    const first = newIssues(service, 'account', 'work', page, null, began);
    const moved = { ...page, issues: page.issues.slice(1).reverse() };
    assert.deepEqual(newIssues(service, 'account', 'work', moved, first.state, began + 500).firings, []);
    const oldIssue = { id: '102', title: 'Moved', created: began - 1 };
    const more = { ...page, issues: [oldIssue] };
    assert.equal(
      newIssues(service, 'account', 'work', more, first.state, began + 500).firings.length,
      service === 'linear' ? 1 : 0,
    );
    const partial = newIssues(service, 'account', 'work', { ...page, limited: true }, null, began);
    assert.deepEqual(newIssues(service, 'account', 'work', more, partial.state, began + 500).firings, []);
  });

test('the watch survives more than ten outages, keeps the checkpoint and tells once after one day', async (t) => {
  const hour = 3600000;
  let state: Json = { started: 0, ids: ['one'] };
  let told = 0,
    calls = 0;
  const down = () => {
    calls++;
    return Promise.reject(new Unavailable({ 'retry-after': '7200' }));
  };
  for (let n = 0; n <= 27; n++) {
    const look = await resilientLook(state, () => n * hour, t.signal, down);
    assert.deepEqual(look.firings, []);
    state = look.state;
    assert.match(JSON.stringify(state), /"ids":\["one"\]/);
    told += look.tells?.length ?? 0;
    assert.equal(told, n >= 24 ? 1 : 0);
    assert.equal(nextIssueCheck(state), (n - (n % 2) + 2) * hour);
  }
  assert.equal(calls, 14);
  const recovered = await resilientLook(
    state,
    () => 28 * hour,
    t.signal,
    () => Promise.resolve({ state: { ids: ['two'] }, firings: [] }),
  );
  assert.deepEqual(recovered.state, { ids: ['two'] });
});

test('Sentry confirmation checks only the requested IDs and drops resolved, moved and missing issues', async () => {
  const paths: string[] = [];
  const http = {
    ask: ({ url }: Ask) => {
      paths.push(url.pathname);
      const id = url.pathname.split('/').at(-2);
      const value = url.pathname.includes('/projects/')
        ? { id: '2', organization: { id: '1' } }
        : {
            id,
            title: 'Title',
            status: id === '8' ? 'resolved' : 'unresolved',
            project: { id: id === '9' ? '3' : '2' },
            firstSeen: old,
          };
      return Promise.resolve({
        status: id === '10' ? 404 : 200,
        headers: {},
        body: Buffer.from(JSON.stringify(value)),
      });
    },
  };
  const ids = ['7', '8', '9', '10'];
  const page = await issuePage(http, 'sentry', c, ids);
  assert.deepEqual(paths, [
    '/api/0/projects/sample/sample/',
    ...ids.map((id) => '/api/0/organizations/sample/issues/' + id + '/'),
  ]);
  assert.deepEqual(
    page.issues.map((item) => item.id),
    ['7'],
  );
});
test('Linear confirms by ID with the assignment filter in one request', async () => {
  const requests: Ask[] = [];
  const http = {
    ask: (q: Ask) => {
      requests.push(q);
      const assignedIssues = { nodes: [], pageInfo: { hasNextPage: false } };
      return Promise.resolve({
        status: 200,
        headers: {},
        body: Buffer.from(
          JSON.stringify({ data: { viewer: { id: '1', organization: { id: '2' }, assignedIssues } } }),
        ),
      });
    },
  };
  await issuePage(http, 'linear', c, ['7', '8']);
  assert.equal(requests.length, 1);
  const sent = JSON.parse(String(requests[0]?.body)) as {
    query: string;
    variables: { filter: { id: { in: string[] } } };
  };
  assert.match(sent.query, /assignedIssues\(.*filter:\$filter/);
  assert.deepEqual(sent.variables.filter.id.in, ['7', '8']);
});

test('a full Linear list becomes the baseline again after overflow', () => {
  const issue = { id: '1', title: 'Older issue', created: began - 500 };
  const full = { principal: '3:4', issues: [issue], limited: false };
  const look = (page: typeof full, state: Json) => newIssues('linear', 'a', 'work', page, state, began);
  const partial = look({ ...full, limited: true, issues: [{ ...issue, id: '2' }] }, null);
  const reset = look(full, partial.state);
  assert.deepEqual(reset.firings, []);
  assert.deepEqual(
    look({ ...full, issues: [issue, { ...issue, id: '2' }] }, reset.state).firings.map((f) => f.key),
    ['linear:a:3:4:2'],
  );
});

test('relative delay starts when the answer arrives after a slow read', async (t) => {
  let now = 1000;
  const result = await resilientLook(
    { ids: [] },
    () => now,
    t.signal,
    () => {
      now += 43000;
      return Promise.reject(new Unavailable({ 'retry-after': '60' }));
    },
  );
  assert.equal(nextIssueCheck(result.state), 104000);
});

test('HTTP and GraphQL throttles both keep the service delay', async () => {
  for (const status of [429, 503, 400]) {
    const body = Buffer.from('{"errors":[{"extensions":{"code":"RATELIMITED"}}]}');
    const http = { ask: () => Promise.resolve({ status, headers: { 'retry-after': '700' }, body }) };
    await assert.rejects(
      request(http, 'linear', c, '/graphql', 'POST', '{}'),
      (e: unknown) => e instanceof Unavailable && e.resumeAt(10) === 700010,
    );
  }
});
