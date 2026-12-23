import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildBundles } from '../../../tools/src/build.ts';

test('daemon.smoke: the bundled script answers --version', async (t) => {
  const outDir = mkdtempSync(join(tmpdir(), 'xinu-daemon-'));
  t.after(() => rmSync(outDir, { recursive: true, force: true }));
  await buildBundles({ kind: 'development', outDir });
  const out = execFileSync(process.execPath, [join(outDir, 'xinud.mjs'), '--version'], { encoding: 'utf8' });
  assert.match(out, /^xinud \d+\.\d+\.\d+ development ([0-9a-f]{40}|uncommitted)\n$/);
});
