import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Credentials } from '../../src/connections/types.ts';
import { GitHubClient } from '../../src/connectors/github/client.ts';
import { githubConfirm, githubRecheck } from '../../src/connectors/github/confirm.ts';
import type { State } from '../../src/connectors/github/watcher-state.ts';
import { type GitHubWatch, githubLook } from '../../src/connectors/github/watcher.ts';
import { XinuError } from '../../src/errors.ts';
import type { Ask, Got } from '../../src/web/http.ts';
import { FakeClock } from '../support/fake-clock.ts';

const repo = 'example/project';
const watch: GitHubWatch = {
  account: 'connection:one',
  space: 'work',
  owner: { id: 7 },
  repos: { [repo]: { id: 11, defaultBranch: 'main' } },
  what: ['check_failed', 'review_asked'],
};
const c: Credentials = {
  entry: (name) => (name === 'token' ? ['github', 'pat', 'made_up'].join('_') : undefined),
  token: () => assert.fail('no OAuth credential'),
  claims: () => null,
  signal: new AbortController().signal,
};
const pull = {
  id: 31,
  number: 4,
  state: 'open',
  requested_reviewers: [{ id: 7 }],
  author_association: 'MEMBER',
};
const run = {
  id: 50,
  run_attempt: 2,
  run_number: 15,
  workflow_id: 8,
  head_repository: { id: 11 },
  actor: { id: 7 },
  head_branch: 'topic/&status=queued',
  created_at: '2026-12-24T09:00:00Z',
  status: 'completed',
  conclusion: 'failure',
};
const green = { ...run, id: 51, run_number: 16, run_attempt: 1, conclusion: 'success' };
const successes = (...rows: unknown[]) => ({ workflow_runs: rows, total_count: rows.length });

function keysFromLook() {
  const empty = { items: [], etag: null, more: false };
  const start = { failure: empty, reviews: { ownerId: 7, page: empty } };
  const { state } = githubLook(watch, null, { [repo]: start }, 100);
  const failure = { id: 50, attempt: 2, workflowId: 8, headRepoId: 11, actorId: 7, branch: run.head_branch };
  const page = { ...empty, items: [{ id: 31, number: 4, insider: true }] };
  const next = { failure: { ...empty, items: [failure] }, reviews: { ownerId: 7, page } };
  const { firings, state: position } = githubLook(watch, state, { [repo]: next }, 200);
  const [check, review] = firings;
  assert.ok(check && review);
  return { check: check.key, review: review.key, position };
}
const { check, review, position } = keysFromLook();

function start(...answers: unknown[]) {
  const sent: Ask[] = [];
  const http = {
    ask(q: Ask): Promise<Got> {
      sent.push(q);
      assert.ok(answers.length, 'unexpected request');
      const answer = answers.shift();
      if (answer instanceof Error) return Promise.reject(answer);
      const status = typeof answer === 'number' ? answer : 200;
      return Promise.resolve({ status, headers: {}, body: Buffer.from(JSON.stringify(answer)) });
    },
  };
  const client = new GitHubClient({ http, clock: new FakeClock(), repos: [repo] });
  return { client, sent, confirm: (...keys: string[]) => githubConfirm(client, c, watch, keys, position) };
}

test('github.stale: an open direct review and the same failing attempt keep only their keys', async () => {
  const { confirm, sent } = start(pull, run, successes());
  assert.deepEqual(await confirm(review, check), { keys: [review, check] });
  assert.deepEqual(
    sent.map((q) => q.url.href),
    [
      'https://api.github.com/repos/example/project/pulls/4',
      'https://api.github.com/repos/example/project/actions/runs/50',
      'https://api.github.com/repos/example/project/actions/workflows/8/runs' +
        '?status=success&created=%3E%3D2026-12-24T09%3A00%3A00Z&per_page=100',
    ],
  );
  for (const q of sent) {
    assert.equal(q.method, 'GET');
    assert.equal(q.body, undefined);
    assert.equal(q.signal, c.signal);
    assert.equal(q.headers?.['if-none-match'], undefined);
  }
});

test('github.stale: withdrawn, team only, closed, replaced and outside requests no longer count', async () => {
  for (const change of [
    { requested_reviewers: [] },
    { requested_reviewers: [{ id: 9 }], requested_teams: [{ id: 7 }] },
    { state: 'closed' },
    { id: 32 },
    { number: 5 },
    { author_association: 'CONTRIBUTOR' },
  ]) {
    assert.deepEqual(await start({ ...pull, ...change }).confirm(review), { keys: [] });
  }
});

