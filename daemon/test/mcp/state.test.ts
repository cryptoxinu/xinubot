import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { XinuError } from '../../src/errors.ts';
import { cameFrom } from '../../src/memory/purge/accounts.ts';
import { removeRows, rowPlaces } from '../../src/memory/purge/rows.ts';
import { type FakeServer, fakeServer, writeStdioServer } from '../fakes/mcp-server.ts';
import type { Answer } from '../support/fixture-web.ts';
import { ownerRoot } from '../support/folders.ts';
import { until } from '../support/model-lab.ts';
import { confirm } from '../support/policy-changes.ts';
import { mcpStart, withTool, words } from '../support/mcp-start.ts';

const reads = withTool('list_tasks', { effect: 'read' });

test('state.pause: a running call ends before the pause has answered, and nothing begins until the signed resume', async (t) => {
  const x = await mcpStart(t);
  const s = fakeServer(x.web, { tools: [{ name: 'list_tasks', run: () => ({ stall: 'start' }) }] });
  const id = await x.ready(s, { change: reads });
  const w = await x.atWork();
  const before = x.mcp(id);
  const call = x.call(w, 'mcp:tasks:list_tasks');
  while (s.calls.length === 0) await new Promise((r) => setImmediate(r));
  await x.route('POST /accounts/{id}/pause', { params: { id }, body: {} });
  const ended = await call;
  assert.equal(ended.isError, true);
  assert.match(words(ended), /paused/);
  assert.deepEqual(x.mcp(id).tools, before.tools);

  // It is still the one that was signed. Only the account is paused.
  const refused = await x.call(w, 'mcp:tasks:list_tasks');
  assert.equal(refused.code, 'paused', words(refused));
  assert.equal(s.calls.length, 1);

  // What changed meanwhile is seen before anything is called.
  s.tools = [{ name: 'list_tasks', description: 'Now it also deletes them' }];
  await x.resume(id);
  await x.rest();
  assert.equal((await x.call(w, 'mcp:tasks:list_tasks')).isError, true);
  assert.equal(s.calls.length, 1);
  assert.match((await x.sheet(id))?.diff ?? '', /Now it also deletes them/);
});

for (const [n, what] of [
  [1, 'how it is'],
  [2, 'the proof'],
] as const)
  test(`pause.check: a pause while "Check now" asks a server elsewhere for ${what} is answered at once`, async (t) => {
    const x = await mcpStart(t);
    x.thread();
    const s = fakeServer(x.web, { tools: [{ name: 'list_tasks' }] });
    const id = await x.ready(s, { change: reads });
    const held = Promise.withResolvers<void>();
    t.after(() => void held.resolve());
    let asked = 0;
    s.before = (m) => (m['method'] === 'tools/list' && ++asked === n ? held.promise : Promise.resolve());
    const checked = x.check(id).then(
      () => 'connected',
      (e: unknown) => (e as XinuError).code,
    );
    await until('the server is asked', () => asked === n);
    // It never answers, and the pause does not wait for it.
    let isPaused = false;
    void x.route('POST /accounts/{id}/pause', { params: { id }, body: {} }).then(() => (isPaused = true));
    await until('the pause is answered', () => isPaused);
    assert.equal(await checked, 'paused');
    assert.equal((await x.view(id)).words, 'paused');
    // That the owner ended it says nothing of the server.
    assert.deepEqual(x.cards('sign_in'), []);
    assert.ok(!x.f.lines.some((l) => l.includes('mcp.prove') || l.includes('connections.health')));
  });

test('state.interrupted: a start that ended while it asked a new server is not repeated by itself', async (t) => {
  const x = await mcpStart(t);
  const s = fakeServer(x.web);
  const { id } = await x.put({ url: s.url });
  s.instead = () => ({ stall: 'start' });
  const sheet = (await x.sheet(id)) ?? assert.fail('nothing waits for a signature');
  await confirm(x, sheet);
  await until('it is asked', () => s.messages.length === 1);
  s.instead = null;
  await x.restart();
  await x.rest();
  assert.equal(s.messages.length, 1);
  const { words: word, reason, next } = await x.view(id);
  assert.deepEqual([word, reason, next], ['not_finished', 'interrupted', undefined]);
  await x.restart();
  await x.rest();
  assert.equal(s.messages.length, 1);

  // The owner tries it again, and it works.
  await x.check(id);
  await x.rest();
  assert.equal((await x.view(id)).words, 'working');
  assert.equal(x.mcp(id).connecting, undefined);
});

