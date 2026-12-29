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
    const look = await resilientLook(state, n * hour, t.signal, down);
    assert.deepEqual(look.firings, []);
    state = look.state;
    assert.match(JSON.stringify(state), /"ids":\["one"\]/);
    told += look.tells?.length ?? 0;
    assert.equal(told, n >= 24 ? 1 : 0);
    assert.equal(nextIssueCheck(state), (n - (n % 2) + 2) * hour);
  }
  assert.equal(calls, 14);
  const recovered = await resilientLook(state, 28 * hour, t.signal, () =>
    Promise.resolve({ state: { ids: ['two'] }, firings: [] }),
  );
  assert.deepEqual(recovered.state, { ids: ['two'] });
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
