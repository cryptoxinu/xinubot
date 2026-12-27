import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Credentials } from '../../src/connections/types.ts';
import { GitHubClient } from '../../src/connectors/github/client.ts';
import { githubConfirm } from '../../src/connectors/github/confirm.ts';
import { type GitHubWatch, githubLook } from '../../src/connectors/github/watcher.ts';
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
