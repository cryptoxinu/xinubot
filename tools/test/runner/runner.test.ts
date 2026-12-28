import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, globSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';
import { ROOT } from '../../src/lib.ts';
import { LIMITS, PACKAGES, limitsOf, runTests, selectTests } from '../../src/run-tests.ts';
import { byCommand } from '../../src/skips.ts';
import { outdated, partOf, weight } from '../../src/test-parts.ts';
import { NO_LANE_FILE, scratchDir } from '../helpers.ts';

const GOOD = "import { test } from 'node:test'; test('a', () => {});";

test('runner: every package needs a test that ran', (t) => {
  const root = scratchDir(t);
  const put = (pkg: string, text: string): void => {
    mkdirSync(join(root, pkg, 'test/area'), { recursive: true });
    writeFileSync(join(root, pkg, 'test/area/a.test.ts'), text);
  };
  for (const p of PACKAGES) put(p, GOOD);
  const files = selectTests(root, {});
  assert.equal(files.length, PACKAGES.length);
  assert.equal(runTests(root, files, { stdio: 'ignore' }), 0);
  const useless = [
    'export {};',
    "import { test } from 'node:test'; test.skip('a', () => {});",
    "import { test } from 'node:test'; test.todo('a');",
    "import { describe } from 'node:test'; describe('a', () => {});",
  ];
  for (const text of useless) {
    put('proto', text);
    assert.equal(runTests(root, files, { stdio: 'ignore' }), 1, text);
  }
  writeFileSync(join(root, 'shared.ts'), GOOD);
  for (const text of [
    "import { test } from 'node:test'; test(import.meta.filename, () => {});",
    "import '../../../shared.ts';",
  ]) {
    put('proto', text);
    assert.equal(runTests(root, files, { stdio: 'ignore' }), 0, text);
  }
  put('proto', "import { test } from 'node:test'; test('a', () => { throw new Error('x'); });");
  assert.equal(runTests(root, files, { stdio: 'ignore' }), 1);
});

test('runner: a part with a file that needs a network of its own is no failure, and such a file alone is one', (t) => {
  const root = scratchDir(t);
  const skipped = (file: string): string => {
    const why = file.includes('/family/')
      ? byCommand('no network', 'relay/test/family/family.test.ts')
      : 'no door';
    return `import { test } from 'node:test'; test('a', { skip: ${JSON.stringify(why)} }, () => {});`;
  };
  const files = [
    'proto/test/area/a.test.ts',
    'relay/test/family/family.test.ts',
    'relay/test/door/a.test.ts',
  ];
  files.forEach((file, i) => {
    mkdirSync(join(root, dirname(file)), { recursive: true });
    writeFileSync(join(root, file), i === 0 ? GOOD : skipped(file));
  });
  const [good = '', family = '', door = ''] = files;
  const of = (...some: string[]): number => runTests(root, some, { stdio: 'ignore' });
  assert.deepEqual([of(good, family), of(family), of(good, door)], [0, 1, 1]);
});

test('runner: a package or an area without a test file, and a file left behind, are failures', (t) => {
  const root = scratchDir(t);
  assert.throws(() => selectTests(root, {}), /package proto has no test/);
  assert.throws(() => selectTests(root, { area: 'none' }), /no test in the area none/);
  assert.throws(() => selectTests(root, { area: '../x' }), /not a valid area name/);
  mkdirSync(join(root, 'proto/test/area'), { recursive: true });
  const leaves =
    "import { writeFileSync } from 'node:fs'; import { tmpdir } from 'node:os'; writeFileSync(tmpdir() + '/x', '');";
  writeFileSync(join(root, 'proto/test/area/a.test.ts'), `${GOOD} ${leaves}`);
  assert.equal(runTests(root, selectTests(root, { area: 'area' }), { stdio: 'ignore' }), 1);
});

