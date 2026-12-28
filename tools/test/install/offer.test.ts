import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { parse } from 'yaml';
import { ROOT } from '../../src/lib.ts';
import { endedName } from '../../src/owner-setup/github.ts';
import { scratchDir } from '../helpers.ts';

interface Flow {
  jobs: Record<string, { steps: { run?: string }[] }>;
}
const flow = parse(readFileSync(join(ROOT, '.github/workflows/release-offer.yml'), 'utf8')) as Flow;
const script = flow.jobs['offer']?.steps.at(-1)?.run ?? '';

const REPOSITORY = 'example/xinubot';
const list = (version: string): string => JSON.stringify({ host: { version } });
const SIGNED = { 'release.json': list('1.10.0'), 'Xinu-Host.dmg': 'image', 'Xinu-Install.dmg': 'kit' };

interface GitHub {
  /** What lies at the draft, where that is not what was signed. */
  draft?: Record<string, string>;
  /** The release that is offered now. */
  latest?: string;
  /** How the releases of this tag are called, when that is not one with its usual name. */
  names?: string[];
  /** What `latest` answers once the draft is public, one try after the other. The last one stays. */
  answers: (string | null)[];
}

/** Runs the last step of a release against a stand-in for GitHub that keeps its state in files. */
function offer(t: TestContext, hub: GitHub): { status: number | null; said: string; log: string[] } {
  const root = scratchDir(t);
  const at = (...p: string[]): string => join(root, ...p);
  for (const d of ['bin', 'out', 'draft', 'answers', 'tmp']) mkdirSync(at(d));
  for (const [name, text] of Object.entries(SIGNED)) writeFileSync(at('out', name), text);
  for (const [name, text] of Object.entries({ ...SIGNED, ...hub.draft }))
    writeFileSync(at('draft', name), text);
  hub.answers.forEach((text, i) => {
    if (text !== null) writeFileSync(at('answers', String(i + 1)), text);
  });
  writeFileSync(at('names'), (hub.names ?? ['Xinu Host 1.10.0']).map((name) => `${name}\n`).join(''));
  writeFileSync(at('latest'), hub.latest === undefined ? '' : `${hub.latest}\n`);
  const program = (name: string, text: string): void => {
    writeFileSync(at('bin', name), `#!/bin/bash\necho "${name} $*" >> '${at('log')}'\n${text}\n`);
    chmodSync(at('bin', name), 0o755);
  };
  program(
    'gh',
    `case "$1 $2" in
  'release download') cp '${root}'/draft/* "\${@: -1}" ;;
  'release list') case "$*" in
    *--exclude-drafts*) cat '${at('latest')}' ;;
    *) cat '${at('names')}' ;;
  esac ;;
  'release edit') : > '${at('public')}' ;;
  *) exit 1 ;;
esac`,
  );
  program(
    'curl',
    `[ -e '${at('public')}' ] || exit 22
n=$(($(cat '${at('tries')}' 2>/dev/null || echo 0) + 1)); echo "$n" > '${at('tries')}'
[ "$n" -le ${String(hub.answers.length)} ] || n=${String(hub.answers.length)}
[ -e '${root}'/answers/"$n" ] || exit 22
while [ "$1" != --output ]; do shift; done
cp '${root}'/answers/"$n" "$2"`,
  );
  program('sleep', '');
  const r = spawnSync('/bin/bash', ['-e', '-c', script], {
    encoding: 'utf8',
    env: {
      ...{ PATH: `${at('bin')}:/usr/bin:/bin`, RUNNER_TEMP: root, TMPDIR: at('tmp') },
      ...{ GITHUB_REF_NAME: 'mac-v1.10.0', GITHUB_REPOSITORY: REPOSITORY },
    },
  });
  const log = existsSync(at('log')) ? readFileSync(at('log'), 'utf8').trim().split('\n') : [];
  return { status: r.status, said: r.stdout + r.stderr, log };
}
const published = (log: string[]): string[] => log.filter((line) => line.startsWith('gh release edit'));

test('release.draft: the draft becomes the release that a Mac is offered, and is read back as a Mac does', (t) => {
  // GitHub answers with nothing, then with the one before, and only then with the new one.
  const { status, said, log } = offer(t, {
    latest: 'mac-v1.9.2',
    answers: [null, list('1.9.2'), SIGNED['release.json']],
  });
  assert.equal(status, 0, said);
  assert.match(said, /^version 1\.10\.0 is offered$/m);
  assert.deepEqual(published(log), ['gh release edit mac-v1.10.0 --draft=false --latest']);
  const asked = log.filter((line) => line.startsWith('curl '));
  assert.equal(asked.length, 3);
  // The address that an installed Xinu Host asks, from its own program.
  const fetch = readFileSync(join(ROOT, 'daemon/src/update/fetch.ts'), 'utf8');
  const manifest = /const MANIFEST = '([^']+)'/.exec(fetch)?.[1] ?? '';
  const address = /`(https:\/\/[^`]+\/latest\/[^`]+)\$\{MANIFEST\}`/.exec(fetch)?.[1] ?? '';
  assert.ok(manifest !== '' && address !== '');
  const url = `${address.replace('${repository}', REPOSITORY)}${manifest}`;
  for (const line of asked) {
    assert.ok(line.endsWith(` ${url}`), line);
    assert.doesNotMatch(line, /header|token|--user|netrc/i);
  }
});

test('release.draft: the first release has none before it, and the last step can be started again', (t) => {
  for (const latest of [undefined, 'mac-v1.10.0']) {
    const { status, said } = offer(t, {
      answers: [SIGNED['release.json']],
      ...(latest === undefined ? {} : { latest }),
    });
    assert.equal(status, 0, said);
  }
});

test('release.draft: it fails when a Mac that asks for the newest release gets another one', (t) => {
  for (const [answer, version] of [
    [list('1.9.2'), '1.9.2'],
    [null, 'unknown'],
    ['<html>', 'unknown'],
  ] as const) {
    const { status, said } = offer(t, { latest: 'mac-v1.9.2', answers: [answer] });
    assert.equal(status, 1);
    assert.ok(
      said.includes(`::error::a Mac that looks for the newest release gets version ${version} and`),
      said,
    );
    assert.doesNotMatch(said, /is offered$/m);
  }
});

test('release.draft: another file at the draft, or a newer release, and nothing is published', (t) => {
  const answers = [SIGNED['release.json']];
  const wrong: [Partial<GitHub>, RegExp][] = [
    [
      { draft: { 'Xinu-Host.dmg': 'another image' } },
      /does not hold the files that the release workflow has signed/,
    ],
    [{ draft: { 'more.dmg': 'one more' } }, /does not hold the files that the release workflow has signed/],
    [{ latest: 'mac-v1.11.0' }, /mac-v1\.11\.0 is offered already, and it is newer/],
    // Let go of, laid once more after that, and gone.
    [{ names: [endedName('1.10.0')] }, /this version was let go of/],
    [{ names: ['Xinu Host 1.10.0', endedName('1.10.0')] }, /this version was let go of/],
    [{ names: [] }, /this version was let go of/],
  ];
  for (const [change, why] of wrong) {
    const { status, said, log } = offer(t, { answers, ...change });
    assert.equal(status, 1);
    assert.match(said, why);
    assert.deepEqual(published(log), []);
  }
});
