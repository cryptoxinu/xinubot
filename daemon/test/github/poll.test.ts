import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json } from '@xinu/proto';
import { ConnectionError } from '../../src/connections/oauth.ts';
import type { Credentials } from '../../src/connections/types.ts';
import { GitHubClient } from '../../src/connectors/github/client.ts';
import { githubPoll } from '../../src/connectors/github/poll.ts';
import type { GitHubWatch } from '../../src/connectors/github/watcher.ts';
import { XinuError } from '../../src/errors.ts';
import type { Watch } from '../../src/scheduler/triggers/port.ts';
import { type Ask, type Got, tooLarge } from '../../src/web/http.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { ofRepository } from '../support/github-answers.ts';

type Kind = 'failure' | 'timed_out' | 'pulls';
type Answer = (name: string, kind: Kind, page: number, etag: unknown) => Got | Error | undefined;

const credentials: Credentials = {
  entry: (name) => (name === 'token' ? ['github', 'pat', 'made_up'].join('_') : undefined),
  token: () => assert.fail('no OAuth'),
  claims: () => null,
};
const both: GitHubWatch['what'] = ['check_failed', 'review_asked'];
const reviewsOnly: GitHubWatch['what'] = ['review_asked'];
const checksOnly: GitHubWatch['what'] = ['check_failed'];
const names = (count: number) => Array.from({ length: count }, (_, i) => `example/p${i}`);

const reply = (body: unknown, headers: Got['headers'] = {}, status = 200): Got => ({
  status,
  headers,
  body: Buffer.from(JSON.stringify(body)),
});
const next = { link: '<https://example.com/>; rel="next"' };
const pull = (id: number) => ({
  id,
  number: id,
  state: 'open',
  requested_reviewers: [{ id: 7 }],
  author_association: 'MEMBER',
});
const run = (id: number) => ({
  id,
  run_attempt: 1,
  workflow_id: 42,
  head_repository: { id: 1 },
  ...{ head_branch: 'main', event: 'push' },
  status: 'completed',
  conclusion: 'failure',
});
/** Before every look, so that a list that is read whole leaves no doubt about what is old. */
const created_at = '1970-01-01T00:00:00Z';
/** 250 old failed runs on three pages of the repository with this place. `again` is one that failed twice. */
function pastRuns(place: number, page: number, again?: number): Got {
  const ids = Array.from({ length: page === 3 ? 50 : 100 }, (_, i) => (page - 1) * 100 + i + 1);
  const workflow_runs = ids.map((id) => ({
    ...{ ...run(id), created_at, head_repository: { id: place + 1 } },
    run_attempt: id === again ? 2 : 1,
  }));
  return reply({ workflow_runs, total_count: 250 }, page === 3 ? {} : next);
}
/** Two pages of pull requests that stay as they are. */
const twoPages = (page: number) => (page === 1 ? reply([pull(1)], next) : reply([pull(2)]));

type Sent = { name: string; kind: Kind; page: number; etag: unknown };
/** The places in the saved position, as far as these tests look at them. */
type Position = { position: { places: Record<string, { began: Partial<Record<string, number>> }> } };

/**
 * Looks at made-up repositories. A list for which `answer` gives nothing is empty. `takes`: how long an answer
 * is on its way. As with the real transport, its own limit and the signal both end the wait.
 */