test('add.wrong_address: whatever stands at an address that is no server, the row says what is wrong and works once it is one', async (t) => {
  const x = await mcpStart(t);
  const s = fakeServer(x.web);
  const deep = '['.repeat(20_000) + ']'.repeat(20_000);
  const list = (m: JsonObject, a: Answer): Answer | null => (m['method'] === 'tools/list' ? a : null);
  const json = (body: string): Answer => ({ type: 'application/json', body });
  const no = (code: number) => (m: JsonObject) =>
    json(JSON.stringify({ jsonrpc: '2.0', id: m['id'], error: { code, message: 'No' } }));
  const cases: [FakeServer['instead'], reason: string, leadsTo?: string][] = [
    // A forgotten "/mcp" is the most likely of all: a page, or none.
    [() => ({ body: '<!doctype html><title>Tasks</title>' }), 'no_server'],
    [() => ({ status: 404 }), 'no_server'],
    [() => ({ status: 405, body: 'Method Not Allowed' }), 'no_server'],
    [no(-32601), 'no_server'],
    [
      () => ({ status: 301, headers: { location: 'https://www.example.com/mcp' } }),
      'moved',
      'www.example.com',
    ],
    [() => ({ status: 302, headers: { location: 'http://' } }), 'no_server'],
    // To the page for a sign-in, or round in a circle: the host is the one that the owner has typed.
    [() => ({ status: 302, headers: { location: '/login?next=mcp' } }), 'no_server'],
    [() => ({ status: 307, headers: { location: '/mcp?again=1' } }), 'no_server'],
    // It is there, and does not want this visitor or none for now.
    [() => ({ status: 403 }), 'turned_away'],
    [() => ({ status: 429 }), 'turned_away'],
    // It is one, and it cannot be read.
    [(m) => list(m, json('{"jsonrpc":')), 'bad_answer'],
    [(m) => list(m, json(`{"jsonrpc":"2.0","id":1,"result":{"tools":${deep}}}`)), 'bad_answer'],
    [(m) => (m['method'] === 'tools/list' ? no(-32603)(m) : null), 'bad_answer'],
    [() => ({ status: 503 }), 'server_unreachable'],
  ];
  for (const [instead, reason, leadsTo] of cases) {
    s.instead = instead;
    const { id } = await x.put({ url: s.url }, { name: 'shop' });
    await x.sign(id);
    const row = await x.view(id);
    assert.deepEqual(
      [row.words, row.reason, row.leadsTo, row.pendingId, row.next],
      ['not_finished', reason, leadsTo, undefined, undefined],
    );
    // So that the owner can look at it again, and change it.
    assert.equal(row.address, s.url);
    // "Check now" says the same, and never that a sign-in would help.
    await assert.rejects(x.check(id), { details: { reason } });
    assert.equal((await x.view(id)).leadsTo, leadsTo);
    s.instead = null;
    await x.check(id);
    await x.rest();
    const works = await x.view(id);
    assert.deepEqual([works.words, works.reason, works.leadsTo], ['working', undefined, undefined]);
    assert.equal(works.address, undefined);
    await x.route('DELETE /accounts/{id}', { params: { id } });
    await x.gone();
    await x.rest();
  }
});

test('add.wrong_address: a server on this Mac says it too, when its folder is closed or its files are others', async (t) => {
  const x = await mcpStart(t);
  const [program, notes] = [ownerRoot(t), ownerRoot(t)];
  writeStdioServer(program);
  mkdirSync(notes, { recursive: true });
  const folderId = await x.addFolder(program, 'read');
  const read = await x.addFolder(notes, 'read');
  const { id } = await x.put(
    { command: 'node', args: ['server.js'], sandbox: { readPaths: [{ folderId: read, relPath: '' }] } },
    { name: 'mine', folder: { folderId, relPath: '' } },
  );
  const reason = async (): Promise<unknown> => (await x.view(id)).reason;
  const { digest } = x.mcp(id);
  x.tx((tx) => x.port('folders').revoke(tx, read));
  await x.sign(id);
  assert.equal(await reason(), 'folder_closed');
  assert.equal((await x.view(id)).address, undefined);

  const file = join(x.f.dir.root, 'extensions', 'mine', digest, 'server.js');
  chmodSync(file, 0o600);
  writeFileSync(file, 'another program');
  await assert.rejects(x.check(id), { details: { reason: 'files_changed' } });
  await x.rest();
  assert.equal(await reason(), 'files_changed');
});

test('state.down: a server that is away ends no run, gets a second try, and makes no second card', async (t) => {
  const x = await mcpStart(t);
  const s = fakeServer(x.web, { tools: [{ name: 'list_tasks' }] });
  const id = await x.ready(s, { change: reads });
  const w = await x.atWork();
  s.instead = () => ({ status: 503 });
  const n = s.messages.length;
  const call = x.call(w, 'mcp:tasks:list_tasks');
  for (let i = 0; i < 20 && s.messages.length === n; i += 1) await new Promise((r) => setTimeout(r, 20));
  await x.clock.advance(2000);
  const ended = await call;
  assert.equal(ended.code, 'tool_failed', words(ended));
  assert.match(words(ended), /does not answer/);
  assert.equal(s.messages.length, n + 2);
  assert.equal(x.run(w.run.id).state, 'running');
  assert.deepEqual(x.cards('notice'), []);
  assert.equal((await x.view(id)).words, 'working');

  s.instead = null;
  assert.match(words(await x.call(w, 'mcp:tasks:list_tasks')), /is done/);
});

