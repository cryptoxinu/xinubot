import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { changeRow, insertRow, type RowPatch, signInOf } from '../../src/connections/rows.ts';
import type { Connections } from '../../src/connections/service.ts';
import { githubAccess } from '../../src/connectors/github/access.ts';
import { GITHUB_NOTICES } from '../../src/connectors/github/descriptor.ts';
import type { GitHubEventWatch, GitHubParams } from '../../src/connectors/github/source.ts';
import type { GitHubWatch } from '../../src/connectors/github/watcher.ts';
import { automation } from '../support/automations.ts';
import { codeIs, tempStore } from '../support/temp-store.ts';

const repo = 'sample/project';
const other = 'example/other';
const metadata = { id: 11, defaultBranch: 'main' };
const unexpected = () => assert.fail('no access should be lent');

function setup(t: TestContext, status?: number) {
  const { store, clock, newId } = tempStore(t);
  const account = newId('acc');
  const space = 'work';
  const row = store.tx((tx) =>
    insertRow(tx, clock, {
      id: account,
      space,
      kind: GITHUB_NOTICES,
      label: 'Notices',
      state: 'ok',
      config: { ownerId: 7 },
      connection: { service: GITHUB_NOTICES, inForce: 2, since: clock.now(), deadlines: [] },
    }),
  );
  const signIn = store.readTx((r) => signInOf(r, row));
  const params: GitHubParams = { account, repos: [repo], what: ['review_asked'] };
  const trigger: GitHubEventWatch['trigger'] = {
    kind: 'event_source',
    source: {
      type: 'registered',
      name: 'github',
      params: {
        account,
        repos: [repo],
        what: 'review_asked',
        selection: { ownerId: 7, repos: { [repo]: metadata }, maxRunsPerDay: 5 },
      },
    },
    state: 'new_items',
    extract: { type: 'text' },
    cooldown: 0,
  };
  const a = automation({ trigger, prompt: 'Review', delivery: { space, notify: 'inbox' } });
  const w: GitHubEventWatch = { bot: 'primary', slug: a.slug, member: 0, space, a, trigger };
  const approved: GitHubWatch = {
    what: params.what,
    account,
    space,
    owner: { id: 7 },
    repos: { [repo]: metadata },
  };
  const stop = new AbortController();
  const caller = new AbortController();
  const calls: string[] = [];
  const failures: Parameters<Connections['reportFailure']>[] = [];
  const connections: Pick<Connections, 'use' | 'reportFailure'> = {
    reportFailure(...args) {
      failures.push(args);
    },
    use(id, here, fn, signal, whose) {
      calls.push(id);
      assert.equal(here, space);
      assert.equal(whose, signIn);
      assert.equal(signal, caller.signal);
      const end = AbortSignal.any([caller.signal, stop.signal]);
      const entry = () => (status === undefined ? undefined : ['github', 'pat', 'made_up'].join('_'));
      return fn({ signal: end, entry, token: unexpected, claims: () => null }, end);
    },
  };
  const access = (selection: GitHubWatch | null | (() => GitHubWatch | null)) =>
    githubAccess({
      clock,
      http: {
        ask() {
          assert.ok(status !== undefined, 'unexpected network request');
          return Promise.resolve({ status, headers: {}, body: Buffer.alloc(0) });
        },
      },
      store: () => store,
      connections: () => connections,
      approved: (_, given) => {
        assert.equal(given, w);
        return typeof selection === 'function' ? selection() : selection;
      },
    });
  const read = () =>
    access(approved)(params, w, caller.signal, ({ client, credentials }) =>
      client.repository(credentials, repo),
    );
  const update = (patch: RowPatch) => store.tx((tx) => changeRow(tx, clock, account, patch));
  return { store, update, access, approved, params, stop, caller, calls, w, failures, read };
}

test('github.access: a 401 reports the rejected slot once and still fails the read', async (t) => {
  const { read, params, failures } = setup(t, 401);
  await assert.rejects(read(), { reason: 'expired' });
  assert.deepEqual(failures, [[params.account, 'expired', undefined, 2]]);
});

test('github.access: repository, permission, rate and service errors do not expire an account', async (t) => {
  for (const [status, expected] of [
    [404, { code: 'not_found' }],
    [403, { reason: 'more_access_needed' }],
    [429, { code: 'provider_capacity' }],
    [503, { reason: 'server_unreachable' }],
  ] as const) {
    const { read, failures } = setup(t, status);
    await assert.rejects(read(), expected);
    assert.deepEqual(failures, []);
  }
});

