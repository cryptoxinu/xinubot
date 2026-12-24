import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { rest } from '../support/engine-start.ts';

test('rest.slow_read: it ends after a read that takes longer than its turns', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'xinu-rest-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // A pipe has nothing to read until somebody writes: the slow disk of this test.
  const pipe = join(dir, 'pipe');
  execFileSync('/usr/bin/mkfifo', [pipe]);
  let read = '';
  const reading = readFile(pipe, 'utf8').then((text) => (read = text));
  const atEnd = rest().then(() => read);
  for (let i = 0; i < 200; i++) await new Promise((resolve) => setImmediate(resolve));
  await writeFile(pipe, 'late');
  assert.equal(await atEnd, 'late');
  await reading;
});
