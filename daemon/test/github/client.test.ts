import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Credentials } from '../../src/connections/types.ts';
import {
  GitHubClient,
  type GitHubFailure,
  type GitHubList,
  type GitHubReads,
} from '../../src/connectors/github/client.ts';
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
  repository: { id: 10 },
  head_repository: { id: 10 },
  head_branch: 'main',
  event: 'push',
  status: 'completed',
  conclusion: 'failure',
  display_title: 'outside text',
};
const pull = {
  id: 41,
  number: 3,
  state: 'open',
  base: { repo: { id: 10 } },
  head: { repo: { id: 10 } },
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
  const repos: Record<string, { id: number }> = { [repo]: { id: 10 } };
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
  const item = {
    id: 30,
    attempt: 2,
    workflowId: 20,
    actorId: 7,
    headRepoId: 10,
    branch: 'main',
    event: 'push',
  };
  assert.deepEqual((await client.runs(account, repo, 'failure')).page.items, [item]);
  assert.deepEqual((await client.runs(account, repo, 'timed_out')).page.items, [
    { ...item, headRepoId: null, actorId: null },
  ]);
  assert.deepEqual((await client.reviews(account, repo, 7)).page.items, [
    { id: 41, number: 3, insider: true },
  ]);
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
  repos['sample/other'] = { id: 12 };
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

test('github.quiet: keep conditional reads distinct from an empty page', async () => {
  const etag = 'W/"one"';
  const { client, sent } = start(
    reply({ workflow_runs: [run] }, { etag }),
    reply(null, {}, 304),
    reply([], { etag: '"two"' }),
    reply(null, { etag: '"three"' }, 304),
    reply([], { etag: 'bad\r\nheader' }),
    reply(null, {}, 304),
  );
  const { page: first } = await client.runs(c, repo, 'failure');
  assert.equal(first.more, false);
  assert.equal(first.etag, etag);
  const same = await client.runs(c, repo, 'failure', { etag: first.etag });
  assert.equal(same.next, false);
  assert.deepEqual(same.page, { items: null, etag, more: false });
  const { page: empty } = await client.reviews(c, repo, 7);
  assert.deepEqual(empty, { items: [], etag: '"two"', more: false });
  assert.deepEqual((await client.reviews(c, repo, 7, { etag: empty.etag })).page, {
    items: null,
    etag: '"three"',
    more: false,
  });
  assert.equal((await client.reviews(c, repo, 7, { etag: '*' })).page.etag, null);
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
    reply(Array.from({ length: 100 }, (_, id) => ({ ...pull, id: id + 1, requested_reviewers: [] }))),
  );
  assert.deepEqual((await client.reviews(c, repo, 7)).page.items, [
    { id: 41, number: 3, insider: true },
    { id: 42, number: 4, insider: false },
  ]);
  assert.deepEqual(
    (await client.runs(c, repo, 'failure')).page.items?.map((r) => r.headRepoId),
    [11],
  );
  assert.deepEqual((await client.reviews(c, repo, 7)).page, {
    items: [],
    etag: null,
    more: false,
    notRequested: Array.from({ length: 100 }, (_, i) => i + 1),
  });
});

const next = { link: '<https://example.com/other?per_page=1&page=77>; rel="next"', etag: '"first"' };
const full = Array.from({ length: 100 }, (_, i) => ({ ...run, id: 1000 + i }));

const plenty = (): GitHubReads => ({ left: 60 });
/** As far as it goes. */
async function finish(list: GitHubList<{ id: number }>, reads = plenty()): Promise<void> {
  while (list.next) await list.goOn(reads);
}

