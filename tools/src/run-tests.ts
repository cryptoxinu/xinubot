import { spawnSync } from 'node:child_process';
import { globSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { parseArgs } from 'node:util';
import { ROOT, isMain } from './lib.ts';

export const PACKAGES = ['proto', 'daemon', 'cli', 'evals', 'tools', 'relay'] as const;

/** The test files to run. Throws when a package, or the area asked for, has none. */
export function selectTests(root: string, o: { area?: string; package?: string }): string[] {
  const packages = o.package === undefined ? PACKAGES : PACKAGES.filter((p) => p === o.package);
  if (packages.length === 0) throw new Error(`no package named ${o.package}`);
  if (o.area !== undefined && !/^[a-z0-9-]+$/.test(o.area)) throw new Error('not a valid area name');
  const files: string[] = [];
  for (const p of packages) {
    const found = globSync(`${p}/test/${o.area ?? '**'}/**/*.test.ts`, { cwd: root });
    if (o.area === undefined && found.length === 0) throw new Error(`package ${p} has no test`);
    files.push(...found);
  }
  if (files.length === 0) throw new Error(`no test in the area ${o.area}`);
  return [...new Set(files)].sort();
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
  o: { stdio?: 'inherit' | 'ignore'; name?: string } = {},
): number {
  const { stdio = 'inherit', name } = o;
  const scratch = mkdtempSync(join(tmpdir(), 'xinu-tests-'));
  const list = mkdtempSync(join(tmpdir(), 'xinu-tests-list-'));
  try {
    const ran = join(list, 'ran.txt');
    const reporters = [
      ...['--test-reporter=spec', '--test-reporter-destination=stdout'],
      ...[
        `--test-reporter=${join(import.meta.dirname, 'ran-reporter.ts')}`,
        `--test-reporter-destination=${ran}`,
      ],
    ];
    const only = name === undefined ? [] : [`--test-name-pattern=^${name.replaceAll('.', '\\.')}`];
    const env: NodeJS.ProcessEnv = { ...process.env, TMPDIR: scratch, NODE_DISABLE_COMPILE_CACHE: '1' };
    // Set while a test of this runner runs inside another run, and it would silence the inner one.
    delete env['NODE_TEST_CONTEXT'];
    const run = spawnSync(process.execPath, ['--test', ...reporters, ...only, ...files], {
      cwd: root,
      stdio,
      env,
    });
    const left = readdirSync(scratch);
    if (left.length > 0) {
      console.error(`tests left files behind: ${left.join(', ')}`);
      return 1;
    }
    const done = readFileSync(ran, 'utf8')
      .split('\n')
      .filter((l) => l !== '');
    const empty = withoutTests(
      files,
      done.map((f) => relative(realpathSync(root), realpathSync(f))),
    );
    if (empty.length > 0) {
      console.error(`no test ran in: ${empty.join(', ')}`);
      return 1;
    }
    return run.status ?? 1;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
    rmSync(list, { recursive: true, force: true });
  }
}

if (isMain(import.meta.url)) {
  // `pnpm --filter <package> test -- <name>` runs the tests whose name begins so.
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2).filter((a) => a !== '--'),
    options: { area: { type: 'string' }, package: { type: 'string' } },
    allowPositionals: true,
  });
  const [name, ...more] = positionals;
  if (more.length > 0 || (name !== undefined && !/^[\w.-]+$/.test(name)))
    throw new Error('give one test name');
  process.exitCode = runTests(ROOT, selectTests(ROOT, values), name === undefined ? {} : { name });
}
