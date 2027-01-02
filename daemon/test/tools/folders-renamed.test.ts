import assert from 'node:assert/strict';
import { existsSync, mkdirSync, renameSync, rmdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { foldersStart } from '../support/folders.ts';
import { onMac } from '../../../tools/src/skips.ts';

// The owner gives a folder another name, or another place, inside one that is open for writing. What they said of it
// goes with it: a folder is known by the number that its disk gives it, and not only by its path.

const INNER = 'papers/mine/private';
const NAMES: readonly { how: string; from: string; to: string; now: string }[] = [
  { how: 'another name', from: INNER, to: 'papers/mine/diary', now: 'papers/mine/diary' },
  { how: 'only its capitals', from: INNER, to: 'papers/mine/Private', now: 'papers/mine/Private' },
  { how: 'another place', from: INNER, to: 'papers/old/private', now: 'papers/old/private' },
  { how: 'the one above it', from: 'papers/mine', to: 'papers/ours', now: 'papers/ours/private' },
];
type Said = 'taken back' | 'for reading only' | 'of another space' | 'for writing';

async function started(t: TestContext, said: Said) {
  const x = await foldersStart(t);
  const inner = x.make(INNER);
  x.make('papers/old');
  writeFileSync(join(inner, 'diary.txt'), 'a secret\n');
  const outer = await x.add(join(x.owner, 'papers'), 'write');
  const id = await x.add(inner, said === 'for reading only' ? 'read' : 'write', {
    space: said === 'of another space' ? 'home' : 'work',
  });
  if (said === 'taken back') x.p.tx((tx) => x.folders.revoke(tx, id));
  const w = await x.p.atWork();
  const at = (path: string): string => join(x.owner, path);
  return Object.assign(x, {
    ...{ inner, outer, id, at },
    rename: (from: string, to: string) => renameSync(at(from), at(to)),
    zone: (path: string) => x.guard.resolve(at(path), w.run.id),
    isClosed: (path: string) =>
      assert.throws(() => x.guard.resolve(at(path), w.run.id), { code: 'policy_blocked' }, path),
    holdsClosed: (path: string) => x.guard.holdsClosed(at(path), w.run.id),
  });
}

for (const said of ['taken back', 'for reading only', 'of another space'] as const)
  test(`folders.renamed: one ${said} stays that in an open folder`, async (t) => {
    for (const { how, from, to, now } of NAMES)
      await t.test(how, async (t) => {
        const x = await started(t, said);
        const held = x.folders.hold('work', [x.outer]);
        x.rename(from, to);
        x.isClosed(`${now}/diary.txt`);
        x.isClosed(`${now}/not/yet.txt`);
        assert.equal(x.holdsClosed(dirname(now)), true, 'nothing takes the folder around it as a whole');
        assert.equal(x.zone('papers/a.txt').zone, 'folder_write');
        x.folders.changed();
        assert.equal(held.signal.aborted, true, 'what was given the folder around it has lost it');

        // Another folder takes the old name. What was said of the first one does not go over to it alone.
        if (how !== 'only its capitals') {
          mkdirSync(x.inner, { recursive: true });
          x.p.tx((tx) => x.folders.tellMoved(tx));
          x.isClosed(`${now}/diary.txt`);
        }
        const again = await x.add(x.at(now), 'write');
        assert.deepEqual(
          [x.zone(`${now}/diary.txt`).zone, x.zone(`${now}/diary.txt`).folderId],
          ['folder_write', again],
          'until the owner signs it again',
        );
      });
  });

test('folders.renamed: one for writing goes by the folder around it, and by the last word of the owner', async (t) => {
  const x = await started(t, 'taken back');
  await x.add(x.inner, 'write');
  x.rename(INNER, 'papers/mine/diary');
  assert.equal(x.zone('papers/mine/diary/diary.txt').folderId, x.outer);
  assert.equal(x.zone('papers/mine/diary/diary.txt').zone, 'folder_write');
});

test('folders.renamed: one that nobody has looked at since an earlier version is known from the next look on', async (t) => {
  const x = await started(t, 'taken back');
  x.p.tx((tx) => tx.prepare('UPDATE folders SET file_no = NULL').run());
  x.p.tx((tx) => x.folders.tellMoved(tx));
  x.rename(INNER, 'papers/mine/diary');
  x.isClosed('papers/mine/diary/diary.txt');
});

test('folders.renamed: before that look its capitals do not matter where the disk does not mind them', async (t) => {
  const x = await started(t, 'taken back');
  if (!existsSync(x.at(INNER.toUpperCase().replace('PAPERS/MINE', 'papers/mine')))) {
    t.skip(onMac('this disk tells A from a'));
    return;
  }
  x.p.tx((tx) => tx.prepare('UPDATE folders SET file_no = NULL').run());
  x.rename(INNER, 'papers/mine/Private');
  x.isClosed('papers/mine/Private/diary.txt');
});

test('folders.renamed: one that was put back from a copy is known by its new number', async (t) => {
  const x = await started(t, 'for reading only');
  const numberOf = (): unknown =>
    x.p.read((r) => r.prepare('SELECT file_no FROM folders WHERE id = ?').get([x.id]))?.['file_no'];
  const was = numberOf();
  x.make('papers/copy');
  x.rename(INNER, 'papers/gone');
  x.rename('papers/copy', INNER);
  x.p.tx((tx) => x.folders.tellMoved(tx));
  assert.equal(numberOf(), was, 'the first one is still there');
  renameSync(x.at('papers/gone/diary.txt'), x.at(`${INNER}/diary.txt`));
  rmdirSync(x.at('papers/gone'));
  x.p.tx((tx) => x.folders.tellMoved(tx));
  assert.notEqual(numberOf(), was);
  x.rename(INNER, 'papers/mine/diary');
  x.isClosed('papers/mine/diary/diary.txt');
});
