import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json, JsonObject } from '@xinu/proto';
import { ConnectionError } from '../../src/connections/oauth.ts';
import type { Credentials } from '../../src/connections/types.ts';
import { GitHubClient } from '../../src/connectors/github/client.ts';
import { githubConfirm } from '../../src/connectors/github/confirm.ts';
import { type GitHubSourceParts, githubSource } from '../../src/connectors/github/source.ts';
import type { Trigger } from '../../src/scheduler/automation.ts';
import type { Watch } from '../../src/scheduler/triggers/port.ts';
import type { SqlDriver } from '../../src/store/index.ts';
import type { Ask, Got } from '../../src/web/http.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { ofRepository } from '../support/github-answers.ts';

const repo = 'sample/project';
const other = 'example/other';
const both = ['check_failed', 'review_asked'];
const signal = new AbortController().signal;
const restart = (state: Json): Json => JSON.parse(JSON.stringify(state)) as Json;
const credentials: Credentials = {
  entry: (name) => (name === 'token' ? ['github', 'pat', 'made_up'].join('_') : undefined),
  token: () => assert.fail('no OAuth'),
  claims: () => null,
};

type ByEvent = Extract<Trigger, { kind: 'event_source' }>;
function watching(params: JsonObject = {}): Watch<ByEvent> {
  const names = Array.isArray(params['repos'])
    ? params['repos'].filter((name) => typeof name === 'string')
    : [repo];
  const selection = {
    ownerId: 7,
    repos: Object.fromEntries(names.map((name, i) => [name, { id: 11 + i, defaultBranch: 'main' }])),
    maxRunsPerDay: 5,
  };
  const trigger: ByEvent = {
    kind: 'event_source',
    source: {
      type: 'registered',
      name: 'github',
      params: { account: 'connection', repos: [repo], what: both, selection, ...params },
    },
    state: 'new_items',
    extract: { type: 'text' },
    cooldown: 0,
  };
  return {
    bot: 'bot',
    slug: 'check',
    member: 0,
    space: 'work',
    trigger,
    a: {
      name: 'Check',
      slug: 'check',
      trigger,
      prompt: 'Review this change',
      delivery: { space: 'work', notify: 'inbox' },
      tools: [],
      budget: { perRunMicro: 1, perDayMicro: 5 },
      model: 'background',
      missed: 'skip',
      priority: 'normal',
      provenance: 'user',
    },
  };
}

const reply = (body: unknown, etag?: string, status = 200): Got => ({
  status,
  headers: etag === undefined ? {} : { etag },
  body: Buffer.from(JSON.stringify(body)),
});
const status = (code: number) => reply(null, undefined, code);
const run = (id: number, head = 11) => ({
  id,
  run_attempt: 1,
  workflow_id: 42,
  head_repository: { id: head },
  ...{ head_branch: 'main', event: 'push' },
  status: 'completed',
  conclusion: 'failure',
});
const pull = (id: number, owner = 7) => ({
  id,
  number: id + 1,
  state: 'open',
  requested_reviewers: [{ id: owner }],
  author_association: 'MEMBER',
});
const empty = () => [
  reply({ workflow_runs: [] }, '"one"'),
  reply({ workflow_runs: [] }, '"two"'),
  reply([], 'W/"three"'),
];

function setup(
  confirm: GitHubSourceParts['confirm'] = () => assert.fail('poll does not confirm'),
  more: Pick<GitHubSourceParts, 'read' | 'select'> = {},
) {
  const clock = new FakeClock();
  const owner = { id: 7 };
  const sent: Ask[] = [];
  const answers: Got[] = [];
  let known: Record<string, { id: number; defaultBranch: string }> = {};
  let state: string | null = null;
  /** The keys of the firings that wait or run. */
  const open: string[] = [];
  const commit = (next: Json) => {
    state = JSON.stringify(next);
  };
  const reader: Pick<SqlDriver, 'prepare'> = {
    prepare: () => ({
      get(params) {
        assert.deepEqual(params, ['bot', 'check', 0]);
        return { source: 'registered:github', account_id: 'connection', state };
      },
      run: () => assert.fail('read only'),
      all(params) {
        assert.deepEqual(params, ['bot', 'check']);
        return open.map((key) => ({ trigger_key: key }));
      },
    }),
  };
  const http = {
    ask(q: Ask) {
      sent.push(q);
      const answer = answers.shift();
      assert.ok(answer, 'unexpected call');
      const name = q.url.pathname.split('/').slice(2, 4).join('/');
      return Promise.resolve(ofRepository(answer, known[name]?.id ?? 0));
    },
  };
  const borrowed: Watch<ByEvent>[] = [];
  const source = githubSource({
    clock,
    confirm,
    ...more,
    store: () => ({ readTx: (fn) => fn(reader) }),
    account: ({ account, repos }, w, end, use) => {
      borrowed.push(w);
      assert.equal(account, 'connection');
      assert.equal(w.space, 'work');
      assert.equal(end, signal);
      known = Object.fromEntries(repos.map((name, i) => [name, { id: 11 + i, defaultBranch: 'main' }]));
      const client = new GitHubClient({ http, clock, repos: known });
      return use({ client, credentials, owner, repos: known });
    },
  });
  return { clock, sent, answers, source, owner, commit, reader, borrowed, open };
}

