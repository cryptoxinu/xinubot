import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { searchFolder } from '../../src/memory/purge/files.ts';
import { tempRoot } from '../support/temp-store.ts';

test('purge.files: a file that its program deletes during the search does not end the purge', async (t) => {
  const root = tempRoot(t);
  const folder = join(root, 'workspaces');
  mkdirSync(folder, { recursive: true });
  const [stays, going] = [join(folder, 'stays'), join(folder, 'going')];
  writeFileSync(stays, 'the word marzipan');
  const find = (text: unknown): string | null =>
    typeof text === 'string' && text.includes('marzipan') ? text : null;
  const search = () => searchFolder(root, { name: 'workspaces/' }, find, (x) => x);
  // Most rounds take it away between the look at its size and the reading.
  for (let round = 0; round < 200; round += 1) {
    writeFileSync(going, 'nothing');
    const [found] = await Promise.all([
      search(),
      stat(going).then(() => {
        rmSync(going);
      }),
    ]);
    assert.deepEqual(
      found.map((f) => f.ref),
      [`file:at:${Buffer.from('workspaces/stays').toString('hex')}`],
    );
  }
});
