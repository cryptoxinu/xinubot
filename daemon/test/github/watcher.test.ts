import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json } from '@xinu/proto';
import type { GitHubPage, GitHubReview, GitHubRun } from '../../src/connectors/github/client.ts';
import {
  type GitHubPages,
  type GitHubWatch,
  githubCarry,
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
  event: 'push',
});
const pull = (id: number, insider = true): GitHubReview => ({ id, number: id + 10, insider });
const born = <T extends object>(item: T, at: number) => ({ ...item, createdAt: new Date(at).toISOString() });
const page = <T = never>(...items: T[]): GitHubPage<T> => ({ items, more: false, etag: null });
const reviews = (...items: GitHubReview[]) => ({ ownerId: 7, page: page(...items) });
const negatives = (ids: number[], more = false) => ({
  ownerId: 7,
  page: { ...page<GitHubReview>(), more, notRequested: ids },
});
const part = <T>(...items: T[]): GitHubPage<T> => ({ ...page(...items), more: true });
const partReviews = (...items: GitHubReview[]) => ({ ownerId: 7, page: part(...items) });
const idsOf = (firings: readonly { event?: Json }[]) =>
  firings.map((f) => (f.event as { id: number } | undefined)?.id);
const empty: GitHubPages = { failure: page(), timed_out: page(), reviews: reviews() };
const restart = (state: Json): Json => JSON.parse(JSON.stringify(state)) as Json;
const look = (state: Json, pages: GitHubPages, now = start + 100) =>
  githubLook(watch, state, { [repo]: pages }, now);
/** Without the time since when a list was not read. */
const known = (state: Json): Json =>
  JSON.parse(JSON.stringify(state, (key, value: Json) => (key === 'behind' ? undefined : value))) as Json;
const baseline = () => look(null, empty, start).state;
const status = (state: Json, n = 1, previous = start) =>
  githubReviewStatus(restart(state), watch.account, 7, metadata.id, 1, n, previous);
/** Pull 1 was asked for, taken back, and is asked for again. */
const askedTwice = () => {
  const first = look(baseline(), { reviews: reviews(pull(1)) }, start + 1);
  const removed = look(first.state, { reviews: negatives([1]) }, start + 2);
  return look(removed.state, { reviews: reviews(pull(1)) }, start + 3).state;
};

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
    assert.deepEqual(known(next.state), known(first.state));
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

test('github.options: with everyones checks a colleague on a branch counts, and a fork still does not', () => {
  const failure = page<GitHubRun>(
    { ...run(1), actorId: 9 },
    { ...run(2), actorId: null },
    { ...run(3), actorId: 9, headRepoId: 12 },
  );
  const firingsOf = (of: GitHubWatch) =>
    idsOf(githubLook(of, baseline(), { [repo]: { failure } }, start + 100).firings);
  assert.deepEqual(firingsOf(watch), []);
  assert.deepEqual(firingsOf({ ...watch, everyonesChecks: true }), [1, 2]);
});

