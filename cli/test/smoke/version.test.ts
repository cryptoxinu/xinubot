import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildBundles } from '../../../tools/src/build.ts';

test('cli.smoke: the bundled script answers --version', async (t) => {
  const outDir = mkdtempSync(join(tmpdir(), 'xinu-cli-'));
  t.after(() => rmSync(outDir, { recursive: true, force: true }));
  await buildBundles({ kind: 'development', outDir });
  const out = execFileSync(process.execPath, [join(outDir, 'xinu.mjs'), '--version'], { encoding: 'utf8' });
  assert.match(out, /^xinu \d+\.\d+\.\d+ development ([0-9a-f]{40}|uncommitted)\n$/);
});
