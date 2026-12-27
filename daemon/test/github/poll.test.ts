import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json } from '@xinu/proto';
import type { Credentials } from '../../src/connections/types.ts';
import { GitHubClient } from '../../src/connectors/github/client.ts';
import { githubPoll } from '../../src/connectors/github/poll.ts';
import type { GitHubWatch } from '../../src/connectors/github/watcher.ts';
import type { Watch } from '../../src/scheduler/triggers/port.ts';
import type { Ask, Got } from '../../src/web/http.ts';
import { FakeClock } from '../support/fake-clock.ts';

type Kind = 'failure' | 'timed_out' | 'pulls';
type Answer = (name: string, kind: Kind, page: number, etag: unknown) => Got | undefined;

const credentials: Credentials = {
  entry: (name) => (name === 'token' ? ['github', 'pat', 'made_up'].join('_') : undefined),
  token: () => assert.fail('no OAuth'),
  claims: () => null,
};
const both: GitHubWatch['what'] = ['check_failed', 'review_asked'];
const reviewsOnly: GitHubWatch['what'] = ['review_asked'];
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
  head_branch: 'main',
  status: 'completed',
  conclusion: 'failure',
});
/** Two pages of pull requests that stay as they are. */
const twoPages = (page: number) => (page === 1 ? reply([pull(1)], next) : reply([pull(2)]));

/** Looks at made-up repositories. A list for which `answer` gives nothing is empty. */
function setup(repos: string[], what: GitHubWatch['what'], answer: Answer) {
  const sent: { name: string; kind: Kind; page: number; etag: unknown }[] = [];
  const clock = new FakeClock();
  const http = {
    ask({ url, headers }: Ask): Promise<Got> {
      const name = url.pathname.split('/').slice(2, 4).join('/');
      const kind = (url.searchParams.get('status') ?? 'pulls') as Kind;
      const page = Number(url.searchParams.get('page') ?? 1);
      const etag = headers?.['if-none-match'];
      sent.push({ name, kind, page, etag });
      const empty = kind === 'pulls' ? [] : { workflow_runs: [], total_count: 0 };
      return Promise.resolve(answer(name, kind, page, etag) ?? reply(empty));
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
  const poll = githubPoll();
  const w = { bot: 'bot', slug: 'check', member: 0 } as Watch;
  let state: Json = null;
  let now = 0;
  return {
    /** One look from the position of the last one, with what it asked for. */
    look: async () => {
      sent.length = 0;
      now += 300_000;
      const client = new GitHubClient({ http, clock, repos });
      const found = await poll(w, { client, credentials, owner, repos: watch.repos }, watch, state, now);
      state = JSON.parse(JSON.stringify(found.state)) as Json;
      return { ...found, asked: [...sent] };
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

test('github.poll: every first page is read, and nothing more, when three lists of twenty take all reads', async () => {
  const { look } = setup(names(20), both, (_name, kind, page) =>
    kind === 'pulls' ? twoPages(page) : undefined,
  );
  const { asked, gaps } = await look();
  assert.equal(asked.length, 60);
  assert.ok(asked.every((q) => q.page === 1));
  assert.equal(gaps.length, 20);
});

test('github.poll: a busy list does not take the reads that a later repository needs', async () => {
  const repos = names(19);
  const { look } = setup(repos, both, (name, kind, page) => {
    if (name === repos[0] && kind === 'failure')
      return reply({ workflow_runs: [run(page)], total_count: 900 }, next);
    return name === repos[18] && kind === 'pulls' ? twoPages(page) : undefined;
  });
  const { asked, gaps } = await look();
  assert.equal(asked.length, 60);
  assert.deepEqual(gaps, [repos[0]]);
});

test('github.poll: three spare reads go round until every repository was read whole', async () => {
  const repos = names(19);
  const { look } = setup(repos, both, (_name, kind, page) => (kind === 'pulls' ? twoPages(page) : undefined));
  const whole = new Set<string>();
  for (let n = 0; n < repos.length; n++) {
    const { asked, gaps } = await look();
    assert.equal(asked.length, 60);
    assert.ok(asked.slice(0, 57).every((q) => q.page === 1));
    // The spare reads finish one list and start the next. A warning can outlive a complete
    // read when a request on the second page has no creation date.
    const [second, check, started] = asked.slice(57);
    assert.ok(second && check && started);
    assert.equal(second.page, 2);
    assert.equal(check.name, second.name);
    assert.equal(check.page, 1);
    assert.equal(started.page, 2);
    assert.notEqual(started.name, second.name);
    assert.ok(gaps.includes(started.name));
    if (n === 0) assert.ok(!gaps.includes(second.name));
    whole.add(second.name);
  }
  assert.equal(whole.size, repos.length);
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
