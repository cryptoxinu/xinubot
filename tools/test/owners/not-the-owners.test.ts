import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { existsSync, globSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { type TestContext, test } from 'node:test';
import { ROOT } from '../../src/lib.ts';
import { runTests } from '../../src/run-tests.ts';
import { isOwners } from '../../../daemon/test/support/not-the-owners.ts';
import { scratchDir } from '../helpers.ts';

const GUARD = join(ROOT, 'daemon/test/support/not-the-owners.ts');

test('owners.places: the Trash, the documents, the desktop, the downloads and the bot of whoever runs the tests', () => {
  const home = userInfo().homedir;
  for (const name of ['.Trash', '.Trash/a', 'Documents', 'Desktop/a.txt', 'downloads/b/../c', 'DOCUMENTS/x'])
    assert.equal(isOwners(join(home, name)), true, name);
  assert.equal(isOwners(join(home, 'Library/Application Support/XinuBot/data.db')), true);
  assert.equal(isOwners('/Volumes/Other/.Trashes/501/a'), true);
  for (const path of [home, join(home, 'Documents2'), join(home, '.config'), join(ROOT, 'package.json')])
    assert.equal(isOwners(path), false, path);
});

/** An account that the test has made. Without the guard each of these would work, and reach only this folder. */
function madeHome(t: TestContext): string {
  const home = join(scratchDir(t), 'home');
  for (const name of ['.Trash', 'Documents', 'Desktop', 'Downloads'])
    mkdirSync(join(home, name), { recursive: true });
  writeFileSync(join(home, 'Documents/a.txt'), 'theirs');
  return home;
}
const SAID = /a test tried to reach what is the owner's/;

/** What a careless test does, with the error swallowed by the code under test. */
const TRIES: Record<string, string> = {
  'a folder that is listed': "import { readdirSync } from 'node:fs'; readdirSync(HOME + '/.Trash');",
  'a file that is read':
    "import { readFile } from 'node:fs/promises'; await readFile(HOME + '/Documents/a.txt');",
  'a file that is opened':
    "import { open } from 'node:fs/promises'; await (await open(HOME + '/Documents/a.txt')).close();",
  'its real name': "import { realpathSync } from 'node:fs'; realpathSync.native(HOME + '/Documents/a.txt');",
  'a file that is put there': `import { renameSync, writeFileSync } from 'node:fs'; import { tmpdir } from 'node:os';
    writeFileSync(tmpdir() + '/b', ''); renameSync(tmpdir() + '/b', HOME + '/Desktop/b');`,
  // There is nothing at this path, so that it would do no harm either if nobody refused it.
  'the program of the Trash': `import { execFile } from 'node:child_process';
    execFile('/usr/bin/trash', ['/nothing/is/here'], { env: {} }, () => undefined);`,
  'the program of the Trash, from a shell': `import { execSync } from 'node:child_process';
    execSync('/usr/bin/trash /nothing/is/here');`,
  'a program that is given such a path': `import { spawnSync } from 'node:child_process';
    spawnSync('/bin/ls', [HOME + '/Downloads']);`,
};

test('owners.refused: a file whose test reaches there fails, also when the code under test swallows the error', async (t) => {
  const home = madeHome(t);
  const run = (file: string, ...flags: string[]): Promise<{ failed: boolean; said: string }> =>
    new Promise((done) => {
      const env = { PATH: process.env['PATH'], TMPDIR: dirname(file), XINU_TEST_OWNER: home };
      // Through another program, as this process has the guard and would hand it on.
      execFile('/usr/bin/env', [process.execPath, '--test', ...flags, file], { env }, (e, out, err) =>
        done({ failed: e !== null, said: out + err }),
      );
    });
  await Promise.all(
    Object.entries(TRIES).map(async ([name, code]) => {
      const file = join(scratchDir(t), 'a.test.ts');
      const imports = code.match(/import [^;]+;/g)?.join('\n') ?? '';
      const rest = code.replaceAll(/import [^;]+;/g, '').replaceAll('HOME', JSON.stringify(home));
      writeFileSync(
        file,
        `import { test } from 'node:test';\n${imports}\ntest('a', async () => { try { ${rest} } catch {} });`,
      );
      const r = await run(file, `--import=${GUARD}`);
      assert.ok(r.failed, name);
      assert.match(r.said, SAID, name);
      // It is the guard that refuses: without it the same file is green. The real program of the Trash is never tried.
      if (code.includes('HOME')) assert.equal((await run(file)).failed, false, name);
    }),
  );
});

test('owners.program: a program that a test starts is held as well, and ends', (t) => {
  const home = madeHome(t);
  const root = scratchDir(t);
  const inner = join(root, 'inner.mjs');
  writeFileSync(
    inner,
    `import { readdirSync } from 'node:fs';
     try { readdirSync(${JSON.stringify(join(home, 'Desktop'))}); } catch {}
     console.log('went on');`,
  );
  const outer = join(root, 'outer.ts');
  // The program of the house runs without WebAssembly, and then Node reads no types.
  for (const flags of [[], ['--lite-mode']]) {
    // As the tests start a daemon: with an environment of its own.
    writeFileSync(
      outer,
      `import { spawn } from 'node:child_process';
       const c = spawn(process.execPath, ${JSON.stringify([...flags, inner])}, { env: { XINU_TEST_OWNER: ${JSON.stringify(home)} }, stdio: 'inherit' });
       c.on('close', (code) => console.log('ended with ' + code));`,
    );
    const r = spawnSync(process.execPath, [`--import=${GUARD}`, outer], { encoding: 'utf8', env: {} });
    assert.match(r.stderr, SAID, flags.join());
    assert.equal(r.stdout, 'ended with 1\n', flags.join());
  }
});

test('owners.release: one that is started as a release is held too, and sees no option that a release would refuse', (t) => {
  const home = madeHome(t);
  const root = scratchDir(t);
  const [inner, outer] = [join(root, 'inner.mjs'), join(root, 'outer.ts')];
  writeFileSync(
    inner,
    `import { readdirSync } from 'node:fs';
     console.log(JSON.stringify([process.execArgv, process.argv.slice(2)]));
     try { readdirSync(${JSON.stringify(join(home, 'Desktop'))}); } catch {}
     console.log('went on');`,
  );
  const args = ['--disable-sigusr1', inner, '--port', '1'];
  writeFileSync(
    outer,
    `import { spawn } from 'node:child_process';
     spawn(process.execPath, ${JSON.stringify(args)}, { env: { XINU_TEST_OWNER: ${JSON.stringify(home)} }, stdio: 'inherit' });`,
  );
  const r = spawnSync(process.execPath, [`--import=${GUARD}`, outer], { encoding: 'utf8', env: {} });
  assert.match(r.stderr, SAID);
  assert.equal(r.stdout, '[["--disable-sigusr1"],["--port","1"]]\n');
});

test('owners.runner: every test of the runner has the guard', (t) => {
  const root = scratchDir(t);
  const file = 'proto/test/a/a.test.ts';
  mkdirSync(join(root, dirname(file)), { recursive: true });
  writeFileSync(
    join(root, file),
    `import { test } from 'node:test'; import assert from 'node:assert/strict';
     test('a', () => assert.equal(globalThis[Symbol.for('xinu.not-the-owners')], true));`,
  );
  assert.equal(runTests(root, [file], { stdio: 'ignore' }), 0);
});

/** The files that this one loads, itself included. What is imported as a type alone is gone before anything runs. */
function loadedBy(file: string, seen: Map<string, string[]>, all = new Set<string>()): Set<string> {
  if (all.has(file)) return all;
  all.add(file);
  let own = seen.get(file);
  if (own === undefined) {
    // A test may hold the text of another file, whose imports are not its own.
    const code = readFileSync(file, 'utf8').replace(/^(?:import|export) type [^;]*;$/gm, '');
    own = [...code.matchAll(/^(?:import|export|\}).*'(\.[^']+\.ts)';$/gm)]
      .map((m) => resolve(dirname(file), m[1] ?? ''))
      .filter((next) => existsSync(next));
    seen.set(file, own);
  }
  for (const next of own) loadedBy(next, seen, all);
  return all;
}

