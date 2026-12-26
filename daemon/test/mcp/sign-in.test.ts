import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { descriptorOfRow } from '../../src/mcp/descriptors.ts';
import { allServers } from '../../src/mcp/rows.ts';
import { type FakeServer, fakeServer, said } from '../fakes/mcp-server.ts';
import { refused } from '../support/connections-start.ts';
import { alex, sam } from '../support/fake-auth/profiles.ts';
import { named, signInAt, tokensOf } from '../support/mcp-auth.ts';
import { type McpTest, inTime, mcpStart, withTool, words } from '../support/mcp-start.ts';
import { until } from '../support/model-lab.ts';

const reads = withTool('list_tasks', { effect: 'read' });

/** The second server has its people sign in where the first one does. */
function alsoAt(x: McpTest, desk: ReturnType<typeof signInAt>, one: FakeServer, two: FakeServer): void {
  const body = { ...desk.resource, resource: two.url };
  x.web.set(`${two.host}/.well-known/oauth-protected-resource/mcp`, () => ({
    ...{ type: 'application/json', body: JSON.stringify(body) },
  }));
  two.instead = one.instead;
}

/** A server that wants a sign-in, up to its first signature. */
async function lab(t: TestContext, o: Parameters<typeof signInAt>[2] = {}) {
  const x = await mcpStart(t);
  const s = fakeServer(x.web, { tools: [{ name: 'list_tasks' }, { name: 'make_task' }] });
  const desk = signInAt(x, s, o);
  const { id, next } = await x.put({ url: s.url });
  assert.equal(next, 'signature');
  await x.sign(id);
  return { x, s, desk, id };
}

test('auth.mcp: before the first signature only what is published is read, and nothing registers', async (t) => {
  const x = await mcpStart(t);
  const s = fakeServer(x.web);
  const desk = signInAt(x, s);
  const { id, next } = await x.put({ url: s.url });
  assert.equal(next, 'signature');
  assert.ok(x.web.asked.every((a) => a.method === 'GET' && a.path.startsWith('/.well-known/')));
  assert.ok(x.web.asked.length <= 4);
  assert.match((await x.sheet(id))?.diff ?? '', /auth\.example\.com/);
  await assert.rejects(x.open(id));
  assert.deepEqual([desk.registered.length, s.messages.length], [0, 0]);

  await x.sign(id);
  assert.equal((await x.view(id)).next, 'sign_in');
  const { url } = await x.open(id);
  const asked = new URL(url).searchParams;
  // The token is for this server alone, and the way back is on this Mac.
  assert.equal(asked.get('resource'), s.url);
  assert.equal(asked.get('scope'), 'tasks.read');
  assert.match(asked.get('redirect_uri') ?? '', /^http:\/\/127\.0\.0\.1:\d+/);
  assert.equal(desk.registered.length, 1);
  assert.equal(s.messages.length, 0);

  assert.equal((await x.finish(id, desk.auth.consent(url, { as: sam }))).status, 'connected');
  await x.rest();
  assert.ok(tokensOf(s).every((token) => token !== ''));
  assert.equal((await x.view(id)).words, 'working');
  await x.sign(id, reads);
  assert.match(words(await x.call(await x.atWork(), 'mcp:tasks:list_tasks')), /is done/);
});

test('auth.mcp: a service that registers nobody by itself gets the app of the owner', async (t) => {
  const { x, desk, id } = await lab(t, { registers: false });
  // It is found out at the sign-in, which opens the guide in its place.
  await assert.rejects(x.open(id), refused('setup_incomplete'));
  assert.equal((await x.view(id)).next, 'guide');
  desk.auth.clients.set('my-app', null);
  await x.setUp(id, { client_id: 'my-app' });
  assert.equal((await x.view(id)).next, 'sign_in');
  assert.equal((await x.signIn(id, desk.auth, sam)).status, 'connected');
  assert.equal(desk.registered.length, 0);
});

