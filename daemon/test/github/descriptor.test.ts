import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { readDirectory } from '../../src/connections/directory.ts';
import { type Nameable, isNamedIn, nameables, serviceCalled } from '../../src/connections/names.ts';
import { descriptorNamed, faultsOf } from '../../src/connections/registry.ts';
import { draftOf } from '../../src/connections/renewal.ts';
import { rowOf } from '../../src/connections/rows.ts';
import { githubOwnerOf } from '../../src/connectors/github/descriptor.ts';
import { githubNoticesModule } from '../../src/connectors/github/module.ts';
import { listedId } from '../../src/mcp/descriptors.ts';
import type { Ask, Got } from '../../src/web/http.ts';
import { connectionsStart, refused } from '../support/connections-start.ts';

const service = 'github_notices';
const token = ['github', 'pat', 'made_up'].join('_');

function directoryGitHub(): Nameable {
  const entry = readDirectory().entries.find((e) => e.id === 'github');
  assert.ok(entry);
  return { id: listedId(entry.id), name: entry.name, aliases: entry.aliases, kinds: [], available: true };
}

/** `answers`: the owner of each sign-in that is looked up, 0 for one that ended. What else is read, GitHub gives or `refuses`. */
async function start(t: TestContext, answers: number[] = [], refuses: readonly string[] = [], repos = 1) {
  const sent: Ask[] = [];
  const reached: string[] = [];
  const http = {
    ask(q: Ask): Promise<Got> {
      const { pathname } = q.url;
      if (pathname !== '/user') {
        reached.push(pathname);
        const all = Array.from({ length: repos }, () => ({
          full_name: 'sample/outside-text',
          private: true,
        }));
        const body = Buffer.from(JSON.stringify(pathname === '/user/repos' ? all : []));
        const isRefused = refuses.some((end) => pathname.endsWith(end));
        return Promise.resolve({ status: isRefused ? 403 : 200, headers: {}, body });
      }
      sent.push(q);
      const id = answers.shift();
      assert.ok(id !== undefined, 'unexpected request');
      const body = Buffer.from(JSON.stringify({ id, login: 'outside text' }));
      return Promise.resolve({ status: id === 0 ? 401 : 200, headers: {}, body });
    },
  };
  const x = await connectionsStart(t, {
    fakes: false,
    more(h) {
      githubNoticesModule({ isOpen: true, http }).wire(h);
    },
  });
  const row = (id: string) => x.read((r) => rowOf(r, id));
  return { x, row, sent, reached };
}

test('github.discovery: with its switch off there are no notices, and nothing directs the owner to the MCP key', async (t) => {
  const x = await connectionsStart(t, { more: (h) => githubNoticesModule({ isOpen: false }).wire(h) });
  assert.equal(descriptorNamed(service), undefined);
  assert.ok(!(await x.list()).services.some((s) => s.id === service));
  const mcp = directoryGitHub();
  for (const text of ['GitHub notices', 'connect my Git Hub notices']) {
    assert.deepEqual(serviceCalled(text, [mcp]), { is: 'none', nearest: [] });
    assert.equal(isNamedIn(text, mcp, []), false);
  }
  assert.equal(isNamedIn('GitHub and GitHub notices', mcp, []), true);
});

test('github.discovery: only the full name offers the separate read-only key', async (t) => {
  const { x, sent } = await start(t);
  const { services } = await x.list();
  const d = services.find((s) => s.id === service);
  assert.ok(d);
  assert.deepEqual([d.route, d.signIn, d.can?.asks], ['built_in', 'key', []]);
  assert.deepEqual(
    d.entries?.map((e) => [e.name, e.secret]),
    [['token', true]],
  );
  const page = new URL(d.keyPage ?? '');
  assert.equal(page.origin + page.pathname, 'https://github.com/settings/personal-access-tokens/new');
  assert.equal(page.searchParams.get('actions'), 'read');
  assert.equal(page.searchParams.get('pull_requests'), 'read');
  assert.equal(page.searchParams.get('contents'), 'read');
  assert.deepEqual(faultsOf([service]), { faults: [], orphans: [] });
  const mcp = directoryGitHub();
  const [notices] = nameables([d]);
  assert.ok(notices);
  const both = [notices, mcp];
  for (const text of ['GitHub', 'my git hub account']) {
    assert.deepEqual(serviceCalled(text, both), { is: 'one', service: mcp });
    assert.deepEqual(serviceCalled(text, [notices]), { is: 'none', nearest: [] });
    assert.equal(isNamedIn(text, notices, []), false);
  }
  for (const text of ['GitHub notices', 'connect my Git Hub notices'])
    assert.deepEqual(serviceCalled(text, both), { is: 'one', service: notices });
  assert.equal(sent.length, 0);
});

