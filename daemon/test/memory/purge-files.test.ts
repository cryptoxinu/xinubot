import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { searchFolder } from '../../src/memory/purge/files.ts';
import { finderOf } from '../../src/memory/purge/texts.ts';
import { tempRoot } from '../support/temp-store.ts';

test('purge.files: a file that its program deletes during the search does not end the purge', async (t) => {
  const root = tempRoot(t);
  const folder = join(root, 'workspaces');
  mkdirSync(folder, { recursive: true });
  const [stays, going] = [join(folder, 'stays'), join(folder, 'going')];
  writeFileSync(stays, 'the word marzipan');
  const find = finderOf(['the word marzipan']);
  const search = () => searchFolder(root, { name: 'workspaces/' }, find, (x) => x);
  // Most rounds take it away between the look at its size and the reading.
  for (let round = 0; round < 200; round += 1) {
    writeFileSync(going, 'nothing');
    const [{ found }] = await Promise.all([
      search(),
      stat(going).then(() => {
        rmSync(going);
      }),
    ]);
    assert.deepEqual(
      found.map((f) => f.ref),
      ['file:workspaces/stays'],
    );
  }
});

test('purge.files: a folder that goes while it is walked ends nothing either', async (t) => {
  const root = tempRoot(t);
  const folder = join(root, 'workspaces');
  for (const n of ['a', 'b']) mkdirSync(join(folder, n), { recursive: true });
  for (const n of ['a', 'b']) writeFileSync(join(folder, n, 'x'), 'the word marzipan');
  const find = finderOf(['the word marzipan']);
  // Whichever comes first, the other one is gone when its turn comes.
  let first = '';
  const seen = (raw: Parameters<typeof find>[0]): string | null => {
    if (first === '') {
      first = String(raw).includes('/a/') ? 'a' : 'b';
      rmSync(join(folder, first === 'a' ? 'b' : 'a'), { recursive: true });
    }
    return find(raw);
  };
  const { found, unread } = await searchFolder(root, { name: 'workspaces/' }, seen, (x) => x);
  assert.deepEqual([found.map((f) => f.ref), unread], [[`file:workspaces/${first}/x`], []]);
});