test('runner: the files share one compile cache, which begins empty and is gone afterwards', (t) => {
  const root = scratchDir(t);
  mkdirSync(join(root, 'proto/test/area'), { recursive: true });
  const seen = join(root, 'seen.txt');
  const says = `import { appendFileSync } from 'node:fs'; import { getCompileCacheDir } from 'node:module';
    import { test } from 'node:test';
    test('a', () => appendFileSync(${JSON.stringify(seen)}, process.env.NODE_COMPILE_CACHE + ' ' +
      String(getCompileCacheDir()?.startsWith(process.env.NODE_COMPILE_CACHE)) + '\\n'));`;
  for (const name of ['a', 'b']) writeFileSync(join(root, `proto/test/area/${name}.test.ts`), says);
  const files = selectTests(root, { area: 'area', package: 'proto' });
  const was = process.env['NODE_DISABLE_COMPILE_CACHE'];
  process.env['NODE_DISABLE_COMPILE_CACHE'] = '1';
  t.after(() => {
    if (was === undefined) delete process.env['NODE_DISABLE_COMPILE_CACHE'];
    else process.env['NODE_DISABLE_COMPILE_CACHE'] = was;
  });
  const folders = [1, 2].map(() => {
    writeFileSync(seen, '');
    assert.equal(runTests(root, files, { stdio: 'ignore' }), 0);
    const lines = readFileSync(seen, 'utf8').trim().split('\n');
    assert.equal(lines.length, 2);
    assert.equal(new Set(lines).size, 1, 'both files have the same one');
    const [folder = '', inUse] = lines[0]?.split(' ') ?? [];
    assert.equal(inUse, 'true');
    assert.equal(existsSync(folder), false);
    return folder;
  });
  assert.notEqual(folders[0], folders[1]);
});

test('runner: an area that ends in -long runs when it is named, and never among all the others', (t) => {
  const root = scratchDir(t);
  const put = (file: string): string => {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), GOOD);
    return file;
  };
  const usual = PACKAGES.map((p) => put(`${p}/test/area/a.test.ts`)).sort();
  const long = put('proto/test/area-long/deep/a.test.ts');
  assert.deepEqual(selectTests(root, {}), usual);
  assert.deepEqual(selectTests(root, { package: 'proto' }), ['proto/test/area/a.test.ts']);
  assert.deepEqual(selectTests(root, { area: 'area' }), usual);
  assert.deepEqual(selectTests(root, { area: 'area-long' }), [long]);
});

test('runner: a name picks tests, and one that no test has fails', (t) => {
  const root = scratchDir(t);
  const file = 'proto/test/area/a.test.ts';
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(
    join(root, file),
    "import { test } from 'node:test'; test('a.good: x', () => {}); test('b.bad', () => { throw new Error(); });",
  );
  assert.equal(runTests(root, [file], { stdio: 'ignore' }), 1);
  assert.equal(runTests(root, [file], { stdio: 'ignore', name: 'a.good' }), 0);
  assert.equal(runTests(root, [file], { stdio: 'ignore', name: 'c' }), 1);
});

test('runner: the files with many sockets run after the others, one at a time, and count like them', (t) => {
  const root = scratchDir(t);
  const log = join(root, 'log.txt');
  const area = 'proto/test/area';
  mkdirSync(join(root, area), { recursive: true });
  const names = ['a', 'flood', 'port', 'stream', 'z'];
  const put = (name: string, end: string): void =>
    writeFileSync(
      join(root, area, `${name}.test.ts`),
      `import { appendFileSync } from 'node:fs'; import { test } from 'node:test';
       test('a', async () => {
         const say = (x) => appendFileSync(${JSON.stringify(log)}, '${name} ' + x + '\\n');
         say('begins'); await new Promise((r) => setTimeout(r, 300)); say('ends'); ${end}
       });`,
    );
  for (const name of names) put(name, '');
  const files = selectTests(root, { area: 'area', package: 'proto' });
  assert.equal(runTests(root, files, { stdio: 'ignore' }), 0);
  const lines = readFileSync(log, 'utf8').trim().split('\n');
  const alone = ['flood', 'port', 'stream'];
  assert.deepEqual(
    lines.slice(4),
    alone.flatMap((n) => [`${n} begins`, `${n} ends`]),
  );
  for (const bad of ['a', 'port']) {
    put(bad, "throw new Error('on purpose');");
    assert.equal(runTests(root, files, { stdio: 'ignore' }), 1, bad);
    put(bad, '');
  }
});

const allParts = (files: readonly string[], of: number): string[][] =>
  Array.from({ length: of }, (_, i) => partOf(files, `${i + 1}/${of}`));

