import assert from 'node:assert/strict';
import { globSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { ROOT } from '../../src/lib.ts';
import { PACKAGES, runTests, selectTests } from '../../src/run-tests.ts';
import {
  COMMANDS,
  type Here,
  NOWHERE,
  byCommand,
  inWholeRun,
  linesOf,
  notYet,
  onMac,
  runsOf,
  wrongSkips,
} from '../../src/skips.ts';
import { LONG } from '../../src/test-parts.ts';
import { scratchDir } from '../helpers.ts';

const workflow = (name: string): string => readFileSync(join(ROOT, '.github/workflows', name), 'utf8');
const MAC = workflow('mac.yml');
const LINUX: Here = { mac: MAC, isMacOfGitHub: false, isSmallTrial: false };
const DAEMON = 'daemon/test/tools/sandbox-escape.test.ts';
const said = (file: string, why: unknown, here: Partial<Here> = {}, name = 'a'): string =>
  wrongSkips([{ file, name, why }], { ...LINUX, ...here }).join();

test('skips.reason: a skipped test says why and names a place where it does run', () => {
  assert.equal(said(DAEMON, onMac('no sandbox')), '');
  for (const none of [true, '', undefined]) assert.match(said(DAEMON, none), /gives no reason/);
  for (const why of ['needs macOS', "; runs on GitHub's Mac"])
    assert.match(said(DAEMON, why), /does not say where it runs/);
  assert.match(said(DAEMON, 'x; runs by hand: make it so'), /a place that nobody knows/);
  assert.match(said(DAEMON, notYet('x')), /runs nowhere/);
  for (const file of NOWHERE) assert.equal(said(file, notYet('x')), '');
  for (const file of Object.keys(COMMANDS)) assert.equal(said(file, byCommand('x', file)), '');
  assert.match(said(DAEMON, byCommand('x', 'relay/test/family/family.test.ts')), /nobody knows/);
  assert.throws(() => byCommand('x', DAEMON), /no command runs/);
});

test('skips.place: what is skipped at the place that it names runs nowhere', () => {
  assert.match(said(DAEMON, onMac('no Chrome'), { isMacOfGitHub: true }), /at the place that it names/);
  assert.match(said(DAEMON, inWholeRun('x')), /left out of a whole run/);
  assert.equal(said(DAEMON, inWholeRun('x'), { isSmallTrial: true }), '');
  // The Mac runs neither of these two, whatever the reason says.
  for (const file of ['evals/test/journey-s9/journey.test.ts', 'relay/test/door/door.test.ts'])
    assert.match(said(file, onMac('x')), /is run by no step of mac\.yml/);
  assert.equal(said('evals/test/journey-s6/journey.chrome.test.ts', onMac('x')), '');
  const stop = 'cli/test/cli/stop-program.test.ts';
  assert.equal(said(stop, onMac('x'), {}, 'stop.elsewhere: a'), '');
  assert.match(said(stop, onMac('x'), {}, 'stop.other: a'), /no step of mac\.yml/);
  // Without its step in the workflow the reason is a false one.
  for (const [file, line] of [
    [DAEMON, 'pnpm test --package daemon --part "$PART"'],
    ['tools/test/owner-setup/keychain.test.ts', 'pnpm test:area owner-setup'],
    ['evals/test/tasks/archive.test.ts', 'pnpm evals --suite tasks'],
  ] as const) {
    assert.equal(said(file, onMac('x')), '');
    assert.ok(MAC.includes(line), line);
    assert.match(said(file, onMac('x'), { mac: MAC.replace(line, 'echo no') }), /no step of mac\.yml/);
  }
});

test('skips.mac: what the lines of the workflow are taken for is what they run', () => {
  const runs = runsOf(MAC);
  const all = globSync('*/test/**/*.test.ts', { cwd: ROOT }).filter((f) => f.startsWith('daemon/'));
  const usual = selectTests(ROOT, { package: 'daemon' });
  const long = ['isolation-long', 'documents-long'].flatMap((area) => selectTests(ROOT, { area }));
  assert.deepEqual(all.filter((f) => runs(f, 'a')).sort(), [...usual, ...long].sort());
});

test('skips.nowhere: a file that no run of all tests has is run by the Mac or by a command that is written down', () => {
  const onTheMac = runsOf(MAC);
  const long = PACKAGES.flatMap((p) => globSync(`${p}/test/**/*.test.ts`, { cwd: ROOT })).filter((f) =>
    LONG.test(f),
  );
  assert.ok(long.length >= 6);
  for (const file of long)
    assert.notEqual(onTheMac(file, 'a'), COMMANDS[file] !== undefined, `${file}: one of the two`);
  const guide = readFileSync(join(ROOT, 'docs/MAINTAIN.md'), 'utf8');
  const [, byHand = ''] = /^### By hand, before a release\n([^]*?)^## /m.exec(guide) ?? [];
  for (const [file, { run, job }] of Object.entries(COMMANDS)) {
    assert.doesNotThrow(() => readFileSync(join(ROOT, file)), file);
    if (job === undefined) assert.ok(byHand.includes(`\`${run}\``), `the guide names ${run}`);
    else {
      const lines = linesOf(workflow(job.of), job.name);
      assert.ok(lines.includes(run), `${job.name} of ${job.of} runs ${file}`);
    }
    const script = /\S+\.sh\b/.exec(run)?.[0];
    if (script !== undefined) assert.doesNotThrow(() => readFileSync(join(ROOT, script)), script);
  }
});

test('skips.job: the relay test names the job that runs it', () => {
  const file = 'relay/test/family/family.test.ts';
  const { run, job } = COMMANDS[file] ?? assert.fail(file);
  assert.deepEqual(job, { of: 'ci.yml', name: 'relay' });
  assert.equal(byCommand('x', file), 'x; runs in the job relay of ci.yml: sh relay/test/family.sh');
  const ci = workflow('ci.yml');
  assert.ok(linesOf(ci, 'relay').includes(run));
  assert.ok(!linesOf(ci, 'test').includes(run));
});

test('skips.job: a job that has another name, or lost a part, does not run what the reason says', () => {
  const example = `jobs:
  long:
    strategy:
      matrix:
        area: [backup-long, house-long]
    env:
      AREA: \${{ matrix.area }}
    steps:
      - run: pnpm test:area "$AREA"
`;
  const run = 'pnpm test:area backup-long';
  const house = 'pnpm test:area house-long';
  assert.deepEqual(linesOf(example, 'long'), [run, house]);
  assert.equal(COMMANDS['daemon/test/backup-long/size.test.ts']?.run, run);
  assert.equal(COMMANDS['daemon/test/house-long/rest.test.ts']?.run, house);
  for (const [was, now] of [
    ['  long:\n', '  other:\n'],
    ['[backup-long, house-long]', '[house-long]'],
    ['pnpm test:area "$AREA"', 'echo "$AREA"'],
    ['AREA: ${{ matrix.area }}', 'AREA: house-long'],
  ] as const) {
    assert.ok(example.includes(was), was);
    assert.ok(!linesOf(example.replace(was, now), 'long').includes(run), now);
  }
});

test('skips.runner: a run with a test that is skipped without a word is red, and says which', (t) => {
  const root = scratchDir(t);
  const file = 'daemon/test/area/a.test.ts';
  mkdirSync(dirname(join(root, file)), { recursive: true });
  const run = (options: string): number => {
    const text = `import { test } from 'node:test'; test('a', () => {}); test('b', ${options}, () => {});`;
    writeFileSync(join(root, file), text);
    return runTests(root, [file], { stdio: 'ignore' });
  };
  assert.equal(run('{}'), 0);
  assert.equal(run('{ skip: true }'), 1);
  assert.equal(run("{ skip: 'needs macOS' }"), 1);
  const isMac = process.platform === 'darwin' && process.env['GITHUB_ACTIONS'] === 'true';
  assert.equal(run(`{ skip: ${JSON.stringify(onMac('no sandbox'))} }`), isMac ? 1 : 0);
});

test('skips.swift: a test of the apps that can be left out says why and where it runs', () => {
  const found: string[] = [];
  for (const file of globSync('apps/**/Tests/**/*.swift', { cwd: ROOT })) {
    const text = readFileSync(join(ROOT, file), 'utf8');
    for (const { index } of text.matchAll(/\.(?:enabled|disabled)\(\s*if:|XCTSkip/g)) {
      found.push(file);
      const near = text.slice(index, index + 300);
      assert.match(
        near,
        /^[^"]*(?:"[^"; ]*"[^"]*)*"[^"]+; runs (?:on GitHub's Mac|in prove\.yml|by hand: [^"]+)"/,
        `${file}: ${near.slice(0, 80)}`,
      );
    }
  }
  assert.ok(found.length >= 15);
  assert.ok(workflow('prove.yml').includes('XINU_SAID='));
});
