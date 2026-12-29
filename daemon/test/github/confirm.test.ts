import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json } from '@xinu/proto';
import type { Credentials } from '../../src/connections/types.ts';
import { GitHubClient } from '../../src/connectors/github/client.ts';
import { type GitHubTurn, githubConfirm, githubRecheck } from '../../src/connectors/github/confirm.ts';
import { type State, withdraw } from '../../src/connectors/github/watcher-state.ts';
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
  base: { repo: { id: 11 } },
  head: { repo: { id: 11 } },
  requested_reviewers: [{ id: 7 }],
  author_association: 'MEMBER',
};
const run = {
  id: 50,
  run_attempt: 2,
  run_number: 15,
  workflow_id: 8,
  repository: { id: 11 },
  head_repository: { id: 11 },
  actor: { id: 7 },
  head_branch: 'topic/&status=queued',
  event: 'push',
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
  const placed = { headRepoId: 11, actorId: 7, branch: run.head_branch, event: run.event };
  const failure = { id: 50, attempt: 2, workflowId: 8, ...placed };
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
  const clock = new FakeClock();
  const client = new GitHubClient({ http, clock, repos: watch.repos });
  return {
    client,
    clock,
    sent,
    confirm: (...keys: string[]) => githubConfirm(client, c, watch, keys, position, clock),
  };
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
    assert.ok(!q.signal.aborted);
    assert.equal(q.headers?.['if-none-match'], undefined);
  }
});

