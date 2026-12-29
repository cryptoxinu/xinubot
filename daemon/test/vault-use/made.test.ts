import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { removeMade, standingIn } from '../../src/tools/shell/made.ts';

test('sink.command: whatever a command made or changed goes, a name and a link too, and the rest stays', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'xinu-made-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  const [files, tmp] = [join(root, 'files'), join(root, 'tmp')];
  mkdirSync(join(files, 'notes'), { recursive: true });
  mkdirSync(tmp);
  writeFileSync(join(files, 'kept'), 'as it was');
  writeFileSync(join(files, 'notes', 'changed'), 'before');
  const before = standingIn([files, tmp]);
  assert.deepEqual(removeMade([files, tmp], before), { files: 0, bytes: 0 });

  writeFileSync(join(files, 'notes', 'changed'), 'after it');
  mkdirSync(join(files, 'a-name', 'in-a-name'), { recursive: true });
  symlinkSync('a-target', join(tmp, 'link'));
  writeFileSync(join(tmp, 'new'), '1234');
  // The link is as long as what it leads to.
  assert.deepEqual(removeMade([files, tmp], before), { files: 3, bytes: 8 + 8 + 4 });
  assert.deepEqual(readdirSync(root, { recursive: true }).map(String).sort(), [
    'files',
    join('files', 'kept'),
    join('files', 'notes'),
    'tmp',
  ]);
  assert.equal(readFileSync(join(files, 'kept'), 'utf8'), 'as it was');
});
