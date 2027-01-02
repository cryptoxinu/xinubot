import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { changeRow, insertRow, type RowPatch, signInOf } from '../../src/connections/rows.ts';
import type { Connections } from '../../src/connections/service.ts';
import { GITHUB_NOTICES } from '../../src/connectors/github/descriptor.ts';
import {
  type GitHubChoices,
  githubSelection,
  prepareGitHubSelection,
  type GitHubSelectionParts,
} from '../../src/connectors/github/selection.ts';
import type { GitHubParams } from '../../src/connectors/github/source.ts';
import { XinuError } from '../../src/errors.ts';
import { codeIs, tempStore } from '../support/temp-store.ts';

const first = 'Sample/project';
const second = 'example/other';
const repo = { id: 11, defaultBranch: 'main' };
const selection = { ownerId: 7, repos: { [first]: repo }, maxRunsPerDay: 5 };
const refused = (e: unknown) => e instanceof XinuError && e.code === 'invalid_argument';

test('github.selection: only the exact signed fields and distinct names and ids are accepted', () => {
  const parsed = githubSelection(selection);
  assert.deepEqual(parsed, selection);
  assert.notEqual(parsed.repos[first], repo);
  const many = (length: number) =>
    Object.fromEntries(Array.from({ length }, (_, i) => [`owner/repo${i}`, { ...repo, id: i + 1 }]));
  assert.equal(Object.keys(githubSelection({ ...selection, repos: many(20) }).repos).length, 20);
  for (const value of [
    null,
    [],
    {},
    { ...selection, extra: true },
    ...[0, -1, 1.5, 21, '5', null].map((maxRunsPerDay) => ({ ...selection, maxRunsPerDay })),
    ...[false, null, 'yes', undefined].map((everyonesChecks) => ({ ...selection, everyonesChecks })),
    { ownerId: 7, repos: selection.repos },
    ...[0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, '7'].flatMap((id) => [
      { ...selection, ownerId: id },
      { ...selection, repos: { [first]: { ...repo, id } } },
    ]),
    ...[
      null,
      [],
      {},
      many(21),
      { 'a/..': repo },
      { 'a/b/c': repo },
      { [first]: repo, [second]: repo },
      { [first]: repo, [first.toLowerCase()]: { ...repo, id: 12 } },
    ].map((repos) => ({ ...selection, repos })),
    ...[
      null,
      { id: 1 },
      { ...repo, name: first },
      ...[false, '', 'x'.repeat(1025), '\ud800'].map((defaultBranch) => ({ ...repo, defaultBranch })),
    ].map((entry) => ({ ...selection, repos: { [first]: entry } })),
  ])
    assert.throws(() => githubSelection(value), refused);
});

test('github.options: the owner may sign one to twenty runs a day, and the failed checks of everybody', () => {
  for (const maxRunsPerDay of [1, 5, 20])
    assert.deepEqual(githubSelection({ ...selection, maxRunsPerDay }), { ...selection, maxRunsPerDay });
  const everyones = { ...selection, everyonesChecks: true };
  assert.deepEqual(githubSelection(everyones), everyones);
  assert.ok(!Object.hasOwn(githubSelection(selection), 'everyonesChecks'));
});

test('github.selection: a field that is inherited, hidden, computed or named by a symbol is refused', () => {
  const getter = { get: () => 7, enumerable: true };
  for (const value of [
    Object.create(selection),
    Object.assign(Object.create({ ownerId: 7 }), { repos: selection.repos, maxRunsPerDay: 5 }),
    JSON.parse(`{"__proto__":{"ownerId":7},"repos":${JSON.stringify(selection.repos)},"maxRunsPerDay":5}`),
    Object.defineProperty({ ...selection }, 'ownerId', getter),
    Object.defineProperty({ ...selection }, 'note', { value: 'hidden' }),
    { ...selection, [Symbol('note')]: true },
    { ...selection, repos: { [first]: Object.defineProperty({ ...repo }, 'id', getter) } },
  ] as unknown[])
    assert.throws(() => githubSelection(value), refused);
  assert.deepEqual(githubSelection(JSON.parse(JSON.stringify(selection))), selection);
});