function setup(
  repos: string[],
  what: GitHubWatch['what'],
  answer: Answer,
  takes: (q: Sent) => number = () => 0,
  every = 300_000,
) {
  const sent: Sent[] = [];
  const clock = new FakeClock();
  const http = {
    ask({ url, headers, signal, totalMs }: Ask): Promise<Got> {
      const name = url.pathname.split('/').slice(2, 4).join('/');
      const kind = (url.searchParams.get('status') ?? 'pulls') as Kind;
      const page = Number(url.searchParams.get('page') ?? 1);
      const etag = headers?.['if-none-match'];
      const q = { name, kind, page, etag };
      sent.push(q);
      const empty = kind === 'pulls' ? [] : { workflow_runs: [], total_count: 0 };
      const said = answer(name, kind, page, etag) ?? reply(empty);
      const got = said instanceof Error ? said : ofRepository(said, repos.indexOf(name) + 1);
      const { promise, resolve, reject } = Promise.withResolvers<Got>();
      const arrive = () => (got instanceof Error ? reject(got) : resolve(got));
      const ms = takes(q);
      if (ms === 0) arrive();
      else {
        const late = () => reject(new XinuError('timeout', 'the site did not answer in time'));
        const timer = clock.setTimer(Math.min(ms, totalMs), ms <= totalMs ? arrive : late);
        const stop = () => {
          timer.cancel();
          reject(new XinuError('tool_failed', 'it was stopped'));
        };
        signal.addEventListener('abort', stop, { once: true });
      }
      return promise;
    },
  };
  const owner = { id: 7 };
  const watch: GitHubWatch = {
    account: 'connection',
    space: 'work',
    owner,
    repos: Object.fromEntries(repos.map((name, i) => [name, { id: i + 1, defaultBranch: 'main' }])),
    what,
  };
  let poll = githubPoll();
  const w = { bot: 'bot', slug: 'check', member: 0 } as Watch;
  let state: Json = null;
  let now = 0;
  const look = async (c: Credentials = credentials) => {
    sent.length = 0;
    now += every;
    const client = new GitHubClient({ http, clock, repos: watch.repos });
    const found = await poll(w, { client, credentials: c, owner, repos: watch.repos }, watch, state, now);
    state = JSON.parse(JSON.stringify(found.state)) as Json;
    return { ...found, asked: [...sent] };
  };
  return {
    sent,
    clock,
    /** One look from the position of the last one, with what it asked for. */
    look,
    /** The same while time goes by, with how long it took. */
    slowLook: async (c?: Credentials) => {
      const began = clock.elapsed();
      const work = look(c).then((found) => ({ ...found, took: clock.elapsed() - began }));
      // It may fail while the clock still moves. Whoever waits for `work` hears of it.
      work.catch(() => undefined);
      await clock.advance(60_000);
      return work;
    },
    /** Nothing is left but the saved position. */
    restart: () => {
      poll = githubPoll();
    },
    /** The repositories whose list of this kind was read whole once. */
    whole: (kind: 'failure' | 'timed_out' | 'reviews') => {
      const { places } = (state as Position).position;
      return repos.filter((_, i) => {
        const place = places[i + 1];
        return place && kind in place && place.began[kind] === undefined;
      });
    },
  };
}

test('github.poll: twenty repositories with reviews alone use the reads that checks would have taken', async () => {
  const repos = names(20);
  const { look } = setup(repos, reviewsOnly, (_name, _kind, page) => twoPages(page));
  const { asked, gaps } = await look();
  assert.deepEqual(
    asked.slice(0, 20).map((q) => [q.name, q.page]),
    repos.map((name) => [name, 1]),
  );
  assert.equal(asked.length, 60);
  assert.deepEqual(gaps, []);
});

for (const [count, last] of [
  [20, 2],
  [19, 3],
  [20, 10],
] as const)
  test(`github.poll: with three lists each, ${count} repositories whose pull lists have ${last} pages are all seen whole`, async () => {
    const repos = names(count);
    const { look, whole } = setup(repos, both, (_name, kind, page) =>
      kind === 'pulls' ? reply([{ ...pull(page), created_at }], page === last ? {} : next) : undefined,
    );
    /** When the first page of each list was last read. */
    const firsts = new Map<string, number>();
    for (let n = 0; n <= count; n++) {
      const { asked } = await look();
      assert.ok(asked.length <= 60);
      for (const q of asked) if (q.page === 1) firsts.set(`${q.name} ${q.kind}`, n);
      if (n === 0) continue;
      assert.equal(firsts.size, count * 3);
      assert.ok(
        [...firsts.values()].every((at) => at >= n - 1),
        'no first page waits for more than the next look',
      );
    }
    assert.deepEqual(whole('reviews'), repos);
  });

