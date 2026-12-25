import assert from 'node:assert/strict';
import { test } from 'node:test';
import { removeRows, rowPlaces } from '../../src/memory/purge/rows.ts';
import { fakeServer } from '../fakes/mcp-server.ts';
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
  assert.deepEqual([word, reason, next], ['not_finished', 'interrupted', 'signature']);
  await x.restart();
  await x.rest();
  assert.equal(s.messages.length, 1);

  // The owner tries it again, and it works.
  await x.check(id);
  await x.rest();
  assert.equal((await x.view(id)).words, 'working');
  assert.equal(x.mcp(id).connecting, undefined);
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
  assert.deepEqual(read.labels?.privateSources, [`${one}/tasks-studio`]);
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

test('add: "Not now" to a server that never was there leaves nothing', async (t) => {
  const x = await mcpStart(t);
  const s = fakeServer(x.web);
  const { id } = await x.put({ url: s.url });
  await x.decline(id);
  await x.gone();
  assert.equal((await x.list()).accounts.length, 0);
  assert.equal(s.messages.length, 0);
});