function setup(t: TestContext, kind = GITHUB_NOTICES) {
  const { store, clock, newId } = tempStore(t);
  const account = newId('acc');
  const space = 'work';
  const row = store.tx((tx) =>
    insertRow(tx, clock, {
      id: account,
      space,
      kind,
      label: 'Notices',
      state: 'ok',
      config: { ownerId: 7 },
      connection: { service: GITHUB_NOTICES, inForce: 2, use: 'read', since: clock.now(), deadlines: [] },
    }),
  );
  const signIn = store.readTx((r) => signInOf(r, row));
  const caller = new AbortController();
  const calls: string[] = [];
  const requests: string[] = [];
  const answers = [
    { full_name: first.toLowerCase(), id: 11, default_branch: 'main' },
    { full_name: second, id: 12, default_branch: 'release/v2' },
  ];
  const connections: Pick<Connections, 'use'> = {
    use(id, here, fn, signal, whose) {
      calls.push(id);
      assert.equal(here, space);
      assert.equal(whose, signIn);
      assert.equal(signal, caller.signal);
      return fn(
        {
          signal,
          entry: () => ['github', 'pat', 'made_up'].join('_'),
          token: () => assert.fail('unexpected token request'),
          claims: () => null,
        },
        caller.signal,
      );
    },
  };
  const parts: GitHubSelectionParts = {
    clock,
    store: () => store,
    connections: () => connections,
    http: {
      ask({ url, signal }) {
        assert.equal(signal, caller.signal);
        requests.push(url.pathname);
        const answer = answers.shift();
        return Promise.resolve({
          status: answer ? 200 : 404,
          headers: {},
          body: Buffer.from(JSON.stringify(answer ?? {})),
        });
      },
    },
  };
  const params: GitHubParams = { account, repos: [first, second], what: ['review_asked'] };
  const prepare = (input = params, here = space, choices?: GitHubChoices) =>
    prepareGitHubSelection(parts, input, here, caller.signal, choices);
  const update = (patch: RowPatch) => store.tx((tx) => changeRow(tx, clock, account, patch));
  return { store, update, params, prepare, calls, requests, answers, caller };
}

test('github.selection: only the dedicated sign-in supplies the owner and repository metadata', async (t) => {
  const { prepare, params, calls, requests, store } = setup(t);
  const prepared = await prepare();
  assert.deepEqual(calls, [params.account]);
  assert.deepEqual(requests, [`/repos/${first}`, `/repos/${second}`]);
  assert.deepEqual(prepared.selection, {
    ...selection,
    repos: { [first]: repo, [second]: { id: 12, defaultBranch: 'release/v2' } },
  });
  store.tx((tx) => prepared.recheck(tx));
});

test('github.options: what the owner chose is looked up with the repositories, and nothing else changes', async (t) => {
  const { prepare } = setup(t);
  const chosen = { maxRunsPerDay: 12, everyonesChecks: true } as const;
  const { selection: found } = await prepare(undefined, undefined, chosen);
  assert.deepEqual(found, {
    ...{ ownerId: 7, ...chosen },
    repos: { [first]: repo, [second]: { id: 12, defaultBranch: 'release/v2' } },
  });
});

test('github.selection: refuse supplied metadata and invalid names before borrowing credentials', async (t) => {
  const { prepare, params, calls } = setup(t);
  for (const input of [
    { ...params, selection },
    { ...params, ownerId: 7 },
    { ...params, repos: [] },
    { ...params, repos: [first, first.toLowerCase()] },
    { ...params, repos: [first, 'owner/..'] },
    { ...params, repos: Array.from({ length: 21 }, (_, i) => `owner/repo${i}`) },
  ])
    await assert.rejects(prepare(input), codeIs('invalid_argument'));
  assert.deepEqual(calls, []);
});

test('github.selection: no other space, kind, suite, service, write access or inactive account', async (t) => {
  const wrong = setup(t, 'mcp.github');
  await assert.rejects(wrong.prepare(), { reason: 'not_supported' });
  assert.deepEqual(wrong.calls, []);
  const { prepare, params, update, calls } = setup(t);
  await assert.rejects(prepare(params, 'personal'), codeIs('not_found'));
  for (const patch of [
    { paused: true },
    { paused: false, state: 'needs_sign_in' },
    { state: 'ok', connection: { use: 'read_write' } },
    { connection: { use: 'read', service: 'mcp.github' } },
    { connection: { service: GITHUB_NOTICES, suite: 'elsewhere' } },
    { connection: { suite: undefined, inForce: 0 } },
    { connection: { inForce: 2 }, config: { ownerId: null } },
  ] satisfies RowPatch[]) {
    update(patch);
    await assert.rejects(prepare(), XinuError);
  }
  assert.deepEqual(calls, []);
});

test('github.selection: no partial result for a missing, renamed or duplicate repository', async (t) => {
  for (const answer of [null, { full_name: 'different/name', id: 12 }, { full_name: second, id: 11 }]) {
    const { prepare, answers } = setup(t);
    answers.pop();
    if (answer) answers.push({ ...answer, default_branch: 'main' });
    await assert.rejects(prepare(), XinuError);
  }
});

test('github.selection: a changed sign-in or cancellation discards pending answers', async (t) => {
  const { prepare, update } = setup(t);
  const pending = prepare();
  update({ connection: { inForce: 3 } });
  await assert.rejects(pending, codeIs('superseded'));
  const cancelled = setup(t);
  const work = cancelled.prepare();
  cancelled.caller.abort();
  await assert.rejects(work, { name: 'AbortError' });
});

test('github.selection: recheck the owner, binding, slot and restore epoch when accepting', async (t) => {
  for (const patch of [{ config: { ownerId: 8 } }, { binding: 2 }, { connection: { inForce: 3 } }, null]) {
    const { prepare, store, update } = setup(t);
    const prepared = await prepare();
    if (patch) update(patch);
    else store.bumpEpoch('restore', 2);
    assert.throws(() => store.tx((tx) => prepared.recheck(tx)), codeIs('superseded'));
  }
});
