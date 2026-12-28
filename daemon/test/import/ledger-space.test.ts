import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LIMITS } from '../../src/bots/import/sorting.ts';
import { bringAgain, importStart, purge, talkOf } from '../support/import-lab.ts';
import { oldFolder } from '../support/old-assistant.ts';

test('chats.legacy: a personal message purge leaves the work probe allowance intact', async (t) => {
  const x = await importStart(t);
  const personal = oldFolder(t, { 'sessions/first.jsonl': talkOf(2) });
  await bringAgain(x, { root: personal, space: 'personal' });
  const [row] = x.d.rows('SELECT id, chat FROM imported_chats WHERE position = 1');
  assert.ok(row);
  // A legacy conversation has no opening index. A single purge leaves its space known.
  x.d.store.tx((tx) => tx.prepare('UPDATE import_items SET said_begins = NULL, said_family = NULL').run([]));
  await purge(x, String(row['id']));
  assert.equal(x.count('SELECT count(*) FROM import_items WHERE said_family IS NULL AND said_count = 2'), 1);

  const { chatsCounted } = LIMITS;
  t.after(() => void Object.assign(LIMITS, { chatsCounted }));
  Object.assign(LIMITS, { chatsCounted: 64_000 }); // 1,000 probes for unrelated openings.
  const conversations = Array.from({ length: 12 }, (_, id) => ({
    id,
    messages: [{ role: 'user', content: 'Q' }],
  }));
  const root = oldFolder(t, { 'sessions/2026-05-02.json': JSON.stringify({ conversations }) });
  const blocked = async (space: string): Promise<void> => {
    const { id, report } = await x.bring({ root, space });
    assert.equal((await x.list(id)).conversations, undefined);
    assert.equal(report.items[0]?.reason, 'over_limit');
    assert.match(report.items[0].notes.join(' '), /earlier deletions/);
  };
  await blocked('personal');
  const { id } = await x.bring({ root, space: 'work' });
  assert.equal((await x.list(id)).conversations?.count, 12);
  await x.keepChats(id);
  assert.equal(x.count("SELECT count(*) FROM imported_chats WHERE space = 'work'"), 12);
  assert.equal(x.count("SELECT count(*) FROM imported_chats WHERE space = 'personal' AND text <> ''"), 1);

  // With no surviving row the key could belong to either space.
  await purge(x, 'och:' + String(row['chat']));
  await blocked('work');
});