test('runner: the parts together are all files, each of them once, however many parts there are', () => {
  const real = selectTests(ROOT, {});
  // Files that the list of slow ones does not know, some of which run alone.
  const others = Array.from(
    { length: 41 },
    (_, i) => `daemon/test/a${i}/${i % 5 === 0 ? 'load' : 'b'}.test.ts`,
  );
  for (const files of [real, others, real.slice(0, 13)]) {
    for (let of = 1; of <= Math.min(files.length, 40); of += 1) {
      const parts = allParts(files, of);
      assert.deepEqual(parts.flat().sort(), [...files].sort(), `${of} parts`);
      assert.ok(
        parts.every((p) => p.length > 0),
        `${of} parts`,
      );
    }
  }
  for (const wrong of ['0/4', '5/4', '1/0', '1', 'a/b', '1/4 '])
    assert.throws(() => partOf(real, wrong), /not a valid part/, wrong);
  assert.throws(() => partOf(['a'], '2/2'), /has no test/);
});

test('runner: every computer divides the files alike, in whatever order it finds them', () => {
  const files = selectTests(ROOT, {});
  assert.deepEqual(allParts([...files].reverse(), 4), allParts(files, 4));
});

test('runner: the parts are even by time, and a file that runs alone counts for the ones it holds up', () => {
  const short = Array.from({ length: 42 }, (_, i) => `daemon/test/a/f${i}.test.ts`);
  const long = ['daemon/test/backup/destination.test.ts', 'daemon/test/documents/online-killed.test.ts'];
  for (const part of allParts([...short, ...long], 2)) {
    assert.equal(part.filter((f) => long.includes(f)).length, 1);
    assert.ok(part.length > 15, `${part.length} files`);
  }
  // It takes nearly two minutes with nothing beside it: as long as 80 short files, three at once.
  const load = 'daemon/test/house/load.test.ts';
  assert.deepEqual(allParts([...short, load], 2), [[load], short.sort()]);
});

test('runner: how long each file took is told, and a file that the list has wrongly or not at all is named', (t) => {
  const root = scratchDir(t);
  const area = 'proto/test/area';
  mkdirSync(join(root, area), { recursive: true });
  const waits = `import { test } from 'node:test'; test('a', () => new Promise((r) => setTimeout(r, 700)));`;
  writeFileSync(join(root, area, 'a.test.ts'), waits);
  writeFileSync(join(root, area, 'b.test.ts'), GOOD);
  writeFileSync(
    join(root, area, 'port.test.ts'),
    "import { test } from 'node:test'; test('a', () => { throw 1; });",
  );
  let seconds: ReadonlyMap<string, number> = new Map();
  const onTimes = (s: ReadonlyMap<string, number>): void => void (seconds = s);
  const files = selectTests(root, { area: 'area', package: 'proto' });
  assert.equal(runTests(root, files, { stdio: 'ignore', onTimes }), 1);
  assert.deepEqual([...seconds.keys()].sort(), files, 'one that failed too');
  const slow = seconds.get(`${area}/a.test.ts`) ?? 0;
  assert.ok(slow >= 0.7 && slow < 60, String(slow));
  assert.ok(slow > (seconds.get(`${area}/b.test.ts`) ?? slow));

  const listed = 'daemon/test/house/load.test.ts';
  assert.deepEqual(
    outdated(
      new Map([
        [listed, 107],
        ['a.test.ts', 19.4],
      ]),
    ),
    [],
  );
  assert.deepEqual(
    outdated(
      new Map([
        [listed, 30.2],
        ['b.test.ts', 41.6],
        ['a.test.ts', 20],
      ]),
    ),
    ["'a.test.ts': 20, // not listed", "'b.test.ts': 42, // not listed", `'${listed}': 30, // 107`],
  );
});