test('github.source: five-minute looks use each list’s own validator only with its committed position', async () => {
  const { source, sent, answers, clock } = setup();
  const w = watching();
  assert.equal(source.everyMinutes(w), 5);
  answers.push(...empty());
  const first = await source.poll(w, null, signal);
  assert.deepEqual(first.firings, []);
  clock.set(300_000);
  const changed = () => [reply({ workflow_runs: [run(8)] }, '"four"'), status(304), status(304)];
  answers.push(...changed(), ...changed(), status(304), status(304), status(304));
  const next = await source.poll(w, restart(first.state), signal);
  assert.deepEqual(
    next.firings.map((f) => f.event?.['id']),
    [8],
  );
  const retry = await source.poll(w, restart(first.state), signal);
  assert.deepEqual(retry.firings, next.firings);
  const quiet = await source.poll(w, restart(retry.state), signal);
  assert.deepEqual(quiet.firings, []);
  const tags = sent.map((q) => q.headers?.['if-none-match']);
  assert.deepEqual(tags.slice(3, 6), ['"one"', '"two"', 'W/"three"']);
  assert.notEqual(tags[6], '"four"');
  assert.deepEqual(tags.slice(9), ['"four"', '"two"', 'W/"three"']);
  assert.doesNotMatch(JSON.stringify(quiet), /four|three|main|made_up/);
});

test('github.source: a partial or unavailable list cannot withdraw a review or hide another list', async () => {
  const { source, answers, clock, sent } = setup();
  const w = watching();
  answers.push(...empty().slice(0, 2), reply([pull(1)]));
  const first = await source.poll(w, null, signal);
  clock.set(300_000);
  const partial = {
    ...reply([]),
    headers: { link: '<https://example.com>; rel="next"', etag: '"partial"' },
  };
  answers.push(reply({ workflow_runs: [run(8)] }), status(503), partial);
  const next = await source.poll(w, first.state, signal);
  assert.deepEqual(
    next.firings.map((f) => f.event?.['id']),
    [8],
  );
  assert.deepEqual(next.gaps, [repo]);
  assert.equal(next.more, undefined);
  answers.push(...empty().slice(0, 2), partial);
  const quiet = await source.poll(w, next.state, signal);
  assert.deepEqual(quiet.gaps, [repo]);
  assert.equal(sent.at(-1)?.headers?.['if-none-match'], undefined);
  answers.push(...empty().slice(0, 2), reply([pull(1)]));
  assert.deepEqual((await source.poll(w, quiet.state, signal)).firings, []);
});

test('github.source: a missing repository rests for one day while the other goes on', async () => {
  const start = setup();
  const w = watching({ repos: [repo, other], what: ['review_asked'] });
  start.answers.push(status(404), reply([pull(1)]));
  const first = await start.source.poll(w, null, signal);
  assert.deepEqual(first.gaps, [repo]);
  const { source, answers, clock, sent } = setup();
  answers.push(reply([pull(1), pull(9)]), reply([pull(2)]), reply([pull(1), pull(9)]));
  clock.set(300_000);
  const next = await source.poll(w, restart(first.state), signal);
  assert.deepEqual(
    next.firings.map((f) => f.event?.['id']),
    [9],
  );
  clock.set(86_400_000 - 300_000);
  assert.deepEqual((await source.poll(w, next.state, signal)).firings, []);
  assert.deepEqual(
    sent.map((q) => q.url.pathname),
    [other, repo, other].map((name) => `/repos/${name}/pulls`),
  );
});

