import assert from 'node:assert/strict';
import { test } from 'node:test';
import { memoryStart } from '../support/memory-start.ts';
import { DEVICE } from '../support/temp-store.ts';

const PATH = 'bots/primary/notes/work-boat.md';
const SAME = '## Hull\n\nThe hull was tarred at quokkatown.\n\n';
const note = (n: number, times = 2): string =>
  `---\nspace: work\norigin: agent\n---\n${SAME.repeat(times)}## Log\n\nVersion ${n} of the log.\n`;

test('notes.same_twice: of equal sections each has its row, however often the file changes, and none is left over', async (t) => {
  const x = await memoryStart(t);
  const rows = (): number => x.count('SELECT count(*) FROM chunks WHERE path = ?', PATH);
  const found = (): number => x.count("SELECT count(*) FROM recall_fts WHERE recall_fts MATCH 'quokkatown'");
  for (const n of [1, 2, 3, 4]) {
    x.put({ [PATH]: note(n) });
    assert.deepEqual([rows(), found()], [3, 2], `version ${n}`);
  }
  x.put({ [PATH]: note(4, 1) });
  assert.deepEqual([rows(), found()], [2, 1], 'one of the two is gone');
  x.put({ [PATH]: note(4) });
  x.put({ [PATH]: null });
  assert.deepEqual([rows(), found()], [0, 0]);
});

test('notes.left_over: rows of an older version beside those of the file go at the next start', async (t) => {
  const x = await memoryStart(t);
  x.put({ [PATH]: note(1) });
  const ids = (): unknown[] =>
    x.store.readTx((r) =>
      r
        .prepare('SELECT id FROM chunks WHERE path = ? ORDER BY n')
        .all([PATH])
        .map((c) => c['id']),
    );
  const before = ids();
  for (const n of [1, 2])
    x.tx((tx) =>
      tx
        .prepare(
          `INSERT INTO chunks (id, kind, scope, space, path, heading, text, origin, labels, file_sha, created_at)
           SELECT ?, kind, scope, space, path, heading, text, origin, labels, 'older', created_at FROM chunks WHERE id = ?`,
        )
        .run([`chk_${String(n).padStart(26, '0')}`, String(before[0])]),
    );
  assert.equal(ids().length, 5);
  await x.crash();
  await x.wait(1);
  assert.deepEqual(ids(), before);
});

const [BOAT, THEIRS] = [
  'spaces/work/notes/boat.md',
  'The hull was tarred at quokkatown by the brother of the smith.',
];
const brought = (text: string): string => `---\nspace: work\nimported_from: notes/boat.md\n---\n\n${text}\n`;
test('notes.whose: a note from outside stays that when the owner has changed a letter, at the next start and when it is taken back', async (t) => {
  const x = await memoryStart(t);
  const origins = (): Record<string, string> =>
    Object.fromEntries(
      x.store.readTx((r) =>
        r
          .prepare('SELECT heading, origin FROM chunks WHERE path = ? ORDER BY heading')
          .all([BOAT])
          .map((c) => [String(c['heading']), String(c['origin'])]),
      ),
    );
  x.put({ [BOAT]: brought(THEIRS) }, 'imported');
  assert.deepEqual(origins(), { '': 'imported' });

  const nearly = brought(THEIRS.replace('smith', 'smiths'));
  x.put({ [BOAT]: nearly });
  assert.deepEqual(origins(), { '': 'imported' });
  // What the owner writes below it is their own.
  x.put({ [BOAT]: `${nearly}\n## Mooring\n\nWe pay for the berth in March.\n` });
  assert.deepEqual(origins(), { '': 'imported', Mooring: 'owner' });

  x.tx((tx) => tx.prepare('DELETE FROM chunks WHERE path = ?').run([BOAT]));
  await x.crash();
  assert.deepEqual(origins(), { '': 'imported', Mooring: 'owner' });

  // The owner clears it, and takes that back.
  x.put({ [BOAT]: brought('Nothing is known of it.') });
  assert.deepEqual(origins(), { '': 'owner' });
  const home = x.port('homeRepo');
  const last = x.store.readTx((r) => home.lastChange(r, BOAT))?.changeId ?? assert.fail('no change');
  await home.revert(last, { kind: 'owner', deviceId: DEVICE });
  assert.deepEqual(origins(), { '': 'imported', Mooring: 'owner' });
});