test('runner: a file that never ends is a failure, and nothing of it is left', async (t) => {
  const root = scratchDir(t);
  const area = join(root, 'proto/test/area');
  mkdirSync(area, { recursive: true });
  const pid = join(root, 'pid');
  writeFileSync(
    join(area, 'a.test.ts'),
    `import { writeFileSync } from 'node:fs'; import { createServer } from 'node:net'; import { test } from 'node:test';
     test('a', () => { writeFileSync(${JSON.stringify(pid)}, String(process.pid)); createServer().listen(0, '127.0.0.1'); });`,
  );
  const files = selectTests(root, { area: 'area', package: 'proto' });
  assert.equal(runTests(root, files, { stdio: 'ignore', limitMs: 5000 }), 1);
  const alive = (): boolean => {
    try {
      return process.kill(Number(readFileSync(pid, 'utf8')), 0);
    } catch {
      return false;
    }
  };
  for (let i = 0; alive() && i < 100; i += 1) await new Promise((done) => setTimeout(done, 50));
  assert.equal(alive(), false);
});

test('runner: a file that never ends is named with what it was at, all its processes go, and the others still report', (t) => {
  const root = scratchDir(t);
  const area = join(root, 'proto/test/area');
  mkdirSync(area, { recursive: true });
  const pids = join(root, 'pids');
  const says = `import { appendFileSync } from 'node:fs'; import { spawn } from 'node:child_process';
    import { createSocket } from 'node:dgram'; import { test } from 'node:test';
    const here = (pid) => appendFileSync(${JSON.stringify(pids)}, pid + '\\n'); here(process.pid);`;
  const deaf = "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)";
  const put = (name: string, text: string): void => writeFileSync(join(area, `${name}.test.ts`), text);
  put('a-open', `${says} test('a.passes', () => { createSocket('udp4').bind(0, '127.0.0.1'); });`);
  put('b-busy', `${says} test('b.never_yields', () => { for (;;); });`);
  put(
    'c-child',
    `${says} test('c.waits', async () => {
       here(spawn(process.execPath, ['-e', ${JSON.stringify(deaf)}], { stdio: 'inherit' }).pid);
       await new Promise(() => setInterval(() => {}, 1000)); });`,
  );
  put('d-good', "import { test } from 'node:test'; test('d.is_told', () => {});");
  const files = selectTests(root, { area: 'area', package: 'proto' });
  const program = `import { runTests } from ${JSON.stringify(join(import.meta.dirname, '../../src/run-tests.ts'))};
    process.exitCode = runTests(${JSON.stringify(root)}, ${JSON.stringify(files)}, { fileMs: 3000 });`;
  const run = spawnSync(process.execPath, ['--input-type=module-typescript', '-e', program], {
    ...{ encoding: 'utf8', timeout: 60_000, killSignal: 'SIGKILL' },
  });
  const said = run.stdout + run.stderr;
  assert.equal(run.status, 1, said);
  assert.match(
    said,
    /a-open\.test\.ts did not end in 3 seconds\. Its tests have ended, and something is still open/,
  );
  assert.match(said, /b-busy\.test\.ts did not end in 3 seconds\. It has said nothing of any test/);
  // One that only waits is ended by name before its file is, and what it had started goes with the file.
  assert.match(said, /✖ c\.waits/);
  assert.match(said, /c-child\.test\.ts did not end in 3 seconds\./);
  assert.doesNotMatch(said, /Warning/);
  assert.match(said, /✔ a\.passes/);
  assert.match(said, /✔ d\.is_told/);
  assert.ok(existsSync(pids));
  const all = readFileSync(pids, 'utf8').trim().split('\n').map(Number);
  assert.equal(all.length, 4);
  for (const pid of all) assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
});