test('github.read_only: page numbers come from the client and the first validator cannot hide later pulls', async () => {
  const first = reply(
    full.map(({ id }) => ({ ...pull, id, requested_reviewers: [] })),
    next,
  );
  const same = reply(null, {}, 304);
  const { client, sent } = start(
    ...[first, reply([pull]), same],
    ...[first, reply([{ ...pull, requested_reviewers: [] }]), same],
  );
  const others = full.map(({ id }) => id);
  const baseline = await client.reviews(c, repo, 7, { etag: '"old"' });
  assert.equal(baseline.next, true);
  assert.deepEqual(baseline.page, { items: [], more: true, etag: null, notRequested: others });
  await finish(baseline);
  assert.equal(baseline.next, false);
  assert.deepEqual(baseline.page, {
    items: [{ id: 41, number: 3, insider: true }],
    more: false,
    etag: null,
    notRequested: others,
  });
  const later = await client.reviews(c, repo, 7, { etag: baseline.page.etag });
  await finish(later);
  assert.deepEqual(later.page, { items: [], more: false, etag: null, notRequested: [...others, 41] });
  const path =
    'https://api.github.com/repos/sample/project/pulls?state=open&sort=updated&direction=desc&per_page=100';
  assert.deepEqual(
    sent.map((q) => q.url.href),
    [path, path + '&page=2', path, path, path + '&page=2', path],
  );
  assert.deepEqual(
    sent.map((q) => q.headers?.['if-none-match']),
    ['"old"', undefined, '"first"', undefined, undefined, '"first"'],
  );
});

test('github.client: total_count covers exactly 100 failures or takes us to an older attempt', async () => {
  const { client, sent } = start(
    reply({ workflow_runs: full, total_count: 100 }, { etag: '"full"' }),
    reply({ workflow_runs: full, total_count: 101 }, { etag: '"full"' }),
    reply({ workflow_runs: [run], total_count: 101 }, { etag: '"last"' }),
  );
  const exact = await client.runs(c, repo, 'failure');
  assert.equal(exact.next, false);
  assert.equal(exact.page.more, false);
  assert.equal(exact.page.etag, null);
  const all = await client.runs(c, repo, 'failure', { etag: exact.page.etag });
  const reads = plenty();
  await finish(all, reads);
  assert.equal(reads.left, 59, 'the count already shows whether the list moved');
  assert.equal(all.page.items?.length, 101);
  assert.equal(all.page.items?.at(-1)?.attempt, 2);
  assert.equal(all.page.more, false);
  assert.equal(all.page.etag, null);
  assert.equal(
    sent[2]?.url.href,
    'https://api.github.com/repos/sample/project/actions/runs?status=failure&per_page=100&page=2',
  );
});

test('github.client: a list reads one page by itself and reports only observed withdrawals', async () => {
  const { client, sent } = start(
    reply([pull, { ...pull, id: 42, requested_reviewers: [] }, { ...pull, id: 43, state: 'closed' }], next),
    reply({ workflow_runs: full, total_count: 101 }, next),
  );
  assert.deepEqual((await client.reviews(c, repo, 7)).page, {
    items: [{ id: 41, number: 3, insider: true }],
    more: true,
    etag: null,
    notRequested: [42, 43],
  });
  assert.equal((await client.runs(c, repo, 'failure')).page.more, true);
  assert.equal(sent.length, 2);
});

test('github.client: an overlap stays incomplete through the last page and direct requests win ties', async () => {
  const { client } = start(
    reply([pull], next),
    reply([{ ...pull, requested_reviewers: [] }], next),
    reply([{ ...pull, id: 42, requested_reviewers: [] }]),
  );
  const list = await client.reviews(c, repo, 7);
  await list.goOn(plenty());
  await list.goOn(plenty());
  assert.equal(list.next, false);
  assert.deepEqual(list.page, {
    items: [{ id: 41, number: 3, insider: true }],
    more: true,
    etag: null,
    notRequested: [42],
  });
});