test('github.source: a review missing during an outage was never withdrawn', async () => {
  const { source, answers, clock } = setup();
  const w = watching({ repos: [repo, other], what: ['review_asked'] });
  answers.push(
    reply([pull(1)]),
    reply([]),
    status(503),
    reply([pull(2)]),
    reply([pull(1)]),
    reply([pull(2)]),
  );
  const first = await source.poll(w, null, signal);
  clock.set(300_000);
  const partial = await source.poll(w, first.state, signal);
  assert.deepEqual(partial.gaps, [repo]);
  assert.deepEqual(
    partial.firings.map((f) => f.event?.['repo']),
    [other],
  );
  const full = await source.poll(w, partial.state, signal);
  assert.deepEqual(full.firings, []);
  answers.push(status(503), status(503));
  await assert.rejects(source.poll(w, full.state, signal), { code: 'timeout' });
});

test('github.source: changed owner starts fresh, and authentication and rate limits stop a look', async () => {
  const { source, answers, sent, owner } = setup();
  const w = watching({ what: ['review_asked'] });
  answers.push(reply([], '"seven"'), reply([pull(8, 9)]), status(401), status(429));
  const first = await source.poll(w, null, signal);
  owner.id = 9;
  const second = await source.poll(w, first.state, signal);
  assert.deepEqual(second.firings, []);
  assert.equal(sent[1]?.headers?.['if-none-match'], undefined);
  await assert.rejects(source.poll(w, second.state, signal), new ConnectionError('expired'));
  await assert.rejects(source.poll(w, second.state, signal), { code: 'provider_capacity' });
});

test('github.source: polling and confirmation pass the exact watch to account approval', async () => {
  const { source, answers, borrowed } = setup(() => Promise.resolve({ keys: [] }));
  const w = watching();
  answers.push(...empty());
  await source.poll(w, null, signal);
  await source.confirm(w, ['key'], signal);
  assert.equal(borrowed.length, 2);
  assert.equal(borrowed[0], w);
  assert.equal(borrowed[1], w);
});

test('github.source: an ended watch cannot borrow an account or confirm work', async () => {
  const { source, sent } = setup();
  const ended = AbortSignal.abort();
  await assert.rejects(source.poll(watching(), null, ended), { name: 'AbortError' });
  await assert.rejects(source.confirm(watching(), ['key'], ended), { name: 'AbortError' });
  assert.deepEqual(sent, []);
});

test('github.source: reject ambiguous scope before asking the account, including at confirmation', async () => {
  const { source } = setup();
  const invalid: JsonObject[] = [
    { account: '' },
    { repos: [] },
    { repos: [repo, repo.toUpperCase()] },
    { repos: ['example/..'] },
    { repos: Array.from({ length: 21 }, (_, i) => `example/p${i}`) },
    { what: [] },
    { what: ['push'] },
    { extra: true },
    { selection: null },
    { selection: { ownerId: 7, repos: {}, maxRunsPerDay: 5 } },
  ];
  for (const params of invalid) {
    await assert.rejects(source.poll(watching(params), null, signal), { code: 'invalid_argument' });
    await assert.rejects(source.confirm(watching(params), ['key'], signal), { code: 'invalid_argument' });
  }
});

test('github.source: confirm with the current account and return the decision unchanged', async () => {
  const keys = ['github:connection:7:11:run:8:1'];
  const { source, sent } = setup((client, c, watch, given) => {
    assert.ok(client instanceof GitHubClient);
    assert.equal(c.signal, signal);
    assert.deepEqual(watch, {
      account: 'connection',
      space: 'work',
      repos: { [repo]: { id: 11, defaultBranch: 'main' } },
      owner: { id: 7 },
      what: both,
    });
    assert.deepEqual(given, keys);
    return Promise.resolve({ keys: [], later: given });
  });
  assert.deepEqual(await source.confirm(watching(), keys, signal), { keys: [], later: keys });
  assert.deepEqual(sent, []);
});

test('github.source: a withdrawn request drops out at confirmation using the raw firing key', async () => {
  const { source, answers, sent, commit } = setup(githubConfirm);
  const w = watching({ what: 'review_asked' });
  answers.push(reply([]), reply([pull(8)]), reply(pull(8)), reply({ ...pull(8), requested_reviewers: [] }));
  const first = await source.poll(w, null, signal);
  const next = await source.poll(w, first.state, signal);
  const keys = next.firings.map((f) => f.key);
  assert.equal(keys.length, 1);
  commit(next.state);
  assert.deepEqual(await source.confirm(w, keys, signal), { keys });
  const found = await source.confirm(w, keys, signal);
  assert.deepEqual(found.keys, []);
  assert.equal(typeof found.learned, 'function', 'the withdrawal goes into the checkpoint');
  assert.ok(sent.every((q) => !q.signal.aborted));
});