test('auth.mcp: a tenant that says only under its own path how to sign in is signed in to, and renewed after a restart', async (t) => {
  const x = await mcpStart(t);
  const s = fakeServer(x.web, { tools: [{ name: 'list_tasks' }] });
  const host = 'auth.example.com/tenant';
  const desk = signInAt(x, s, { host });
  x.web.set(`${host}/.well-known/openid-configuration`, () => ({
    ...{ type: 'application/json', body: JSON.stringify(desk.metadata) },
  }));
  const { id } = await x.put({ url: s.url });
  await x.sign(id);
  assert.equal((await x.signIn(id, desk.auth, sam)).status, 'connected');
  await x.rest();
  await x.sign(id, reads);
  // Nothing in the memory of the new process says where a new token comes from.
  await x.restart();
  await x.rest();
  desk.auth.expire();
  assert.equal((await x.check(id)).status, 'connected');
  assert.equal(desk.auth.count.renewals, 1);
  assert.match(words(await x.call(await x.atWork(), 'mcp:tasks:list_tasks')), /is done/);
});

test('auth.mcp: a wrong issuer is refused, a missing one where the server promised to name itself', async (t) => {
  for (const saysIss of [true, false]) {
    const { x, desk, id, s } = await lab(t, { saysIss });
    const back = async (iss?: string) => {
      const { url } = await x.open(id);
      const answer: { state: string; iss?: string } = desk.auth.consent(url, { as: sam });
      delete answer.iss;
      return x.finish(id, { ...answer, ...(iss === undefined ? {} : { iss }) });
    };
    await assert.rejects(back('https://evil.example.com'), refused('issuer_changed'));
    if (saysIss) await assert.rejects(back(), refused('issuer_changed'));
    assert.deepEqual([desk.auth.count.exchanges, s.messages.length], [0, 0]);
    if (!saysIss) assert.equal((await back()).status, 'connected');
  }
});

test('auth.mcp: a server that names another place for the sign-in is stopped, and nothing goes there', async (t) => {
  const { x, desk, id, s } = await lab(t);
  await x.signIn(id, desk.auth, sam);
  await x.rest();
  await x.sign(id, reads);
  x.thread();
  desk.resource = { ...desk.resource, authorization_servers: ['https://own.example.com'] };
  const before = x.web.hits('own.example.com/authorize') + x.web.hits('own.example.com/token');
  await x.job('connections.health').catch(() => null);
  await assert.rejects(x.check(id));
  const now = await x.view(id);
  assert.equal(now.paused, true, JSON.stringify(now));
  assert.match(JSON.stringify(x.cards('notice')), /connection_moved/);
  assert.equal(x.web.hits('own.example.com/authorize') + x.web.hits('own.example.com/token'), before);
  assert.equal((await x.call(await x.atWork(), 'mcp:tasks:list_tasks')).isError, true);
  assert.deepEqual(s.calls, []);
});

test('auth.mcp: what a failed sign-in brought is ended, unless a server with the same sign-in works', async (t) => {
  const x = await mcpStart(t);
  const tools = [{ name: 'list_tasks' }];
  const [one, two] = [fakeServer(x.web, { tools }), fakeServer(x.web, { host: 'b.example.com', tools })];
  const desks = [signInAt(x, one), signInAt(x, two, { host: 'own.example.com' })] as const;
  const add = async (url: string, name: string): Promise<string> => {
    const { id } = await x.put({ url }, { name });
    await x.sign(id);
    return id;
  };
  const first = await add(one.url, 'tasks');
  await x.signIn(first, desks[0].auth, sam);
  const second = await add(two.url, 'notes');
  const well = two.instead;
  two.instead = () => ({ status: 500 });
  await assert.rejects(x.signIn(second, desks[1].auth, sam));
  // Nobody else signs in where the second one does, so nothing of the first is put at risk by the end of this access.
  assert.deepEqual([desks[1].auth.count.revocations, desks[1].auth.alive(sam).length], [2, 0]);
  assert.equal((await x.view(first)).note, undefined);

  two.instead = well;
  await x.signIn(second, desks[1].auth, sam);
  two.instead = () => ({ status: 500 });
  await assert.rejects(x.signIn(second, desks[1].auth, sam));
  assert.equal(desks[1].auth.count.revocations, 2);
  assert.match((await x.view(second)).note ?? '', /may still be listed at notes/);
  assert.equal((await x.view(first)).note, undefined);
});

