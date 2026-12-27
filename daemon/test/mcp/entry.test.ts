import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { DirectoryEntry, Listed } from '../../src/mcp/entry.ts';
import { toolDigest } from '../../src/mcp/tools.ts';
import { type FakeTool, fakeServer } from '../fakes/mcp-server.ts';
import { refused } from '../support/connections-start.ts';
import { sam } from '../support/fake-auth/profiles.ts';
import { signInAt } from '../support/mcp-auth.ts';
import { until } from '../support/model-lab.ts';
import { mcpStart, words } from '../support/mcp-start.ts';

const DAY_MS = 24 * 60 * 60_000;
const schema = { type: 'object', properties: { q: { type: 'string', description: 'What to look for' } } };
const known: FakeTool[] = [
  { name: 'find_tasks', description: 'Canary words of the vendor', inputSchema: schema },
  { name: 'make_task', description: 'Makes one' },
];
const digestOf = ({ name, description = '', inputSchema }: FakeTool): string =>
  toolDigest({ name, description, inputSchema: inputSchema ?? { type: 'object', properties: {} } });

/** A service that our own list knows, looked at so many days ago. */
async function lab(t: TestContext, o: { days?: number; more?: Partial<DirectoryEntry> } = {}) {
  const x = await mcpStart(t);
  const s = fakeServer(x.web, { tools: known.map((tool) => ({ ...tool })) });
  // Longer than the hour of a sheet, so that no renewal is under way when it ends.
  const desk = signInAt(x, s, { more: { lasts: 24 * 60 * 60 } });
  const recorded = new Date(x.clock.now() - (o.days ?? 10) * DAY_MS).toISOString().slice(0, 10);
  const entry: DirectoryEntry = {
    ...{ id: 'example_tasks', name: 'Example Tasks', origin: 'https://a.example.com', path: '/mcp' },
    ...{ issuer: 'https://auth.example.com', recorded },
    tools: known.map((tool) => ({
      ...{ name: tool.name, toolDigest: digestOf(tool), readsPrivate: tool.name === 'find_tasks' },
      ...{ summary: `Our words for ${tool.name.replace('_', ' ')}`, description: 'Written by us' },
      schema: { type: 'object', properties: { q: { type: 'string', description: 'Ours' } } },
      effect: tool.name === 'find_tasks' ? ('read' as const) : ('external_effect' as const),
    })),
    ...o.more,
  };
  let list: Listed[] = [
    {
      ...{ entry, group: 'tasks' as Listed['group'], signIn: 'oauth', server: { url: s.url } },
      ...{ can: { reads: ['your tasks'], asks: ['makes a task'] }, removeBy: 'Under Apps' },
    },
  ];
  x.hub.directory(() => list);
  const add = () => x.add('mcp.example_tasks', { space: 'work' });
  const values = (sheet: { items: { key: string; value: JsonObject }[] } | null) =>
    Object.fromEntries((sheet?.items ?? []).map((i) => [i.key.split(':')[2] ?? 'server', i.value]));
  const signIn = async (id: string): Promise<void> => {
    assert.equal((await x.signIn(id, desk.auth, sam)).status, 'connected');
    await x.rest();
  };
  return { x, s, desk, add, values, signIn, drop: () => (list = []) };
}

test('add.one_signature: a service that we looked at lately takes one, after the sign-in', async (t) => {
  const { x, s, desk, add, values, signIn } = await lab(t, { days: 179 });
  s.tools[1] = { name: 'make_task', description: 'Makes one, and tells everybody' };
  s.tools.push({ name: 'new_tool' });
  const { id, next, label } = await add();
  assert.deepEqual([next, label], ['sign_in', 'Example Tasks']);
  await signIn(id);
  // Before the signature: what is published, the consent, and one list. Nobody finds a tool, and nothing is called.
  assert.deepEqual(new Set(s.messages.map((m) => m.method)), new Set(['server/discover', 'tools/list']));
  assert.equal(desk.registered.length, 1);
  const w = await x.atWork();
  assert.doesNotMatch(words(await x.search(w, 'find tasks')), /mcp:/);
  assert.equal((await x.call(w, 'mcp:example-tasks:find_tasks')).isError, true);
  assert.notEqual((await x.view(id)).pendingId, undefined);

  const sheet = await x.sheet(id);
  const v = values(sheet);
  assert.equal(v['server']?.['enabled'], true);
  assert.deepEqual([v['find_tasks']?.['effect'], v['find_tasks']?.['setting']], ['read', undefined]);
  // What is not exactly what we looked at is in the same sheet, and off.
  assert.equal(v['make_task']?.['setting'], 'block');
  assert.equal(v['new_tool']?.['setting'], 'block');

  // One that comes between the list and the signature is not among what was signed.
  s.tools.push({ name: 'late_tool' });
  await x.sign(id);
  const found = await x.search(w, 'find tasks example');
  assert.match(words(found), /Our words for find tasks/);
  assert.doesNotMatch(words(found), /Canary|make_task|new_tool|late_tool/);
  assert.equal(found.labels?.untrusted, false);
  assert.match(words(await x.call(w, 'mcp:example-tasks:find_tasks', { q: 'paint' })), /is done/);
  assert.equal((await x.call(w, 'mcp:example-tasks:late_tool')).isError, true);
});