test('github.client: a pull that closes between two pages leaves the list partial, and the one that slipped is found', async () => {
  const rows = [1, 2, 3, 4].map((n) => ({ ...pull, id: n, number: n }));
  const [one, two, three, four] = rows;
  // Pull 1 closes after page one was read, so pull 3 moves there from page two. Nothing is seen twice.
  const { client } = start(reply([one, two], next), reply([four]), reply([two, three], next));
  const list = await client.reviews(c, repo, 7);
  await finish(list);
  assert.equal(list.page.more, true);
  assert.equal(list.page.etag, null);
  assert.deepEqual([...new Set(list.page.items?.map((item) => item.id))].sort(), [1, 2, 3, 4]);
});

test('github.client: every page before the last must have stayed as it was', async () => {
  const at = (id: number, updated_at: string) => ({ ...pull, id, updated_at });
  const early = '2026-12-24T09:00:00Z';
  const late = '2026-12-24T09:00:05Z';
  const pages = () => [reply([at(1, early)], next), reply([at(2, early)], next), reply([at(3, early)])];
  const same = () => reply([at(1, early)], next);
  const { client, sent } = start(
    ...[...pages(), same(), reply([at(2, early)], next)],
    ...[...pages(), same(), reply([at(9, early)], next)],
    // The same pull request on top again, but it left and came back in between.
    ...[...pages(), reply([at(1, late)], next)],
  );
  for (const more of [false, true, true]) {
    const list = await client.reviews(c, repo, 7);
    await finish(list);
    assert.equal(list.page.more, more);
    assert.equal(list.reached, undefined, 'one that moved begins anew');
  }
  assert.equal(sent.length, 14);
});

test('github.client: another look goes on from the page that was reached, while the first one stays as it was', async () => {
  const pulls = (...ids: number[]) =>
    ids.map((id) => ({ ...pull, id, updated_at: `2026-12-24T09:00:0${id}Z` }));
  const [one, two, three] = [reply(pulls(1), next), reply(pulls(2), next), reply(pulls(3))];
  const same = reply(null, {}, 304);
  const { client, sent } = start(one, two, one, three, one, same, two);
  const first = await client.reviews(c, repo, 7);
  assert.equal(first.reached, undefined, 'the first page is read in every look');
  await first.goOn(plenty());
  // What the scheduler keeps is text, and nothing of GitHub is in it.
  const kept = JSON.stringify(first.reached);
  assert.match(kept, /^\{"pages":\["[0-9a-f]{32}","[0-9a-f]{32}"\],"rows":2,"total":null,"checked":null\}$/);
  const from = (text: string) => ({ reached: JSON.parse(text) as NonNullable<typeof first.reached> });

  const second = await client.reviews(c, repo, 7, from(kept));
  assert.equal(second.needs, 3, 'the last page, and the two before it again');
  await second.goOn(plenty());
  assert.equal(second.page.more, true);
  assert.deepEqual(
    second.page.items?.map((item) => item.id),
    [1, 3],
    'the second page was handed over before',
  );

  const third = await client.reviews(c, repo, 7, from(JSON.stringify(second.reached)));
  assert.equal(third.needs, 2);
  await finish(third);
  assert.equal(third.page.more, false);
  assert.equal(third.reached, undefined);
  assert.deepEqual(
    sent.map((q) => q.url.searchParams.get('page') ?? '1'),
    ['1', '2', '1', '3', '1', '1', '2'],
  );
});

