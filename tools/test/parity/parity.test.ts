import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { runTool, scratchDir } from '../helpers.ts';

for (const script of ['check-seams.ts', 'check-parity.ts']) {
  test(`parity.stub_guard: ${script} passes now and fails once the Mac chat app exists`, (t) => {
    const now = runTool(script);
    assert.equal(now.status, 0, now.output);
    assert.match(now.output, /nothing to check yet/);
    const tree = scratchDir(t);
    mkdirSync(join(tree, 'apps/mac-client'), { recursive: true });
    assert.equal(runTool(script, [tree]).status, 0);
    writeFileSync(join(tree, 'apps/mac-client/project.yml'), 'name: X\n');
    assert.equal(runTool(script, [tree]).status, 1);
  });
}
