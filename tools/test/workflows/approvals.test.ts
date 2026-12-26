import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';
import { ROOT } from '../../src/lib.ts';

interface Job {
  environment?: string;
  needs?: string | string[];
  permissions?: Record<string, string>;
  steps: { run?: string; env?: Record<string, string> }[];
}
interface Flow {
  jobs: Record<string, Job>;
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

test('approvals: a Mac is offered nothing before the checks have passed and the owner has said so', () => {
  const { jobs } = parse(readFileSync(join(ROOT, '.github/workflows/release-mac.yml'), 'utf8')) as Flow;
  // Nothing else makes a draft public, and it stands in a room of its own.
  const publishing = Object.entries(jobs).filter(([, job]) => /--draft=false/.test(JSON.stringify(job)));
  assert.deepEqual(
    publishing.map(([id, job]) => [id, job.environment, job.needs]),
    [['offer', 'offer', ['publish', 'release_check']]],
  );
  assert.deepEqual(
    Object.keys(jobs).filter((id) => jobs[id]?.environment === 'offer'),
    ['offer'],
  );
  const checked = jobs['release_check'];
  assert.deepEqual([checked?.environment, checked?.needs], [undefined, 'host_app']);
  assert.ok(checked?.steps.at(-1)?.run?.startsWith('node evals/update/release-check.ts '));
});
