import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { PROGRAMS, buildBundles } from '../../../tools/src/build.ts';

/** What only a test may have: the run that nobody asked for, the tools of the fixtures, and the places of a fault. */
const OURS = /startUnattended|fixture_\w+|XINU_FAULT\w*|XINU_EVALS_\w+|MovableClock/g;
/** The bundler writes the name of each file above its text. */
const FOREIGN = /^\/\/ (?:\.\.\/)*(?:evals|[\w-]+\/test)\/.*$/gm;

test('release.clean: what the owner runs holds no way to start a run unasked, no fixture tool and no planted fault', async (t) => {
  const outDir = mkdtempSync(join(tmpdir(), 'xinu-release-'));
  t.after(() => rmSync(outDir, { recursive: true }));
  await buildBundles({ kind: 'release', outDir });
  for (const { out } of PROGRAMS) {
    const code = readFileSync(join(outDir, out), 'utf8');
    assert.deepEqual([out, ...new Set(code.match(OURS)), ...(code.match(FOREIGN) ?? [])], [out]);
  }
  // The names of files are there to be looked at.
  assert.match(readFileSync(join(outDir, 'xinud.mjs'), 'utf8'), /^\/\/ (?:\.\.\/)*daemon\/src\/main\.ts$/m);
});
