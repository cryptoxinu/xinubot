import { spawnSync } from 'node:child_process';
import { globSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { parseArgs } from 'node:util';
import { FILE_MS } from './file-ends.ts';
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

const MINUTE = 60_000;
/**
 * How long one file may take, and a whole run. GitHub cuts a job off after 20 minutes on Linux and 40 on a Mac, and then
 * nobody reads which file hung, so both end well before. The slowest file takes 4 minutes on Linux; a Mac shares its
 * processor with other builds and takes three times as long, and the owner's own, under load, an hour for all of them.
 */
export const LIMITS = (system: NodeJS.Platform, isJob: boolean): { fileMs: number; limitMs: number } =>
  system === 'darwin'
    ? { fileMs: 15 * MINUTE, limitMs: (isJob ? 35 : 60) * MINUTE }
    : { fileMs: 6 * MINUTE, limitMs: 17 * MINUTE };
/** A test that hangs is ended a little before its file, and so it is said which one it was. */
const TEST_SHARE = 0.8;
/** What is left at least for the files that run last, so that their names are in the log. */
const LAST_MS = 1_000;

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
  o: { stdio?: 'inherit' | 'ignore'; name?: string; fileMs?: number; limitMs?: number } = {},
): number {
  const usual = LIMITS(process.platform, process.env['GITHUB_ACTIONS'] === 'true');
  const { stdio = 'inherit', name, fileMs = usual.fileMs, limitMs = usual.limitMs } = o;
  const end = performance.now() + limitMs;
  // Short: a socket has room for a path of 103 bytes, and every daemon of a test makes two.
  const scratch = mkdtempSync(join(tmpdir(), 'xt-'));
  const list = mkdtempSync(join(tmpdir(), 'xinu-tests-list-'));
  try {
    const done: string[] = [];
    const only = name === undefined ? [] : [`--test-name-pattern=^${name.replaceAll('.', '\\.')}`];
    // Each file is a process of its own and loads much of the same code, so they share what Node compiled from it. Every
    // run begins with an empty one, outside of the folder in which nothing may be left.
    const env: NodeJS.ProcessEnv = {
      ...{ ...process.env, TMPDIR: scratch, NODE_COMPILE_CACHE: join(list, 'compiled') },
      [FILE_MS]: String(fileMs),
    };
    delete env['NODE_DISABLE_COMPILE_CACHE'];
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
      const all = [
        '--test',
        `--test-timeout=${Math.ceil(fileMs * TEST_SHARE)}`,
        ...flags,
        ...reporters,
        ...only,
        ...some,
      ];
      const { status, error } = spawnSync(process.execPath, all, {
        ...{
          cwd: root,
          stdio,
          env,
          timeout: Math.max(Math.ceil(end - performance.now()), LAST_MS),
          killSignal: 'SIGINT',
        },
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
