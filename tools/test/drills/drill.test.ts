import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { delimiter, join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { ROOT } from '../../src/lib.ts';
import { type Run, cleanEnv, scratchDir } from '../helpers.ts';

const SCRIPT = join(ROOT, 'scripts/drill.sh');
const COMMIT = 'ab'.repeat(20);
const STEPS: Readonly<Record<string, number>> = { 1: 9, 2: 8, 3: 6, 4: 6 };

function drill(words: readonly string[], input = '', path = ''): Run {
  const env = cleanEnv(path === '' ? {} : { PATH: `${path}${delimiter}${process.env['PATH'] ?? ''}` });
  const run = spawnSync('bash', [SCRIPT, ...words], { encoding: 'utf8', input, env });
  return { status: run.status ?? 1, output: run.stdout + run.stderr };
}
const asked = (number: string, out: string, version = '1.4.0', commit = COMMIT): string[] => [
  ...[number, '--version', version, '--commit', commit, '--out', out],
];
const record = (folder: string): string => {
  const [name = '', ...more] = readdirSync(folder);
  assert.deepEqual(more, []);
  return readFileSync(join(folder, name), 'utf8');
};

test('drill.record: a drill has passed only when every step was answered with that word', (t) => {
  for (const [number, steps] of Object.entries(STEPS)) {
    const whole = scratchDir(t);
    const all = drill(asked(number, whole), 'passed\n'.repeat(steps));
    assert.equal(all.status, 0, all.output);
    assert.match(record(whole), new RegExp(`^PASSED {6}drill ${number}, .*: ${steps} of ${steps} steps\\n`));

    const open = scratchDir(t);
    const one = drill(asked(number, open), `${'passed\n'.repeat(steps - 1)}yes\n`);
    assert.equal(one.status, 1, one.output);
    assert.match(
      record(open),
      new RegExp(`^NOT PASSED {2}drill ${number}, .*: 1 of ${steps} steps are open\\n`),
    );

    const left = scratchDir(t);
    const half = drill(asked(number, left), 'passed\n'.repeat(steps - 1));
    assert.equal(half.status, 1, half.output);
    assert.match(record(left), new RegExp(`^NOT PROVEN {2}drill ${number}, `));
  }
});

test('drill.asked_wrongly: nothing begins without a version, a commit and a folder', (t) => {
  const folder = scratchDir(t);
  for (const words of [
    [],
    ['5'],
    ['1'],
    asked('1', folder, 'new'),
    asked('1', folder, '1.4.0', 'main'),
    asked('1', join(folder, 'none')),
    [...asked('1', folder), '--more'],
    ['rehearse', '5'],
  ])
    assert.equal(drill(words, 'passed\n'.repeat(20)).status, 2, words.join(' '));
  assert.deepEqual(readdirSync(folder), []);
});

/** A Mac whose list of programs is this one. */
function macWith(t: TestContext, programs: string): string {
  const folder = scratchDir(t);
  for (const [name, says] of [
    ['uname', 'Darwin'],
    ['ps', programs],
  ] as const) {
    writeFileSync(join(folder, `${name}.txt`), `${says}\n`);
    writeFileSync(join(folder, name), `#!/bin/bash\ncat "$(dirname "$0")/${name}.txt"\n`);
    chmodSync(join(folder, name), 0o755);
  }
  return folder;
}

test('drill.quiet: it sees what runs from Xinu Host in this account, and nothing else', (t) => {
  const me = userInfo().uid;
  const host = '/Applications/Xinu Host.app/Contents/MacOS';
  const beside = [`${me + 1} ${host}/Xinu Host`, `${me} /usr/bin/ssh`, `${me} ${host}/xinu-stop`];
  assert.equal(drill(['quiet'], '', macWith(t, beside.join('\n'))).status, 0);
  const runs = drill(['quiet'], '', macWith(t, [...beside, `${me} ${host}/node`].join('\n')));
  assert.equal(runs.status, 1);
  assert.match(runs.output, /^1 program\(s\) of Xinu Host still run/);
});

test('drill.rehearse: every test that plays a drill is there', () => {
  const source = readFileSync(SCRIPT, 'utf8');
  const named = [
    ...source.matchAll(/(daemon\/test\/[a-z]+\/)(?:\{([a-z,-]+)\}|([a-z-]+))\.test\.ts/g),
  ].flatMap(([, folder = '', many, one]) =>
    (many ?? one ?? '').split(',').map((n) => `${folder}${n}.test.ts`),
  );
  assert.ok(named.length > 15);
  assert.deepEqual(
    named.filter((file) => !existsSync(join(ROOT, file))),
    [],
  );
});
