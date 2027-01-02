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
  steps: { run?: string; uses?: string; with?: Record<string, string>; env?: Record<string, string> }[];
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
  // Both workflows keep drafts private. Only the approval job can authorize a copy.
  const publishing = [sign, offer].map(({ jobs }) =>
    Object.entries(jobs)
      .filter(([, job]) => /draft=false/.test(JSON.stringify(job)))
      .map(([id, job]) => [id, job.environment, job.needs]),
  );
  assert.deepEqual(publishing, [[], []]);
  assert.equal(offer.jobs['offer']?.needs, 'release_check');
  assert.equal(offer.jobs['offer']?.steps.at(-1)?.with?.['name'], 'approved');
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
    [sign, 'host_app', `${command} --before-trials`],
    [offer, 'signed', command],
  ] as const) {
    const checked = jobs['release_check'];
    assert.deepEqual([checked?.environment, checked?.needs], [undefined, needs]);
    assert.deepEqual(checked?.steps.at(-1), { run: last });
    // Evidence counts for a day, and "Re-run failed jobs" keeps what a job that has passed made. So the check makes all of it
    // itself, and takes nothing from another job but the signed files.
    const steps = checked?.steps ?? [];
    const text = steps.map((s) => JSON.stringify(s));
    for (const maker of ['evidence-mac.ts', 'evidence-asked.ts'])
      assert.equal(text.filter((s) => s.includes(maker)).length, 1, maker);
    assert.ok(steps.some((s) => s.run === 'bash scripts/read-draft.sh "$SIGNED_BY"'));
    assert.ok(!steps.some((s) => s.uses?.includes('upload-artifact')));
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