test('github.access: a late 401 cannot hold a changed, restored or stopped account', async (t) => {
  const changes: Record<string, (s: ReturnType<typeof setup>) => void> = {
    switch: ({ update }) => update({ binding: 2 }),
    owner: ({ update }) => update({ config: { ownerId: 8 } }),
    signIn: ({ update }) => update({ connection: { inForce: 3 } }),
    restore: ({ store }) => store.bumpEpoch('restore', 2),
    pause: ({ stop }) => stop.abort(),
    cancel: ({ caller }) => caller.abort(),
  };
  for (const [name, change] of Object.entries(changes)) {
    const s = setup(t, 401);
    const pending = s.read();
    change(s);
    await assert.rejects(pending, { reason: 'expired' });
    assert.deepEqual(s.failures, [], name);
  }
});

test('github.access: only the chosen repository and current sign-in are lent, for one call', async (t) => {
  const { access, approved, params, caller, calls, w } = setup(t);
  const answer = await access(approved)(
    params,
    w,
    caller.signal,
    async ({ client, credentials, owner, repos }) => {
      assert.deepEqual(owner, { id: 7 });
      assert.deepEqual(repos, { [repo]: metadata });
      assert.equal(credentials.signal?.aborted, false);
      await assert.rejects(client.repository(credentials, other), codeIs('policy_blocked'));
      await assert.rejects(client.repository(credentials, repo), { reason: 'key_missing' });
      return { value: 42, signal: credentials.signal };
    },
  );
  assert.equal(answer.value, 42);
  assert.equal(answer.signal?.aborted, true);
  assert.deepEqual(calls, [params.account]);
});

test('github.access: a different account, space, owner or repository selection cannot borrow a key', async (t) => {
  const { access, approved, params, caller, calls, w } = setup(t);
  const invalid: (GitHubWatch | null)[] = [
    null,
    { ...approved, account: 'another' },
    { ...approved, what: ['check_failed'] },
    { ...approved, everyonesChecks: true },
    { ...approved, space: 'personal' },
    { ...approved, owner: { id: 8 } },
    { ...approved, repos: { [other]: metadata } },
    { ...approved, repos: { [repo]: metadata, [other]: { ...metadata, id: 12 } } },
    { ...approved, repos: { [repo]: { ...metadata, id: 0 } } },
    { ...approved, repos: { [repo]: { ...metadata, defaultBranch: '' } } },
  ];
  for (const selection of invalid) {
    await assert.rejects(access(selection)(params, w, caller.signal, unexpected), codeIs('policy_blocked'));
  }
  const aliases = { ...approved, repos: { [repo]: metadata, [other]: metadata } };
  await assert.rejects(
    access(aliases)({ ...params, repos: [repo, other] }, w, caller.signal, unexpected),
    codeIs('policy_blocked'),
  );
  assert.deepEqual(calls, []);
});

test('github.access: a changed owner in the same account cannot borrow a key', async (t) => {
  const { update, read, calls } = setup(t);
  update({ config: { ownerId: 8 } });
  await assert.rejects(read(), codeIs('policy_blocked'));
  assert.deepEqual(calls, []);
});

test('github.access: an approval or sign-in that changes during the call discards the answer', async (t) => {
  const { update, access, approved, params, caller, calls, w } = setup(t);
  let now: GitHubWatch | null = approved;
  const account = access(() => now);
  const changes: (() => unknown)[] = [
    () => (now = null),
    () => (now = { ...approved, repos: { [other]: metadata } }),
    () => update({ binding: 2 }),
  ];
  for (const change of changes) {
    now = approved;
    const answer = account(params, w, caller.signal, () => {
      change();
      return Promise.resolve('too late');
    });
    await assert.rejects(answer, codeIs('policy_blocked'));
  }
  assert.equal(calls.length, changes.length);
});

test('github.access: no other space, write access, directory service or suite', async (t) => {
  const { update, access, approved, params, caller, calls, w } = setup(t);
  const account = access(approved);
  const elsewhere = { ...w, space: 'personal' };
  await assert.rejects(account(params, elsewhere, caller.signal, unexpected), codeIs('not_found'));
  update({ connection: { use: 'read_write' } });
  await assert.rejects(account(params, w, caller.signal, unexpected), codeIs('policy_blocked'));
  for (const connection of [
    { use: undefined, service: 'mcp.github' },
    { service: GITHUB_NOTICES, suite: 'another' },
  ]) {
    update({ connection });
    await assert.rejects(account(params, w, caller.signal, unexpected), { reason: 'not_supported' });
  }
  assert.deepEqual(calls, []);
});

test('github.access: cancellation before lending and a pause during work both discard the result', async (t) => {
  const { access, approved, params, caller, calls, stop, w } = setup(t);
  const account = access(approved);
  const cancelled = { name: 'AbortError' };
  await assert.rejects(account(params, w, AbortSignal.abort(), unexpected), cancelled);
  assert.deepEqual(calls, []);
  await assert.rejects(
    account(params, w, caller.signal, ({ credentials }) => {
      stop.abort();
      assert.equal(credentials.signal?.aborted, true);
      assert.throws(() => credentials.entry('token'), codeIs('paused'));
      return Promise.resolve('too late');
    }),
    cancelled,
  );
  assert.deepEqual(calls, [params.account]);
});
