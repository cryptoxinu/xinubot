import { spawnSync } from 'node:child_process';
import { globSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { FILE_MS } from './file-ends.ts';
import { ROOT, isMain } from './lib.ts';
import type { Fell } from './ran-reporter.ts';
import { type Skipped, isLinuxOfGitHub, isMacOfGitHub, isTrialBranch, wrongSkips } from './skips.ts';
import { ALONE, LONG, outdated, partOf } from './test-parts.ts';

export const PACKAGES = ['proto', 'daemon', 'cli', 'evals', 'tools', 'relay'] as const;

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

const MINUTE = 60_000;
/**
 * How long one file may take, and a whole run. GitHub cuts a job with many tests off after 20 minutes on Linux and 60 on a
 * Mac, and then nobody reads which file hung, so both end well before; on a Mac other suites come after them in the job. The slowest file takes 4 minutes on Linux; a Mac shares its
 * processor with other builds and takes three times as long, and the owner's own, under load, an hour for all of them.
 */
export const LIMITS = (system: NodeJS.Platform, isJob: boolean): { fileMs: number; limitMs: number } =>
  system === 'darwin'
    ? { fileMs: 15 * MINUTE, limitMs: (isJob ? 45 : 60) * MINUTE }
    : { fileMs: 6 * MINUTE, limitMs: 17 * MINUTE };
/**
 * The limits for these files. Those of a long area run only when somebody asks for it, in a job of their own: the one that
 * watches a house at rest needs twelve minutes, and the usual limit would always end it.
 */
export function limitsOf(
  files: readonly string[],
  system: NodeJS.Platform,
  isJob: boolean,
): { fileMs: number; limitMs: number } {
  const usual = LIMITS(system, isJob);
  if (files.length === 0 || !files.every((f) => LONG.test(f))) return usual;
  const fileMs = Math.max(usual.fileMs, 18 * MINUTE);
  return { fileMs, limitMs: Math.max(usual.limitMs, fileMs + 4 * MINUTE) };
}
/** A test that hangs is ended a little before its file, and so it is said which one it was. */
const TEST_SHARE = 0.8;
/** What is left at least for the files that run last, so that their names are in the log. */
const LAST_MS = 1_000;

/** Files whose tests are skipped but where the network is that they need. Alone in a part they say nothing of their package. */
const NEED_MORE = /^relay\/test\/family\//;

/** The packages of these files in which no test ran to its end. A skipped test, or a file without one, does not count. */
export function withoutTests(files: readonly string[], ran: readonly string[]): string[] {
  const owner = (file: string): string => file.split('/')[0] ?? '';
  const seen = new Set(ran.map(owner));
  const others = files.filter((f) => !NEED_MORE.test(f));
  return [...new Set((others.length > 0 ? others : files).map(owner))].filter((p) => !seen.has(p));
}

/** Refuses every test the folders and the Trash of whoever runs it. */
const GUARD = join(ROOT, 'daemon/test/support/not-the-owners.ts');

/**
 * What a daemon of a file that was cut off still writes comes into a folder while it goes, so it is tried again for some
 * seconds. What stays then is said and no more: it must not stand in the place of what the tests have shown.
 */
function clear(folder: string): void {
  try {
    rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  } catch (e) {
    console.error(`cannot clear away ${folder}: ${(e as Error).message}`);
  }
}

/** Runs the files with an empty temporary directory of their own; anything left in it is a failure. */
export function runTests(
  root: string,
  files: readonly string[],
  o: {
    stdio?: 'inherit' | 'ignore';
    name?: string;
    fileMs?: number;
    limitMs?: number;
    /** Is told how many seconds each file took, by its name from the root. */
    onTimes?: (seconds: ReadonlyMap<string, number>) => void;
  } = {},
): number {
  const usual = limitsOf(files, process.platform, process.env['GITHUB_ACTIONS'] === 'true');
  const { stdio = 'inherit', name, fileMs = usual.fileMs, limitMs = usual.limitMs } = o;
  const end = performance.now() + limitMs;
  // Short: a socket has room for a path of 103 bytes, and every daemon of a test makes two.
  const scratch = mkdtempSync(join(tmpdir(), 'xt-'));
  const list = mkdtempSync(join(tmpdir(), 'xinu-tests-list-'));
  try {
    const done: string[] = [];
    let isCutOff = false;
    const only = name === undefined ? [] : [`--test-name-pattern=^${name.replaceAll('.', '\\.')}`];
    // Each file is a process of its own and loads much of the same code, so they share what Node compiled from it. Every
    // run begins with an empty one, outside of the folder in which nothing may be left.
    const env: NodeJS.ProcessEnv = {
      ...{ ...process.env, TMPDIR: scratch, NODE_COMPILE_CACHE: join(list, 'compiled') },
      // An empty database with every migration, which the first test that needs one makes and the others copy.
      XINU_TEST_DATABASE: join(list, 'ready.db'),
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
        `--import=${GUARD}`,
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
      if (error !== undefined) {
        isCutOff = true;
        console.error(`the tests did not run to their end: ${error.message}`);
      }
      done.push(...readFileSync(ran, 'utf8').split('\n'));
      return error === undefined ? (status ?? 1) : 1;
    };
    const status =
      run(files.filter((f) => !ALONE.test(f))) |
      run(
        files.filter((f) => ALONE.test(f)),
        '--test-concurrency=1',
      );
    const named = (file: string): string => relative(realpathSync(root), realpathSync(resolve(root, file)));
    const told = done.flatMap((l) => (l.startsWith('{') ? [JSON.parse(l) as Skipped | Fell] : []));
    const skipped = told.flatMap((x) => ('fell' in x ? [] : [x]));
    const fell = told.flatMap((x) => ('fell' in x ? [x] : []));
    const lines = done.filter((l) => l !== '' && !l.startsWith('{')).map((l) => l.split('\t'));
    const times = lines.flatMap(([file = '', ms]): [string, number][] =>
      ms === undefined ? [] : [[named(file), Number(ms) / 1000]],
    );
    o.onTimes?.(new Map(times));
    if (isCutOff) {
      // Node would have said it at the end. What lies about, or is missing, says nothing of a run that has none.
      console.error(`failed before that: ${fell.length === 0 ? 'none' : fell.length}`);
      for (const { file, fell: name, why } of fell) console.error(`✖ ${name} (${named(file)})\n${why}`);
      return 1;
    }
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
      lines.flatMap(([file = '', ms]) => (ms === undefined ? [named(file)] : [])),
    );
    if (empty.length > 0) {
      console.error(`no test ran in: ${empty.join(', ')}`);
      return 1;
    }
    const wrong = wrongSkips(
      skipped.map((s) => ({ ...s, file: named(s.file) })),
      {
        mac: readFileSync(join(ROOT, '.github/workflows/mac.yml'), 'utf8'),
        isMacOfGitHub: isMacOfGitHub(),
        isLinuxOfGitHub: isLinuxOfGitHub(),
        isSmallTrial: isTrialBranch(process.env['GITHUB_REF']),
      },
    );
    if (wrong.length > 0) {
      console.error(`skipped, and nobody says where it runs (tools/src/skips.ts):\n${wrong.join('\n')}`);
      return 1;
    }
    return status;
  } finally {
    clear(scratch);
    clear(list);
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
  const onTimes = (seconds: ReadonlyMap<string, number>): void => {
    const lines = outdated(seconds);
    // One note for all of them, which GitHub shows beside the run. A list that is old is no fault of a test.
    if (lines.length > 0)
      console.log(`::notice title=Lines for tools/src/test-parts.ts::${lines.join('%0A')}`);
  };
  // The list is about these machines and about whole files.
  const isMeasured = process.env['GITHUB_ACTIONS'] === 'true' && process.platform === 'linux';
  process.exitCode = runTests(ROOT, some, name !== undefined ? { name } : isMeasured ? { onTimes } : {});
}
