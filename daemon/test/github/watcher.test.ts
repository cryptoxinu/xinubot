import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json } from '@xinu/proto';
import type { GitHubPage, GitHubReview, GitHubRun } from '../../src/connectors/github/client.ts';
import {
  type GitHubPages,
  type GitHubWatch,
  githubLook,
  githubReviewStatus,
} from '../../src/connectors/github/watcher.ts';

const repo = 'example/project';
const metadata = { id: 11, defaultBranch: 'main' };
const watch: GitHubWatch = {
  account: 'connection',
  space: 'work',
  owner: { id: 7 },
  repos: { [repo]: metadata },
  what: ['check_failed', 'review_asked'],
};
const day = 86_400_000;
const start = 1_800_000_000_000;
const run = (id: number, attempt = 1): GitHubRun => ({
  id,
  attempt,
  workflowId: 80,
  headRepoId: 11,
  actorId: 7,
  branch: 'feature',
});
const pull = (id: number, insider = true): GitHubReview => ({ id, number: id + 10, insider });
const page = <T = never>(...items: T[]): GitHubPage<T> => ({ items, more: false, etag: null });
const reviews = (...items: GitHubReview[]) => ({ ownerId: 7, page: page(...items) });
const negatives = (ids: number[], more = false) => ({
  ownerId: 7,
  page: { ...page<GitHubReview>(), more, notRequested: ids },
});
const empty: GitHubPages = { failure: page(), timed_out: page(), reviews: reviews() };
const restart = (state: Json): Json => JSON.parse(JSON.stringify(state)) as Json;
const look = (state: Json, pages: GitHubPages, now = start + 100) =>
  githubLook(watch, state, { [repo]: pages }, now);
const baseline = () => look(null, empty, start).state;

test('github.quiet: the first answer of each list only remembers, and a 304 changes nothing', () => {
  const first = look(null, { failure: page(run(1)), reviews: reviews(pull(2)) });
  assert.deepEqual(first.firings, []);
  const unchanged = { items: null, etag: 'unchanged', more: false };
  let state = first.state;
  for (let i = 1; i <= 288; i++) {
    const next = look(
      restart(state),
      {
        failure: unchanged,
        reviews: { ownerId: 7, page: unchanged },
      },
      start + i * 300_000,
    );
    assert.deepEqual(next.firings, []);
    assert.deepEqual(next.state, first.state);
    state = next.state;
  }
  const later = look(
    state,
    {
      failure: page(run(1)),
      timed_out: page(run(3)),
      reviews: reviews(pull(2)),
    },
    start + day + 1,
  );
  assert.deepEqual(later.firings, []);
});

test('github.once: retrying before commit, duplicate rows, restart, and a second failed attempt', () => {
  const before = baseline();
  const answer = { failure: page(run(1), run(1)) };
  const first = look(before, answer);
  assert.equal(first.firings.length, 1);
  assert.deepEqual(look(restart(before), answer).firings, first.firings);
  assert.deepEqual(look(restart(first.state), answer).firings, []);
  const again = look(first.state, { timed_out: page(run(1, 2)) });
  assert.equal(again.firings.length, 1);
  assert.notEqual(again.firings[0]?.key, first.firings[0]?.key);
  assert.deepEqual(again.firings[0]?.event, {
    what: 'check_failed',
    repo,
    id: 1,
    attempt: 2,
    status: 'timed_out',
  });
  assert.deepEqual(look(again.state, answer).firings, []);
});

test('github.quiet: a month of unchanged pages still has a baseline when the next request comes', () => {
  const first = look(null, { reviews: reviews(pull(1)) }, start);
  const unchanged = { ownerId: 7, page: { items: null, more: false, etag: null } };
  const quiet = look(first.state, { reviews: unchanged }, start + 20 * day);
  const next = look(restart(quiet.state), { reviews: reviews(pull(1), pull(2)) }, start + 31 * day);
  assert.deepEqual(
    next.firings.map((f) => f.event?.['id']),
    [2],
  );
});

test('github.review: only a removal and a new direct request count again', () => {
  const first = look(baseline(), { reviews: reviews(pull(1), pull(1)) });
  assert.equal(first.firings.length, 1);
  const changed = look(first.state, { reviews: reviews(pull(1)) });
  assert.deepEqual(changed.firings, []);
  const missing = look(changed.state, { reviews: reviews() });
  const back = look(restart(missing.state), { reviews: reviews(pull(1)) });
  assert.deepEqual(back.firings, []);
  const withdrawn = look(back.state, { reviews: negatives([1], true) });
  assert.deepEqual(withdrawn.firings, []);
  const again = look(restart(withdrawn.state), { reviews: reviews(pull(1)) });
  assert.equal(again.firings.length, 1);
  assert.notEqual(again.firings[0]?.key, first.firings[0]?.key);
  assert.deepEqual(again.firings[0]?.event, { what: 'review_asked', repo, id: 1, number: 11, request: 2 });
});