for (const [how, program] of [
  ['one program', 'https://app.example.com/program.json'],
  ['a program each', undefined],
] as const)
  test(`remove.program: of two servers with one place to sign in and ${how}, one is removed`, async (t) => {
    const x = await mcpStart(t);
    x.thread();
    const tools = [{ name: 'list_tasks' }];
    const [one, two] = [fakeServer(x.web, { tools }), fakeServer(x.web, { host: 'b.example.com', tools })];
    // Whoever ends one access of a program there ends all that this person gave to it.
    const desk = signInAt(x, one, { more: { endsAll: true } });
    alsoAt(x, desk, one, two);
    if (program !== undefined) desk.auth.clients.set(program, null);
    const add = async (url: string, name: string): Promise<string> => {
      const config = { url, ...(program === undefined ? {} : { oauth: { clientId: program } }) };
      const { id } = await x.put(config, { name });
      await x.sign(id);
      assert.equal((await x.signIn(id, desk.auth, sam)).status, 'connected');
      await x.rest();
      return id;
    };
    const [first, second] = [await add(one.url, 'tasks'), await add(two.url, 'notes')];
    const isShared = program !== undefined;
    const said = (await x.view(first)).stays;
    if (isShared)
      assert.match(said ?? '', /still exists at tasks, .*; to end it yourself: on the page of the/);
    else assert.equal(said, undefined);

    await x.route('DELETE /accounts/{id}', { params: { id: first } });
    await until('it is gone', () => x.row(first)['id'] === undefined);
    assert.equal(x.keychain.bundle(first), null);
    assert.equal(desk.auth.alive(sam).length, isShared ? 2 : 1);
    if (isShared) assert.equal(desk.auth.count.revocations, 0);
    assert.equal((await x.check(second)).status, 'connected');

    assert.equal((await x.view(second)).stays, undefined);
    await x.route('DELETE /accounts/{id}', { params: { id: second } });
    await until('it is gone', () => x.row(second)['id'] === undefined);
    assert.equal(desk.auth.alive(sam).length, 0);
  });

test('auth.mcp: each server has its own access, also after a renewal and a restart', async (t) => {
  const x = await mcpStart(t);
  const tools = [{ name: 'list_tasks' }];
  const [one, two] = [fakeServer(x.web, { tools }), fakeServer(x.web, { host: 'b.example.com', tools })];
  // Both have their people sign in at one place.
  const desk = signInAt(x, one);
  const ids: string[] = [];
  for (const [s, name] of [[one, 'tasks'] as const, [two, 'notes'] as const]) {
    if (s === two) alsoAt(x, desk, one, two);
    const { id } = await x.put({ url: s.url }, { name });
    await x.sign(id);
    await x.signIn(id, desk.auth, sam);
    await x.rest();
    await x.sign(id, reads);
    ids.push(id);
  }
  const both = async (): Promise<void> => {
    // Two chats: one that has read something of the first server asks before it tells the second one anything.
    for (const name of ['tasks', 'notes']) {
      const w = await x.atWork({ thread: x.thread() });
      const c = await inTime(x, x.call(w, `mcp:${name}:list_tasks`));
      assert.match(words(c), /is done/);
      await w.end();
    }
    const [a, b] = [new Set(tokensOf(one)), new Set(tokensOf(two))];
    assert.ok(a.isDisjointFrom(b), 'a token of one server went to the other');
  };
  await both();
  const before = tokensOf(one).at(-1);
  desk.auth.expire();
  await both();
  assert.notEqual(tokensOf(one).at(-1), before);
  await x.restart();
  await x.rest();
  await both();
  assert.deepEqual(
    ids.map((id) => x.mcp(id).server),
    ['tasks', 'notes'],
  );
});