test('github.stale: withdrawn, team only, closed, replaced and outside requests no longer count', async () => {
  const withdrawn = [{ repo: 11, id: 31, request: 1, at: new FakeClock().now() }];
  for (const change of [
    { requested_reviewers: [] },
    { requested_reviewers: [{ id: 9 }], requested_teams: [{ id: 7 }] },
    { state: 'closed' },
  ])
    assert.deepEqual(await start({ ...pull, ...change }).confirm(review), { keys: [], withdrawn });
  for (const change of [{ id: 32 }, { number: 5 }, { author_association: 'CONTRIBUTOR' }]) {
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

test('github.options: the failed check of a colleague goes on only where the checks of everybody were signed', async () => {
  const of = async (more: Partial<GitHubWatch>, change: object) => {
    const { client, clock } = start({ ...run, ...change }, successes());
    return githubConfirm(client, c, { ...watch, ...more }, [check], position, clock);
  };
  const colleague = { actor: { id: 9 } };
  assert.deepEqual(await of({}, colleague), { keys: [] });
  assert.deepEqual(await of({ everyonesChecks: true }, colleague), { keys: [check] });
  const fork = { ...colleague, head_repository: { id: 12 } };
  assert.deepEqual(await of({ everyonesChecks: true }, fork), { keys: [] });
});

/** What anybody can cause in a public repository, although it runs on the default branch. */
const STRANGE = [
  ...['issue_comment', 'issues', 'workflow_run', 'pull_request_target', 'pull_request_review'],
  ...['dynamic', 'an_event_of_tomorrow', '', undefined],
];

test('github.event: a run on the default branch that a stranger can cause does not hold, and one of the owner does', async () => {
  const of = async (isEveryones: boolean, change: object) => {
    const signed: GitHubWatch = { ...watch, ...(isEveryones ? { everyonesChecks: true } : {}) };
    const { client, clock } = start({ ...run, head_branch: 'main', ...change }, successes());
    return (await githubConfirm(client, c, signed, [check], position, clock)).keys;
  };
  const stranger = { actor: { id: 9 } };
  for (const event of STRANGE)
    for (const isEveryones of [false, true]) {
      assert.deepEqual(
        await of(isEveryones, { ...stranger, event }),
        [],
        JSON.stringify([event, isEveryones]),
      );
      assert.deepEqual(await of(isEveryones, { event }), [check], event);
    }
  for (const event of ['push', 'schedule', 'merge_group', 'workflow_dispatch', 'repository_dispatch'])
    assert.deepEqual(await of(false, { ...stranger, event }), [check], event);
  // A release runs on its tag, so one of a colleague is told where the checks of everybody were signed.
  const release = { ...stranger, event: 'release', head_branch: 'v1.4.0' };
  assert.deepEqual(await of(false, release), []);
  assert.deepEqual(await of(true, release), [check]);
  // A branch of the repository can only be offered from inside, but its name says nothing about the default branch.
  assert.deepEqual(await of(false, { ...stranger, event: 'pull_request' }), []);
  assert.deepEqual(await of(true, { ...stranger, event: 'pull_request' }), [check]);
});

test('github.event: a green run that a stranger can cause takes back no failure', async () => {
  const on = { ...run, head_branch: 'main' };
  const later = { ...green, head_branch: 'main' };
  for (const event of STRANGE) {
    const theirs = { ...later, actor: { id: 9 }, event };
    assert.deepEqual(await start(on, successes(theirs)).confirm(check), { keys: [check] }, event);
    // One of whoever caused the failure does, such as the next comment of the owner.
    assert.deepEqual(await start(on, successes({ ...later, event })).confirm(check), { keys: [] }, event);
  }
  const unknown = { ...on, actor: null, event: 'push' };
  const nobody = { ...later, actor: null, event: 'issues' };
  assert.deepEqual(await start(unknown, successes(nobody)).confirm(check), { keys: [check] });
  const merged = { ...later, actor: { id: 9 }, event: 'push' };
  assert.deepEqual(await start(on, successes(merged)).confirm(check), { keys: [] });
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
  const { client, clock, confirm, sent } = start();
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
  assert.deepEqual(await githubConfirm(client, c, { ...watch, what: [] }, [check, review], position, clock), {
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
  await assert.rejects(start(404, { ...pull, id: 32 }).confirm(check, review), { code: 'not_found' });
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
  const other = { ...pull, id: 32 };
  await assert.rejects(start(451, other).confirm(check, review), { code: 'provider_error', status: 451 });
  await assert.rejects(start(other, 451).confirm(review, check), { code: 'provider_error', status: 451 });
  // What was withdrawn has to be written down, so there is an answer then. The other one still waits.
  for (const [first, second, ...keys] of [
    [451, { ...pull, state: 'closed' }, check, review],
    [{ ...pull, state: 'closed' }, 451, review, check],
  ] as const) {
    const found = await start(first, second).confirm(...keys);
    assert.deepEqual([found.keys, found.later, found.withdrawn?.length], [[], [check], 1]);
  }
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
  const { client, clock, sent } = start(pull);
  const credentials: Credentials = {
    ...c,
    entry(name) {
      if (sent.length > 0) throw new XinuError('not_found', 'there is no such account');
      return c.entry(name);
    },
  };
  await assert.rejects(githubConfirm(client, credentials, watch, [review, check], position, clock), {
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
  const clock = new FakeClock();
  await assert.rejects(githubConfirm(client, credentials, watch, [review, check], position, clock), {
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
  const { client, clock } = start(run, successes());
  assert.deepEqual(await githubConfirm(client, c, watch, [review, check], null, clock), {
    keys: [check],
    later: [review],
  });
  await assert.rejects(githubConfirm(client, c, watch, [review], null, clock), { code: 'tool_failed' });
});

test('github.stale: a mark that lost its firing: only GitHub can end the request, and nothing revives it', async () => {
  const page = { items: [{ id: 31, number: 4, insider: true }], etag: null, more: false };
  const requests = { ownerId: 7, page };
  const { firings, state: armed } = githubLook(watch, null, { [repo]: { reviews: requests } }, 300);
  assert.deepEqual(firings, []);
  const second = review.replace(/:1:100$/, ':2:200');
  assert.notEqual(second, review);
  for (const key of [review, second]) {
    const ask = (keys: string[], ...answers: unknown[]) =>
      githubConfirm(start(...answers).client, c, watch, keys, armed, new FakeClock());
    assert.deepEqual(await ask([key, check], pull, run, successes()), { keys: [check], later: [key] });
    await assert.rejects(ask([key], pull), { code: 'tool_failed' });
    for (const change of [{ requested_reviewers: [] }, { state: 'closed' }]) {
      const gone = { ...pull, ...change };
      assert.deepEqual((await ask([key, check], gone, run, successes())).keys, [check]);
      const { later, ...found } = await ask([key], gone);
      assert.deepEqual([found.keys, later, found.withdrawn?.length], [[], undefined, 1]);
    }
    assert.deepEqual(githubRecheck(armed, watch.account, [key, check]), { keys: [check], unknown: true });
  }
  // A withdrawal that a look has seen needs no question.
  const none = { ownerId: 7, page: { items: [], etag: null, more: false, notRequested: [31] } };
  const { state: withdrawn } = githubLook(watch, armed, { [repo]: { reviews: none } }, 400);
  const { client, clock, sent } = start();
  assert.deepEqual(await githubConfirm(client, c, watch, [review, second], withdrawn, clock), { keys: [] });
  assert.equal(sent.length, 0);
  assert.deepEqual(githubRecheck(withdrawn, watch.account, [review, second]), { keys: [] });
});

/** Every run still fails, and a read of this run takes so long. The answer comes even to one that was ended. */
function slowly(takes: (run: number) => number) {
  const clock = new FakeClock();
  const sent: Ask[] = [];
  let last = 0;
  const http = {
    ask(q: Ask): Promise<Got> {
      sent.push(q);
      const id = Number(/\/runs\/(\d+)$/.exec(q.url.pathname)?.[1]);
      last = id || last;
      const body = Buffer.from(JSON.stringify(id ? { ...run, id } : successes()));
      return new Promise((resolve) => {
        clock.setTimer(takes(last), () => resolve({ status: 200, headers: {}, body }));
      });
    },
  };
  return { clock, sent, client: new GitHubClient({ http, clock, repos: watch.repos }) };
}

test('github.fair: the reads of a confirmation are limited, and a busy repository leaves the others their share', async () => {
  const two = 'example/other';
  const repos = { ...watch.repos, [two]: { id: 12, defaultBranch: 'main' } };
  const sent: string[] = [];
  const http = {
    ask({ url }: Ask): Promise<Got> {
      sent.push(url.pathname);
      const id = Number(/\/runs\/(\d+)$/.exec(url.pathname)?.[1]);
      const own = { id: url.pathname.includes(two) ? 12 : 11 };
      const body = id ? { ...run, id, repository: own, head_repository: own } : successes();
      return Promise.resolve({ status: 200, headers: {}, body: Buffer.from(JSON.stringify(body)) });
    },
  };
  const clock = new FakeClock();
  const client = new GitHubClient({ http, clock, repos });
  const busy = checks(30);
  const quiet = checks(2).map((key) => key.replace(':11:', ':12:'));
  const turn: GitHubTurn = {};
  const confirm = (keys: string[]) =>
    githubConfirm(client, c, { ...watch, repos }, keys, position, clock, turn);
  const first = await confirm([...busy, ...quiet]);
  assert.equal(sent.length, 40);
  assert.deepEqual(first, { keys: [...busy.slice(0, 18), ...quiet], later: busy.slice(18) });
  assert.equal(turn.next, busy[18]);
  assert.deepEqual(await confirm(busy.slice(18)), { keys: busy.slice(18) });
});

test('github.withdrawn: what GitHub said at the confirmation is in the position, so the next request counts', async () => {
  const { client, clock } = start({ ...pull, requested_reviewers: [] });
  await clock.advance(1000);
  const { withdrawn = [] } = await githubConfirm(client, c, watch, [review], position, clock);
  const known = withdraw(position, watch.account, withdrawn);
  const again = { items: [{ id: 31, number: 4, insider: true }], etag: null, more: false };
  const look = (from: Json) =>
    githubLook(watch, from, { [repo]: { reviews: { ownerId: 7, page: again } } }, clock.now() + 1000);
  assert.deepEqual(look(position).firings, [], 'without it the two requests look like one');
  const [firing, ...others] = look(known).firings;
  // The list was read long before, so the key carries the time of the withdrawal.
  assert.ok(firing?.key.endsWith(`:review:31:4:2:${clock.now()}`), firing?.key);
  assert.deepEqual(others, []);
  // A look that saw the request after the question knows better, and another account has another position.
  const later = look(known).state;
  assert.deepEqual(withdraw(later, watch.account, withdrawn), later);
  assert.deepEqual(withdraw(position, 'other', withdrawn), position);
  assert.equal(withdraw(null, watch.account, withdrawn), null);
});
const checks = (count: number) =>
  Array.from({ length: count }, (_, i) => check.replace(':50:', `:${50 + i}:`));

test('github.slow: what was confirmed in time goes on, and only the rest is asked again', async () => {
  const { client, clock, sent } = slowly(() => 900);
  const keys = checks(20);
  const first = githubConfirm(client, c, watch, keys, position, clock);
  await clock.advance(20_000);
  assert.deepEqual(await first, { keys: keys.slice(0, 11), later: keys.slice(11) });
  assert.equal(sent.length, 23);
  assert.deepEqual(
    sent.map((q) => q.signal.aborted),
    sent.map((_, i) => i === 22),
  );
  // The read that was cut off answers after the end, and begins no other.
  await clock.advance(30_000);
  assert.equal(sent.length, 23);
  const next = githubConfirm(client, c, watch, keys.slice(11), position, clock);
  await clock.advance(20_000);
  assert.deepEqual(await next, { keys: keys.slice(11) });
  assert.equal(clock.waiting, 0);
});

test('github.slow: a read that hangs costs its own share of the time, not that of the others', async () => {
  const { client, clock } = slowly((id) => (id === 50 ? 60_000 : 500));
  const keys = checks(4);
  const found = githubConfirm(client, c, watch, keys, position, clock);
  await clock.advance(9000);
  assert.deepEqual(await found, { keys: keys.slice(1), later: keys.slice(0, 1) });
});

test('github.slow: the next pass begins with the first that was not reached', async () => {
  const { client, clock } = slowly((id) => (id < 54 ? 60_000 : 500));
  const keys = checks(8);
  const turn: GitHubTurn = {};
  const refused = assert.rejects(githubConfirm(client, c, watch, keys, position, clock, turn), {
    code: 'timeout',
  });
  await clock.advance(20_000);
  await refused;
  assert.equal(turn.next, keys[4]);
  const found = githubConfirm(client, c, watch, keys, position, clock, turn);
  await clock.advance(20_000);
  assert.deepEqual(await found, { keys: keys.slice(4), later: keys.slice(0, 4) });
});

test('github.slow: one that takes longer than its share is confirmed once it comes last', async () => {
  const { client, clock } = slowly((id) => (id === 50 ? 4000 : 500));
  const keys = checks(2);
  const turn: GitHubTurn = {};
  const first = githubConfirm(client, c, watch, keys, position, clock, turn);
  await clock.advance(20_000);
  assert.deepEqual(await first, { keys: keys.slice(1), later: keys.slice(0, 1) });
  assert.equal(turn.next, keys[1]);
  const both = githubConfirm(client, c, watch, keys, position, clock, turn);
  await clock.advance(20_000);
  assert.deepEqual(await both, { keys });
  assert.deepEqual(turn, {});
});

test('github.slow: with nothing confirmed in time the answer is unknown, never gone', async () => {
  const { client, clock, sent } = slowly(() => 25_000);
  const unwatched = check.replace(':11:', ':12:');
  const refused = assert.rejects(
    githubConfirm(client, c, watch, [unwatched, ...checks(2)], position, clock),
    { code: 'timeout' },
  );
  await clock.advance(20_000);
  await refused;
  assert.equal(sent.length, 2);
});

test('github.slow: a stop from outside wins over the time limit and gives no partial answer', async () => {
  const stop = new AbortController();
  const { client, clock, sent } = slowly((id) => (id === 50 ? 100 : 60_000));
  const credentials = { ...c, signal: stop.signal };
  const refused = assert.rejects(githubConfirm(client, credentials, watch, checks(2), position, clock), {
    name: 'AbortError',
  });
  await clock.advance(10_000);
  assert.equal(sent.length, 3);
  stop.abort();
  assert.ok(sent[2]?.signal.aborted);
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