test('github.outside: a fork starts nothing and outside reviews give only a repository notice', () => {
  const pages = {
    failure: page({ ...run(1), headRepoId: 90 }, { ...run(2), headRepoId: null }),
    reviews: reviews(pull(3, false), pull(3), pull(4, false)),
  };
  const first = look(baseline(), pages);
  assert.deepEqual(first.firings, []);
  assert.deepEqual(first.outside, [repo]);
  assert.deepEqual(look(restart(first.state), pages).outside, []);
  assert.deepEqual(look(null, pages).outside, []);
});

test('github.scope: only selected repositories, the signed reviewer and the requested kinds count', () => {
  const answer = {
    [repo]: { failure: page({ ...run(1), actorId: 5 }), reviews: { ownerId: 6, page: page(pull(3)) } },
    'example/other': { failure: page(run(5)), reviews: reviews(pull(6)) },
  };
  const none = githubLook(watch, baseline(), answer, start + 1);
  assert.deepEqual(none.firings, []);
  const onlyReviews = { ...watch, what: ['review_asked'] as const };
  const both = { [repo]: { failure: page(run(1)), reviews: reviews(pull(2)) } };
  const one = githubLook(onlyReviews, none.state, both, start + 2);
  assert.deepEqual(
    one.firings.map((f) => f.event?.['what']),
    ['review_asked'],
  );
  const other = { ...watch, owner: { id: 6 } };
  assert.deepEqual(githubLook(other, baseline(), answer, start + 1).firings, []);
  const replaced = { ...watch, repos: { [repo]: { ...metadata, id: 45 } } };
  assert.deepEqual(githubLook(replaced, baseline(), both, start + 1).firings, []);
});

test('github.stranger: default branch or owner only, with no outside words saved or sent', () => {
  const words = { title: 'foreign words', branch: 'foreign words', body: 'foreign words' };
  const found = look(baseline(), {
    failure: {
      ...page<GitHubRun>({ ...run(1), ...words }, { ...run(2), actorId: null, branch: 'main' }),
      etag: 'foreign words',
    },
    reviews: reviews({ ...pull(3), ...words }),
  });
  assert.equal(found.firings.length, 3);
  for (const f of found.firings) {
    assert.deepEqual(f.labels, {
      spaces: ['work'],
      private: true,
      untrusted: true,
      privateSources: ['connection'],
    });
    assert.equal(f.event?.['repo'], repo);
  }
  assert.doesNotMatch(JSON.stringify(found), /foreign words|main/);
});

test('github.gap: an incomplete list reports a gap and cannot withdraw an unseen request', () => {
  const first = look(null, { reviews: reviews(pull(1)) });
  const partial = look(first.state, { reviews: { ownerId: 7, page: { ...page(pull(2)), more: true } } });
  assert.deepEqual(partial.gaps, [repo]);
  assert.equal(partial.firings.length, 1);
  const full = look(restart(partial.state), { reviews: reviews(pull(1), pull(2)) });
  assert.deepEqual(full.firings, []);
  assert.deepEqual(full.gaps, []);
  const failures = look(full.state, { failure: { ...page(run(4)), more: true } });
  assert.deepEqual(failures.gaps, [repo]);
  assert.deepEqual(failures.firings, []);
});

test('github.quiet: an incomplete baseline learns first sightings until each list is whole', () => {
  const first = look(
    null,
    {
      failure: { ...page(run(1)), more: true },
      reviews: negatives([2], true),
    },
    start,
  );
  const partial = look(restart(first.state), {
    failure: { ...page(run(1, 2), run(3)), more: true },
    reviews: { ownerId: 7, page: { ...page(pull(2), pull(4), pull(5, false)), more: true } },
  });
  assert.deepEqual(partial.gaps, [repo]);
  assert.deepEqual(
    partial.firings.map((f) => f.event?.['id']),
    [1, 2],
  );
  assert.deepEqual(partial.outside, []);
  const whole = look(restart(partial.state), {
    failure: page(run(3), run(6)),
    reviews: reviews(pull(4), pull(7)),
  });
  assert.deepEqual(whole.firings, []);
  assert.deepEqual(whole.gaps, []);
  const next = look(whole.state, { failure: page(run(8)), reviews: reviews(pull(9)) });
  assert.deepEqual(
    next.firings.map((f) => f.event?.['id']),
    [8, 9],
  );
});

test('github.once: a late status baseline counts a known new attempt, never an in-poll baseline', () => {
  const first = look(null, { failure: page(run(8)) }, start);
  const next = look(restart(first.state), { timed_out: page(run(8, 2), run(9, 2)) });
  assert.deepEqual(
    next.firings.map((f) => f.event),
    [{ what: 'check_failed', repo, id: 8, attempt: 2, status: 'timed_out' }],
  );
  assert.deepEqual(look(restart(next.state), { failure: page(run(8, 2)) }).firings, []);
  assert.deepEqual(look(null, { failure: page(run(1)), timed_out: page(run(1, 2)) }).firings, []);
});

