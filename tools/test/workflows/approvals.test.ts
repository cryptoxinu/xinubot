import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';
import { ROOT } from '../../src/lib.ts';

interface Flow {
  jobs: Record<string, { environment?: string; steps: { run?: string; env?: Record<string, string> }[] }>;
}

for (const [file, room, signs] of [
  ['release-mac', 'release', 'host_app'],
  ['testflight', 'testflight', 'upload'],
] as const)
  test(`approvals: ${file} asks the owner once, and looks for the secrets before anything else`, () => {
    const { jobs } = parse(readFileSync(join(ROOT, `.github/workflows/${file}.yml`), 'utf8')) as Flow;
    // Each job in the room waits for an approval of its own.
    assert.deepEqual(
      Object.keys(jobs).filter((id) => jobs[id]?.environment === room),
      [signs],
    );
    const first = jobs[signs]?.steps[0];
    assert.deepEqual(first?.env, { XINU_SENTINEL: '${{ secrets.XINU_SENTINEL }}' });
    const look = (value: string) => {
      const env = { PATH: '/usr/bin:/bin', XINU_SENTINEL: value };
      const r = spawnSync('/bin/bash', ['-e', '-c', first.run ?? ''], { env, encoding: 'utf8' });
      return { status: r.status, said: r.stdout + r.stderr };
    };
    const there = 'c0ffee'.repeat(11).slice(0, 64);
    assert.deepEqual(look(there), { status: 0, said: '' });
    for (const wrong of ['', there.slice(1), `${there}0`, 'x'.repeat(64)]) {
      const { status, said } = look(wrong);
      assert.equal(status, 1);
      assert.match(said, new RegExp(`^::error::the environment "${room}" has no secrets\\n$`));
    }
  });
