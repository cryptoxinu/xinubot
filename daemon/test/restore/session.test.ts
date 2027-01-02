import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { filesIn } from '../../src/restore/session.ts';
import { tempRoot } from '../support/temp-store.ts';

test('restore.staging: the session lists only regular files with stored relative names', (t) => {
  const root = tempRoot(t);
  const blob = `blobs/${'a'.repeat(64)}.age`;
  mkdirSync(join(root, 'blobs'), { recursive: true });
  mkdirSync(join(root, 'ledger.age'));
  writeFileSync(join(root, blob), 'abc');
  writeFileSync(join(root, 'format.json'), '{}');
  writeFileSync(join(root, 'blobs', 'other.age'), 'other');
  writeFileSync(join(root, 'format.json.part'), 'partial');

  assert.deepEqual(
    filesIn(root).sort((a, b) => a.name.localeCompare(b.name)),
    [
      { name: blob, size: 3 },
      { name: 'format.json', size: 2 },
    ],
  );
});