test('github.poll: a busy list does not take the reads that a later repository needs', async () => {
  const repos = names(19);
  const { look, whole } = setup(repos, both, (name, kind, page) => {
    if (name === repos[0] && kind === 'failure')
      return reply({ workflow_runs: [run(page)], total_count: 900 }, next);
    return name === repos[18] && kind === 'pulls' ? twoPages(page) : undefined;
  });
  assert.equal((await look()).asked.length, 60);
  const { asked, gaps } = await look();
  assert.ok(asked.length <= 60);
  assert.ok(gaps.includes(repos[0] ?? ''));
  assert.ok(whole('reviews').includes(repos[18] ?? ''));
});

test('github.poll: a pull list that moves between its pages is a gap, and what slipped is not new later', async () => {
  const [name = ''] = names(1);
  let firstPages = 0;
  const { look } = setup([name], reviewsOnly, (_name, _kind, page) => {
    if (page === 2) return reply([pull(4)]);
    // Pull 1 closes after the first read, so pull 3 moves up from page two before that is read.
    return firstPages++ === 0 ? reply([pull(1), pull(2)], next) : reply([pull(2), pull(3)], next);
  });
  const moved = await look();
  assert.deepEqual(moved.gaps, [name]);
  assert.equal(moved.asked.length, 3);
  const still = await look();
  assert.deepEqual(still.gaps, []);
  assert.deepEqual(still.firings, []);
});

test('github.poll: a later page that fails keeps the first page and leaves the other repository whole', async () => {
  const repos = names(2);
  let busy = false;
  const { look } = setup(repos, reviewsOnly, (name, _kind, page) => {
    if (!busy) return undefined;
    if (name === repos[1]) return twoPages(page);
    return page === 1 ? reply([pull(8)], next) : reply(null, {}, 503);
  });
  await look();
  busy = true;
  const { firings, gaps } = await look();
  assert.deepEqual(gaps, [repos[0]]);
  assert.deepEqual(
    firings.map((f) => [f.event?.['repo'], f.event?.['id']]),
    [
      [repos[0], 8],
      [repos[1], 1],
      [repos[1], 2],
    ],
  );
});

test('github.poll: throttling on a later page ends the look', async () => {
  const { look } = setup(names(2), reviewsOnly, (_name, _kind, page) =>
    page === 1 ? reply([pull(1)], next) : reply(null, { 'retry-after': '60' }, 429),
  );
  await assert.rejects(look(), { code: 'provider_capacity' });
});

test('github.poll: a whole list keeps its validator beside one that needs every page again', async () => {
  const repos = names(2);
  const { look } = setup(repos, reviewsOnly, (name, _kind, page, etag) => {
    if (name === repos[1]) return etag === '"quiet"' ? reply(null, {}, 304) : reply([], { etag: '"quiet"' });
    if (page === 2) return reply([pull(2)], { etag: '"last"' });
    return etag === '"first"' ? reply(null, {}, 304) : reply([pull(1)], { ...next, etag: '"first"' });
  });
  await look();
  for (let n = 0; n < 2; n++) {
    const { asked, gaps, firings } = await look();
    assert.deepEqual(gaps, []);
    assert.deepEqual(firings, []);
    assert.deepEqual(asked, [
      { name: repos[0], kind: 'pulls', page: 1, etag: undefined },
      { name: repos[1], kind: 'pulls', page: 1, etag: '"quiet"' },
      { name: repos[0], kind: 'pulls', page: 2, etag: undefined },
      { name: repos[0], kind: 'pulls', page: 1, etag: '"first"' },
    ]);
  }
});

