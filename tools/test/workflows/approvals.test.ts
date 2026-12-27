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
  const read = (file: string): Flow =>
    parse(readFileSync(join(ROOT, `.github/workflows/${file}.yml`), 'utf8')) as Flow;
  const [sign, offer] = [read('release-mac'), read('release-offer')];
  // Nothing else makes a draft public, and it stands in a room of its own. What signs cannot do it at all.
  const publishing = [sign, offer].map(({ jobs }) =>
    Object.entries(jobs)
      .filter(([, job]) => /draft=false/.test(JSON.stringify(job)))
      .map(([id, job]) => [id, job.environment, job.needs]),
  );
  assert.deepEqual(publishing, [[], [['offer', 'offer', 'release_check']]]);
  for (const [{ jobs }, rooms] of [
    [sign, []],
    [offer, ['offer']],
  ] as const)
    assert.deepEqual(
      Object.keys(jobs).filter((id) => jobs[id]?.environment === 'offer'),
      rooms,
    );
  // The check of all requirements is the last word of its job. The one that signs may wait for the trials by hand.
  const command =
    'scripts/release-check.sh "$RUNNER_TEMP/out" "$RUNNER_TEMP/evidence" "$GITHUB_REF_NAME" "$GITHUB_SHA" "$GITHUB_REPOSITORY"';
  for (const [{ jobs }, needs, last] of [
    [sign, 'release_facts', `${command} --before-trials`],
    [offer, ['signed', 'release_facts'], command],
  ] as const) {
    const checked = jobs['release_check'];
    assert.deepEqual([checked?.environment, checked?.needs], [undefined, needs]);
    assert.deepEqual(checked?.steps.at(-1), { run: last });
  }
});

test('approvals: a service that is not as recorded holds the release up, and can be asked again', () => {
  const text = readFileSync(join(ROOT, '.github/workflows/release-mac.yml'), 'utf8');
  assert.doesNotMatch(text, /continue-on-error/);
  const { jobs } = parse(text) as Flow;
  // A job of its own, so that "Re-run failed jobs" does not build everything anew.
  assert.equal(jobs['directory_probe']?.steps.at(-1)?.run, 'pnpm directory:probe');
  assert.ok(jobs['host_app']?.needs?.includes('directory_probe'));
});
