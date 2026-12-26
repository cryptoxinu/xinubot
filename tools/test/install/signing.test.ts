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
  const { jobs } = parse(source) as Flow & { jobs: Record<string, { needs?: string | string[] }> };
  const naming = Object.entries(jobs).filter(([, job]) => /XINU_(TEAM|PREFIX)/.test(JSON.stringify(job)));
  assert.deepEqual(
    naming.map(([id]) => id),
    ['host_app'],
  );
  // And nothing is signed before the app has come up in a trial and in a rescue, and was asked the questions of memory.
  assert.deepEqual(jobs['host_app']?.needs, ['host_app_build', 'host_app_questions']);
  const asked = (jobs['host_app_questions']?.steps ?? []).map((s) => s.run ?? '').join('\n');
  for (const what of ['update', 'memory'])
    assert.ok(asked.includes(`node evals/${what}/built-app.ts "`), what);
});

test('release-signing: what an installed Xinu Host fetches is what the job lays at the tag', () => {
  const source = readFileSync(join(ROOT, '.github/workflows/release-mac.yml'), 'utf8');
  const { jobs } = parse(source) as Flow;
  const all = (job: string): string => (jobs[job]?.steps ?? []).map((s) => s.run ?? '').join('\n');
  const fetch = readFileSync(join(ROOT, 'daemon/src/update/fetch.ts'), 'utf8');
  const name = (of: string): string => new RegExp(`const ${of} = '([^']+)'`).exec(fetch)?.[1] ?? '';
  const [image, list] = [name('IMAGE'), name('MANIFEST')];
  assert.ok(image !== '' && list !== '');
  assert.match(fetch, /PROOF = `\$\{IMAGE\}\.sigstore\.json`/);
  assert.match(fetch, /releases\/download\/mac-v\$\{r\.version\}\//);
  for (const laid of [
    `image="$out/${image}"`,
    `> "$out/${list}"`,
    `"$RUNNER_TEMP/out/${image}.sigstore.json"`,
  ])
    assert.ok(all('host_app').includes(laid), laid);
  assert.match(all('publish'), /gh release create "\$GITHUB_REF_NAME" --draft .*"\$RUNNER_TEMP"\/out\/\*$/ms);
  // And the app is told to look there.
  assert.match(all('host_app'), /XINU_REPOSITORY = %s\\n' "\$TEAM" "\$PREFIX" "\$GITHUB_REPOSITORY"/);
});