test('github.client: a list that moved between two looks begins anew, and a count alone does not prove it whole', async () => {
  const page = (from: number, total: number, more = true) =>
    reply(
      { workflow_runs: full.map((r, i) => ({ ...r, id: from + i })), total_count: total },
      more ? next : {},
    );
  const { client } = start(
    ...[page(1000, 300), page(2000, 300)],
    // One more run failed.
    page(999, 301),
    // As before, but one left the second page and another came to the third.
    ...[page(1000, 300), page(3000, 300, false), page(1000, 300), page(2001, 300)],
    // Nothing moved.
    ...[page(1000, 300), page(3000, 300, false), page(1000, 300), page(2000, 300)],
  );
  const first = await client.runs(c, repo, 'failure');
  await first.goOn(plenty());
  const { reached } = first;
  const moved = await client.runs(c, repo, 'failure', { reached });
  assert.equal(moved.reached, undefined);
  assert.equal(moved.page.more, true);
  assert.equal(moved.needs, 3);
  for (const more of [true, false]) {
    const list = await client.runs(c, repo, 'failure', { reached });
    assert.equal(list.needs, 3, 'the last page, and both before it again');
    await finish(list);
    assert.equal(list.page.more, more);
    assert.equal(list.reached, undefined);
  }
});

test('github.client: a list says how many reads can see it through', async () => {
  const { client } = start(
    reply({ workflow_runs: full, total_count: 250 }, next),
    reply({ workflow_runs: full, total_count: 5000 }, next),
    reply([pull], next),
    reply([{ ...pull, id: 42 }], next),
  );
  assert.equal((await client.runs(c, repo, 'failure')).needs, 2);
  assert.equal((await client.runs(c, repo, 'failure')).needs, 9, 'no list is read past its tenth page');
  const pulls = await client.reviews(c, repo, 7);
  assert.equal(pulls.needs, 2, 'the last page, and the first one again');
  assert.equal(pulls.most, 18, 'ten pages, and nine of them again');
  await pulls.goOn(plenty());
  assert.equal(pulls.needs, 3);
});

test('github.client: later pages end with the limit of the look or with the account, a first page has its own time', async () => {
  for (const by of ['limit', 'account']) {
    const { client, sent, clock } = start(reply([pull], next), reply([{ ...pull, id: 42 }], next));
    const account = new AbortController();
    const { signal } = account;
    await client.within(45_000, async (limit) => {
      const list = await client.reviews({ ...c, signal }, repo, 7, { ms: 1000 });
      assert.equal(sent[0]?.signal, signal);
      assert.equal(sent[0]?.totalMs, 1000);
      await list.goOn({ left: 5, signal: limit.signal });
      assert.equal(sent[1]?.signal.aborted, false);
      if (by === 'account') account.abort();
      else await clock.advance(45_000);
      assert.equal(sent[1]?.signal.aborted, true);
      assert.equal(limit.left(), by === 'account' ? 45_000 : 0);
      const reads = { left: 5, signal: limit.signal };
      await assert.rejects(list.goOn(reads), { code: 'paused' });
      assert.equal(list.page.items?.length, 2);
    });
    assert.equal(sent.length, 2);
    assert.equal(clock.waiting, 0);
  }
});

test('github.client: a later page that fails is counted and keeps the pages before it', async () => {
  const { client } = start(
    reply([pull], next),
    reply({}, {}, 503),
    reply([pull], next),
    reply([{ ...pull, id: 42 }]),
    reply({}, {}, 503),
  );
  for (const left of [59, 58]) {
    const list = await client.reviews(c, repo, 7);
    const reads = plenty();
    await assert.rejects(finish(list, reads), { code: 'timeout' });
    assert.equal(reads.left, left);
    assert.equal(list.page.items?.[0]?.id, 41);
    assert.equal(list.page.more, true);
  }
});

test('github.client: cap even endless next links and propagate throttling on a continuation', async () => {
  const { client, sent } = start(
    ...Array.from({ length: 10 }, (_, i) => reply([{ ...pull, id: i + 1 }], next)),
    reply({ workflow_runs: [run] }, next),
    reply({}, { 'retry-after': '60' }, 429),
  );
  const limited = await client.reviews(c, repo, 7);
  await finish(limited);
  assert.equal(limited.page.items?.length, 10);
  assert.equal(limited.page.more, true);
  assert.equal(limited.page.etag, null);
  const throttled = await client.runs(c, repo, 'failure');
  await assert.rejects(throttled.goOn(plenty()), { code: 'provider_capacity' });
  assert.equal(sent.length, 12);
  assert.ok(sent.every((q) => q.url.origin === 'https://api.github.com'));
});

