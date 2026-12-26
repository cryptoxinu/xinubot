import assert from 'node:assert/strict';
import { test } from 'node:test';
import { allServers } from '../../src/mcp/rows.ts';
import { lab } from '../support/directory-lab.ts';

const names = (x: Awaited<ReturnType<typeof lab>>['x']) => x.read((r) => allServers(r).map((s) => s.server));

test('directory.one_try: a service that is chosen twice, or twice at once, is one connection that nobody finished', async (t) => {
  const { x, add, signIn } = await lab(t);
  const [first, beside] = await Promise.all([add(), add()]);
  assert.equal(beside.id, first.id);
  assert.equal((await add()).id, first.id);
  await x.rest();
  assert.deepEqual(names(x), ['example-tasks']);
  assert.equal((await x.list()).accounts.length, 1);

  // Once it works, the same service is another connection. The names that were held for the others are free again.
  await signIn(first.id);
  await x.sign(first.id);
  assert.notEqual((await add()).id, first.id);
  assert.deepEqual(names(x), ['example-tasks', 'example-tasks-2']);
});

test('directory.one_try: an address that is typed twice is two servers', async (t) => {
  const { x, s } = await lab(t);
  s.instead = null;
  const first = await x.put({ url: s.url });
  const second = await x.put({ url: s.url });
  assert.notEqual(second.id, first.id);
  assert.equal(names(x).length, 2);
});