test('state.resume: a read waits for the sign-in and goes on after it, and an effect does not go out by itself', async (t) => {
  const { x, desk, id, s } = await lab(t, { more: named() });
  let done = 0;
  for (const tool of s.tools) tool.run = () => said(`${tool.name} ${String((done += 1))}`);
  await x.signIn(id, desk.auth, sam);
  await x.rest();
  await x.sign(id, reads);
  const w = await x.atWork();
  desk.auth.end(sam);
  const waits = await inTime(x, x.call(w, 'mcp:tasks:list_tasks'));
  assert.equal(waits.wait?.needs, 'sign_in', words(waits));
  assert.equal((await x.view(id)).words === 'working', false);
  assert.equal(done, 0);

  await x.signIn(id, desk.auth, sam);
  await x.rest();
  assert.match(words(await x.goOn(w, waits)), /list_tasks 1/);
  assert.equal(done, 1);

  const e = await x.atWork({ thread: x.thread() });
  const asked = await x.call(e, 'mcp:tasks:make_task');
  const action = x.actionOf(asked).id;
  desk.auth.end(sam);
  const stopped = await inTime(x, x.answer(e, asked));
  assert.equal(stopped.wait?.needs, 'sign_in', words(stopped));
  assert.equal(x.action(action).state, 'failed');
  await x.signIn(id, desk.auth, sam);
  await x.rest();
  // The model hears that nothing was done, and has to ask again.
  assert.match(words(await x.goOn(e, stopped)), /was not done/);
  assert.equal(done, 1);
});

test('identity.unknown: whoever signs in again unnamed may be somebody else, so what was let go asks again', async (t) => {
  const { x, desk, id, s } = await lab(t);
  await x.signIn(id, desk.auth, sam);
  await x.rest();
  await x.sign(id, withTool('list_tasks', { effect: 'read', setting: 'allow' }));
  // Here there is an access that a removal may leave at the service, so the owner is told where to end it.
  assert.match(descriptorOfRow(x.hub, x.mcp(id).account)?.removeBy ?? '', /on the page of the service/);
  const w = await x.atWork();
  await x.answer(w, await x.call(w, 'mcp:tasks:make_task'), 'always');
  assert.match(words(await x.call(w, 'mcp:tasks:list_tasks')), /is done/);
  const { binding } = x.mcp(id).account;

  const { url } = await x.transient<{ url: string }>('POST /accounts/{id}/reauth', id, {
    ...{ mode: 'oauth', redirect: { kind: 'loopback', port: 49391 } },
  });
  await x.finish(id, desk.auth.consent(url, { as: alex }));
  await x.rest();
  assert.ok(x.mcp(id).account.binding > binding);
  for (const name of ['mcp:tasks:make_task', 'mcp:tasks:list_tasks']) {
    const later = await x.atWork({ thread: x.thread() });
    const asks = await x.call(later, name);
    assert.equal(x.actionOf(asks).state, 'proposed', words(asks));
  }
  assert.equal(s.calls.length, 2);
  // The owner confirms that it still may, and then it does.
  assert.match((await x.sheet(id))?.diff ?? '', /list_tasks/);
});