test('github.stale: a different attempt, a finished recovery or a fork stops before listing', async () => {
  for (const change of [
    { run_attempt: 3 },
    { run_attempt: 1 },
    { status: 'in_progress', conclusion: null },
    { conclusion: 'success' },
    { head_repository: { id: 12 } },
    { actor: { id: 9 } },
  ]) {
    assert.deepEqual(await start({ ...run, ...change }).confirm(check), { keys: [] });
  }
});

test('github.stale: a later green run drops just that check, even with a lower run id', async () => {
  const { confirm } = start(run, successes({ ...green, id: 49 }), pull);
  assert.deepEqual(await confirm(check, review), { keys: [review] });
});

test('github.stale: a rerun can turn green between the two reads', async () => {
  const rerun = { ...run, run_attempt: 3, conclusion: 'success' };
  assert.deepEqual(await start(run, successes(rerun)).confirm(check), { keys: [] });
  const unplaced = start({ ...run, head_branch: null }, successes({ ...green, head_branch: null }));
  assert.deepEqual(await unplaced.confirm(check), { keys: [check] });
});

test('github.stale: compare run numbers within the same repository, workflow and branch', async () => {
  const others = successes(
    { ...green, run_number: 14 },
    { ...green, workflow_id: 9 },
    { ...green, head_branch: 'main' },
    { ...green, head_repository: { id: 12 } },
    { ...green, conclusion: 'failure' },
    { ...green, status: 'queued', conclusion: null },
  );
  const { confirm } = start({ ...run, conclusion: 'timed_out' }, others);
  assert.deepEqual(await confirm(check), { keys: [check] });
});

test('github.stale: malformed keys and keys outside the signed watch make no requests', async () => {
  const { client, confirm, sent } = start();
  const keys = [
    check.replace('connection:one', 'other'),
    check.replace(':7:', ':8:'),
    check.replace(':11:', ':12:'),
    review.replace(':11:', ':12:'),
    review.replace(':7:', ':07:'),
    check.replace(':50:', ':9007199254740992:'),
    check + ':3',
    review.replace(':4:', ':/other:'),
    review + 'bad',
  ];
  assert.deepEqual(await confirm(...keys), { keys: [] });
  assert.deepEqual(await githubConfirm(client, c, { ...watch, what: [] }, [check, review], position), {
    keys: [],
  });
  await assert.rejects(client.review(c, repo, -1, 7), { code: 'invalid_argument' });
  await assert.rejects(client.failedRun(c, repo, 1.5), { code: 'invalid_argument' });
  await assert.rejects(client.failedRun(c, 'other/project', 50), { code: 'policy_blocked' });
  assert.equal(sent.length, 0);
});

test('github.stale: a missing resource waits separately only if another firing can proceed', async () => {
  assert.deepEqual(await start(run, 404, pull).confirm(check, review), { keys: [review], later: [check] });
  assert.deepEqual(await start(run, successes(), 404).confirm(check, review), {
    keys: [check],
    later: [review],
  });
  await assert.rejects(start(404, { ...pull, state: 'closed' }).confirm(check, review), {
    code: 'not_found',
  });
});

test('github.stale: a refused or unreadable resource waits alone, whichever is read first', async () => {
  const large = new XinuError('unsupported', 'the answer is larger than what is read');
  for (const bad of [451, 410, 422, { ...run, workflow_id: null }, large]) {
    assert.deepEqual(await start(pull, bad).confirm(review, check), { keys: [review], later: [check] });
    assert.deepEqual(await start(bad, pull).confirm(check, review), { keys: [review], later: [check] });
  }
  for (const bad of [451, { ...pull, requested_reviewers: null }, large]) {
    assert.deepEqual(await start(run, successes(), bad).confirm(check, review), {
      keys: [check],
      later: [review],
    });
  }
  // A list of successes that is not whole says nothing of the review beside it.
  const partial = { ...successes(), total_count: 2 };
  assert.deepEqual(await start(pull, run, partial).confirm(review, check), {
    keys: [review],
    later: [check],
  });
});

