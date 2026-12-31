import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LIMITS } from '../../src/bots/import/sorting.ts';
import { bringAgain, hasArchive, importStart, purge, talkOf } from '../support/import-lab.ts';
import { oldFolder, oldZip } from '../support/old-assistant.ts';
import { at } from '../support/race.ts';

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

test('chats.archives: resuming a work purge leaves an incomplete personal upload open', async (t) => {
  const x = await importStart(t);
  await bringAgain(x, { root: oldFolder(t, { 'sessions/work.jsonl': talkOf(2, 'work') }) });
  const [row] = x.d.rows('SELECT DISTINCT chat FROM imported_chats');
  assert.ok(row);
  const archive = await x.upload(
    oldZip({ 'sessions/personal.jsonl': talkOf(2, 'personal'), 'sessions/token-refresh.jsonl': talkOf(2) }),
  );
  const personal = await x.bring({ archive, space: 'personal' });
  assert.equal(personal.report.bySkip.sensitive_path, 1);
  at('purge_after_places', () => {
    throw new Error('interrupted after places');
  });
  await assert.rejects(
    x.d.host.port('purger').reapply({ refs: ['och:' + String(row['chat'])] }),
    /interrupted after places/,
  );
  assert.equal(x.count('SELECT count(*) FROM imported_chats'), 0);
  assert.deepEqual(hasArchive(x, archive), [1, true]);
  await x.d.stop();

  const y = await importStart(t, { root: x.d.root });
  assert.equal(y.count("SELECT count(*) FROM memory_audit WHERE op = 'purge_done'"), 1);
  assert.deepEqual(hasArchive(y, archive), [1, true]);
  assert.equal((await y.keepChats(personal.id)).report.chats?.kept, 1);
  assert.deepEqual(hasArchive(y, archive), [0, false]);
});
