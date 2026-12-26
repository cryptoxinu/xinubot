import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';
import { ROOT } from '../../src/lib.ts';
import { scratchDir } from '../helpers.ts';

interface Flow {
  jobs: Record<string, { steps: { run?: string }[] }>;
}

test('release-signing: a run that fails leaves the keychain search list as it was', (t) => {
  const root = scratchDir(t);
  const flow = parse(readFileSync(join(ROOT, '.github/workflows/release-mac.yml'), 'utf8')) as Flow;
  const script = flow.jobs['host_app']?.steps.find((s) => s.run?.includes('create-keychain'))?.run;
  assert.ok(script);
  const list = join(root, 'list');
  const before = '/a b/login.keychain-db\n/c/other.keychain-db\n';
  writeFileSync(list, before);
  // A stand-in that keeps the list in a file, so no keychain of this account is touched.
  const security = join(root, 'security');
  writeFileSync(
    security,
    `#!/bin/bash
[ "$1" = list-keychains ] || exit 0
if [ "\${4-}" != -s ]; then exec sed -e 's/^/    "/' -e 's/$/"/' '${list}'; fi
shift 4
printf '%s\\n' "$@" | tee '${list}' >> '${list}.all'
`,
  );
  chmodSync(security, 0o755);
  // There is no app to sign, so it ends right after it has changed the list.
  const env = { PATH: `${root}:/usr/bin:/bin`, RUNNER_TEMP: root, CERTIFICATE: '', CERTIFICATE_PASSWORD: '' };
  const r = spawnSync('/bin/bash', ['-c', script], {
    env: { ...env, PROFILE: '', NOTARY_KEY: '', TEAM: 'TEAM', PREFIX: 'org.example' },
    encoding: 'utf8',
  });
  assert.notEqual(r.status, 0);
  assert.match(readFileSync(`${list}.all`, 'utf8'), /release\.keychain-db/, r.stderr);
  assert.equal(readFileSync(list, 'utf8'), before);
});

test('release-signing: the names of the builder are secrets of the one job that signs', () => {
  const source = readFileSync(join(ROOT, '.github/workflows/release-mac.yml'), 'utf8');
  // A variable stands in the public log as it is.
  assert.doesNotMatch(source, /\bvars\./);
  const { jobs } = parse(source) as { jobs: Record<string, { needs?: string | string[] }> };
  const naming = Object.entries(jobs).filter(([, job]) => /XINU_(TEAM|PREFIX)/.test(JSON.stringify(job)));
  assert.deepEqual(
    naming.map(([id]) => id),
    ['host_app'],
  );
  // And nothing is signed before the app was asked the questions of memory.
  assert.deepEqual(jobs['host_app']?.needs, ['host_app_build', 'host_app_questions']);
});
