import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { shortOf } from '../../src/bots/import/chats/gone.ts';
import { Keys } from '../../src/bots/import/keys.ts';
import { LIMITS } from '../../src/bots/import/sorting.ts';
import type { PurgeEntry } from '../../src/ports.ts';
import { type ImportLab, bringAgain, importStart } from '../support/import-lab.ts';
import { oldFolder } from '../support/old-assistant.ts';

const path = 'sessions/main.json';
const time = '2026-05-02T07:00:00Z';
const question = 'When is the tide?';
const opening = JSON.stringify(['main', time, 'owner', question]);

function ordinal(x: ImportLab, n: number): string {
  return x.d.store.readTx((r) => new Keys('', () => 0).of(r, '', opening + (n || ''), 'chat:work'));
}

function file(...answers: string[][]): string {
  return JSON.stringify({
    conversations: answers.map((answer) => ({
      id: 'main',
      messages: [
        { role: 'user', content: question, timestamp: time },
        ...answer.map((content, i) => ({
          role: i % 2 === 0 ? 'assistant' : 'user',
          content,
          ...(content === 'Dusk.' ? { timestamp: '2026-05-03' } : {}),
        })),
      ],
    })),
  });
}

async function replay(x: ImportLab, ref: string, keys: string[], span: string): Promise<void> {
  const line: PurgeEntry = {
    v: 1,
    kind: 'purge',
    tombstoneId: 'tmb_01JZ0000000000000000000001',
    at: x.d.host.clock.now(),
    refs: [ref],
    digests: [`imported_chats:${keys.map(shortOf).sort().join('')}:${span}`],
    gitObjects: [],
    keepOldSets: false,
  };
  await x.d.host.port('revocationLedger').append(line);
  await x.d.host.port('purger').reapply(line);
}

test('chats.legacy: a retained answer across a sorted gap gets position two after restart', async (t) => {
  const before = await importStart(t);
  const first = ['Noon.', 'Which pier?', 'North pier.'];
  const root = oldFolder(t, { [path]: file(first) });
  await bringAgain(before, { root });
  writeFileSync(join(root, path), file(first, ['Later.'], ['Dusk.']));
  const { chatCount, chatsCounted } = LIMITS;
  t.after(() => void Object.assign(LIMITS, { chatCount, chatsCounted }));
  Object.assign(LIMITS, { chatCount: 1 });
  const count = await before.bring({ root });
  assert.equal(count.report.chats?.leftOut, 2);
  await before.keepChats(count.id);
  Object.assign(LIMITS, { chatCount });

  const blank = ordinal(before, 0);
  const sibling = ordinal(before, 2);
  const [row] = before.d.rows("SELECT id FROM imported_chats WHERE chat = ? AND text = 'Noon.'", blank);
  assert.ok(row);
  const other = oldFolder(t, { [path]: file(['Dusk.']) });
  await bringAgain(before, { root: other, space: 'personal' });
  // A backup with transcript digests but no opening marks. Migration 0209 leaves both families null.
  before.d.store.tx((tx) =>
    tx.prepare('UPDATE import_items SET said_begins = NULL, said_family = NULL').run([]),
  );
  await replay(before, String(row['id']), [blank], '1-1');
  await before.d.stop();
  const x = await importStart(t, { root: before.d.root });
  assert.equal(x.count('SELECT count(*) FROM import_items WHERE key = ?', ordinal(x, 1)), 0);
  assert.equal(x.count('SELECT count(*) FROM import_items WHERE said_family IS NULL AND said_count > 0'), 3);
  assert.equal(x.count("SELECT count(*) FROM imported_chats WHERE chat = ? AND text = 'Dusk.'", sibling), 1);
  // The identical transcript in another space must not prolong the search beyond the local keys.
  Object.assign(LIMITS, { chatsCounted: 64_000 });
  writeFileSync(join(root, path), file(['Dusk.', 'Which pier?']));
  await bringAgain(x, { root });
  assert.deepEqual(
    x.d
      .rows('SELECT position, text FROM imported_chats WHERE chat = ? ORDER BY position', sibling)
      .map((r) => [r['position'], r['text']]),
    [
      [0, question],
      [1, 'Dusk.'],
      [2, 'Which pier?'],
    ],
  );
  assert.equal(x.count("SELECT count(*) FROM imported_chats WHERE text = 'Noon.'"), 0);
  assert.equal(x.count("SELECT count(*) FROM imported_chats WHERE space = 'personal'"), 2);
  const linked = 'SELECT count(*) FROM import_items WHERE key = ? AND said_family = ?';
  assert.equal(x.count(linked, sibling, blank), 1);
});

test('chats.legacy: cached and indexed candidates share one allowance across files', async (t) => {
  const x = await importStart(t);
  await bringAgain(x, { root: oldFolder(t, { [path]: file(['Noon.'], ['Later.']) }) });
  const removed = [4, 6, 8].map((n) => ordinal(x, n));
  await replay(x, 'imp_01JZ0000000000000000000000', removed, '0-');
  const { chatCount } = LIMITS;
  t.after(() => void Object.assign(LIMITS, { chatCount }));
  // Five candidates fit once. Neither source alone would use up eight places in two files.
  Object.assign(LIMITS, { chatCount: 2 });
  const newest = 'sessions/2026-05-10.json';
  const older = 'sessions/2026-05-01.json';
  const root = oldFolder(t, { [newest]: file(['Noon.']), [older]: file(['Noon.']) });
  const { report } = await x.bring({ root });
  assert.equal(report.items.find((i) => i.source === newest)?.outcome, 'unchanged');
  const skipped = report.items.find((i) => i.source === older);
  assert.equal(skipped?.reason, 'over_limit');
  assert.match(skipped.notes.join(' '), /earlier deletions/);
});