test('github.source: what the confirmation learned of a withdrawal makes the next request count, beside all else', async () => {
  const { source, answers, commit, clock } = setup(githubConfirm);
  const w = watching({ what: 'review_asked' });
  answers.push(reply([]), reply([pull(8)]));
  const first = await source.poll(w, null, signal);
  clock.set(300_000);
  const { firings, state } = await source.poll(w, first.state, signal);
  commit(state);
  clock.set(60_000);
  answers.push(reply({ ...pull(8), requested_reviewers: [] }));
  const { learned } = await source.confirm(
    w,
    firings.map((f) => f.key),
    signal,
  );
  const known = learned?.(restart(state)) ?? assert.fail('it has learned nothing');
  assert.deepEqual(
    { ...(known as JsonObject), position: null },
    { ...(state as JsonObject), position: null },
  );
  clock.set(240_000);
  // Between two looks it was taken back and asked for again.
  answers.push(reply([pull(8)]), reply([pull(8)]));
  assert.deepEqual((await source.poll(w, restart(state), signal)).firings, []);
  const again = await source.poll(w, restart(known), signal);
  assert.deepEqual(
    again.firings.map((f) => [f.event?.['id'], f.event?.['request']]),
    [[8, 2]],
  );
});

test('github.source: a firing is named by its signed repository and its number, with nothing read', () => {
  const { source, reader, sent } = setup();
  const keys = [
    'github:connection:7:11:run:8:2',
    'github:connection:7:12:review:31:4:1:100',
    'github:connection:7:99:run:8:2',
    'github:other:7:11:run:8:2',
    'anything',
  ];
  assert.deepEqual(source.names?.(reader, watching({ repos: [repo, other] }), keys), [
    'https://github.com/sample/project/actions/runs/8/attempts/2',
    'https://github.com/example/other/pull/4',
  ]);
  assert.deepEqual(source.names?.(reader, watching({ selection: null }), keys), []);
  assert.deepEqual(sent, []);
});

test('github.source: a new arming keeps only the requests of open firings of its own member', async () => {
  const { source, answers, reader, commit, open } = setup(githubConfirm);
  const w = { ...watching({ what: 'review_asked' }), bot: 'bot', slug: 'check', member: 0 };
  answers.push(reply([]), reply([pull(1), pull(2)]));
  const first = await source.poll(w, null, signal);
  const { firings, state } = await source.poll(w, first.state, signal);
  const [one = '', two = ''] = firings.map((f) => f.key);
  assert.equal(source.carry?.(reader, w, state), null);
  open.push(one);
  const kept = source.carry?.(reader, w, state) ?? null;
  commit(kept);
  assert.deepEqual(source.recheck(reader, w, [one], 'delivery'), { keys: [one] });
  assert.deepEqual(source.recheck(reader, w, [two], 'delivery'), { keys: [], unknown: true });

  const group: typeof w = {
    ...w,
    a: { ...w.a, trigger: { kind: 'group', any: [w.trigger, { ...w.trigger, cooldown: 5 }] } },
  };
  open.splice(0, 1, `m1:${one}`);
  assert.equal(source.carry?.(reader, group, state), null);
  open.push(`m0:${one}`);
  assert.deepEqual(source.carry?.(reader, group, state), kept);
  // What an arming cannot read is for the first look to say.
  const unsigned = { ...w, trigger: { ...w.trigger, source: { ...w.trigger.source, params: {} } } };
  assert.equal(source.carry?.(reader, unsigned, state), null);
});

test('github.source: a 404 for one repository leaves the other ready to start', async () => {
  const { source, answers, commit } = setup(githubConfirm);
  const w = watching({ repos: [repo, other], what: 'review_asked' });
  answers.push(reply([]), reply([]), reply([pull(1)]), reply([pull(2)]), status(404), reply(pull(2)));
  const first = await source.poll(w, null, signal);
  const next = await source.poll(w, first.state, signal);
  commit(next.state);
  const keys = next.firings.map((f) => f.key);
  assert.equal(keys.length, 2);
  assert.deepEqual(await source.confirm(w, keys, signal), { keys: [keys[1]], later: [keys[0]] });
});