test('github.poll: fifteen lists of three pages are all whole after three looks, and a later rerun is found', async () => {
  const repos = names(15);
  const rerun: { id?: number } = {};
  const { look, whole } = setup(repos, both, (name, kind, page) => {
    if (kind !== 'failure') return undefined;
    const place = repos.indexOf(name);
    return pastRuns(place, page, place === 14 ? rerun.id : undefined);
  });
  for (const count of [7, 14, 15]) {
    const { asked, firings } = await look();
    assert.equal(asked.length, 60);
    assert.ok(asked.slice(0, 45).every((q) => q.page === 1));
    assert.deepEqual(firings, []);
    assert.equal(whole('failure').length, count);
  }
  // It stands on the third page, which has its turn again within three looks.
  rerun.id = 240;
  const found: unknown[] = [];
  for (let n = 0; n < 3; n++) {
    const { firings } = await look();
    found.push(...firings.map(({ event }) => [event?.['repo'], event?.['id'], event?.['attempt']]));
  }
  assert.deepEqual(found, [[repos[14], 240, 2]]);
});

test('github.poll: a list that no look can finish does not keep the first turn', async () => {
  const repos = names(19);
  const { look, whole } = setup(repos, both, (name, kind, page) => {
    if (kind !== 'pulls') return undefined;
    const place = repos.indexOf(name);
    if (place === 0) return reply([{ ...pull(page), created_at }], next);
    return place < 3 ? reply([{ ...pull(page), created_at }], page === 2 ? {} : next) : undefined;
  });
  for (let n = 0; n < 2; n++) assert.ok((await look()).asked.length <= 60);
  assert.deepEqual(whole('reviews'), repos.slice(1));
});

test('github.poll: slow answers end the look before its time, and what was read counts', async () => {
  const repos = names(6);
  const { slowLook, whole, clock } = setup(
    repos,
    both,
    (name, kind, page, etag) => {
      if (kind === 'failure') return pastRuns(repos.indexOf(name), page);
      if (kind === 'timed_out') return undefined;
      return etag === '"quiet"' ? reply(null, {}, 304) : reply([], { etag: '"quiet"' });
    },
    () => 2000,
  );
  for (const [n, count] of [2, 4, 6].entries()) {
    const { asked, took } = await slowLook();
    // Eighteen first pages, two lists seen through, and one page that was still on its way.
    assert.equal(took, 45_000);
    assert.equal(asked.length, 23);
    assert.ok(asked.slice(0, 18).every((q) => q.page === 1));
    const tags = asked.filter((q) => q.kind === 'pulls').map((q) => q.etag);
    assert.deepEqual(tags, Array(6).fill(n === 0 ? undefined : '"quiet"'));
    assert.equal(whole('failure').length, count);
    assert.equal(clock.waiting, 0);
  }
});

test('github.poll: a list that takes longer than a look is seen through in several, also after a restart', async () => {
  const [name = ''] = names(1);
  let top = 1;
  const { slowLook, whole, restart } = setup(
    [name],
    reviewsOnly,
    (_name, _kind, page) => reply([{ ...pull(page === 1 ? top : page), created_at }], page === 4 ? {} : next),
    () => 12_000,
  );
  const pages = async () => (await slowLook()).asked.map((q) => q.page);
  assert.deepEqual(await pages(), [1, 2, 3, 4], 'the fourth was still on its way');
  restart();
  assert.deepEqual(await pages(), [1, 4, 1, 2]);
  assert.deepEqual(whole('reviews'), []);
  assert.deepEqual(await pages(), [1, 2, 3]);
  assert.deepEqual(whole('reviews'), [name]);
  // Another pull request on top: what was reached before says nothing any more.
  assert.deepEqual(await pages(), [1, 2, 3, 4]);
  top = 9;
  assert.deepEqual(await pages(), [1, 2, 3, 4]);
});