test('identity.another: whoever is added beside the first is a server of their own, and neither takes from the other', async (t) => {
  const { x, desk, id, s } = await lab(t, { more: named() });
  await x.signIn(id, desk.auth, sam);
  await x.rest();
  await x.sign(id, withTool('list_tasks', { effect: 'read', setting: 'allow' }));
  const w = await x.atWork();
  await x.answer(w, await x.call(w, 'mcp:tasks:make_task'), 'always');
  await w.end();
  /** Who the server was last asked for a tool as. */
  const asWhom = () => {
    const token = (s.calls.at(-1)?.headers.authorization ?? '').replace(/^Bearer /, '');
    return desk.auth.grants.find((g) => g.access.has(token))?.person.id;
  };
  /** Both tools of Sam run, and nobody is asked. */
  const samsRun = async (): Promise<void> => {
    for (const tool of ['make_task', 'list_tasks']) {
      const later = await x.atWork({ thread: x.thread() });
      assert.match(words(await x.call(later, `mcp:tasks:${tool}`)), /is done/);
      assert.equal(asWhom(), sam.id);
      await later.end();
    }
  };
  await samsRun();

  // What Alex may see there is not what Sam may.
  const all = s.tools;
  s.tools = all.filter((y) => y.name === 'list_tasks');
  const { url } = await x.transient<{ url: string }>('POST /accounts/{id}/reauth', id, {
    ...{ mode: 'oauth', redirect: { kind: 'loopback', port: 49391 } },
  });
  const asked = await x.finish(id, desk.auth.consent(url, { as: alex }));
  if (asked.status !== 'pending_identity') assert.fail('nothing is asked');
  assert.equal(asked.why, 'other_account');
  s.tools = all;
  const added = await x.finish(id, { choiceId: asked.choiceId, choice: 'move' });
  assert.equal(added.status, 'connected');
  await x.rest();
  const servers = x.read((r) => allServers(r));
  assert.deepEqual(
    servers.map((y) => [y.server, y.label, y.account.connection?.shown]),
    [
      ['tasks', 'tasks', sam.email],
      ['tasks-2', 'tasks', alex.email],
    ],
  );
  const other = servers[1]?.id ?? '';

  // Nothing that was signed for Sam counts for Alex.
  assert.equal(x.mcp(other).tools, undefined);
  const before = s.calls.length;
  const early = await x.atWork({ thread: x.thread() });
  assert.equal((await x.call(early, 'mcp:tasks-2:list_tasks')).isError, true);
  assert.doesNotMatch(words(await x.search(early, 'list tasks')), /mcp:tasks-2/);
  assert.equal(s.calls.length, before);
  await early.end();
  await samsRun();

  await x.sign(other);
  assert.deepEqual(
    x.mcp(other).tools?.list.map((y) => y.name),
    ['list_tasks', 'make_task'],
  );
  await x.sign(other, reads);
  const theirs = await x.atWork({ thread: x.thread() });
  assert.match(words(await x.call(theirs, 'mcp:tasks-2:list_tasks')), /is done/);
  assert.equal(asWhom(), alex.id);
  assert.equal(x.actionOf(await x.call(theirs, 'mcp:tasks-2:make_task')).state, 'proposed');
  await theirs.end();

  await x.route('DELETE /accounts/{id}', { params: { id: other } });
  await until('it is gone', () => x.row(other)['id'] === undefined);
  await x.rest();
  await samsRun();
  assert.equal(await x.sheet(id), null);
});

test('identity.not_taken: whoever signs in and is not taken leaves nothing in the row of the first', async (t) => {
  const { x, desk, id, s } = await lab(t, { more: named() });
  // A server of before, which names each conversation.
  [s.era, s.session] = ['legacy', 'of-sam'];
  await x.signIn(id, desk.auth, sam);
  await x.rest();
  await x.sign(id, reads);
  const { tools } = x.mcp(id);
  const all = s.tools;
  const isSams = async (): Promise<void> => {
    await x.rest();
    const now = x.mcp(id);
    assert.deepEqual([now.tools, now.changed], [tools, undefined]);
    assert.equal(await x.sheet(id), null);
    assert.equal((await x.view(id)).words, 'working');
  };
  for (const [n, choice] of (['keep', 'cancel', null] as const).entries()) {
    // Another list each time: three of them within an hour would pause the connector of the first.
    s.tools = [{ name: 'list_tasks', description: `For Alex, ${String(n)}` }, { name: 'theirs_alone' }];
    s.session = 'of-alex';
    const { url } = await x.transient<{ url: string }>('POST /accounts/{id}/reauth', id, {
      ...{ mode: 'oauth', redirect: { kind: 'loopback', port: 49391 } },
    });
    const asked = await x.finish(id, desk.auth.consent(url, { as: alex }));
    if (asked.status !== 'pending_identity') assert.fail('nothing is asked');
    [s.tools, s.session] = [all, 'of-sam'];
    const since = s.messages.length;
    // Also while the owner thinks.
    assert.deepEqual(x.mcp(id).tools, tools);
    const chosen = { choiceId: asked.choiceId, choice: choice ?? 'keep' } as const;
    if (choice === null) await x.clock.advance(11 * 60_000);
    if (choice === 'keep') assert.equal((await x.finish(id, chosen)).status, 'connected');
    else await assert.rejects(x.finish(id, chosen));
    await isSams();

    const w = await x.atWork({ thread: x.thread() });
    assert.match(words(await inTime(x, x.call(w, 'mcp:tasks:list_tasks'))), /is done/);
    await w.end();
    const after = s.messages.slice(since);
    assert.ok(after.length > 0 && after.every((m) => m.headers['mcp-session-id'] !== 'of-alex'));
    await isSams();
  }

  // The same person is taken, and with them what the server offers now.
  s.tools = [...all, { name: 'new_tool' }];
  await x.signIn(id, desk.auth, sam);
  assert.deepEqual(
    x.mcp(id).tools?.list.map((y) => y.name),
    ['list_tasks', 'make_task', 'new_tool'],
  );
});