test('runner: a run that is cut off says why the tests before it fell, whatever cannot be cleared away', (t) => {
  const root = scratchDir(t);
  const area = join(root, 'proto/test/area');
  const temporary = join(root, 'tmp');
  for (const folder of [area, temporary]) mkdirSync(folder, { recursive: true });
  t.after(() => {
    for (const locked of globSync('*/locked', { cwd: temporary })) chmodSync(join(temporary, locked), 0o700);
  });
  const put = (name: string, text: string): void =>
    writeFileSync(join(area, `${name}.test.ts`), `import { test } from 'node:test'; ${text}`);
  put(
    'a-falls',
    `test('a.whole', async (t) => {
       await t.test('a.part', () => { throw new Error('the reason of a'); }); });`,
  );
  put('b-loads', "throw new Error('the reason of b');");
  put(
    'c-hangs',
    `import { chmodSync, mkdirSync } from 'node:fs'; import { tmpdir } from 'node:os';
     test('c.waits', async () => {
       mkdirSync(tmpdir() + '/locked/in', { recursive: true }); chmodSync(tmpdir() + '/locked', 0o500);
       await new Promise(() => setInterval(() => {}, 1000)); });`,
  );
  const files = selectTests(root, { area: 'area', package: 'proto' });
  const program = `import { runTests } from ${JSON.stringify(join(import.meta.dirname, '../../src/run-tests.ts'))};
    process.exitCode = runTests(${JSON.stringify(root)}, ${JSON.stringify(files)}, { limitMs: 8000 });
    console.error('it goes on');`;
  const run = spawnSync(process.execPath, ['--input-type=module-typescript', '-e', program], {
    ...{ encoding: 'utf8', timeout: 60_000, killSignal: 'SIGKILL' },
    env: { ...process.env, TMPDIR: temporary },
  });
  assert.equal(run.status, 1, run.stdout + run.stderr);
  const [, said = ''] = run.stderr.split('failed before that: ');
  assert.match(said, /✖ a\.part \(proto\/test\/area\/a-falls\.test\.ts\)\nError: the reason of a\n/, run.stderr);
  assert.doesNotMatch(said, /✖ a\.whole/);
  assert.match(said, /✖ .*b-loads\.test\.ts \(proto\/test\/area\/b-loads\.test\.ts\)/);
  assert.match(said, /cannot clear away \S+: .*\nit goes on\n$/);
});

test('runner: a file ends well before the job does, and a test before its file', () => {
  const minute = 60_000;
  const jobs = { linux: 20 * minute, darwin: 60 * minute };
  for (const system of ['linux', 'darwin'] as const) {
    const { fileMs, limitMs } = LIMITS(system, true);
    // A file can begin when half of the time is over.
    assert.ok(fileMs <= jobs[system] * 0.4, system);
    assert.ok(limitMs <= jobs[system] - 3 * minute && limitMs > fileMs, system);
  }
});

test('runner: a long area has the time that its slowest test needs, and only by itself', () => {
  const [long, short] = ['daemon/test/house-long/rest.test.ts', 'daemon/test/house/acts.test.ts'];
  for (const system of ['linux', 'darwin'] as const) {
    const { fileMs, limitMs } = limitsOf([long], system, true);
    // Ten minutes at rest and one before them, with the start of the whole program and forty devices.
    assert.ok(fileMs * 0.8 >= 14 * 60_000 && limitMs > fileMs, system);
    for (const files of [[], [short], [long, short]])
      assert.deepEqual(limitsOf(files, system, true), LIMITS(system, true));
  }
});

/** The minutes after which GitHub ends the job in which the daemon's tests run on a Mac. */
const daemonMinutes = (file: string): number | undefined =>
  (
    parse(readFileSync(join(ROOT, '.github/workflows', file), 'utf8')) as {
      jobs: { daemon?: { 'timeout-minutes'?: number } };
    }
  ).jobs.daemon?.['timeout-minutes'];

test('runner: the tests of the daemon on a Mac end by themselves, with time for what comes after them', () => {
  assert.equal(daemonMinutes('mac.yml'), 60);
  const { limitMs } = LIMITS('darwin', true);
  assert.ok(limitMs <= (60 - 15) * 60_000);
  // On Dec 28 a Mac did in 45 minutes what takes a Linux 4,253 and 5,195 seconds of its files. A part that comes near to
  // the limit is cut off one day, and then nobody hears of the tests behind it: divide by more in mac.yml.
  const { jobs } = parse(readFileSync(join(ROOT, '.github/workflows/mac.yml'), 'utf8')) as {
    jobs: { daemon: { strategy: { matrix: { part: string[] } } } };
  };
  const files = selectTests(ROOT, { package: 'daemon' });
  for (const part of jobs.daemon.strategy.matrix.part) {
    const minutes = partOf(files, part).reduce((sum, file) => sum + weight(file), 0) / 94;
    assert.ok(minutes < (limitMs / 60_000) * 0.8, `${part} takes about ${Math.round(minutes)} minutes`);
  }
});

test('runner: the same holds for the run of a lane', { skip: NO_LANE_FILE }, () => {
  assert.equal(daemonMinutes('lane.yml'), 60);
});