test('github.event: on the default branch only what somebody inside has caused counts, and an unknown event is outside', () => {
  const events = [
    ...['push', 'schedule', 'merge_group', 'workflow_dispatch', 'release', 'repository_dispatch'],
    'pull_request',
    ...[
      'pull_request_target',
      'issue_comment',
      'issues',
      'workflow_run',
      'pull_request_review',
      'dynamic',
      '',
    ],
  ];
  const by = (actorId: number | null, branch: string) => (event: string, i: number) => ({
    ...{ ...run(i + 1), actorId, branch, event },
  });
  const firingsOf = (runs: GitHubRun[], more: Partial<GitHubWatch> = {}) => {
    const answer = { [repo]: { failure: page(...runs) } };
    return idsOf(githubLook({ ...watch, ...more }, baseline(), answer, start + 100).firings);
  };
  assert.deepEqual(firingsOf(events.map(by(9, 'main'))), [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(firingsOf(events.map(by(null, 'main'))), [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(firingsOf(events.map(by(9, 'feature'))), []);
  // Those of everybody inside are not those of everybody.
  const inside = [1, 2, 3, 4, 5, 6, 7];
  assert.deepEqual(firingsOf(events.map(by(9, 'main')), { everyonesChecks: true }), inside);
  assert.deepEqual(firingsOf(events.map(by(9, 'feature')), { everyonesChecks: true }), inside);
  assert.equal(firingsOf(events.map(by(7, 'feature'))).length, events.length);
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

test('github.gap: a list that is never whole still reports what was created after its first look', () => {
  const first = look(null, { failure: part(run(1)), reviews: negatives([2], true) }, start);
  assert.deepEqual(first.firings, []);
  let state = first.state;
  for (let i = 1; i <= 3; i++) {
    const at = start + i * 300_000;
    const pages = {
      failure: part(born(run(900 + i), at - 60_000), run(1)),
      reviews: partReviews(born(pull(500 + i), at - 60_000)),
    };
    const next = look(restart(state), pages, at);
    assert.deepEqual(idsOf(next.firings), [900 + i, 500 + i]);
    assert.deepEqual(next.gaps, [repo]);
    assert.deepEqual(look(restart(state), pages, at).firings, next.firings);
    assert.deepEqual(look(restart(next.state), pages, at + 1).firings, []);
    state = next.state;
  }
  // What was recorded without a request, or at a lower attempt, needs no age.
  const later = { failure: part(run(1, 2)), reviews: partReviews(pull(2)) };
  const known = look(restart(state), later, start + day);
  assert.deepEqual(idsOf(known.firings), [1, 2]);
});

test('github.gap: an item whose age settles nothing is remembered, and the gap outlives the partial list', () => {
  const first = look(null, { failure: part<GitHubRun>(), reviews: partReviews() }, start);
  const old = start - day;
  const pages = {
    failure: page(born(run(3), old), run(4), born(run(5), start + 60_000)),
    reviews: reviews(born(pull(6), old), pull(7, false), born(pull(8), start + 60_000)),
  };
  const whole = look(restart(first.state), pages, start + 300_000);
  assert.deepEqual(idsOf(whole.firings), [5, 8]);
  assert.deepEqual(whole.outside, []);
  assert.deepEqual(whole.gaps, [repo]);
  const next = look(
    restart(whole.state),
    {
      failure: page(born(run(3, 2), old), born(run(9), old)),
      reviews: reviews(born(pull(6), old), born(pull(10), old)),
    },
    start + 600_000,
  );
  // Once the list has been whole, an unseen item is new whatever its age.
  assert.deepEqual(idsOf(next.firings), [3, 9, 10]);
  assert.deepEqual(next.gaps, [repo]);
  assert.deepEqual(look(restart(next.state), empty, start + 31 * day).gaps, []);
});

test('github.gap: a checkpoint that kept only the names of its partial lists starts from its last look', () => {
  const saved = {
    account: 'connection',
    owner: 7,
    places: {
      11: {
        failure: start,
        reviews: start,
        incomplete: ['failure', 'reviews'],
        runs: [[1, start, null, [1]]],
        asks: [[0, start, null, [2]]],
        lost: {},
      },
    },
  };
  const next = look(
    saved,
    {
      failure: part(run(1, 2), born(run(3), start - 1000), born(run(4), start + 1000)),
      reviews: partReviews(pull(2), born(pull(5), start - 1000), born(pull(6), start + 1000)),
    },
    start + 300_000,
  );
  assert.deepEqual(idsOf(next.firings), [1, 4, 2, 6]);
  assert.deepEqual(next.gaps, [repo]);
  assert.deepEqual(look(restart(next.state), empty, start + 600_000).gaps, [repo]);
});

test('github.once: a mark that expired out of sight cannot make old work new again', () => {
  const old = start - day;
  const before = {
    failure: page(born(run(1), old)),
    reviews: reviews(born(pull(2), old)),
  };
  let state = look(null, before, start).state;
  for (const days of [10, 20, 31]) {
    const quiet = look(
      restart(state),
      { failure: part<GitHubRun>(), reviews: negatives([3], true) },
      start + days * day,
    );
    assert.deepEqual(quiet.firings, []);
    state = quiet.state;
  }
  const now = start + 32 * day;
  const pages = {
    failure: part(born(run(1), old), born(run(4), now - 1000)),
    reviews: partReviews(born(pull(2), old), pull(3), born(pull(5), now - 1000)),
  };
  const back = look(restart(state), pages, now);
  assert.deepEqual(idsOf(back.firings), [4, 3, 5]);
  assert.deepEqual(back.gaps, [repo]);
  assert.deepEqual(look(restart(back.state), pages, now + 1).firings, []);
  // Its place in the list is known again, so an explicit new request counts.
  const removed = look(restart(back.state), { reviews: negatives([2], true) }, now + 2);
  assert.deepEqual(idsOf(look(removed.state, { reviews: partReviews(pull(2)) }, now + 3).firings), [2]);
});

test('github.review: a forgotten mark without a request leaves nothing behind to hide the next one', () => {
  let state = baseline();
  for (let i = 1; i <= 10; i++)
    state = look(state, { reviews: negatives([i * 7_000_000_000_001]) }, start + i).state;
  const asked = look(state, { reviews: reviews(pull(9_000_000_000_001)) }, start + 11).state;
  const withdrawn = look(asked, { reviews: negatives([9_000_000_000_001]) }, start + 12);
  const size = Buffer.byteLength(JSON.stringify(withdrawn.state));
  const small = githubLook(watch, restart(withdrawn.state), {}, start + 13, 64 * 1024 - size + 400);
  assert.ok(Buffer.byteLength(JSON.stringify(small.state)) <= size - 400);
  assert.deepEqual(small.gaps, []);
  const ids = [...Array.from({ length: 10 }, (_, i) => (i + 1) * 7_000_000_000_001), 9_000_000_000_001];
  const next = look(restart(small.state), { reviews: reviews(...ids.map((id) => pull(id))) }, start + 14);
  assert.deepEqual(
    idsOf(next.firings),
    ids.toSorted((a, b) => a - b),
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

test('github.review: a mark made anew leaves a standing request unbound at any count, until it is withdrawn', () => {
  assert.equal(status(askedTwice(), 2, start + 2), 'current');
  const armed = look(null, { reviews: reviews(pull(1)) }, start + 4);
  assert.deepEqual(armed.firings, []);
  const same = look(armed.state, { reviews: reviews(pull(1)) }, start + 5);
  for (const state of [armed.state, same.state]) {
    assert.equal(status(state, 1, start), 'unbound');
    assert.equal(status(state, 2, start + 2), 'unbound');
    assert.equal(status(state, 3, start + 3), 'unbound');
  }
  const removed = look(same.state, { reviews: negatives([1]) }, start + 6);
  assert.equal(status(removed.state, 1, start), 'stale');
  assert.equal(status(removed.state, 2, start + 2), 'stale');
  // The next request has the same count as the old one, and is not the old one.
  const again = look(removed.state, { reviews: reviews(pull(1)) }, start + 7);
  assert.equal(again.firings.length, 1);
  assert.equal(status(again.state, 2, start + 2), 'stale');
  assert.equal(status(again.state, 2, start + 6), 'current');
});

test('github.review: a repeated request that was evicted and seen again is unbound, never stale', () => {
  const others = Array.from({ length: 200 }, (_, i) => run(1_000_000 + i * 7_000_000_000_001));
  const full = { [repo]: { failure: page(...others) } };
  const evicted = githubLook(watch, restart(askedTwice()), full, start + 4, 62 * 1024);
  assert.deepEqual(evicted.gaps, [repo]);
  assert.equal(status(evicted.state, 2, start + 2), 'unknown');
  const seen = look(restart(evicted.state), { reviews: reviews(pull(1)) }, start + 5);
  assert.deepEqual(seen.firings, []);
  assert.equal(status(seen.state, 2, start + 2), 'unbound');
});

/** As after a new arming while firings of these pulls wait or run. */
const armed = (state: Json, ...pulls: number[]) =>
  restart(githubCarry(restart(state), watch, new Map([[metadata.id, new Set(pulls)]])));

test('github.review: a new arming keeps the request of an open firing, and nothing else', () => {
  const old = askedTwice();
  assert.equal(armed(old), null);
  assert.equal(armed(old, 9), null);
  const open = new Map([[metadata.id, new Set([1])]]);
  assert.equal(githubCarry(old, { ...watch, account: 'other' }, open), null);
  assert.equal(githubCarry(old, { ...watch, owner: { id: 8 } }, open), null);
  assert.equal(githubCarry(old, { ...watch, repos: {} }, open), null);
  const more = look(old, { failure: page(run(5)), reviews: reviews(pull(1), pull(2)) }, start + 4).state;
  const kept = armed(more, 1);
  assert.doesNotMatch(JSON.stringify(kept), /failure|reviews/);
  // Before its first look it says what was last seen.
  assert.equal(status(kept, 2, start + 2), 'current');
  assert.equal(status(kept, 1, start), 'stale');
  const first = look(kept, { failure: page(run(6)), reviews: reviews(pull(1), pull(3)) }, start + 5);
  assert.deepEqual(first.firings, []);
  assert.equal(status(first.state, 2, start + 2), 'current');
  const removed = look(first.state, { reviews: negatives([1]) }, start + 6);
  assert.equal(status(removed.state, 2, start + 2), 'stale');
});

test('github.review: a withdrawal seen before a new arming still counts after it, and the next request fires', () => {
  const removed = look(askedTwice(), { reviews: negatives([1]) }, start + 4);
  const kept = armed(removed.state, 1);
  assert.equal(status(kept, 2, start + 2), 'stale');
  assert.equal(status(kept, 3, start + 4), 'unknown');
  const answer = { reviews: reviews(pull(1), pull(2)) };
  const again = look(kept, answer, start + 5);
  assert.deepEqual(
    again.firings.map((f) => f.event),
    [{ what: 'review_asked', repo, id: 1, number: 11, request: 3 }],
  );
  assert.deepEqual(look(restart(kept), answer, start + 6).firings, again.firings);
  assert.equal(status(again.state, 2, start + 2), 'stale');
  assert.equal(status(again.state, 3, start + 4), 'current');
});

test('github.review: the mark of an open firing outlives an eviction and its month', () => {
  const others = Array.from({ length: 200 }, (_, i) => run(1_000_000 + i * 7_000_000_000_001));
  const open = new Map([[metadata.id, new Set([1])]]);
  const full = { [repo]: { failure: page(...others) } };
  // Pull 1 shares its group with another one, which goes.
  const both = { reviews: reviews(pull(1), pull(2)) };
  const taken = look(look(baseline(), both, start + 1).state, { reviews: negatives([1, 2]) }, start + 2);
  const two = look(taken.state, both, start + 3);
  const crowded = githubLook({ ...watch, open }, restart(two.state), full, start + 4, 62 * 1024);
  assert.deepEqual(crowded.gaps, [repo]);
  assert.ok(Buffer.byteLength(JSON.stringify(crowded.state)) <= 2 * 1024);
  assert.equal(status(crowded.state, 2, start + 2), 'current');
  assert.equal(githubReviewStatus(crowded.state, watch.account, 7, metadata.id, 2, 2, start + 2), 'unknown');
  // On a list that is never whole nothing is said of it for a month.
  const unread = { [repo]: { reviews: partReviews() } };
  const old = githubLook({ ...watch, open }, restart(askedTwice()), unread, start + 31 * day);
  assert.equal(status(old.state, 2, start + 2), 'current');
  assert.equal(
    status(look(askedTwice(), unread[repo] ?? {}, start + 31 * day).state, 2, start + 2),
    'unknown',
  );
});

test('github.bounded: what waits is never given up: beyond the room new requests stay at GitHub and come later', () => {
  const all = Array.from({ length: 130 }, (_, i) => pull(1_000_000 + i * 7_000_000_000_001));
  const runs = Array.from({ length: 200 }, (_, i) => run(5_000_000 + i * 7_000_000_000_001));
  const pages = { [repo]: { failure: page(...runs), reviews: reviews(...all) } };
  const reserved = 61 * 1024;
  const first = githubLook(watch, baseline(), pages, start + 1, reserved);
  const reviewsOf = ({ firings }: typeof first) =>
    firings.filter(({ event }) => event?.['what'] === 'review_asked');
  const waits = reviewsOf(first);
  assert.equal(waits.length, 100);
  assert.deepEqual(first.deferred, [repo]);
  const isKnown = (state: Json, firings: typeof waits, at: number) =>
    firings.every(
      ({ event }) =>
        githubReviewStatus(restart(state), watch.account, 7, 11, Number(event?.['id']), 1, at) === 'current',
    );
  assert.ok(isKnown(first.state, waits, start));
  // Look after look while all of them wait, with everything else that wants room.
  const open = new Map([[metadata.id, new Set(waits.map(({ event }) => Number(event?.['id'])))]]);
  let state = first.state;
  for (let i = 2; i <= 5; i++) {
    const next = githubLook({ ...watch, open }, restart(state), pages, start + i, reserved);
    assert.deepEqual(reviewsOf(next), []);
    assert.deepEqual(next.deferred, [repo]);
    assert.ok(Buffer.byteLength(JSON.stringify(next.state)) + reserved <= 64 * 1024);
    assert.ok(isKnown(next.state, waits, start));
    state = next.state;
  }
  // Forty are over, so there is room for the others.
  const over = new Map([[metadata.id, new Set([...(open.get(metadata.id) ?? [])].slice(40))]]);
  const last = githubLook({ ...watch, open: over }, restart(state), pages, start + 6, reserved);
  assert.deepEqual(
    idsOf(reviewsOf(last)),
    all.slice(100).map((p) => p.id),
  );
  assert.deepEqual(last.deferred, []);
});

test('github.bounded: with twenty repositories whatever may wait has room beside full lists', () => {
  const names = Array.from({ length: 20 }, (_, i) => `example/project-${i}`);
  const repos = Object.fromEntries(names.map((name, i) => [name, { ...metadata, id: 11 + i }] as const));
  const none = Object.fromEntries(names.map((name) => [name, empty]));
  const far = (i: number, j: number) => 8_000_000_000_000_000 - (i * 100 + j) * 3_000_000_000_007;
  const pages = Object.fromEntries(
    names.map((name, i) => {
      const rows = Array.from({ length: 100 }, (_, j) => far(i, j));
      const failed = rows.map((id) => ({ ...run(id), headRepoId: 11 + i }));
      return [name, { failure: page(...failed), reviews: reviews(...rows.map((id) => pull(id))) }];
    }),
  );
  const { state } = githubLook({ ...watch, repos }, null, none, start);
  const found = githubLook({ ...watch, repos }, restart(state), pages, start + 1, 8 * 1024);
  const asked = found.firings.filter(({ event }) => event?.['what'] === 'review_asked');
  assert.equal(asked.length, 100);
  assert.deepEqual(found.deferred, names);
  assert.ok(Buffer.byteLength(JSON.stringify(found.state)) <= 56 * 1024);
  for (const { key, event } of asked) {
    const place = Number(key.split(':')[3]);
    const id = Number(event?.['id']);
    assert.equal(githubReviewStatus(found.state, watch.account, 7, place, id, 1, start), 'current');
  }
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
    // What a look has just fired keeps its mark, so there has to be room for that.
    const taken = i === 1 ? 60 * 1024 : reserved;
    const found = githubLook(watch, restart(state), pages, start + i, taken);
    assert.deepEqual(found.gaps, [repo]);
    assert.ok(Buffer.byteLength(JSON.stringify(found.state)) + taken <= 64 * 1024);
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

/** Fired and over, and then with little room. */
const crowded = (pages: GitHubPages) => {
  const { state } = look(baseline(), pages, start + 1);
  return githubLook(watch, restart(state), { [repo]: pages }, start + 1, 62 * 1024);
};

test('github.bounded: a collision hides neither newer work nor the next attempt of the same run', () => {
  const ids = Array.from({ length: 100 }, (_, i) => 1_000_000 + i * 7_000_000_000_001);
  const full = {
    failure: page(...ids.map((id) => run(id, 5))),
    reviews: reviews(...ids.map((id) => pull(id))),
  };
  const { state, gaps } = crowded(full);
  assert.deepEqual(gaps, [repo]);
  assert.ok(Buffer.byteLength(JSON.stringify(state)) <= 2 * 1024);
  // These share a slot of the summary, and for reviews its bit as well.
  const same = ids[0]! + 4096;
  const later = start + 300_000;
  const newer = look(
    restart(state),
    {
      failure: page(born(run(same), later - 1000)),
      reviews: reviews(born(pull(same), later - 1000)),
    },
    later,
  );
  assert.deepEqual(idsOf(newer.firings), [same, same]);
  const older = look(
    restart(state),
    {
      failure: page(born(run(same), start - day)),
      reviews: reviews(born(pull(same), start - day)),
    },
    later,
  );
  assert.deepEqual(older.firings, []);
  assert.deepEqual(older.gaps, [repo]);
  const retry = look(restart(older.state), { failure: page(born(run(same, 2), start - day)) }, later + 1);
  assert.deepEqual(
    retry.firings.map((f) => f.event?.['attempt']),
    [2],
  );
  // The read itself can take a minute. What it saw may be younger than its time.
  const during = born(run(ids[0]!, 5), start + 30_000);
  assert.deepEqual(look(restart(state), { failure: page(during) }, later).firings, []);
});

test('github.bounded: a summary that expired still cannot make old work new again', () => {
  const ids = Array.from({ length: 100 }, (_, i) => 1_000_000 + i * 7_000_000_000_001);
  const full = {
    failure: page(...ids.map((id) => run(id))),
    reviews: reviews(...ids.map((id) => pull(id))),
  };
  let { state } = crowded(full);
  const elsewhere = { failure: part<GitHubRun>(), reviews: partReviews() };
  for (const days of [20, 31]) state = look(restart(state), elsewhere, start + days * day).state;
  const now = start + 32 * day;
  const back = look(
    restart(state),
    {
      failure: part(born(run(ids[0]!), start - day), born(run(5), now - 1000)),
      reviews: partReviews(born(pull(ids[0]!), start - day), born(pull(6), now - 1000)),
    },
    now,
  );
  assert.deepEqual(idsOf(back.firings), [5, 6]);
  assert.deepEqual(back.gaps, [repo]);
});