test('github.stale: a refused resource beside one that is gone is unknown, never gone', async () => {
  const closed = { ...pull, state: 'closed' };
  await assert.rejects(start(451, closed).confirm(check, review), { code: 'provider_error', status: 451 });
  await assert.rejects(start(closed, 451).confirm(review, check), { code: 'provider_error', status: 451 });
});

test('github.stale: an account or transport error after a refused resource stops the batch', async () => {
  await assert.rejects(start(451, 401).confirm(check, review), { reason: 'expired' });
  await assert.rejects(start(451, 403).confirm(check, review), { reason: 'more_access_needed' });
  await assert.rejects(start(451, 429).confirm(check, review), { code: 'provider_capacity' });
  await assert.rejects(start(pull, 503).confirm(review, check), { reason: 'server_unreachable' });
  for (const code of ['timeout', 'tool_failed', 'policy_blocked'] as const)
    await assert.rejects(start(pull, new XinuError(code, 'made up')).confirm(review, check), { code });
  await assert.rejects(start(pull, new TypeError('made up')).confirm(review, check), TypeError);
});

test('github.stale: an account that goes away between two reads is not a missing resource', async () => {
  const { client, sent } = start(pull);
  const credentials: Credentials = {
    ...c,
    entry(name) {
      if (sent.length > 0) throw new XinuError('not_found', 'there is no such account');
      return c.entry(name);
    },
  };
  await assert.rejects(githubConfirm(client, credentials, watch, [review, check], position), {
    code: 'not_found',
    message: 'there is no such account',
  });
  assert.equal(sent.length, 1);
});

test('github.stale: a stop during a refused read gives no partial answer', async () => {
  const stop = new AbortController();
  const client = {
    review: () => Promise.resolve({ id: 31, number: 4, insider: true }),
    failedRun: () => {
      stop.abort();
      return Promise.reject(new XinuError('provider_error', 'made up'));
    },
    hasLaterSuccess: () => assert.fail('nothing is read after the stop'),
  };
  const credentials = { ...c, signal: stop.signal };
  await assert.rejects(githubConfirm(client, credentials, watch, [review, check], position), {
    name: 'AbortError',
  });
});

test('github.stale: at delivery a forgotten review is unknown and a withdrawn one is gone', () => {
  const page = { items: [], etag: null, more: false, notRequested: [31] };
  const { state } = githubLook(watch, position, { [repo]: { reviews: { ownerId: 7, page } } }, 300);
  assert.deepEqual(githubRecheck(state, watch.account, [review, check]), { keys: [check] });
  const forgotten = structuredClone(position) as State | null;
  const place = forgotten?.places['11'];
  assert.ok(forgotten && place);
  place.asks = [];
  assert.deepEqual(githubRecheck(forgotten, watch.account, [review]), { keys: [], unknown: true });
  assert.deepEqual(githubRecheck(forgotten, watch.account, [review, check]), {
    keys: [check],
    unknown: true,
  });
});

test('github.stale: account errors still stop a folded batch even after a confirmed key', async () => {
  await assert.rejects(start(pull, 401).confirm(review, check), { reason: 'expired' });
  await assert.rejects(start(pull, 403).confirm(review, check), { reason: 'more_access_needed' });
  await assert.rejects(start(pull, 429).confirm(review, check), { code: 'provider_capacity' });
});

test('github.stale: without a committed review mark, defer that review and ask no question about it', async () => {
  const { client } = start(run, successes());
  assert.deepEqual(await githubConfirm(client, c, watch, [review, check], null), {
    keys: [check],
    later: [review],
  });
  await assert.rejects(githubConfirm(client, c, watch, [review], null), { code: 'tool_failed' });
});