test('github.review: only explicit negatives for this reviewer affect that id, even on partial pages', () => {
  const first = look(null, { reviews: reviews(pull(1), pull(2)) });
  const wrong = look(first.state, { reviews: { ...negatives([2]), ownerId: 8 } });
  const missing = look(wrong.state, { reviews: negatives([1, 1], true) });
  const again = look(restart(missing.state), { reviews: reviews(pull(1), pull(2)) });
  assert.deepEqual(
    again.firings.map((f) => f.event),
    [{ what: 'review_asked', repo, id: 1, number: 11, request: 2 }],
  );
});

test('github.review: the committed generation distinguishes stale requests from uncommitted batches', () => {
  const status = (state: Json, n = 1, previous = start) =>
    githubReviewStatus(restart(state), watch.account, 7, metadata.id, 1, n, previous);
  const first = look(baseline(), { reviews: reviews(pull(1)) }, start + 1);
  assert.equal(status(baseline()), 'unknown');
  assert.equal(status(first.state), 'current');
  const same = look(first.state, { reviews: reviews(pull(1)) }, start + 2);
  assert.equal(status(same.state), 'current');
  const removed = look(same.state, { reviews: negatives([1]) }, start + 3);
  assert.equal(status(removed.state), 'stale');
  assert.equal(status(removed.state, 2, start + 3), 'unknown');
  const again = look(removed.state, { reviews: reviews(pull(1)) }, start + 4);
  assert.equal(status(again.state), 'stale');
  assert.equal(status(again.state, 2, start + 3), 'current');
});

test('github.bounded: large answers fit exactly and keep old ids and new attempts after restart', () => {
  const names = Array.from({ length: 20 }, (_, i) => `example/project-${i}`);
  const repos = Object.fromEntries(names.map((name, i) => [name, { ...metadata, id: 11 + i }] as const));
  const pages = Object.fromEntries(
    names.map((name, i) => {
      const rows = Array.from({ length: 100 }, (_, j) => 8_000_000_000_000_000 + j);
      return [
        name,
        {
          failure: page(...rows.map((id) => ({ ...run(id), headRepoId: 11 + i }))),
          reviews: reviews(...rows.map((id) => pull(id))),
        },
      ] as const;
    }),
  );
  const first = githubLook({ ...watch, repos }, null, pages, start + 1);
  assert.deepEqual(first.gaps, []);
  const next = githubLook(
    { ...watch, repos },
    restart(first.state),
    {
      [names[0]!]: { failure: page(run(8_000_000_000_000_000, 2)), reviews: reviews(pull(1)) },
    },
    start + 2,
  );
  assert.deepEqual(
    next.firings.map((f) => f.event?.['id']),
    [8_000_000_000_000_000, 1],
  );
  let state = first.state;
  for (let i = 2; i <= 4; i++) {
    assert.ok(Buffer.byteLength(JSON.stringify(state)) <= 64 * 1024);
    const again = githubLook({ ...watch, repos }, restart(state), pages, start + i);
    assert.deepEqual(again.firings, []);
    state = again.state;
  }
  const old = githubLook({ ...watch, repos }, state, {}, start + 31 * day);
  assert.doesNotMatch(JSON.stringify(old.state), /8000000000000/);
  assert.deepEqual(githubLook({ ...watch, repos }, old.state, pages, start + 31 * day).firings, []);
});

test('github.bounded: overflow reports a gap and cannot replay forgotten marks', () => {
  const reserved = 62 * 1024;
  const ids = Array.from({ length: 100 }, (_, i) => 8_000_000_000_000_000 - i * 70_000_000_000_002);
  const pages = {
    [repo]: {
      failure: page(...ids.map((id, i) => run(id, i + 1))),
      timed_out: page(...ids.map((id, i) => run(id + 1, i + 101))),
      reviews: reviews(...ids.map((id) => pull(id))),
    },
  };
  let state = baseline();
  for (let i = 1; i <= 3; i++) {
    const found = githubLook(watch, restart(state), pages, start + i, reserved);
    assert.deepEqual(found.gaps, [repo]);
    assert.ok(Buffer.byteLength(JSON.stringify(found.state)) + reserved <= 64 * 1024);
    if (i === 1) assert.equal(found.firings.length, 300);
    else assert.deepEqual(found.firings, []);
    state = found.state;
  }

  // A higher attempt of an evicted run and an older previously unrequested
  // PR can both be new. Neither can be inferred from ID ordering.
  const retry = { failure: page(run(8_000_000_000_000_000, 2)), reviews: reviews(pull(2)) };
  const next = look(restart(state), retry, start + 4);
  assert.deepEqual(
    next.firings.map((f) => f.event?.['id']),
    [8_000_000_000_000_000, 2],
  );
  assert.deepEqual(look(restart(next.state), retry, start + 5).firings, []);
  const quiet = look(state, empty, start + 20 * day);
  assert.deepEqual(quiet.gaps, [repo]);
  assert.deepEqual(look(quiet.state, empty, start + 31 * day).gaps, []);
});