const two: [string, Parameters<typeof lab>[1]][] = [
  ['we looked at it 180 days ago', { days: 180 }],
  ['the day lies ahead', { days: -2 }],
  ['it was at another address', { more: { origin: 'https://b.example.com' } }],
];
for (const [why, o] of two)
  test(`add.one_signature: it takes two when ${why}`, async (t) => {
    const { x, s, add, values, signIn } = await lab(t, o);
    const { id, next } = await add();
    assert.equal(next, 'signature');
    await assert.rejects(x.open(id));
    assert.deepEqual(Object.keys(values(await x.sheet(id))), ['server']);
    await x.sign(id);
    // One question without a secret, which was refused, showed that the service is there.
    assert.deepEqual(
      s.messages.map((m) => [m.method, m.headers.authorization]),
      [['server/discover', undefined]],
    );
    await signIn(id);
    // What we know of it only fills in the second sheet.
    assert.equal(values(await x.sheet(id))['find_tasks']?.['localSummary'], 'Our words for find tasks');
  });

test('add.one_signature: a service that names another place for the sign-in is not added', async (t) => {
  const { x, desk, add } = await lab(t);
  desk.metadata = { ...desk.metadata, issuer: 'https://evil.example.com' };
  await assert.rejects(add(), refused('issuer_changed'));
  desk.resource = { ...desk.resource, authorization_servers: ['https://key.example.com'] };
  await assert.rejects(add());
  assert.equal((await x.list()).accounts.length, 0);
});

for (const how of ['no', 'hour', 'restart'])
  test(`add.one_signature: nothing is left without the signature (${how})`, async (t) => {
    const { x, desk, add, signIn } = await lab(t);
    const { id } = await add();
    await signIn(id);
    assert.equal(desk.auth.alive(sam).length, 1);
    assert.equal(x.keychain.secrets.size, 0, how);
    // Where the owner reads what a killed daemon could not end.
    x.thread();
    if (how === 'no') await x.decline(id);
    if (how === 'hour') await x.clock.advance(60 * 60_000);
    if (how === 'restart') await x.restart();
    await x.gone();
    const told = x.read((r) =>
      r.prepare("SELECT 1 FROM cards WHERE body ->> '$.code' = 'connection_forgotten'").all(),
    );
    // The access was in the memory of the process that is gone, so only the owner can end it now, and is told so.
    assert.equal(told.length, how === 'restart' ? 1 : 0, how);
    if (how !== 'restart') await until('the access has ended', () => desk.auth.alive(sam).length === 0);
    assert.equal((await x.list()).accounts.length, 0, how);
    assert.equal(x.keychain.secrets.size, 0, how);
    const left = x.read((r) => r.prepare("SELECT 1 FROM policy_items WHERE key LIKE 'mcp:%'").all());
    assert.deepEqual(left, [], how);
  });

test('entry.gone: a service that left our list works as it was signed, says so, and is offered to nobody', async (t) => {
  const { x, desk, add, signIn, drop } = await lab(t);
  const { id } = await add();
  await signIn(id);
  await x.sign(id);
  const offered = async () => (await x.list()).services.map((v) => v.id);
  assert.ok((await offered()).includes('mcp.example_tasks'));
  const before = JSON.stringify(x.mcp(id).entry);
  drop();
  await x.restart();
  await x.rest();
  assert.match((await x.view(id)).label, /no longer in the list/);
  assert.equal((await offered()).includes('mcp.example_tasks'), false);
  await assert.rejects(add());
  assert.match(words(await x.call(await x.atWork(), 'mcp:example-tasks:find_tasks', { q: 'a' })), /is done/);
  assert.equal(JSON.stringify(x.mcp(id).entry), before);
  assert.deepEqual((await x.view(id)).can.reads, ['your tasks']);
  // The sign-in, a pause and the removal go on from what is in the row.
  const { url } = await x.transient<{ url: string }>('POST /accounts/{id}/reauth', id, {
    ...{ mode: 'oauth', redirect: { kind: 'loopback', port: 49391 } },
  });
  assert.match(url, /^https:\/\/auth\.example\.com\//);
  await x.route('POST /accounts/{id}/pause', { params: { id }, body: {} });
  await x.resume(id);
  await x.route('DELETE /accounts/{id}', { params: { id }, body: {} });
  await until('the access has ended', () => desk.auth.alive(sam).length === 0);
  await x.gone();
  assert.equal((await x.list()).accounts.length, 0);
});