test('github.client: lists carry a readable creation time and leave out any other', async () => {
  const created_at = '2026-12-24T09:00:00Z';
  const times = [created_at, undefined, null, 'yesterday', '2026-13-45T09:00:00Z'];
  const { client } = start(
    reply({ workflow_runs: times.map((time, i) => ({ ...run, id: i + 1, created_at: time })) }),
    reply(times.map((time, i) => ({ ...pull, id: i + 1, created_at: time }))),
  );
  const { items: runs } = (await client.runs(c, repo, 'failure')).page;
  const { items: reviews } = (await client.reviews(c, repo, 7)).page;
  const lists: (readonly { createdAt?: string }[] | null)[] = [runs, reviews];
  for (const items of lists) {
    assert.ok(items);
    assert.equal(items.length, times.length);
    assert.equal(items[0]?.createdAt, created_at);
    assert.ok(items.slice(1).every((item) => !('createdAt' in item)));
  }
});

const failed = {
  id: 30,
  attempt: 2,
  runNumber: 5,
  workflowId: 20,
  actorId: 7,
  headRepoId: 10,
  branch: 'topic/&status=queued#test',
  event: 'push',
  createdAt: '2026-12-24T09:00:00Z',
};
const green = full.map((row) => ({ ...row, conclusion: 'success', run_number: 6 }));

test('github.stale: exactly 100 other successes are conclusive, a busier workflow narrows to one branch', async () => {
  const busy = reply({ workflow_runs: green, total_count: 5000 }, next);
  const { client, sent } = start(
    reply({ workflow_runs: green, total_count: 100 }),
    busy,
    reply({ workflow_runs: [], total_count: 0 }),
    busy,
    reply({
      workflow_runs: [{ ...run, id: 31, run_number: 6, conclusion: 'success', head_branch: failed.branch }],
      total_count: 1,
    }),
  );
  assert.equal(await client.hasLaterSuccess(c, repo, failed, plenty()), false);
  assert.equal(sent.length, 1);
  assert.equal(await client.hasLaterSuccess(c, repo, failed, plenty()), false);
  assert.equal(await client.hasLaterSuccess(c, repo, failed, plenty()), true);
  for (const index of [2, 4]) {
    const url = sent[index]?.url;
    assert.ok(url);
    assert.equal(
      url.origin + url.pathname,
      'https://api.github.com/repos/sample/project/actions/workflows/20/runs',
    );
    assert.deepEqual(url.searchParams.getAll('status'), ['success']);
    assert.equal(url.searchParams.get('branch'), failed.branch);
    assert.equal(url.hash, '');
  }
});

test('github.stale: a truncated list of successes cannot prove the failure stands', async () => {
  const { client } = start(
    reply({ workflow_runs: green, total_count: 200 }),
    reply({ workflow_runs: [], total_count: 2 }),
  );
  await assert.rejects(client.hasLaterSuccess(c, repo, failed, plenty()), { code: 'provider_error' });
});