test('github.poll: first pages that do not fit into one look are read in the next', async () => {
  const repos = names(20);
  const { slowLook, whole } = setup(
    repos,
    reviewsOnly,
    (_name, _kind, _page, etag) =>
      etag === '"quiet"' ? reply(null, {}, 304) : reply([], { etag: '"quiet"' }),
    () => 4000,
  );
  const first = await slowLook();
  assert.equal(first.took, 45_000);
  assert.deepEqual(
    first.asked.map((q) => q.name),
    repos.slice(0, 12),
  );
  assert.deepEqual(first.gaps, repos.slice(11));
  assert.deepEqual(whole('reviews'), repos.slice(0, 11));
  const second = await slowLook();
  assert.deepEqual(
    second.asked.map((q) => q.name),
    [...repos.slice(11), ...repos.slice(0, 3)],
  );
  assert.deepEqual(whole('reviews'), repos);
  // The third look begins behind that, and no validator was lost to the lists that had to wait.
  const third = await slowLook();
  assert.equal(third.asked[0]?.name, repos[2]);
  assert.ok(third.asked.every((q) => q.etag === '"quiet"'));
});

test('github.poll: repositories that hang all the time do not come first again', async () => {
  const repos = names(3);
  const { slowLook } = setup(
    repos,
    reviewsOnly,
    () => undefined,
    (q) => (q.name === repos[2] ? 1000 : 60_000),
  );
  await assert.rejects(slowLook(), { code: 'timeout' });
  const { asked, gaps, took } = await slowLook();
  assert.deepEqual(
    asked.map((q) => q.name),
    [repos[1], repos[2], repos[0]],
  );
  assert.deepEqual([...gaps].sort(), repos.slice(0, 2));
  assert.equal(took, 45_000);
});

test('github.poll: the caller ends a look in the middle of a later page, and nothing of it counts', async () => {
  const { look, sent, clock } = setup(
    names(2),
    reviewsOnly,
    (_name, _kind, page) => twoPages(page),
    (q) => (q.page === 1 ? 0 : 5000),
  );
  const end = new AbortController();
  const work = look({ ...credentials, signal: end.signal });
  const refused = assert.rejects(work, { name: 'AbortError' });
  await clock.advance(1000);
  assert.equal(sent.length, 3);
  end.abort();
  await refused;
  await clock.advance(60_000);
  assert.equal(sent.length, 3);
  assert.equal(clock.waiting, 0);
});

test('github.poll: an answer that is too large or refused is a gap of that repository alone', async () => {
  const repos = names(4);
  let busy = false;
  const { look } = setup(repos, reviewsOnly, (name, _kind, page) => {
    if (!busy) return undefined;
    if (name === repos[0]) return tooLarge();
    if (name === repos[1]) return reply(null, {}, 403);
    if (name === repos[2]) return page === 1 ? reply([pull(8)], next) : reply(null, {}, 403);
    return reply([pull(9)]);
  });
  await look();
  busy = true;
  const { firings, gaps } = await look();
  assert.deepEqual(gaps, repos.slice(0, 3));
  assert.deepEqual(
    firings.map((f) => f.event?.['id']),
    [8, 9],
  );
});

test('github.poll: a permission that no repository gives, a sign-in that ended and an account that is gone end the look', async () => {
  const repos = names(3);
  const denied = setup(repos, both, (_name, kind) => (kind === 'pulls' ? undefined : reply(null, {}, 403)));
  await assert.rejects(denied.look(), new ConnectionError('more_access_needed'));
  const ended = setup(repos, checksOnly, (name) => (name === repos[1] ? reply(null, {}, 401) : undefined));
  await assert.rejects(ended.look(), new ConnectionError('expired'));
  const gone = setup(repos, both, () => undefined);
  const entry = () => {
    throw new XinuError('not_found', 'there is no such account');
  };
  await assert.rejects(gone.look({ ...credentials, entry }), { code: 'not_found' });
  assert.equal(gone.sent.length, 0);
});

