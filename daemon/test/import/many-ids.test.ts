import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Keys } from '../../src/bots/import/keys.ts';
import { type ImportLab, importStart, replay } from '../support/import-lab.ts';
import { until } from '../support/model-lab.ts';
import { oldFolder } from '../support/old-assistant.ts';

// A key that no conversation answers is looked for among every number that one could have had, for each opening and each
// name of it. That takes a minute or more, so these stand apart from the other branches.

const path = 'sessions/main.json';
const time = '2026-05-02T07:00:00Z';

/** The key of the third conversation that began like this. None of those that come here is that one. */
const unresolved = (x: ImportLab): string => {
  const opening = JSON.stringify(['main', time, 'owner', 'When is the tide?']);
  return x.d.store.readTx((r) => new Keys('', () => 0).of(r, '', opening + '2', 'chat:work'));
};
const brought = (x: ImportLab): number => x.count('SELECT count(*) FROM imported_chats');

test('chats.branches: an unresolved older key still leaves room for ten unrelated dated ids', async (t) => {
  const x = await importStart(t);
  const removed = unresolved(x);
  await replay(x, 'och:' + removed, [removed]);
  const conversations = Array.from({ length: 10 }, (_, id) => ({
    id,
    messages: [{ role: 'user', content: 'Q', timestamp: time }],
  }));
  const root = oldFolder(t, { [path]: JSON.stringify({ conversations }) });
  const { id, report } = await x.bring({ root });
  assert.equal(report.chats?.leftOut, 0);
  assert.equal((await x.list(id)).conversations?.count, 10);
  await x.keepChats(id);
  assert.equal(brought(x), 10);
});

test('chats.branches: eleven untimed ids in a dated file fit beside an unresolved key', async (t) => {
  const x = await importStart(t);
  const removed = unresolved(x);
  await replay(x, 'och:' + removed, [removed]);
  const conversations = Array.from({ length: 11 }, (_, id) => ({
    id,
    messages: [{ role: 'user', content: 'Q' }],
  }));
  const root = oldFolder(t, { 'sessions/2026-05-02.json': JSON.stringify({ conversations }) });
  // Each pass exhaustively checks three families of keys for every opening.
  const finish = (id: string): Promise<void> =>
    until(
      'the sparse import ends',
      () => x.count("SELECT count(*) FROM imports WHERE id = ? AND state = 'reading'", id) === 0,
      180_000,
    );
  const count = await x.d.phone.change('POST', '/imports', {
    kind: 'folder',
    input: { space: 'work', root },
  });
  const id = count['importId'];
  assert.ok(typeof id === 'string');
  await finish(id);
  assert.equal((await x.list(id)).conversations?.count, 11);
  const tap = await x.d.phone.change('POST', `/imports/${id}/keep`, { proposalIds: [], conversations: true });
  assert.ok(typeof tap['importId'] === 'string');
  await finish(tap['importId']);
  assert.equal(brought(x), 11);
});
