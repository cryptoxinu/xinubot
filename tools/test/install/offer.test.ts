import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { ROOT } from '../../src/lib.ts';
import { checkAll, checkWorkflow } from '../../src/workflows.ts';
import { scratchDir } from '../helpers.ts';

test('only the single, active draft with every file of the signing job reaches the checks', (t) => {
  const root = scratchDir(t);
  const good = 'mac-v1.10.0\ttrue\tXinu Host 1.10.0';
  const fingerprint = createHash('sha256').update('image').digest('hex');
  const gh = join(root, 'gh');
  writeFileSync(
    gh,
    `#!/bin/bash
set -e
case "$1" in
run) mkdir "$RUNNER_TEMP/check"; echo "${fingerprint}  Xinu-Host.dmg" > "$RUNNER_TEMP/check/fingerprints";;
api) printf '%s\\n' "$NAMES";;
release) [[ $2 == download ]] || exit 1
 mkdir "$RUNNER_TEMP/out"
 printf %s "$IMAGE" > "$RUNNER_TEMP/out/Xinu-Host.dmg"
 [ -z "$OTHER" ] || touch "$RUNNER_TEMP/out/more"
 echo "private output" >&2;;
*) exit 1;;
esac`,
    { mode: 0o755 },
  );
  for (const [i, change] of [
    {},
    { NAMES: '' },
    { NAMES: good + ' (ended)' },
    { NAMES: good + '\n' + good },
    { NAMES: good.replace('true', 'false') },
    { IMAGE: 'other' },
    { OTHER: 'yes' },
  ].entries()) {
    const folder = join(root, String(i));
    mkdirSync(folder);
    const r = spawnSync('/bin/bash', ['scripts/read-draft.sh', '12'], {
      cwd: ROOT,
      encoding: 'utf8',
      env: {
        PATH: root + ':/usr/bin:/bin',
        GITHUB_REF_NAME: 'mac-v1.10.0',
        GITHUB_REPOSITORY: 'example/app',
        RUNNER_TEMP: folder,
        IMAGE: 'image',
        NAMES: good,
        ...change,
      },
    });
    assert.equal(r.status === 0, i === 0, String(i));
    assert.equal(r.stdout + r.stderr, '');
  }
});

test('public workflows keep Mac releases as drafts and expose only unsigned inputs and fingerprints', () => {
  assert.deepEqual(
    checkAll(ROOT).filter((f) => f.rule === 'release-privacy'),
    [],
  );
  const mac = '.github/workflows/release-mac.yml';
  const source = readFileSync(join(ROOT, mac), 'utf8');
  for (const change of [
    source.replace('--draft --verify-tag', '--verify-tag'),
    source.replaceAll('exec >/dev/null 2>&1', ''),
    source.replace('actions/attest-build-provenance@', 'external/upload@'),
    source.replace('--draft --verify-tag', '--draft=false --verify-tag'),
    source.replace('path: ${{ runner.temp }}/fingerprints', 'path: ${{ runner.temp }}/out'),
  ])
    assert.ok(checkWorkflow(mac, change).some((f) => f.rule === 'release-privacy'));
  for (const step of [
    'run: gh release edit tag --latest',
    'run: codesign --sign name file\n      - uses: actions/upload-artifact@v7\n        with:\n          path: build',

    'run: gh api -X POST repos/a/b/releases',
    'uses: someone/gh-release@v1',
    'uses: actions/upload-artifact@v7\n        with:\n          path: build/Xinu.ipa',
    'run: gh release download tag\n      - uses: actions/upload-artifact@v7\n        with:\n          path: out',
  ]) {
    const example = `jobs:\n  job:\n    steps:\n      - ${step}\n`;
    assert.ok(
      checkWorkflow('another.yml', example).some((f) => f.rule === 'release-privacy'),
      step,
    );
  }
});
