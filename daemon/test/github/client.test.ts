import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Credentials } from '../../src/connections/types.ts';
import { GitHubClient, type GitHubFailure } from '../../src/connectors/github/client.ts';
import type { Ask, Got } from '../../src/web/http.ts';
import { FakeClock } from '../support/fake-clock.ts';

const repo = 'sample/project';
const key = ['github', 'pat', 'made_up'].join('_');
const c: Credentials = {
  entry: (name) => (name === 'token' ? key : undefined),
  token: () => assert.fail('no OAuth credential'),
  claims: () => null,
};
const run = {
  id: 30,
  run_attempt: 2,
  workflow_id: 20,
  actor: { id: 7 },
  head_repository: { id: 10 },
  head_branch: 'main',
  status: 'completed',
  conclusion: 'failure',
  display_title: 'outside text',
};
const pull = {
  id: 41,
  number: 3,
  state: 'open',
  requested_reviewers: [{ id: 7 }],
  author_association: 'MEMBER',
  title: 'outside text',
  body: 'outside text',
};
const reply = (body: unknown, headers: Got['headers'] = {}, status = 200): Got => ({
  status,
  headers,
  body: Buffer.from(JSON.stringify(body)),
});
function start(...answers: Got[]) {
  const sent: Ask[] = [];
  const http = {
    ask(q: Ask): Promise<Got> {
      sent.push(q);
      const next = answers.shift();
      assert.ok(next, 'unexpected request');
      return Promise.resolve(next);
    },
  };
  const clock = new FakeClock();
  const repos = [repo];
  return { client: new GitHubClient({ http, clock, repos }), sent, repos, http, clock };
}

test('github.read_only: only the signed repositories, GitHub API and fixed GETs', async () => {
  const { client, sent } = start(
    reply({ id: 7, login: 'sample' }),
    reply({ id: 10, full_name: 'Sample/Project', default_branch: 'main' }),
    reply({ workflow_runs: [run] }),
    reply({ workflow_runs: [{ ...run, conclusion: 'timed_out', head_repository: null, actor: null }] }),
    reply([pull]),
  );
  const signal = new AbortController().signal;
  const account = { ...c, signal };
  assert.deepEqual(await client.owner(account), { id: 7 });
  assert.deepEqual(await client.repository(account, repo), { id: 10, defaultBranch: 'main' });
  const item = { id: 30, attempt: 2, workflowId: 20, actorId: 7, headRepoId: 10, branch: 'main' };
  assert.deepEqual((await client.runs(account, repo, 'failure')).items, [item]);
  assert.deepEqual((await client.runs(account, repo, 'timed_out')).items, [
    { ...item, headRepoId: null, actorId: null },
  ]);
  assert.deepEqual((await client.reviews(account, repo, 7)).items, [{ id: 41, number: 3, insider: true }]);
  assert.deepEqual(
    sent.map((q) => q.url.href),
    [
      'https://api.github.com/user',
      'https://api.github.com/repos/sample/project',
      'https://api.github.com/repos/sample/project/actions/runs?status=failure&per_page=100',
      'https://api.github.com/repos/sample/project/actions/runs?status=timed_out&per_page=100',
      'https://api.github.com/repos/sample/project/pulls?state=open&sort=updated&direction=desc&per_page=100',
    ],
  );
  for (const q of sent) {
    assert.equal(q.method, 'GET');
    assert.equal(q.body, undefined);
    assert.equal(q.signal, signal);
    assert.equal(q.headers?.['authorization'], `Bearer ${key}`);
    assert.ok(q.maxBytes > 0 && q.maxBytes <= 16 * 1024 * 1024);
    assert.ok(q.totalMs > 0 && q.totalMs <= 30_000);
  }
});

test('github.read_only: reject other paths, repositories, credentials and states before transport', async () => {
  const { client, sent, http, clock, repos } = start();
  repos.push('sample/other');
  for (const value of [
    'sample/..',
    '../project',
    'sample/%2e',
    'sample/a/b',
    'sample/a?b',
    '//example.com/a',
  ]) {
    assert.throws(() => new GitHubClient({ http, clock, repos: [value] }));
  }
  assert.throws(
    () => new GitHubClient({ http, clock, repos: Array.from({ length: 21 }, (_, i) => `sample/p${i}`) }),
  );
  await assert.rejects(client.repository(c, 'sample/other'));
  await assert.rejects(client.runs(c, 'sample/other', 'failure'));
  await assert.rejects(client.reviews(c, 'https://example.com', 7));
  await assert.rejects(client.runs(c, repo, 'success' as GitHubFailure));
  await assert.rejects(client.reviews(c, repo, 0));
  for (const value of [undefined, ['ghp', 'made_up'].join('_'), 'anything', key + '\r\nbad']) {
    await assert.rejects(client.owner({ ...c, entry: () => value }), {
      reason: value ? 'key_rejected' : 'key_missing',
    });
  }
  assert.equal(sent.length, 0);
});

