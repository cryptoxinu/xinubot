import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { parse } from 'yaml';
import { ROOT } from '../../src/lib.ts';
import { BYTES, KEPT, steps } from '../../src/stalls.ts';
import { cleanEnv, scratchDir } from '../helpers.ts';

/** What is done at these looks: the seconds of silence at each, with the app at work. */
const acts = (quiet: readonly number[], runs = true): string[] => {
  const next = steps();
  return quiet.map((q) => next(q, runs) ?? '-');
};

test('stalls: a silence is sampled, and again when it lasts; a short one leaves nothing', () => {
  assert.deepEqual(acts([1, 9, 10.9, 11, 13, 18, 21, 23, 80]), [
    '-',
    '-',
    '-',
    'first',
    '-',
    '-',
    'second',
    '-',
    '-',
  ]);
  assert.deepEqual(acts([12, 14, 1, 3]), ['first', '-', 'drop', '-']);
  assert.deepEqual(
    acts([12, 21, 1, 12, 21]),
    ['first', 'second', '-', 'first', 'second'],
    'each silence has its own',
  );
  assert.deepEqual(acts([19, 11.5, 12]), ['first', 'drop', 'first'], 'they spoke between two looks');
  assert.deepEqual(acts([30, 300], false), ['-', '-'], 'while the app is built nothing is silent');
});

test('stalls: short silences do not use up the places, and after the last place nothing more is kept', () => {
  const short = Array.from({ length: 40 }, () => [12, 1]).flat();
  const long = Array.from({ length: KEPT + 3 }, () => [12, 21, 1]).flat();
  const all = acts([...short, ...long]);
  assert.equal(all.filter((a) => a === 'second').length, KEPT);
  assert.equal(all.filter((a) => a === 'first').length, 40 + KEPT);
});

/** Programs under the names of others, before all others on the path. */
function stage(t: TestContext, programs: Record<string, string>): { home: string; env: NodeJS.ProcessEnv } {
  const home = scratchDir(t);
  mkdirSync(join(home, 'bin'));
  for (const [name, body] of Object.entries(programs)) {
    writeFileSync(join(home, 'bin', name), `#!/bin/bash\n${body}\n`);
    chmodSync(join(home, 'bin', name), 0o755);
  }
  return {
    home,
    env: cleanEnv({ PATH: `${join(home, 'bin')}:${process.env['PATH'] ?? ''}`, RUNNER_TEMP: home }),
  };
}

test('stalls: of a silence that lasts, the app, the system beside it and the last words stay, and no more', async (t) => {
  const { home, env } = stage(t, {
    pgrep: '[ "$1" = -nf ] && echo 41 || echo 42',
    // sudo -n sample <pid> 3 5 -file <file>, and sudo -n chmod a+rw <file>
    sudo: `[ "$2" = sample ] || exit 0; { echo "threads of $3"; head -c ${String(2 * BYTES)} /dev/zero; } > "$7"`,
  });
  const said = join(home, 'said');
  writeFileSync(said, 'Tap "part.safer"\nWait for the app to idle\n');
  const long = Date.now() / 1000 - 60;
  utimesSync(said, long, long);
  const child = spawn(process.execPath, [join(ROOT, 'tools/src/stalls.ts'), said, join(home, 'stalls')], {
    env,
  });
  t.after(() => child.kill());
  const last = join(home, 'stalls/1/springboard.txt');
  for (let i = 0; i < 300 && !(existsSync(last) && statSync(last).size === BYTES); i += 1) await sleep(100);
  const read = (name: string): string => readFileSync(join(home, 'stalls/1', name), 'utf8');
  assert.match(read('when.txt'), /load \d[^]*Wait for the app to idle/);
  for (const [name, pid] of [
    ['app-1.txt', 41],
    ['app-2.txt', 41],
    ['springboard.txt', 42],
  ] as const) {
    assert.ok(read(name).startsWith(`threads of ${String(pid)}\n`), name);
    assert.equal(statSync(join(home, 'stalls/1', name)).size, BYTES, name);
  }
});

test('stalls: the step of the phone is as red as its tests, and keeps what was found only then', (t) => {
  const { jobs } = parse(readFileSync(join(ROOT, '.github/workflows/mac.yml'), 'utf8')) as {
    jobs: { phone: { steps: { id?: string; run?: string; with?: Record<string, unknown> }[] } };
  };
  const { steps: all } = jobs.phone;
  const script = all.find((s) => s.id === 'tests')?.run ?? '';
  const kept = all.find((s) => String(s.with?.['path']).endsWith('/stalls'))?.with;
  assert.deepEqual(
    [kept?.['name'], kept?.['retention-days'], kept?.['if-no-files-found']],
    ['stalls-phone-${{ strategy.job-index }}', 3, 'ignore'],
  );
  for (const end of [0, 65]) {
    // The watcher is looked at above. Here it has found something already.
    const { home, env } = stage(t, {
      xcodebuild: `echo "a line of the tests"; sleep 1; exit ${String(end)}`,
      xcrun: 'echo {}',
      node: 'case "$1" in *stalls.ts) mkdir -p "$3/1"; echo "$2" > "$3/1/when.txt"; exec sleep 60;; *) echo -only-testing:A;; esac',
    });
    const output = join(home, 'output');
    writeFileSync(output, '');
    // As GitHub starts a step that names no shell: without `pipefail`.
    const { status, stdout } = spawnSync('bash', ['-e', '-c', script], {
      ...{ cwd: ROOT, encoding: 'utf8', timeout: 20_000 },
      env: { ...env, PART: '2/3', GITHUB_OUTPUT: output },
    });
    assert.equal(status, end);
    assert.match(stdout, /a line of the tests/);
    assert.equal(readFileSync(output, 'utf8'), end === 0 ? 'part_2=2/3\n' : '');
    assert.equal(existsSync(join(home, 'stalls')), end !== 0);
    // The watcher reads what the tests say.
    if (end !== 0)
      assert.equal(
        readFileSync(readFileSync(join(home, 'stalls/1/when.txt'), 'utf8').trim(), 'utf8'),
        'a line of the tests\n',
      );
  }
});