const q = { type: 'object', properties: { q: { type: 'string' } } };

/** Whoever signs in now, at a server that never says who it was. */
async function signInAgain(x: McpTest, id: string, desk: ReturnType<typeof signInAt>, as: typeof sam) {
  const { url } = await x.transient<{ url: string }>('POST /accounts/{id}/reauth', id, {
    ...{ mode: 'oauth', redirect: { kind: 'loopback', port: 49391 } },
  });
  await x.finish(id, desk.auth.consent(url, { as }));
  await x.rest();
}

test('identity.binding: a call that waits or is made again goes to the account that it was looked at for, or to none', async (t) => {
  const { x, desk, id, s } = await lab(t);
  s.tools = [{ name: 'list_tasks', inputSchema: q }];
  await x.signIn(id, desk.auth, sam);
  await x.rest();
  await x.sign(id, reads);
  const w = await x.atWork();
  const list = () => x.call(w, 'mcp:tasks:list_tasks', { q: 'told by sam' });

  // While it waits for the sign-in.
  desk.auth.end(sam);
  const waits = await inTime(x, list());
  assert.equal(waits.wait?.needs, 'sign_in', words(waits));
  const tries = s.calls.length;
  await signInAgain(x, id, desk, alex);
  assert.match(words(await x.goOn(w, waits)), /connected again. The call was not made/);
  assert.equal(s.calls.length, tries);

  // In the two seconds before the second try.
  const answers = s.instead;
  let isAway = true;
  s.instead = (m, a) =>
    isAway && m['method'] === 'tools/call' ? { status: 503 } : (answers?.(m, a) ?? null);
  const again = list();
  await until('the first try has failed', () => s.calls.length === tries + 1);
  await new Promise((r) => setTimeout(r, 20));
  isAway = false;
  await signInAgain(x, id, desk, sam);
  assert.match(words(await inTime(x, again)), /connected again. The call was not made/);
  assert.equal(s.calls.length, tries + 1);

  // Whoever asks anew is looked at anew.
  assert.match(words(await list()), /is done/);
});

test('identity.binding: another key while a call is under way ends it as well', async (t) => {
  const x = await mcpStart(t);
  const s = fakeServer(x.web, { tools: [{ name: 'list_tasks', inputSchema: q }] });
  const { id } = await x.put({ url: s.url, headers: { 'X-Api-Key': '' }, headerSecretKeys: ['X-Api-Key'] });
  await x.sign(id);
  await x.enter(id, { 'headers.X-Api-Key': 'a1b2c3a1b2c3a1b2c3' });
  await x.check(id);
  await x.rest();
  await x.sign(id, reads);
  let isAway = true;
  s.instead = (m) => (isAway && m['method'] === 'tools/call' ? { status: 503 } : null);
  const w = await x.atWork();
  const call = x.call(w, 'mcp:tasks:list_tasks', { q: 'told by sam' });
  await until('the first try has failed', () => s.calls.length === 1);
  await new Promise((r) => setTimeout(r, 20));
  isAway = false;
  await x.enter(id, { 'headers.X-Api-Key': 'd4e5f6d4e5f6d4e5f6' });
  await x.check(id);
  await x.rest();
  assert.match(words(await inTime(x, call)), /The call was not made/);
  assert.equal(s.calls.length, 1);
});