test('github.stale: a run without a branch can still recover by rerun on a later page', async () => {
  const { client, sent } = start(
    reply({ workflow_runs: green, total_count: 101 }, next),
    reply({
      workflow_runs: [{ ...run, head_branch: null, conclusion: 'success', run_attempt: 3 }],
      total_count: 101,
    }),
  );
  assert.equal(await client.hasLaterSuccess(c, repo, { ...failed, branch: null }, plenty()), true);
  assert.equal(sent[1]?.url.href, sent[0]?.url.href + '&page=2');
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

const LOG = 'https://sample.blob.core.windows.net/logs/8.txt?sig=made-up';
const sentTo = (location: string): Got => ({ status: 302, headers: { location }, body: Buffer.alloc(0) });
const piece = (text: string, range: string, status = 206): Got => ({
  ...{ status, headers: { 'content-range': `bytes ${range}` }, body: Buffer.from(text) },
});

test('github.log: the end of the log comes from the store of GitHub, and the token never goes there', async () => {
  const { client, sent } = start(
    sentTo(LOG),
    piece('x', '0-0/200000'),
    piece('the end', '68928-199999/200000'),
  );
  assert.equal(await client.logEnd(c, repo, 8), 'the end');
  const [first, ...others] = sent;
  assert.equal(first?.url.href, 'https://api.github.com/repos/sample/project/actions/jobs/8/logs');
  assert.equal(first.headers?.['authorization'], `Bearer ${key}`);
  assert.deepEqual(
    others.map((q) => [q.url.href, q.method, q.headers]),
    [
      [LOG, 'GET', { range: 'bytes=0-0' }],
      [LOG, 'GET', { range: 'bytes=68928-' }],
    ],
  );
  assert.ok(!JSON.stringify(others).includes('made_up'));
});

test('github.log: a short log, an empty one, and a store that knows no ranges', async () => {
  const short = start(sentTo(LOG), piece('a', '0-0/3'), piece('abc', '0-2/3'));
  assert.equal(await short.client.logEnd(c, repo, 8), 'abc');
  assert.equal(short.sent.at(-1)?.headers?.['range'], 'bytes=0-');
  assert.equal(await start(sentTo(LOG), piece('', '*/0', 416)).client.logEnd(c, repo, 8), '');
  const whole = 'x'.repeat(200_000) + 'the end';
  const read = await start(sentTo(LOG), { ...piece(whole, ''), status: 200 }).client.logEnd(c, repo, 8);
  assert.equal(read.length, 128 * 1024);
  assert.ok(read.endsWith('the end'));
});

test('github.log: it is followed to no other place, and not twice', async () => {
  for (const place of [
    'https://example.com/8.txt',
    'https://blob.core.windows.net.example.com/8.txt',
    'https://sample-blob.core.windows.net/8.txt',
    'http://sample.blob.core.windows.net/8.txt',
    'https://sample.blob.core.windows.net:8443/8.txt',
    'https://api.github.com/user',
    '/user',
    '',
  ]) {
    const { client, sent } = start(sentTo(place));
    await assert.rejects(client.logEnd(c, repo, 8), { code: 'provider_error' }, place);
    assert.equal(sent.length, 1, place);
  }
  const again = start(sentTo(LOG), sentTo('https://sample.blob.core.windows.net/other'));
  await assert.rejects(again.client.logEnd(c, repo, 8), { code: 'provider_error' });
  assert.equal(again.sent.length, 2);
  await assert.rejects(start(reply({}, {}, 404)).client.logEnd(c, repo, 8), { code: 'not_found' });
  await assert.rejects(start(reply({}, {}, 200)).client.logEnd(c, repo, 8), { code: 'provider_error' });
  await assert.rejects(start().client.logEnd(c, 'sample/other', 8), { code: 'policy_blocked' });
});

const [SHA, BASE, NEWER] = ['a', 'b', 'c'].map((x) => x.repeat(40)) as [string, string, string];
/** A pull request between the repositories with these ids. */
const between = (base: number, head: number, number: number, at = SHA) => ({
  number,
  base: { sha: BASE, repo: { id: base } },
  head: { sha: at, repo: { id: head } },
});

test('github.read: the failed jobs of just this attempt, the run, and the change with its files', async () => {
  const job = (id: number, conclusion: string) => ({
    ...{ id, name: `job ${id}`, conclusion },
    steps: [
      { name: 'install', conclusion: 'success' },
      { name: 'test', conclusion },
    ],
  });
  const about = { ...run, name: 'Checks', display_title: 'Add a page', head_sha: SHA };
  const { client, sent } = start(
    reply({ jobs: [job(1, 'success'), job(2, 'failure'), job(3, 'timed_out')] }),
    reply({ ...about, pull_requests: [between(12, 10, 3), between(10, 12, 3), between(10, 10, 4)] }),
    reply({ ...about, pull_requests: [] }),
    reply({ ...pull, ...between(10, 10, 4), title: 'Add a page', body: null, changed_files: 3 }),
    reply([
      { filename: 'a.ts', status: 'modified', patch: '+one' },
      { filename: 'b.png', status: 'added' },
    ]),
  );
  assert.deepEqual(await client.failedJobs(c, repo, 30, 2), [
    { id: 2, name: 'job 2', steps: ['test'] },
    { id: 3, name: 'job 3', steps: ['test'] },
  ]);
  const known = { workflow: 'Checks', title: 'Add a page', sha: SHA, branch: 'main' };
  assert.deepEqual(await client.runAbout(c, repo, 30), { ...known, pull: { number: 4, base: BASE } });
  assert.deepEqual(await client.runAbout(c, repo, 30), { ...known, pull: null });
  assert.deepEqual(await client.change(c, repo, 4), {
    ...{ title: 'Add a page', description: '', more: true },
    files: [
      { name: 'a.ts', status: 'modified', patch: '+one' },
      { name: 'b.png', status: 'added', patch: '' },
    ],
  });
  const at = 'https://api.github.com/repos/sample/project';
  assert.deepEqual(
    sent.map((q) => q.url.href),
    [
      `${at}/actions/runs/30/attempts/2/jobs?per_page=100`,
      ...[`${at}/actions/runs/30`, `${at}/actions/runs/30`],
      ...[`${at}/pulls/4`, `${at}/pulls/4/files?per_page=100`],
    ],
  );
  assert.ok(sent.every((q) => q.method === 'GET' && q.body === undefined));
});

test('github.read: the change is that of the commit that failed, and one that moved on since is said to be old', async () => {
  const files = [{ filename: 'a.ts', status: 'modified', patch: '+one' }];
  const read = [{ name: 'a.ts', status: 'modified', patch: '+one' }];
  const about = { workflow: 'Checks', title: 'Add a page', sha: SHA, branch: 'topic/a page' };
  const at = 'https://api.github.com/repos/sample/project';
  for (const [now, isOld] of [
    [SHA, false],
    [NEWER, true],
  ] as const) {
    const { client, sent } = start(
      reply({ ...pull, ...between(10, 10, 4, now), title: 'Add a page', body: 'It was missing.' }),
      reply({ files }),
    );
    assert.deepEqual(await client.checked(c, repo, { ...about, pull: { number: 4, base: BASE } }), {
      change: { title: 'Add a page', description: 'It was missing.', files: read, more: false },
      isOld,
    });
    assert.deepEqual(
      sent.map((q) => q.url.href),
      [`${at}/pulls/4`, `${at}/compare/${BASE}...${SHA}?per_page=1`],
    );
  }
  // Without a pull request it is what the commit did to the one before it.
  const commit = reply({ commit: { message: 'fix: a page\n\nIt was missing.' }, files });
  for (const [answer, isOld] of [
    [reply({ object: { sha: SHA } }), false],
    [reply({ object: { sha: NEWER } }), true],
    [reply({}, {}, 404), true],
  ] as const) {
    const { client, sent } = start(commit, answer);
    assert.deepEqual(await client.checked(c, repo, { ...about, pull: null }), {
      change: { title: 'fix: a page', description: 'It was missing.', files: read, more: false },
      isOld,
    });
    assert.deepEqual(
      sent.map((q) => q.url.href),
      [`${at}/commits/${SHA}`, `${at}/git/ref/heads/topic/a%20page`],
    );
  }
});

test('github.identity: no answer about another repository than the signed one is used, also under the same name', async () => {
  const other = { repo: { id: 12 }, sha: SHA };
  const moved = { ...pull, base: other, head: other };
  const about = { ...run, repository: { id: 12 }, name: 'Checks', display_title: 'x', head_sha: SHA };
  const checked = { workflow: 'x', title: 'x', sha: SHA, branch: 'main', pull: { number: 3, base: BASE } };
  const reads: [unknown, (client: GitHubClient) => Promise<unknown>][] = [
    [[moved], (client) => client.reviews(c, repo, 7)],
    [moved, (client) => client.review(c, repo, 3, 7)],
    [{ ...moved, state: 'closed' }, (client) => client.review(c, repo, 3, 7)],
    [moved, (client) => client.change(c, repo, 3)],
    [moved, (client) => client.checked(c, repo, checked)],
    [{ workflow_runs: [about] }, (client) => client.runs(c, repo, 'failure')],
    [about, (client) => client.failedRun(c, repo, 30)],
    [about, (client) => client.runAbout(c, repo, 30)],
  ];
  for (const [answer, read] of reads) {
    const { client, sent } = start(reply(answer));
    await assert.rejects(read(client), { code: 'not_found' }, read.toString());
    assert.equal(sent.length, 1, 'nothing more is asked of the other one');
  }
  // By its name alone a repository can only be identified.
  const { http, clock, sent } = start();
  const named = new GitHubClient({ http, clock, repos: [repo] });
  await assert.rejects(named.review(c, repo, 3, 7), { code: 'policy_blocked' });
  await assert.rejects(named.runs(c, repo, 'failure'), { code: 'policy_blocked' });
  assert.equal(sent.length, 0);
});

test('github.outside: a branch of a fork is from outside, whoever wrote it', async () => {
  for (const head of [{ repo: { id: 12 } }, { repo: null }, null]) {
    const { client } = start(reply({ ...pull, author_association: 'OWNER', head }));
    assert.equal((await client.review(c, repo, 3, 7))?.insider, false);
  }
});

test('github.stale: the pages of a busy workflow are counted, and without a read left nothing is concluded', async () => {
  const busy = reply({ workflow_runs: green, total_count: 5000 }, next);
  const { client, sent } = start(busy);
  const reads = { left: 1 };
  assert.equal(await client.hasLaterSuccess(c, repo, failed, reads), null);
  assert.equal(reads.left, 0);
  assert.equal(sent.length, 1);
});

test('github.reach: one of each kind is read, of a private repository first', async () => {
  const row = (name: string, isPrivate: boolean) => ({ full_name: name, private: isPrivate });
  const all = reply([row('sample/open', false), row('sample/closed', true)]);
  const no = reply({}, {}, 403);
  const { client, sent } = start(all, reply({}), reply([]), reply([]));
  assert.deepEqual(await client.reach(c), { hasRepository: true, refused: [] });
  const at = 'https://api.github.com/repos/sample/closed';
  assert.deepEqual(
    sent.map((q) => q.url.href),
    [
      'https://api.github.com/user/repos?sort=pushed&per_page=100',
      ...[`${at}/actions/runs?per_page=1`, `${at}/pulls?per_page=1`, `${at}/commits?per_page=1`],
    ],
  );
  const reach = (...answers: Got[]) => start(...answers).client.reach(c);
  assert.deepEqual(await reach(all, no, reply({}, {}, 404), no), {
    hasRepository: true,
    refused: ['runs', 'pulls', 'commits'],
  });
  // An empty repository has no commits, and says so only to who may read them.
  assert.deepEqual((await reach(all, reply({}), reply([]), reply({}, {}, 409))).refused, []);
  assert.deepEqual(await reach(reply([])), { hasRepository: false, refused: [] });
  await assert.rejects(reach(all, reply({}, {}, 503)), { reason: 'server_unreachable' });
  await assert.rejects(reach(all, reply({}, { 'retry-after': '60' }, 429)), { code: 'provider_capacity' });
});