test('github.identity: no MCP or suite credential can be used, even with a token entry', async (t) => {
  const { x, row, sent } = await start(t);
  const a = row((await x.add(service)).id);
  assert.ok(a.connection);
  const d = descriptorNamed(service);
  assert.ok(typeof d?.identity === 'function');
  const c = draftOf({ entries: { token } });
  assert.equal(await d.granted?.(a, c, null, 'read_write'), 'no');
  assert.throws(() => githubOwnerOf(a), refused('key_missing'));
  for (const other of [
    { ...a, kind: 'mcp' },
    { ...a, connection: { ...a.connection, service: 'mcp.github' } },
    { ...a, connection: { ...a.connection, suite: 'another' } },
  ]) {
    await assert.rejects(d.identity(other, c), refused('not_supported'));
    await assert.rejects(d.proof(other, c), refused('not_supported'));
    assert.equal(await d.health(other, c), 'not_supported');
    assert.throws(() => githubOwnerOf(other), refused('not_supported'));
  }
  assert.equal(sent.length, 0);
});

test('github.identity: one owner read per sign-in, with a separate key and no provider text', async (t) => {
  const { x, row, sent } = await start(t, [7, 7, 0]);
  const { id } = await x.add(service);
  assert.equal(row(id).kind, service);
  await assert.rejects(x.check(id), refused('key_missing'));
  await x.enter(id, { token: ['ghp', 'made_up'].join('_') });
  await assert.rejects(x.check(id), refused('key_rejected'));
  assert.equal(sent.length, 0);
  await x.enter(id, { token });
  const answer = await x.check(id);
  assert.equal(answer.status, 'connected');
  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.method, 'GET');
  assert.equal(sent[0]?.url.href, 'https://api.github.com/user');
  assert.equal(sent[0]?.headers?.['authorization'], `Bearer ${token}`);
  assert.deepEqual(githubOwnerOf(row(id)), { id: 7 });
  const current = row(id);
  for (const ownerId of [0, -1, 1.5, '7', null])
    assert.throws(() => githubOwnerOf({ ...current, config: { ownerId } }), refused('key_missing'));
  assert.deepEqual((await x.view(id)).bots, []);
  assert.deepEqual(x.keychain.bundle(id), { slots: { 1: { entries: { token } } } });
  const other = await x.add(service);
  await x.enter(other.id, { token: token + '_second' });
  await assert.rejects(x.check(other.id), refused('already_connected'));
  assert.equal(row(other.id).config['ownerId'], undefined);
  assert.ok(!x.written().includes(token));
  assert.ok(!x.written().includes('outside text'));
  await assert.rejects(x.check(id), refused('expired'));
  assert.ok(x.holds.on.has(id));
});

test('github.identity: a health check cannot switch the connected owner', async (t) => {
  const { x, row } = await start(t, [7, 9]);
  const { id } = await x.add(service);
  await x.enter(id, { token });
  await x.check(id);
  await assert.rejects(x.check(id), refused('key_rejected'));
  assert.equal(row(id).config['ownerId'], 7);
  assert.equal((await x.view(id)).words, 'needs_you');
});

test('github.identity: another owner gets a separate row only after the choice', async (t) => {
  const { x, row, sent } = await start(t, [7, 9]);
  const { id } = await x.add(service);
  await x.enter(id, { token });
  await x.check(id);
  await x.enter(id, { token: token + '_other' });
  const q = await x.check(id);
  assert.ok(q.status === 'pending_identity' && q.why === 'other_account');
  assert.equal(row(id).config['ownerId'], 7);
  await x.finish(id, { choiceId: q.choiceId, choice: 'move' });
  const other = (await x.list()).accounts.find((a) => a.id !== id && a.service === service);
  assert.ok(other);
  assert.equal(row(id).config['ownerId'], 7);
  assert.equal(row(other.id).config['ownerId'], 9);
  assert.equal(sent.length, 2);
});

test('github.reach: the connection test reads one thing of each kind, and says in plain words what the token lacks', async (t) => {
  const itemOf = async (...given: [string[]?, number?]) => {
    const { x, reached } = await start(t, [7], ...given);
    const { id } = await x.add(service);
    await x.enter(id, { token });
    const answer = await x.check(id);
    assert.ok(answer.status === 'connected');
    assert.ok(!x.written().includes('outside-text'));
    return { item: answer.proof?.item, reached };
  };
  const all = await itemOf();
  assert.equal(all.item, 'GitHub lets it read checks, pull requests and commits.');
  const at = '/repos/sample/outside-text';
  assert.deepEqual(all.reached, ['/user/repos', `${at}/actions/runs`, `${at}/pulls`, `${at}/commits`]);
  assert.equal((await itemOf(['/commits'])).item, 'At GitHub, let its token read: Contents.');
  // The longest line comes whole.
  assert.equal(
    (await itemOf(['/runs', '/pulls', '/commits'])).item,
    'At GitHub, let its token read: Actions, Pull requests, Contents.',
  );
  assert.equal((await itemOf([], 0)).item, 'Its token shows no repository. Choose some for it at GitHub.');
});
