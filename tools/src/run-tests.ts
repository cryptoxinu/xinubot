import { spawnSync } from 'node:child_process';
import { globSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { parseArgs } from 'node:util';
import { ROOT, isMain } from './lib.ts';

export const PACKAGES = ['proto', 'daemon', 'cli', 'evals', 'tools', 'relay'] as const;

/** An area with this end takes minutes. It runs when it is asked for by name, and not among all the others. */
const LONG = /^[^/]+\/test\/[^/]+-long\//;

/** The test files to run. Throws when a package, or the area asked for, has none. */
export function selectTests(root: string, o: { area?: string; package?: string }): string[] {
  const packages = o.package === undefined ? PACKAGES : PACKAGES.filter((p) => p === o.package);
  if (packages.length === 0) throw new Error(`no package named ${o.package}`);
  if (o.area !== undefined && !/^[a-z0-9-]+$/.test(o.area)) throw new Error('not a valid area name');
  const files: string[] = [];
  for (const p of packages) {
    const found = globSync(`${p}/test/${o.area ?? '**'}/**/*.test.ts`, { cwd: root }).filter(
      (f) => o.area !== undefined || !LONG.test(f),
    );
    if (o.area === undefined && found.length === 0) throw new Error(`package ${p} has no test`);
    files.push(...found);
  }
  if (files.length === 0) throw new Error(`no test in the area ${o.area}`);
  return [...new Set(files)].sort();
}

/**
 * These open hundreds of connections or measure a time, so they run after all others and one after another. Side by side
 * they take the ports and the processor from each other, and then a slow computer looks like a fault.
 */
const ALONE = /\/(flood|load|port|reconnect|stream)\.test\.ts$/;

/** No single test takes this long, on the slowest computer either. */
const ONE_TEST_MS = 15 * 60_000;
/** Nor does a whole run. After it the runner is interrupted, and then it names the files that never ended. */
const ONE_RUN_MS = 60 * 60_000;

/** Every so-many-th file, so that several computers share the work: `2/4` is the second of four parts. */
export function partOf(files: readonly string[], part: string): string[] {
  const [, at = 0, of = 0] = (/^(\d{1,2})\/(\d{1,2})$/.exec(part) ?? []).map(Number);
  if (at < 1 || at > of) throw new Error('not a valid part, such as 2/4');
  const some = files.filter((_, i) => i % of === at - 1);
  if (some.length === 0) throw new Error(`part ${part} has no test`);
  return some;
}

/** The packages of these files in which no test ran to its end. A skipped test, or a file without one, does not count. */
export function withoutTests(files: readonly string[], ran: readonly string[]): string[] {
  const owner = (file: string): string => file.split('/')[0] ?? '';
  const seen = new Set(ran.map(owner));
  return [...new Set(files.map(owner))].filter((p) => !seen.has(p));
}

/** Runs the files with an empty temporary directory of their own; anything left in it is a failure. */
export function runTests(
  root: string,
  files: readonly string[],
  o: { stdio?: 'inherit' | 'ignore'; name?: string; limitMs?: number } = {},
): number {
  const { stdio = 'inherit', name, limitMs = ONE_RUN_MS } = o;
  const scratch = mkdtempSync(join(tmpdir(), 'xinu-tests-'));
  const list = mkdtempSync(join(tmpdir(), 'xinu-tests-list-'));
  try {
    const done: string[] = [];
    const only = name === undefined ? [] : [`--test-name-pattern=^${name.replaceAll('.', '\\.')}`];
    const env: NodeJS.ProcessEnv = { ...process.env, TMPDIR: scratch, NODE_DISABLE_COMPILE_CACHE: '1' };
    // Set while a test of this runner runs inside another run, and it would silence the inner one.
    delete env['NODE_TEST_CONTEXT'];
    /** All of them run, whatever became of the ones before. */
    const run = (some: readonly string[], ...flags: string[]): number => {
      if (some.length === 0) return 0;
      const ran = join(list, `ran-${some.length}-${flags.length}.txt`);
      const reporters = [
        ...['--test-reporter=spec', '--test-reporter-destination=stdout'],
        ...[
          `--test-reporter=${join(import.meta.dirname, 'ran-reporter.ts')}`,
          `--test-reporter-destination=${ran}`,
        ],
      ];
      const all = ['--test', `--test-timeout=${ONE_TEST_MS}`, ...flags, ...reporters, ...only, ...some];
      const { status, error } = spawnSync(process.execPath, all, {
        ...{ cwd: root, stdio, env, timeout: limitMs, killSignal: 'SIGINT' },
      });
      if (error !== undefined) console.error(`the tests did not run to their end: ${error.message}`);
      done.push(...readFileSync(ran, 'utf8').split('\n'));
      return error === undefined ? (status ?? 1) : 1;
    };
    const status =
      run(files.filter((f) => !ALONE.test(f))) |
      run(
        files.filter((f) => ALONE.test(f)),
        '--test-concurrency=1',
      );
    const left = readdirSync(scratch);
    if (left.length > 0) {
      // What is in it says whose it is: the name of the folder alone does not.
      const inside = (dir: string): string =>
        readdirSync(join(scratch, dir), { recursive: true, withFileTypes: true })
          .filter((x) => !x.isDirectory())
          .slice(0, 5)
          .map((x) => relative(scratch, join(x.parentPath, x.name)))
          .join(', ');
      const what = left.map((x) =>
        statSync(join(scratch, x)).isDirectory() ? `${x} (${inside(x) || 'empty folders'})` : x,
      );
      console.error(`tests left files behind: ${what.join(', ')}`);
      return 1;
    }
    const empty = withoutTests(
      files,
      done.filter((l) => l !== '').map((f) => relative(realpathSync(root), realpathSync(f))),
    );
    if (empty.length > 0) {
      console.error(`no test ran in: ${empty.join(', ')}`);
      return 1;
    }
    return status;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
    rmSync(list, { recursive: true, force: true });
  }
}

if (isMain(import.meta.url)) {
  // `pnpm --filter <package> test -- <name>` runs the tests whose name begins so.
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2).filter((a) => a !== '--'),
    options: { area: { type: 'string' }, package: { type: 'string' }, part: { type: 'string' } },
    allowPositionals: true,
  });
  const [name, ...more] = positionals;
  if (more.length > 0 || (name !== undefined && !/^[\w.-]+$/.test(name)))
    throw new Error('give one test name');
  const files = selectTests(ROOT, values);
  const some = values.part === undefined ? files : partOf(files, values.part);
  process.exitCode = runTests(ROOT, some, name === undefined ? {} : { name });
}