test('github.stale: after a new arming only GitHub can end a request, and nothing revives it', async () => {
  const page = { items: [{ id: 31, number: 4, insider: true }], etag: null, more: false };
  const requests = { ownerId: 7, page };
  const { firings, state: armed } = githubLook(watch, null, { [repo]: { reviews: requests } }, 300);
  assert.deepEqual(firings, []);
  const second = review.replace(/:1:100$/, ':2:200');
  assert.notEqual(second, review);
  for (const key of [review, second]) {
    const ask = (keys: string[], ...answers: unknown[]) =>
      githubConfirm(start(...answers).client, c, watch, keys, armed);
    assert.deepEqual(await ask([key, check], pull, run, successes()), { keys: [check], later: [key] });
    await assert.rejects(ask([key], pull), { code: 'tool_failed' });
    for (const change of [{ requested_reviewers: [] }, { state: 'closed' }]) {
      const gone = { ...pull, ...change };
      assert.deepEqual(await ask([key, check], gone, run, successes()), { keys: [check] });
      assert.deepEqual(await ask([key], gone), { keys: [] });
    }
    assert.deepEqual(githubRecheck(armed, watch.account, [key, check]), { keys: [check], unknown: true });
  }
  // A withdrawal that a look has seen needs no question.
  const none = { ownerId: 7, page: { items: [], etag: null, more: false, notRequested: [31] } };
  const { state: withdrawn } = githubLook(watch, armed, { [repo]: { reviews: none } }, 400);
  const { client, sent } = start();
  assert.deepEqual(await githubConfirm(client, c, watch, [review, second], withdrawn), { keys: [] });
  assert.equal(sent.length, 0);
  assert.deepEqual(githubRecheck(withdrawn, watch.account, [review, second]), { keys: [] });
});

/** Every run still fails, and the answer to the nth read takes so long. It heeds no signal. */
function slowly(takes: (n: number) => number) {
  const clock = new FakeClock();
  const sent: string[] = [];
  const http = {
    ask({ url }: Ask): Promise<Got> {
      sent.push(url.pathname);
      const id = Number(/\/runs\/(\d+)$/.exec(url.pathname)?.[1]);
      const body = Buffer.from(JSON.stringify(id ? { ...run, id } : successes()));
      return new Promise((resolve) => {
        clock.setTimer(takes(sent.length), () => resolve({ status: 200, headers: {}, body }));
      });
    },
  };
  return { clock, sent, client: new GitHubClient({ http, clock, repos: [repo] }) };
}
const checks = (count: number) =>
  Array.from({ length: count }, (_, i) => check.replace(':50:', `:${50 + i}:`));

test('github.stale: what was confirmed in time goes on, and only the rest is asked again', async () => {
  const { client, clock, sent } = slowly(() => 900);
  const keys = checks(20);
  const first = githubConfirm(client, c, watch, keys, position, clock);
  await clock.advance(20_000);
  assert.deepEqual(await first, { keys: keys.slice(0, 11), later: keys.slice(11) });
  assert.equal(sent.length, 23);
  // The read that was under way answers after the end, and begins no other.
  await clock.advance(30_000);
  assert.equal(sent.length, 23);
  const next = githubConfirm(client, c, watch, keys.slice(11), position, clock);
  await clock.advance(20_000);
  assert.deepEqual(await next, { keys: keys.slice(11) });
  assert.equal(clock.waiting, 0);
});

test('github.stale: with nothing confirmed in time the answer is unknown, never gone', async () => {
  const { client, clock, sent } = slowly(() => 25_000);
  const unwatched = check.replace(':11:', ':12:');
  const refused = assert.rejects(
    githubConfirm(client, c, watch, [unwatched, ...checks(2)], position, clock),
    {
      code: 'timeout',
    },
  );
  await clock.advance(20_000);
  await refused;
  assert.equal(sent.length, 1);
});

test('github.stale: a stop from outside wins over the time limit and gives no partial answer', async () => {
  const stop = new AbortController();
  const { client, clock, sent } = slowly((n) => (n <= 2 ? 100 : 60_000));
  const credentials = { ...c, signal: stop.signal };
  const refused = assert.rejects(githubConfirm(client, credentials, watch, checks(3), position, clock), {
    name: 'AbortError',
  });
  await clock.advance(10_000);
  assert.equal(sent.length, 3);
  stop.abort();
  await clock.advance(10_000);
  await refused;
  assert.equal(sent.length, 3);
});

test('github.stale: unknown answers throw for retry, never an all clear', async () => {
  await assert.rejects(start(401).confirm(review), { reason: 'expired' });
  await assert.rejects(start(404).confirm(check), { code: 'not_found' });
  const bad = { code: 'provider_error' };
  await assert.rejects(start({ ...pull, requested_reviewers: null }).confirm(review), bad);
  await assert.rejects(start({ ...run, workflow_id: '../other' }).confirm(check), bad);
  await assert.rejects(start({ ...run, created_at: 'now&status=queued' }).confirm(check), bad);
  await assert.rejects(start(run, successes({ ...green, run_number: null })).confirm(check), bad);
  await assert.rejects(start(run, { ...successes(), total_count: 2 }).confirm(check), bad);
});