test('owners.alone: a file that is run without the runner has the guard when it could reach the Trash', () => {
  const seen = new Map<string, string[]>();
  const trash = join(ROOT, 'daemon/src/tools/files/trash.ts');
  const files = globSync('{daemon,evals,cli,tools}/test/**/*.test.ts', { cwd: ROOT });
  assert.ok(files.length > 300, `${files.length} files`);
  // The walk finds what runs, also behind other files, and takes no type for it.
  const loads = (file: string): boolean => loadedBy(join(ROOT, file), seen).has(trash);
  assert.deepEqual(['daemon/src/main.ts', 'tools/src/descriptors.ts'].map(loads), [true, true]);
  assert.equal(loads('daemon/src/tools/files/parts.ts'), false);
  const without = files.filter((f) => {
    const all = loadedBy(join(ROOT, f), seen);
    return all.has(trash) && !all.has(GUARD);
  });
  assert.deepEqual(without, []);
});

test('owners.trash: whoever builds the file tools says which Trash they have, and only the program names the real one', () => {
  const files = globSync('{daemon,evals,cli,tools,fakes}/**/*.ts', {
    ...{ cwd: ROOT, exclude: (path: string) => path.includes('node_modules') },
  });
  assert.ok(files.length > 600, `${files.length} files`);
  // What is left out does not compile, for `toTrash` has no value of its own.
  const naming = files.filter((f) =>
    /ownersTrash\(\)|usr\/bin\/trash/.test(readFileSync(join(ROOT, f), 'utf8')),
  );
  assert.deepEqual(naming.sort(), [
    'daemon/src/main.ts',
    'daemon/src/tools/files/trash.ts',
    'tools/test/owners/not-the-owners.test.ts',
  ]);
  const makers = files.filter((f) => /\btoTrash\?:/.test(readFileSync(join(ROOT, f), 'utf8')));
  assert.deepEqual(makers, []);
});

test('owners.swift: no test of the apps names a folder of the owner', () => {
  const files = globSync('apps/**/{Tests,UITests}/**/*.swift', { cwd: ROOT });
  assert.ok(files.length > 20, `${files.length} files`);
  const names =
    /trashItem|\.trashDirectory|\.Trash|\.(documents?|desktop|downloads)Directory|homeDirectory|NSHomeDirectory|usr\/bin\/trash/;
  // The names in the home itself, which `xinu-link` must not get (link.sandbox). Nothing in there is opened.
  // And what macOS lays on every volume, made by a test on one of its own (home.aside).
  const allowed = ['tries("/bin/ls", [NSHomeDirectory()])', '".Trashes/501/x"'];
  const found = files.filter((f) => {
    let text = readFileSync(join(ROOT, f), 'utf8');
    // The guest sandbox takes the profile as its first argument to the same read-only listing check.
    if (f === 'apps/mac/Packages/DaemonHost/Tests/MachineSandboxTests.swift')
      text = text.replaceAll('tries(box, "/bin/ls", [NSHomeDirectory()])', '');
    return names.test(allowed.reduce((rest, one) => rest.replaceAll(one, ''), text));
  });
  assert.deepEqual(found, []);
});