test('github.source: a repeat request cannot revive the first generation after restart', async () => {
  const { source, answers, clock } = setup();
  const w = watching({ what: 'review_asked' });
  answers.push(reply([]), reply([pull(8)]), reply([pull(8, 9)]), reply([pull(8)]), reply([pull(8)]));
  const initial = await source.poll(w, null, signal);
  clock.set(300_000);
  const asked = await source.poll(w, initial.state, signal);
  clock.set(300_000);
  const withdrawn = await source.poll(w, asked.state, signal);
  clock.set(300_000);
  const again = await source.poll(w, withdrawn.state, signal);
  clock.set(300_000);
  const unchanged = await source.poll(w, again.state, signal);
  const old = asked.firings.map((f) => f.key);
  const current = again.firings.map((f) => f.key);
  assert.equal(old.length, 1);
  assert.equal(current.length, 1);
  assert.notDeepEqual(old, current);
  const fresh = setup(githubConfirm);
  fresh.commit(asked.state);
  assert.deepEqual(fresh.source.recheck(fresh.reader, w, old, 'start'), { keys: old });
  fresh.commit(withdrawn.state);
  assert.deepEqual(fresh.source.recheck(fresh.reader, w, old, 'start'), { keys: [] });
  await assert.rejects(fresh.source.confirm(w, current, signal), { code: 'tool_failed' });
  assert.deepEqual(fresh.source.recheck(fresh.reader, w, current, 'start'), { keys: [], unknown: true });
  fresh.commit(unchanged.state);
  fresh.answers.push(reply(pull(8)));
  assert.deepEqual(await fresh.source.confirm(w, old, signal), { keys: [] });
  assert.deepEqual(await fresh.source.confirm(w, [...old, ...current], signal), { keys: current });
  assert.deepEqual(fresh.source.recheck(fresh.reader, w, [...old, ...current], 'start'), { keys: current });
  assert.deepEqual(fresh.source.recheck(fresh.reader, w, old, 'delivery'), { keys: [] });
  assert.equal(fresh.sent.length, 1);
});

test('github.source: even full lists for twenty repositories fit the watcher budget', async () => {
  const { source, answers } = setup();
  const repos = Array.from({ length: 20 }, (_, i) => `example/p${i}`);
  const w = watching({ repos });
  for (const [i] of repos.entries()) {
    const ids = Array.from({ length: 100 }, (_, j) => 8_000_000_000_000_000 + j);
    const tag = '"' + 'x'.repeat(128) + '"';
    answers.push(
      reply({ workflow_runs: ids.map((id) => run(id, 11 + i)) }, tag),
      reply({ workflow_runs: [] }, tag),
      reply(
        ids.map((id) => pull(id)),
        tag,
      ),
    );
  }
  const first = await source.poll(w, null, signal);
  assert.ok(Buffer.byteLength(JSON.stringify(first.state)) <= 64 * 1024);
  assert.deepEqual(first.firings, []);
  assert.deepEqual(first.gaps, []);
  answers.push(...repos.map(() => status(404)));
  const missing = await source.poll(w, restart(first.state), signal);
  assert.ok(Buffer.byteLength(JSON.stringify(missing.state)) <= 64 * 1024);
  assert.deepEqual(missing.firings, []);
  assert.equal(missing.gaps.length, 20);
});

test('github.source: a run is given what was read of the firings that go on, labelled as outside and private', async () => {
  const asked: unknown[] = [];
  const kept = 'github:connection:7:11:run:8:1';
  const details = { [kept]: { what: 'check_failed', log: 'words from outside' } };
  const { source } = setup(
    async (_client, _c, _watch, _keys, _position, clock) => {
      await (clock as FakeClock).advance(6000);
      return { keys: [kept] };
    },
    {
      read(client, c, watch, keys, ms) {
        assert.ok(client instanceof GitHubClient);
        assert.equal(c.signal, signal);
        asked.push([Object.keys(watch.repos), keys, ms]);
        return Promise.resolve(details);
      },
    },
  );
  assert.deepEqual(await source.confirm(watching(), [kept, 'another'], signal), {
    keys: [kept],
    as: details,
    labels: { spaces: ['work'], private: true, untrusted: true, privateSources: ['connection'] },
  });
  assert.deepEqual(asked, [[[repo], [kept], 20_000]]);
});

