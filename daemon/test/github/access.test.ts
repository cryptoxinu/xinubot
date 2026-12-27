import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { changeRow, insertRow, signInOf } from '../../src/connections/rows.ts';
import type { Connections } from '../../src/connections/service.ts';
import { githubAccess } from '../../src/connectors/github/access.ts';
import { GITHUB_NOTICES } from '../../src/connectors/github/descriptor.ts';
import type { GitHubParams } from '../../src/connectors/github/source.ts';
import type { GitHubWatch } from '../../src/connectors/github/watcher.ts';
import { codeIs, tempStore } from '../support/temp-store.ts';

const repo = 'sample/project';
const other = 'example/other';
const metadata = { id: 11, defaultBranch: 'main' };
const unexpected = () => assert.fail('no access should be lent');

function setup(t: TestContext) {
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
  const approved: Pick<GitHubWatch, 'account' | 'space' | 'owner' | 'repos'> = {
    account,
    space,
    owner: { id: 7 },
    repos: { [repo]: metadata },
  };
  const stop = new AbortController();
  const caller = new AbortController();
  const calls: string[] = [];
  const connections: Pick<Connections, 'use'> = {
    use(id, here, fn, signal, whose) {
      calls.push(id);
      assert.equal(here, space);
      assert.equal(whose, signIn);
      assert.equal(signal, caller.signal);
      const end = AbortSignal.any([caller.signal, stop.signal]);
      return fn({ signal: end, entry: () => undefined, token: unexpected, claims: () => null }, end);
    },
  };
  const access = (selection: typeof approved | null) =>
    githubAccess({
      clock,
      http: { ask: () => assert.fail('unexpected network request') },
      store: () => store,
      connections: () => connections,
      approved: () => selection,
    });
  return { store, clock, access, approved, params, stop, caller, calls, space };
}

test('github.access: only the chosen repository and current sign-in are lent, for one call', async (t) => {
  const { access, approved, params, caller, calls, space } = setup(t);
  const answer = await access(approved)(
    params,
    space,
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
  const { access, approved, params, caller, calls, space } = setup(t);
  for (const selection of [
    null,
    { ...approved, account: 'another' },
    { ...approved, space: 'personal' },
    { ...approved, owner: { id: 8 } },
    { ...approved, repos: { [other]: metadata } },
    { ...approved, repos: { [repo]: metadata, [other]: { ...metadata, id: 12 } } },
    { ...approved, repos: { [repo]: { ...metadata, id: 0 } } },
    { ...approved, repos: { [repo]: { ...metadata, defaultBranch: '' } } },
  ]) {
    await assert.rejects(
      access(selection)(params, space, caller.signal, unexpected),
      codeIs('policy_blocked'),
    );
  }
  const aliases = { ...approved, repos: { [repo]: metadata, [other]: metadata } };
  await assert.rejects(
    access(aliases)({ ...params, repos: [repo, other] }, space, caller.signal, unexpected),
    codeIs('policy_blocked'),
  );
  assert.deepEqual(calls, []);
});

test('github.access: no other space, write access, directory service or suite', async (t) => {
  const { store, clock, access, approved, params, caller, calls, space } = setup(t);
  const account = access(approved);
  await assert.rejects(account(params, 'personal', caller.signal, unexpected), codeIs('not_found'));
  store.tx((tx) => changeRow(tx, clock, params.account, { connection: { use: 'read_write' } }));
  await assert.rejects(account(params, space, caller.signal, unexpected), codeIs('policy_blocked'));
  for (const connection of [
    { use: undefined, service: 'mcp.github' },
    { service: GITHUB_NOTICES, suite: 'another' },
  ]) {
    store.tx((tx) => changeRow(tx, clock, params.account, { connection }));
    await assert.rejects(account(params, space, caller.signal, unexpected), { reason: 'not_supported' });
  }
  assert.deepEqual(calls, []);
});

test('github.access: cancellation before lending and a pause during work both discard the result', async (t) => {
  const { access, approved, params, caller, calls, stop, space } = setup(t);
  const account = access(approved);
  const cancelled = { name: 'AbortError' };
  await assert.rejects(account(params, space, AbortSignal.abort(), unexpected), cancelled);
  assert.deepEqual(calls, []);
  await assert.rejects(
    account(params, space, caller.signal, ({ credentials }) => {
      stop.abort();
      assert.equal(credentials.signal?.aborted, true);
      assert.throws(() => credentials.entry('token'), codeIs('paused'));
      return Promise.resolve('too late');
    }),
    cancelled,
  );
  assert.deepEqual(calls, [params.account]);
});