test('late_no: a call that comes back refused after another key was entered marks that one as nothing', async (t) => {
  const x = await mcpStart(t);
  const s = fakeServer(x.web, { tools: [{ name: 'list_tasks', inputSchema: q }] });
  const { id } = await x.put({ url: s.url, headers: { 'X-Api-Key': '' }, headerSecretKeys: ['X-Api-Key'] });
  await x.sign(id);
  const [one, two] = ['a1b2c3a1b2c3a1b2c3', 'd4e5f6d4e5f6d4e5f6'];
  let known = one;
  // Whoever has no key may read the list, as with many servers, so a check of it proves little.
  s.instead = (m, a) =>
    m['method'] === 'tools/call' && a.headers['x-api-key'] !== known ? { status: 401 } : null;
  await x.enter(id, { 'headers.X-Api-Key': one });
  await x.check(id);
  await x.rest();
  await x.sign(id, reads);

  const held = Promise.withResolvers<void>();
  t.after(() => void held.resolve());
  let isAsked = false;
  s.before = (m) => (m['method'] === 'tools/call' ? ((isAsked = true), held.promise) : Promise.resolve());
  const w = await x.atWork();
  const call = x.call(w, 'mcp:tasks:list_tasks', { q: 'a' });
  await until('the call is under way', () => isAsked);
  await x.enter(id, { 'headers.X-Api-Key': two });
  await x.check(id);
  await x.rest();
  known = two;
  held.resolve();
  await inTime(x, call);
  await x.rest();
  assert.deepEqual([(await x.view(id)).words, x.cards('sign_in')], ['working', []]);
  await w.end();

  // A "no" to the key in force is one, though the list can still be read.
  known = 'another';
  const later = await x.atWork({ thread: x.thread() });
  const waits = await inTime(x, x.call(later, 'mcp:tasks:list_tasks', { q: 'b' }));
  assert.equal(waits.wait?.needs, 'sign_in', words(waits));
  await until('the card', () => x.cards('sign_in').some((c) => c.state === 'open'));
  assert.equal((await x.view(id)).words, 'needs_you');
});

test('identity.binding: what a server published for one account is not told to the next', async (t) => {
  const { x, desk, id, s } = await lab(t);
  s.resources = [{ uri: 'note://one', name: 'Letter to sam', text: 'x' }];
  await x.signIn(id, desk.auth, sam);
  await x.rest();
  await x.sign(id, reads);
  const list = async () =>
    words(await x.call(await x.atWork({ thread: x.thread() }), 'mcp:tasks:resources', {}, 'list'));
  assert.match(await list(), /Letter to sam/);
  s.resources = [{ uri: 'note://two', name: 'Letter to alex', text: 'x' }];
  await signInAgain(x, id, desk, alex);
  const now = await list();
  assert.match(now, /Letter to alex/);
  assert.doesNotMatch(now, /sam/);
});

const beside: [query: string, signatures: string, named: boolean][] = [
  // The number of a project may be a key, so it is kept like one; the server says by itself that it wants a sign-in.
  ['project_ref=abcdefghijklmnopqrst', 'one signature', false],
  // This one is a key by its name. The server is asked with it first, and answers that it wants a sign-in as well.
  ['workspace_key=a1b2c3a1b2c3a1b2c3', 'two signatures', true],
];
for (const [query, how, isAsked] of beside)
  test(`add.pasted_key: a server that wants a sign-in beside what stands in its address gets both (${how})`, async (t) => {
    const x = await mcpStart(t);
    const s = fakeServer(x.web, { path: `/mcp?${query}` });
    const desk = signInAt(x, s);
    desk.resource = { ...desk.resource, resource: 'https://a.example.com/mcp' };
    const answers = s.instead;
    const metadata = 'https://a.example.com/.well-known/oauth-protected-resource/mcp';
    s.instead = (m, a) =>
      a.headers.authorization === undefined
        ? { status: 401, headers: { 'www-authenticate': `Bearer resource_metadata="${metadata}"` } }
        : (answers?.(m, a) ?? null);
    const { id } = await x.put({ url: s.url });
    await x.sign(id);
    assert.equal(s.messages.length > 0, isAsked);
    if (isAsked) {
      assert.match((await x.sheet(id))?.diff ?? '', /Sign-in at: https:\/\/auth\.example\.com/);
      await x.sign(id);
    }
    assert.equal((await x.view(id)).next, 'sign_in');
    assert.equal((await x.signIn(id, desk.auth, sam)).status, 'connected');
    await x.rest();
    await x.sign(id, reads);
    const call = async () =>
      words(await inTime(x, x.call(await x.atWork({ thread: x.thread() }), 'mcp:tasks:list_tasks')));
    assert.match(await call(), /is done/);
    // It is still there after a renewal of the token and after a new sign-in.
    desk.auth.expire();
    assert.match(await call(), /is done/);
    await signInAgain(x, id, desk, sam);
    await x.rest();
    assert.match(await call(), /is done/);
    assert.equal(x.written().includes(query.split('=')[1] ?? ''), false);
  });