test('github.source: nothing is read for firings that are over, or when the time for it is gone', async () => {
  const read = () => assert.fail('nothing to read');
  const none = setup(() => Promise.resolve({ keys: [], unknown: true }), { read });
  assert.deepEqual(await none.source.confirm(watching(), ['one'], signal), { keys: [], unknown: true });
  const late = setup(
    async (_client, _c, _watch, keys, _position, clock) => {
      await (clock as FakeClock).advance(25_000);
      return { keys: [...keys] };
    },
    { read },
  );
  assert.deepEqual(await late.source.confirm(watching(), ['one'], signal), { keys: ['one'] });
});

const looked = { ownerId: 7, repos: { [repo]: { id: 11, defaultBranch: 'main' } } };
function preparing() {
  const asked: unknown[] = [];
  const x = setup(undefined, {
    select(params, space, end, choices) {
      assert.equal(end, signal);
      asked.push([params, space, choices]);
      const selection = { ...looked, maxRunsPerDay: 5, ...choices };
      return Promise.resolve({ selection, recheck: () => undefined });
    },
  });
  const prepare = (params: JsonObject) => {
    const { trigger } = watching();
    const source = { ...trigger.source, params } as ByEvent['source'];
    return x.source.prepare?.({ ...trigger, source }, 'work', signal) ?? assert.fail('it prepares nothing');
  };
  return { prepare, asked };
}

test('github.prepare: the repositories are looked up again, and of an earlier selection only the choices count', async () => {
  const { prepare, asked } = preparing();
  const chosen = { account: 'connection', repos: [repo], what: 'review_asked' };
  const plain = await prepare(chosen);
  assert.deepEqual(plain.params, { ...chosen, selection: { ...looked, maxRunsPerDay: 5 } });
  const choices = { maxRunsPerDay: 9, everyonesChecks: true };
  const first = await prepare({ ...chosen, ...choices });
  assert.deepEqual(first.params, { ...chosen, selection: { ...looked, ...choices } });
  const claimed = { ...choices, ownerId: 1, repos: { [repo]: { id: 99, defaultBranch: 'other' } } };
  const again = await prepare({ ...chosen, selection: claimed });
  assert.deepEqual(again.params, first.params);
  const back = await prepare({ ...chosen, selection: claimed, maxRunsPerDay: 2, everyonesChecks: false });
  assert.deepEqual(back.params, { ...chosen, selection: { ...looked, maxRunsPerDay: 2 } });
  assert.deepEqual(asked, [
    [chosen, 'work', {}],
    [chosen, 'work', choices],
    [chosen, 'work', choices],
    [chosen, 'work', { maxRunsPerDay: 2 }],
  ]);
});

test('github.prepare: a wrong number or choice is refused before anything is read, and so is all of it while off', async () => {
  const { prepare, asked } = preparing();
  const chosen = { account: 'connection', repos: [repo], what: 'review_asked' };
  for (const wrong of [
    { maxRunsPerDay: 0 },
    { maxRunsPerDay: 21 },
    { maxRunsPerDay: '5' },
    { everyonesChecks: 'yes' },
    { selection: { maxRunsPerDay: 100 } },
  ])
    await assert.rejects(prepare({ ...chosen, ...wrong }), { code: 'invalid_argument' });
  assert.deepEqual(asked, []);
  const { source } = setup();
  await assert.rejects(source.prepare?.(watching().trigger, 'work', signal) ?? Promise.resolve(), {
    code: 'unsupported',
  });
});

test('github.sheet: the owner reads what is followed, how often, how far back, and what a model is given', () => {
  const { source, reader } = setup();
  const words = (params: JsonObject): string => source.describe?.(reader, watching(params).trigger) ?? '';
  const usual = words({ repos: [repo, other] });
  for (const part of [
    'when a check of yours fails, or one on the default branch, or when somebody inside asks for your review',
    'in sample/project, example/other',
    'every 5 minutes',
    'the newest 1,000 are seen',
    'at most 5 times a day',
    'the end of the log and the change',
  ])
    assert.ok(usual.includes(part), `${part} / ${usual}`);
  const selection = { ...looked, maxRunsPerDay: 1, everyonesChecks: true };
  const all = words({ what: 'check_failed', selection });
  assert.match(all, /when a check fails on any branch, in sample/);
  assert.match(all, /at most once a day/);
  assert.doesNotMatch(all, /review/);
  assert.match(words({ what: 'review_asked' }), /and is given the change$/);
  assert.equal(words({ selection: null }), 'when GitHub has a notice');
});