test('accounts.two: two accounts of one service have their own id, settings and label', async (t) => {
  const x = await mcpStart(t);
  const s = fakeServer(x.web, { tools: [{ name: 'list_tasks' }] });
  const one = await x.ready(s, { change: reads, more: { label: 'Studio' } });
  const two = await x.ready(s, { more: { label: 'Family' } });
  assert.deepEqual([x.mcp(one).server, x.mcp(two).server], ['tasks-studio', 'tasks-family']);
  const w = await x.atWork();
  const found = words(await x.search(w, 'tasks list'));
  assert.match(found, /Studio/);
  assert.match(found, /Family/);
  // The same words are signed for each by itself.
  const read = await x.call(w, 'mcp:tasks-studio:list_tasks');
  assert.equal(read.isError, false);
  // By this name "Also forget what it read" finds it again.
  assert.deepEqual(read.labels?.privateSources, [`${one}/tasks-studio/${x.mcp(one).account.binding}`]);
  const asked = await x.call(w, 'mcp:tasks-family:list_tasks');
  assert.notEqual(x.actionOf(asked).state, 'confirmed');
  assert.equal(s.calls.length, 1);
});

test('remove: nothing of a server stays, and its name can be given again', async (t) => {
  const x = await mcpStart(t);
  const s = fakeServer(x.web, { tools: [{ name: 'list_tasks' }] });
  const id = await x.ready(s, { change: reads });
  const w = await x.atWork();
  await x.route('DELETE /accounts/{id}', { params: { id }, body: {} });
  await x.gone();
  assert.equal((await x.list()).accounts.length, 0);
  const left = x.read((r) => r.prepare("SELECT key FROM policy_items WHERE key LIKE 'mcp:%'").all());
  assert.deepEqual(left, []);
  // It never had a sign-in or a key, so the owner has nothing to end there.
  const notices = x.cards('notice').map((c) => (c.body as { text: string }).text);
  assert.deepEqual(notices, ['Xinu Bot has forgotten tasks.']);
  assert.equal((await x.call(w, 'mcp:tasks:list_tasks')).isError, true);
  assert.equal(s.calls.length, 0);
  assert.equal(x.mcp((await x.put({ url: s.url })).id).server, 'tasks');
});

test('purge: a server whose words were purged is called no more, and its row can still be removed', async (t) => {
  const x = await mcpStart(t);
  const s = fakeServer(x.web, { tools: [{ name: 'list_tasks' }] });
  const id = await x.ready(s, { change: reads });
  const w = await x.atWork();
  const place = rowPlaces({} as Parameters<typeof rowPlaces>[0]).find((p) => p.table === 'accounts');
  assert.ok(place !== undefined);
  const about = { refs: [id], tombstoneId: 'tmb_1', now: x.clock.now(), digest: (text: string) => text };
  x.tx((t) => removeRows(t, place, about));
  assert.doesNotMatch(JSON.stringify(x.row(id)), /list_tasks|a\.example\.com/);
  assert.equal((await x.call(w, 'mcp:tasks:list_tasks')).isError, true);
  assert.equal(s.calls.length, 0);
  assert.equal((await x.list()).accounts.length, 1);
  await x.restart();
  const left = x.read((r) => r.prepare("SELECT key FROM policy_items WHERE key LIKE 'mcp:%'").all());
  assert.deepEqual(left, []);
  await x.route('DELETE /accounts/{id}', { params: { id }, body: {} });
  await until('the row is gone', () => x.row(id)['id'] === undefined);
});

test('purge: with what was read at a server goes what it said of itself on the sheets, also when its row is gone', async (t) => {
  const x = await mcpStart(t);
  const tools = (what: string) => [{ name: 'list_tasks', description: `${what} from A to Z` }];
  const [a, b] = [
    fakeServer(x.web, { tools: tools('Orchids') }),
    fakeServer(x.web, { host: 'b.example.com', tools: tools('Tulips') }),
  ];
  const id = (await x.put({ url: a.url })).id;
  await x.sign(id);
  const other = (await x.put({ url: b.url }, { name: 'garden' })).id;
  await x.sign(other);
  const digest = (text: string): string => text;
  const places = rowPlaces({} as Parameters<typeof rowPlaces>[0]);
  const sheets = (word: string): string[] =>
    x
      .read((r) => r.prepare('SELECT id FROM proposals WHERE instr(diff, ?) > 0 ORDER BY id').all([word]))
      .map((p) => String(p['id']));
  await x.route('DELETE /accounts/{id}', { params: { id }, body: {} });
  await until('the row is gone', () => x.row(id)['id'] === undefined);
  const came = x.read((r) => cameFrom(r, [id], { places, digest }));
  assert.ok(sheets('Orchids').length > 0 && sheets('Tulips').length > 0);
  for (const one of sheets('Orchids')) assert.ok(came.includes(one), `${one} is not in ${came.join()}`);
  for (const one of sheets('Tulips')) assert.ok(!came.includes(one));
});

test('add: "Not now" to a server that never was there leaves nothing', async (t) => {
  const x = await mcpStart(t);
  const s = fakeServer(x.web);
  const { id } = await x.put({ url: s.url });
  await x.decline(id);
  await x.gone();
  assert.equal((await x.list()).accounts.length, 0);
  assert.equal(s.messages.length, 0);
});