test('github.read_only: before repository selection only identity is available, and a pause stops it', async () => {
  const { http, clock, sent } = start(reply({ id: 7 }));
  const client = new GitHubClient({ http, clock, repos: [] });
  assert.deepEqual(await client.owner(c), { id: 7 });
  await assert.rejects(client.repository(c, repo), { code: 'policy_blocked' });
  await assert.rejects(client.owner({ ...c, signal: AbortSignal.abort() }), { code: 'paused' });
  assert.equal(sent.length, 1);
});

test('github.quiet: keep conditional reads distinct from an empty page and never follow a link', async () => {
  const etag = 'W/"one"';
  const { client, sent } = start(
    reply({ workflow_runs: [run] }, { etag, link: '<https://example.com/>; rel="next"' }),
    reply(null, {}, 304),
    reply([], { etag: '"two"' }),
    reply(null, { etag: '"three"' }, 304),
    reply([], { etag: 'bad\r\nheader' }),
    reply(null, {}, 304),
  );
  const first = await client.runs(c, repo, 'failure');
  assert.equal(first.more, true);
  assert.equal(first.etag, etag);
  const same = await client.runs(c, repo, 'failure', first.etag);
  assert.deepEqual(same, { items: null, etag, more: false });
  const empty = await client.reviews(c, repo, 7);
  assert.deepEqual(empty, { items: [], etag: '"two"', more: false });
  assert.deepEqual(await client.reviews(c, repo, 7, empty.etag), {
    items: null,
    etag: '"three"',
    more: false,
  });
  assert.equal((await client.reviews(c, repo, 7, '*')).etag, null);
  await assert.rejects(client.reviews(c, repo, 7), { code: 'provider_error' });
  assert.deepEqual(
    sent.map((q) => q.headers?.['if-none-match']),
    [undefined, etag, undefined, '"two"', undefined, undefined],
  );
});

test('github.outside: distinguish outside requests and forks, count only a direct request by id', async () => {
  const { client } = start(
    reply([
      pull,
      { ...pull, id: 42, number: 4, author_association: 'CONTRIBUTOR' },
      { ...pull, id: 43, number: 5, requested_reviewers: [], requested_teams: [{ id: 7 }] },
      { ...pull, id: 44, number: 6, requested_reviewers: [{ id: 8, login: 'sample' }] },
      { ...pull, id: 45, number: 7, state: 'closed' },
    ]),
    reply({
      workflow_runs: [
        { ...run, head_repository: { id: 11 } },
        { ...run, conclusion: 'success' },
      ],
    }),
    reply(Array.from({ length: 100 }, () => ({ ...pull, requested_reviewers: [] }))),
  );
  assert.deepEqual((await client.reviews(c, repo, 7)).items, [
    { id: 41, number: 3, insider: true },
    { id: 42, number: 4, insider: false },
  ]);
  assert.deepEqual(
    (await client.runs(c, repo, 'failure')).items?.map((r) => r.headRepoId),
    [11],
  );
  assert.equal((await client.reviews(c, repo, 7)).more, true);
});

test('github.client: an unreadable or oversized page cannot clear a watcher position', async () => {
  const { client } = start(
    reply({ id: Number.MAX_SAFE_INTEGER + 1 }),
    reply({ id: 10, full_name: 'sample/other', default_branch: 'main' }),
    reply({ workflow_runs: [run, { ...run, run_attempt: 0 }] }),
    reply({ workflow_runs: [run, {}] }),
    reply([pull, { ...pull, requested_reviewers: [{}] }]),
    reply(Array.from({ length: 101 }, () => pull)),
    reply({}),
  );
  const bad = { code: 'provider_error' };
  await assert.rejects(client.owner(c), bad);
  await assert.rejects(client.repository(c, repo), bad);
  await assert.rejects(client.runs(c, repo, 'failure'), bad);
  await assert.rejects(client.runs(c, repo, 'failure'), bad);
  await assert.rejects(client.reviews(c, repo, 7), bad);
  await assert.rejects(client.reviews(c, repo, 7), bad);
  await assert.rejects(client.reviews(c, repo, 7), bad);
});

test('github.client: no redirects, error bodies or retries past a rate limit', async () => {
  const { client, sent } = start(
    reply({}, { location: 'https://example.com/' }, 302),
    reply({}, {}, 401),
    reply({}, {}, 404),
    reply({}, {}, 403),
    reply({}, { 'retry-after': '60' }, 429),
    reply({}, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1800000120' }, 403),
  );
  await assert.rejects(client.owner(c), { code: 'provider_error' });
  await assert.rejects(client.owner(c), { reason: 'expired' });
  await assert.rejects(client.repository(c, repo), { code: 'not_found' });
  await assert.rejects(client.runs(c, repo, 'failure'), { reason: 'more_access_needed' });
  for (const retryAfterMs of [60_000, 120_000]) {
    await assert.rejects(client.reviews(c, repo, 7), {
      code: 'provider_capacity',
      details: { retryAfterMs },
    });
  }
  assert.equal(sent.length, 6);
  assert.ok(sent.every((q) => q.wants?.(403, {}) === false));
});