test('github.poll: an outage is a failure also while another repository rests for a day', async () => {
  const repos = names(2);
  let down = false;
  const { look } = setup(repos, reviewsOnly, (name) => {
    if (name === repos[0]) return reply(null, {}, 404);
    return down ? reply(null, {}, 503) : undefined;
  });
  assert.deepEqual((await look()).gaps, [repos[0]]);
  down = true;
  await assert.rejects(look(), { code: 'timeout' });
  down = false;
  const { asked, gaps } = await look();
  assert.deepEqual(
    asked.map((q) => q.name),
    [repos[1]],
  );
  assert.deepEqual(gaps, [repos[0]]);
});

test('github.poll: a repository that is not shown is told of once, and a review from outside once a day', async () => {
  const repos = names(3);
  let id = 1;
  const { look } = setup(
    repos,
    reviewsOnly,
    (name) => {
      if (name === repos[0]) return reply(null, {}, 404);
      return name === repos[1] ? reply([{ ...pull(id), author_association: 'NONE' }]) : undefined;
    },
    () => 0,
    // Two hours.
    7_200_000,
  );
  const said: [number, string][] = [];
  for (let n = 0; n < 24; n++) {
    const { tells = [], firings } = await look();
    said.push(...tells.map((text): [number, string] => [n, text]));
    assert.deepEqual(firings, []);
    id++;
  }
  assert.deepEqual(
    said.map(([n, text]) => [n, text.split('. ')[0]]),
    [
      [0, 'GitHub does not show example/p0 to this connection'],
      [1, 'A review from outside waits in example/p1.'],
      [13, 'A review from outside waits in example/p1.'],
    ],
  );
});

test('github.poll: a list that is never seen whole is told of once, after a day by the clock', async () => {
  const [name = '', other = ''] = names(2);
  // Every five minutes, and on a Mac that sleeps most of the time.
  for (const [every, looks, at] of [
    [300_000, 600, 289],
    [7_200_000, 30, 13],
  ] as const) {
    const { look } = setup(
      [name, other],
      reviewsOnly,
      (repo, _kind, page) => (repo === name ? reply([{ ...pull(page), created_at }], next) : undefined),
      () => 0,
      every,
    );
    const said: [number, string][] = [];
    for (let n = 1; n <= looks; n++) {
      const { tells = [], gaps } = await look();
      said.push(...tells.map((text): [number, string] => [n, text]));
      assert.deepEqual(gaps, [name]);
    }
    assert.deepEqual(
      said.map(([n]) => n),
      [at],
    );
    assert.match(said[0]?.[1] ?? '', /not seen everything that is on the lists of example\/p0\./);
  }
});

test('github.poll: a gap of more than a day is told also when it ends with the look that finds it', async () => {
  let isBusy = true;
  const { look } = setup(
    names(1),
    reviewsOnly,
    (_name, _kind, page) => (isBusy ? reply([{ ...pull(page), created_at }], next) : undefined),
    () => 0,
    90_000_000,
  );
  assert.deepEqual((await look()).tells, []);
  isBusy = false;
  const { tells = [], gaps } = await look();
  assert.equal(tells.length, 1);
  assert.deepEqual(gaps, []);
  assert.deepEqual((await look()).tells, []);
});

test('github.poll: requests beyond the room wait on the list at GitHub, and each is found once there is room', async () => {
  // Twenty repositories, so that five requests of each may wait at once.
  const repos = names(20);
  const asked = [1, 2, 3, 4, 5, 6, 7].map((id) => ({ ...pull(id), created_at }));
  let isAsked = false;
  const { look } = setup(repos, reviewsOnly, (name, _kind, _page, etag) => {
    if (name !== repos[0]) return undefined;
    const tag = isAsked ? '"asked"' : '"none"';
    return etag === tag ? reply(null, {}, 304) : reply(isAsked ? asked : [], { etag: tag });
  });
  await look();
  isAsked = true;
  const idsOf = async () => (await look()).firings.map((f) => f.event?.['id']);
  assert.deepEqual(await idsOf(), [1, 2, 3, 4, 5]);
  // Nothing has changed at GitHub by then, and still the others are found.
  assert.deepEqual(await idsOf(), [6, 7]);
  assert.deepEqual(await idsOf(), []);
});
