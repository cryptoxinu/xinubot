import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fakeServer } from '../fakes/mcp-server.ts';
import { mcpStart, words } from '../support/mcp-start.ts';

test('add.two_signatures: nothing is asked before the first one, and no tool is there before the second', async (t) => {
  const x = await mcpStart(t);
  const s = fakeServer(x.web, {
    tools: [{ name: 'list_tasks', description: 'Lists the tasks' }, { name: 'send_note' }],
  });
  const { id, next } = await x.put({ url: s.url });
  assert.equal(next, 'signature');
  assert.equal(s.messages.length, 0);

  const first = await x.sheet(id);
  assert.match(first?.diff ?? '', /Address: https:\/\/a\.example\.com/);
  assert.match(first?.diff ?? '', /Sign-in: none/);
  await x.sign(id);
  // It is connected by itself, and its tools wait for a second signature.
  const connected = await x.view(id);
  assert.equal(connected.words, 'working', JSON.stringify(connected));
  assert.deepEqual(
    s.messages.map((m) => m.method),
    ['server/discover', 'tools/list'],
  );
  const w = await x.atWork();
  assert.doesNotMatch(words(await x.search(w, 'tasks list')), /mcp:tasks/);
  assert.equal((await x.call(w, 'mcp:tasks:list_tasks')).isError, true);
  assert.deepEqual(s.calls, []);

  const second = await x.sheet(id);
  assert.match(second?.diff ?? '', /Lists the tasks/);
  await x.sign(id, (i) =>
    i.key.endsWith(':list_tasks') ? { ...i, value: { ...i.value, effect: 'read' } } : i,
  );
  assert.equal(await x.sheet(id), null);
  const found = await x.search(w, 'tasks list');
  assert.match(words(found), /mcp:tasks:list_tasks/);
  assert.equal(found.labels?.untrusted, true);
  // What tells other people something begins switched off.
  assert.doesNotMatch(words(found), /send_note/);
  const done = await x.call(w, 'mcp:tasks:list_tasks');
  assert.match(words(done), /list_tasks is done/);
  assert.deepEqual([done.origin, done.labels?.untrusted, done.labels?.private], ['untrusted', true, true]);
  assert.equal(s.calls.length, 1);
});
